import * as THREE from 'three/webgpu';
import { clamp, fbm1D, lerp, smoothstep } from '../rng.ts';
import { CAMERA_FAR, CAMERA_NEAR } from '../camera.ts';
import type { BikeRig } from '../bike.ts';
import type { FrogRig } from '../frog.ts';
import type { GameCameraFrame, GameCameraMode, GameSnapshot } from './types.ts';

export interface GameCameraController {
  readonly camera: THREE.PerspectiveCamera;
  reducedMotion: boolean;
  update(dt: number, snapshot: GameSnapshot, bike: BikeRig, frog: FrogRig): GameCameraFrame;
  resetCut(): void;
  setAspect(aspect: number): void;
}

type EffectiveCamMode = 'title' | GameCameraMode;

// Pre-allocated zero-GC scratch objects shared across camera updates
const _faceWorld = new THREE.Vector3();
const _frontHubWorld = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camTarget = new THREE.Vector3();

// Keep camera safely inside road curbs [-2.70, +2.70] so street lamps & awnings never cross the lens
const CAM_MAX_X = 2.66;

export function createGameCamera(aspect: number, reducedMotion = false): GameCameraController {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 ? aspect : 16 / 9;
  const camera = new THREE.PerspectiveCamera(48, safeAspect, CAMERA_NEAR, CAMERA_FAR);

  let lastFov = camera.fov;
  let lastAspect = camera.aspect;
  let forceCut = true;
  let lastEffectiveMode: EffectiveCamMode | null = null;
  let lastBikeZ = 0;

  // Smoothly damped state (snapped instantaneously on cut frames)
  let followX = 0;
  let jumpTrackY = 0;
  let currentFov = 48;
  let shakeTrauma = 0;
  let boostVis = 0;
  let gameOverPull = 0;

  // Pre-allocated reusable frame output (zero per-frame allocations)
  const frameOut: GameCameraFrame = {
    fov: 48,
    focusDistance: 4.0,
    dofStrength: 0.16,
    motionBlurStrength: 0.22,
    heroProtectDist: 4.5,
    isCutFrame: true
  };

  const controller: GameCameraController = {
    camera,
    reducedMotion,

    resetCut() {
      forceCut = true;
      shakeTrauma = 0;
      gameOverPull = 0;
    },

    setAspect(newAspect: number) {
      if (!Number.isFinite(newAspect) || newAspect <= 0.1) return;
      if (Math.abs(newAspect - camera.aspect) > 1e-5) {
        camera.aspect = newAspect;
        lastAspect = newAspect;
        camera.updateProjectionMatrix();
      }
    },

    update(dtRaw: number, snapshot: GameSnapshot, bike: BikeRig, frog: FrogRig): GameCameraFrame {
      const dt = Number.isFinite(dtRaw) ? clamp(dtRaw, 0, 0.05) : 0;
      const kin = snapshot.kinematics;
      const bx = kin.x;
      const bz = kin.z;
      const effectiveMode: EffectiveCamMode = snapshot.phase === 'title' ? 'title' : snapshot.cameraMode;

      // Detect hard cuts: first frame, explicit resetCut(), mode switch, or large Z teleport (start/restart)
      const isCutFrame =
        forceCut ||
        lastEffectiveMode !== effectiveMode ||
        Math.abs(bz - lastBikeZ) > 6.0;

      forceCut = false;
      lastEffectiveMode = effectiveMode;
      lastBikeZ = bz;

      // Harvest gameplay impact events for tactile micro-shake (zeroed when reducedMotion is enabled)
      if (!controller.reducedMotion && snapshot.phase === 'playing') {
        for (let i = 0; i < snapshot.events.length; i++) {
          const evType = snapshot.events[i].type;
          if (evType === 'hit') {
            shakeTrauma = Math.min(1.0, shakeTrauma + 0.88);
          } else if (evType === 'land') {
            shakeTrauma = Math.min(1.0, shakeTrauma + 0.26);
          } else if (evType === 'ramp_launch' || evType === 'spring_bounce') {
            shakeTrauma = Math.min(1.0, shakeTrauma + 0.22);
          } else if (evType === 'speed_pad' || evType === 'ring_through') {
            shakeTrauma = Math.min(1.0, shakeTrauma + 0.16);
          } else if (evType === 'puddle_splash') {
            shakeTrauma = Math.min(1.0, shakeTrauma + 0.14);
          }
        }
      }
      if (controller.reducedMotion) {
        shakeTrauma = 0;
      } else {
        shakeTrauma = Math.max(0, shakeTrauma - dt * 2.75);
      }

      const speedFrac = clamp((snapshot.stats.speed - 5.8) / (12.2 - 5.8), 0, 1);
      const targetBoostVis =
        snapshot.stats.boostActive > 0 ? smoothstep(0, 0.26, snapshot.stats.boostActive) : 0;

      // Portrait responsiveness: widen FOV slightly on narrow viewports so all 3 lanes stay visible
      const portraitExtraFov = clamp((1.15 - camera.aspect) * 18.0, 0, 12.0);
      const wideFrac = clamp((camera.aspect - 0.78) / 0.80, 0, 1);

      if (isCutFrame) {
        followX = bx * 0.82;
        jumpTrackY = snapshot.jumpY;
        boostVis = targetBoostVis;
        shakeTrauma = 0;
        gameOverPull = snapshot.phase === 'gameover' ? 1 : 0;
      } else {
        const followAlpha = 1 - Math.exp(-9.5 * dt);
        followX += (bx * 0.82 - followX) * followAlpha;
        jumpTrackY += (snapshot.jumpY - jumpTrackY) * (1 - Math.exp(-10.5 * dt));
        boostVis += (targetBoostVis - boostVis) * (1 - Math.exp(-8.5 * dt));
        const targetGo = snapshot.phase === 'gameover' ? 1 : 0;
        gameOverPull += (targetGo - gameOverPull) * (1 - Math.exp(-3.2 * dt));
      }

      // Deterministic micro-shake offsets via fbm1D
      const shakeMag = controller.reducedMotion ? 0 : shakeTrauma * shakeTrauma;
      const tShake = snapshot.elapsed;
      const shakeX = shakeMag * 0.13 * fbm1D(tShake * 28.0, 401, 2);
      const shakeY = shakeMag * 0.11 * fbm1D(tShake * 32.0, 509, 2);

      frog.faceTarget.getWorldPosition(_faceWorld);

      let targetFov = 48;
      let dofStrength = 0.15;
      let motionBlurStrength = 0.20;
      let heroProtectDist = 4.6;
      let focusDistance = 4.2;

      if (effectiveMode === 'title') {
        // Golden-hour Pixar hero 3/4 establishing shot ahead & to rider's right (-X):
        // Frog rides cleanly on the right rule-of-thirds while the sunlit cobblestone street opens
        // dramatically across the left/center behind the frog for the Title UI!
        const sway = controller.reducedMotion ? 0 : 0.05 * Math.sin(snapshot.elapsed * 0.65);
        const camX = clamp(bx - lerp(1.22, 1.48, wideFrac), -CAM_MAX_X, CAM_MAX_X);
        const camY = lerp(1.12, 1.18, wideFrac) + sway * 0.5;
        const camZ = bz + lerp(3.45, 3.08, wideFrac);

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          bx - lerp(0.08, 0.54, wideFrac),
          0.95 + sway * 0.25,
          bz - lerp(0.15, 0.42, wideFrac)
        );

        targetFov = lerp(45, 38, wideFrac);
        dofStrength = 0.46;
        motionBlurStrength = controller.reducedMotion ? 0.10 : 0.22;
        heroProtectDist = 3.85;
        focusDistance = _camPos.distanceTo(_faceWorld);
      } else if (effectiveMode === 'chase') {
        // Exhilarating Pixar third-person gameplay chase camera behind & above the frog:
        // Tracks elevated bridges & Big Air ramp launches dynamically so overhead hoops & landings stay crystal clear!
        const airPull = clamp(jumpTrackY / 2.2, 0, 1);
        const zBack = 3.92 + 0.34 * boostVis + 0.56 * airPull + 0.75 * gameOverPull;
        const camX = clamp(followX + shakeX, -CAM_MAX_X, CAM_MAX_X);
        const camY = 2.05 + jumpTrackY * 0.68 + 0.28 * gameOverPull + shakeY;
        const camZ = bz - zBack;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          bx * 0.62 + followX * 0.38 + shakeX * 0.35,
          1.06 + jumpTrackY * 0.54 + shakeY * 0.30,
          bz + lerp(7.8, 4.2, gameOverPull)
        );

        targetFov = 48 + portraitExtraFov + 4.0 * speedFrac + 8.0 * boostVis + 4.2 * airPull;
        dofStrength = 0.12;
        motionBlurStrength = controller.reducedMotion
          ? 0.10
          : 0.18 + 0.22 * speedFrac + 0.34 * boostVis;
        const distToFrog = _camPos.distanceTo(_faceWorld);
        heroProtectDist = distToFrog + 1.15;
        focusDistance = distToFrog + 2.1;
      } else if (effectiveMode === 'hero') {
        // Dynamic front-3/4 hero face camera showcasing frog expressions, throat puff & wave!
        const camX = clamp(bx - 1.16 + shakeX * 0.5, -CAM_MAX_X, CAM_MAX_X);
        const camY = 1.24 + jumpTrackY * 0.58 + shakeY * 0.5;
        const camZ = bz + 2.72 + 0.24 * boostVis;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          lerp(bx, _faceWorld.x, 0.85),
          lerp(1.02 + jumpTrackY * 0.6, _faceWorld.y, 0.85),
          lerp(bz + 0.08, _faceWorld.z, 0.85)
        );

        targetFov = 37 + portraitExtraFov * 0.65 + 2.5 * speedFrac + 4.5 * boostVis;
        dofStrength = 0.52;
        motionBlurStrength = controller.reducedMotion ? 0.10 : 0.20 + 0.18 * boostVis;
        const distToFrog = _camPos.distanceTo(_faceWorld);
        heroProtectDist = distToFrog + 0.85;
        focusDistance = distToFrog;
      } else {
        // 'wheel': dramatic low-slung wheel chase camera skimming over rushing sunlit cobblestones!
        const rumbleScale =
          controller.reducedMotion || snapshot.jumpY > 0.05 || snapshot.phase !== 'playing' ? 0 : 1;
        const rumbleX = 0.011 * rumbleScale * fbm1D(tShake * 16.0, 101, 2);
        const rumbleY = 0.009 * rumbleScale * fbm1D(tShake * 19.5, 203, 2);

        const camX = clamp(bx - 1.28 + shakeX * 0.65 + rumbleX, -CAM_MAX_X, CAM_MAX_X);
        const camY = 0.44 + jumpTrackY * 0.38 + shakeY * 0.55 + rumbleY;
        const camZ = bz - 1.55 - 0.18 * boostVis;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          bx + 0.10 + shakeX * 0.3,
          0.76 + jumpTrackY * 0.35 + shakeY * 0.3,
          bz + 3.9
        );

        targetFov = 52 + portraitExtraFov * 0.75 + 4.0 * speedFrac + 7.5 * boostVis;
        dofStrength = 0.18;
        motionBlurStrength = controller.reducedMotion
          ? 0.16
          : 0.72 + 0.24 * speedFrac + 0.26 * boostVis;
        bike.anchors.frontHub.getWorldPosition(_frontHubWorld);
        const distToHub = _camPos.distanceTo(_frontHubWorld);
        heroProtectDist = distToHub + 0.9;
        focusDistance = distToHub * 0.7 + _camPos.distanceTo(_faceWorld) * 0.3;
      }

      if (isCutFrame) {
        currentFov = targetFov;
      } else {
        currentFov += (targetFov - currentFov) * (1 - Math.exp(-7.5 * dt));
      }

      camera.position.copy(_camPos);
      camera.lookAt(_camTarget);

      if (Math.abs(currentFov - lastFov) > 1e-4 || Math.abs(camera.aspect - lastAspect) > 1e-5) {
        camera.fov = currentFov;
        lastFov = currentFov;
        lastAspect = camera.aspect;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld(true);

      frameOut.fov = currentFov;
      frameOut.focusDistance = Math.max(0.5, focusDistance);
      frameOut.dofStrength = dofStrength;
      frameOut.motionBlurStrength = motionBlurStrength;
      frameOut.heroProtectDist = heroProtectDist;
      frameOut.isCutFrame = isCutFrame;
      return frameOut;
    }
  };

  return controller;
}
