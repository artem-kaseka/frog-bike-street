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

type EffectiveCamMode = 'title' | 'garage' | 'victory' | GameCameraMode;

// Pre-allocated zero-GC scratch objects shared across camera updates
const _faceWorld = new THREE.Vector3();
const _frontHubWorld = new THREE.Vector3();
const _bikeCenter = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _desiredGaragePos = new THREE.Vector3();
const _desiredGarageTarget = new THREE.Vector3();
const _smoothGaragePos = new THREE.Vector3();
const _smoothGarageTarget = new THREE.Vector3();
const _viewDir = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);

// Keep camera safely inside road curbs [-2.66, +2.66] so street lamps & awnings never cross the lens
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
  let bossPull = 0;
  let bossSideShift = 0;
  let gameOverPull = 0;
  let garageBlendReady = false;

  // One-shot spring FOV kicks & event deduplication (bypasses double smoothing!)
  const BOOST_KICK_DUR = 0.35;
  const RAZOR_PINCH_DUR = 0.25;
  let boostKickAge = BOOST_KICK_DUR;
  let razorPinchAge = RAZOR_PINCH_DUR;
  let lastProcessedEventId = -1;
  let lastEventsRef: readonly unknown[] | null = null;
  let prevElapsed = -1;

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
      garageBlendReady = false;
      boostKickAge = BOOST_KICK_DUR;
      razorPinchAge = RAZOR_PINCH_DUR;
      bossSideShift = 0;
      lastProcessedEventId = -1;
      lastEventsRef = null;
      prevElapsed = -1;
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
      const effectiveMode: EffectiveCamMode =
        snapshot.phase === 'title' || snapshot.phase === 'levels'
          ? 'title'
          : snapshot.phase === 'garage'
            ? 'garage'
            : snapshot.phase === 'victory'
              ? 'victory'
              : snapshot.cameraMode;

      const isCutFrame =
        forceCut ||
        lastEffectiveMode !== effectiveMode ||
        Math.abs(bz - lastBikeZ) > 6.0;

      forceCut = false;
      lastEffectiveMode = effectiveMode;
      lastBikeZ = bz;

      // Detect run restart / elapsed rewind cleanly so event cursor resets
      if (prevElapsed >= 0 && snapshot.elapsed < prevElapsed - 0.1) {
        lastProcessedEventId = -1;
        boostKickAge = BOOST_KICK_DUR;
        razorPinchAge = RAZOR_PINCH_DUR;
      }

      // Advance existing one-shot kick timers before checking fresh events this tick
      if (boostKickAge < BOOST_KICK_DUR) {
        boostKickAge = Math.min(BOOST_KICK_DUR, boostKickAge + dt);
      }
      if (razorPinchAge < RAZOR_PINCH_DUR) {
        razorPinchAge = Math.min(RAZOR_PINCH_DUR, razorPinchAge + dt);
      }

      // Harvest gameplay impact & kinesthetic kick events (deduplicated by ev.id; zeroed under reducedMotion)
      if (snapshot.phase === 'playing' && snapshot.events.length > 0) {
        const firstId = snapshot.events[0].id;
        if (firstId !== undefined && firstId < lastProcessedEventId && snapshot.elapsed < 1.0) {
          lastProcessedEventId = -1;
        }
        const legacyFresh = snapshot.events !== lastEventsRef || snapshot.elapsed !== prevElapsed;
        for (let i = 0; i < snapshot.events.length; i++) {
          const ev = snapshot.events[i];
          if (ev.id !== undefined) {
            if (ev.id <= lastProcessedEventId) continue;
            lastProcessedEventId = ev.id;
          } else if (!legacyFresh) {
            continue;
          }

          const evType = ev.type;
          if (!controller.reducedMotion) {
            if (evType === 'boost' || evType === 'slingshot') {
              boostKickAge = 0;
              shakeTrauma = Math.min(1.0, shakeTrauma + (evType === 'slingshot' ? 0.24 : 0.16));
            } else if (evType === 'near_miss' && ev.isRazor) {
              razorPinchAge = 0;
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.14);
            } else if (evType === 'hit') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.85);
            } else if (evType === 'shield_break') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.42);
            } else if (evType === 'boost_bash' || evType === 'boss_hit') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.54);
            } else if (evType === 'boss_defeat') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.80);
            } else if (
              evType === 'enemy_stomp' ||
              evType === 'trick_land' ||
              evType === 'perfect_landing' ||
              evType === 'perfect_bell'
            ) {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.26);
            } else if (evType === 'land' || evType === 'trick_fail') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.22);
            } else if (
              evType === 'ramp_launch' ||
              evType === 'spring_bounce' ||
              evType === 'double_hop' ||
              evType === 'carve_snap' ||
              evType === 'pogo_bounce' ||
              evType === 'perfect_pump'
            ) {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.18);
            } else if (
              evType === 'speed_pad' ||
              evType === 'ring_through' ||
              evType === 'hydroplane_skim' ||
              evType === 'boss_lock'
            ) {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.14);
            } else if (evType === 'puddle_splash') {
              shakeTrauma = Math.min(1.0, shakeTrauma + 0.12);
            }
          }
        }
        lastEventsRef = snapshot.events;
      }
      prevElapsed = snapshot.elapsed;
      if (controller.reducedMotion) {
        shakeTrauma = 0;
        boostKickAge = BOOST_KICK_DUR;
        razorPinchAge = RAZOR_PINCH_DUR;
      } else {
        shakeTrauma = Math.max(0, shakeTrauma - dt * 2.75);
      }

      const speedFrac = clamp((snapshot.stats.speed - 5.8) / (14.5 - 5.8), 0, 1);
      const targetBoostVis =
        snapshot.stats.boostActive > 0 ? smoothstep(0, 0.26, snapshot.stats.boostActive) : 0;
      const targetBossPull = snapshot.boss.active ? 1 : 0;
      // Boss Camera Side-Shift (Opus T2-4): offset chase camera X by 0.35m away from Baron's side
      // during Phase 3 / recovery / vulnerable so the rider never occludes Baron's glowing boiler!
      const wantBossSideShift =
        snapshot.boss.active &&
        !snapshot.boss.defeated &&
        (snapshot.boss.phase === 3 ||
          snapshot.boss.aiState === 'vulnerable' ||
          snapshot.boss.aiState === 'recovery');
      const targetBossSideShift = wantBossSideShift ? -Math.sign(snapshot.boss.x || 1) * 0.35 : 0;

      // 0.15s lateral steering prediction for crisp readable chase framing!
      const estVx = clamp(Math.sin(kin.yaw) * kin.speed, -5.5, 5.5);
      const predictedFollowX = clamp((bx + estVx * 0.15) * 0.80, -2.15, 2.15);

      const portraitExtraFov = clamp((1.15 - camera.aspect) * 18.0, 0, 12.0);
      const wideFrac = clamp((camera.aspect - 0.78) / 0.80, 0, 1);
      const fovSurgeScale = controller.reducedMotion ? 0.25 : 1.0;

      if (isCutFrame) {
        followX = predictedFollowX;
        jumpTrackY = snapshot.jumpY;
        boostVis = targetBoostVis;
        bossPull = targetBossPull;
        bossSideShift = targetBossSideShift;
        shakeTrauma = 0;
        boostKickAge = BOOST_KICK_DUR;
        razorPinchAge = RAZOR_PINCH_DUR;
        gameOverPull = snapshot.phase === 'gameover' ? 1 : 0;
        garageBlendReady = false;
      } else {
        const followAlpha = 1 - Math.exp(-9.5 * dt);
        followX += (predictedFollowX - followX) * followAlpha;
        jumpTrackY += (snapshot.jumpY - jumpTrackY) * (1 - Math.exp(-10.5 * dt));
        boostVis += (targetBoostVis - boostVis) * (1 - Math.exp(-8.5 * dt));
        bossPull += (targetBossPull - bossPull) * (1 - Math.exp(-3.6 * dt));
        bossSideShift += (targetBossSideShift - bossSideShift) * (1 - Math.exp(-5.5 * dt));
        const targetGo = snapshot.phase === 'gameover' ? 1 : 0;
        gameOverPull += (targetGo - gameOverPull) * (1 - Math.exp(-3.2 * dt));
      }

      // Compute one-shot spring FOV kick (+5.0 deg over 0.35s) & Razor pinch (-2.5 deg over 0.25s)
      // Applied directly after currentFov damping so they bypass double smoothing!
      const boostKickActive = !controller.reducedMotion && boostKickAge < BOOST_KICK_DUR;
      const bu = clamp(boostKickAge / BOOST_KICK_DUR, 0, 1);
      const boostKickEnv = boostKickActive ? (1 - bu) * (1 - bu) * (1 + 0.25 * bu) : 0;
      const boostFovKick = 5.0 * boostKickEnv;

      const razorPinchActive = !controller.reducedMotion && razorPinchAge < RAZOR_PINCH_DUR;
      const ru = clamp(razorPinchAge / RAZOR_PINCH_DUR, 0, 1);
      const razorFovPunch = razorPinchActive ? -2.5 * (1 - ru) * (1 - ru) : 0;

      const shakeMag = controller.reducedMotion ? 0 : shakeTrauma * shakeTrauma;
      const tShake = snapshot.elapsed;
      const shakeX = shakeMag * 0.12 * fbm1D(tShake * 28.0, 401, 2);
      const shakeY = shakeMag * 0.10 * fbm1D(tShake * 32.0, 509, 2);

      frog.faceTarget.getWorldPosition(_faceWorld);

      let targetFov = 48;
      let dofStrength = 0.14;
      let motionBlurStrength = 0.18;
      let heroProtectDist = 4.6;
      let focusDistance = 4.2;

      if (effectiveMode === 'title') {
        // Title Framing (Opus P2-1): Raise bike 6-8% upward & nudge toward center-right
        // so the front wheel sits cleanly above the bottom hint bar!
        const sway = controller.reducedMotion ? 0 : 0.04 * Math.sin(snapshot.elapsed * 0.65);
        const camX = clamp(bx - lerp(1.24, 1.54, wideFrac), -CAM_MAX_X, CAM_MAX_X);
        const camY = lerp(1.08, 1.14, wideFrac) + sway * 0.4;
        const camZ = bz + lerp(3.55, 3.22, wideFrac);

        _camPos.set(camX, camY, camZ);
        _bikeCenter.set(bx, 0.80 + sway * 0.2, bz - lerp(0.10, 0.36, wideFrac));

        // Shift lookAt target slightly LEFT along camera right & DOWN slightly to raise bike + nudge center-right
        _viewDir.subVectors(_bikeCenter, _camPos).normalize();
        _camRight.crossVectors(_viewDir, _worldUp).normalize();
        _camTarget
          .copy(_bikeCenter)
          .addScaledVector(_camRight, -lerp(0.06, 0.28, wideFrac));
        _camTarget.y -= lerp(0.14, 0.11, wideFrac);

        targetFov = lerp(45, 39, wideFrac);
        dofStrength = 0.40;
        motionBlurStrength = controller.reducedMotion ? 0.0 : 0.14;
        heroProtectDist = 3.95;
        focusDistance = _camPos.distanceTo(_faceWorld);
      } else if (effectiveMode === 'garage') {
        // Garage Part-Focus Camera (Opus P1-7): smoothly frames each selected bike upgrade!
        const focus = snapshot.garageFocusPart;
        const slowOrbit = controller.reducedMotion
          ? 0
          : 0.34 * Math.sin(snapshot.elapsed * 0.34);

        let orbitAngle = -0.78 + slowOrbit;
        let radius = lerp(3.38, 3.22, wideFrac);
        let camY = lerp(1.22, 1.16, wideFrac);
        let pivotX = bx;
        let pivotY = 0.86;
        let pivotZ = bz + 0.04;
        let partFov = lerp(43, 39, wideFrac);
        let rightBiasScale = 1.0;

        if (focus === 'drivetrain') {
          // Rear-3/4 low showcase highlighting chainring, cassette & twin boost canisters
          orbitAngle = -2.32 + slowOrbit * 0.38;
          radius = lerp(2.55, 2.38, wideFrac);
          camY = 0.82;
          pivotY = 0.56;
          pivotZ = bz - 0.36;
          partFov = lerp(40, 36, wideFrac);
          rightBiasScale = 0.78;
        } else if (focus === 'suspension') {
          // Low front-fork 3/4 showcase highlighting sprung fork & wheel
          orbitAngle = -0.52 + slowOrbit * 0.35;
          radius = lerp(2.38, 2.22, wideFrac);
          camY = 0.72;
          pivotY = 0.58;
          pivotZ = bz + 0.50;
          partFov = lerp(40, 36, wideFrac);
          rightBiasScale = 0.76;
        } else if (focus === 'bell') {
          // Handlebar & Concert Brass Bell close-up
          orbitAngle = -0.44 + slowOrbit * 0.28;
          radius = lerp(1.78, 1.62, wideFrac);
          camY = 1.32;
          pivotX = bx + 0.08;
          pivotY = 1.04;
          pivotZ = bz + 0.34;
          partFov = lerp(38, 34, wideFrac);
          rightBiasScale = 0.62;
        } else if (focus === 'magnet') {
          // Front wicker basket & horseshoe magnet close-up
          orbitAngle = -0.38 + slowOrbit * 0.32;
          radius = lerp(2.04, 1.88, wideFrac);
          camY = 1.08;
          pivotY = 0.94;
          pivotZ = bz + 0.56;
          partFov = lerp(39, 35, wideFrac);
          rightBiasScale = 0.72;
        } else if (focus === 'armor') {
          // Dramatic wide 3/4 view showcasing gilded bumper, crest & sleek shield preview
          orbitAngle = -0.72 + slowOrbit * 0.55;
          radius = lerp(3.75, 3.55, wideFrac);
          camY = lerp(1.28, 1.22, wideFrac);
          pivotY = 0.90;
          pivotZ = bz + 0.08;
          partFov = lerp(44, 40, wideFrac);
          rightBiasScale = 1.05;
        }

        const rawCamX = clamp(pivotX + Math.sin(orbitAngle) * radius, -CAM_MAX_X, CAM_MAX_X);
        const rawCamZ = pivotZ + Math.cos(orbitAngle) * radius;
        _desiredGaragePos.set(rawCamX, camY, rawCamZ);
        _bikeCenter.set(pivotX, pivotY, pivotZ);

        // Shift lookAt LEFT along view right vector so the focused part sits cleanly in right 62%!
        _viewDir.subVectors(_bikeCenter, _desiredGaragePos).normalize();
        _camRight.crossVectors(_viewDir, _worldUp).normalize();
        const leftShift = wideFrac * 0.58 * rightBiasScale;
        const mobileDownShift = (1.0 - wideFrac) * 0.28;

        _desiredGarageTarget.copy(_bikeCenter).addScaledVector(_camRight, -leftShift);
        _desiredGarageTarget.y -= mobileDownShift;

        if (!garageBlendReady || isCutFrame) {
          _smoothGaragePos.copy(_desiredGaragePos);
          _smoothGarageTarget.copy(_desiredGarageTarget);
          garageBlendReady = true;
        } else {
          const dampAlpha = 1 - Math.exp(-6.5 * dt);
          _smoothGaragePos.lerp(_desiredGaragePos, dampAlpha);
          _smoothGarageTarget.lerp(_desiredGarageTarget, dampAlpha);
        }

        _camPos.copy(_smoothGaragePos);
        _camTarget.copy(_smoothGarageTarget);

        targetFov = partFov;
        dofStrength = focus === 'bell' || focus === 'magnet' ? 0.28 : 0.34;
        motionBlurStrength = 0.0;
        heroProtectDist = _camPos.distanceTo(_bikeCenter) + 1.25;
        focusDistance = _camPos.distanceTo(_bikeCenter);
      } else if (effectiveMode === 'victory') {
        // Victory Framing (Opus P2-1 / Astra P2.3):
        // Shift celebrating waving frog cleanly into the LEFT 55% of desktop viewport
        // so the right-docked 420px Victory card never overlaps him!
        const arcPhase = controller.reducedMotion
          ? 0.35
          : 0.35 + Math.sin(snapshot.elapsed * 0.52) * 0.28;
        const camX = clamp(bx - Math.sin(arcPhase) * 2.10 - 0.55, -CAM_MAX_X, CAM_MAX_X);
        const camY =
          1.44 + (controller.reducedMotion ? 0 : 0.07 * Math.sin(snapshot.elapsed * 0.85));
        const camZ = bz + 3.55 + Math.cos(arcPhase) * 0.62;

        _camPos.set(camX, camY, camZ);
        _bikeCenter.set(
          bx + 0.05,
          1.08,
          snapshot.finishArchZ !== null ? lerp(bz, snapshot.finishArchZ, 0.22) : bz
        );

        // Shift lookAt target RIGHT (+_camRight) so the frog renders cleanly inside the LEFT 55%!
        _viewDir.subVectors(_bikeCenter, _camPos).normalize();
        _camRight.crossVectors(_viewDir, _worldUp).normalize();
        const rightShiftForLeftSubject = wideFrac * 0.88;
        _camTarget.copy(_bikeCenter).addScaledVector(_camRight, rightShiftForLeftSubject);

        targetFov = lerp(44, 41, wideFrac);
        dofStrength = 0.28;
        motionBlurStrength = 0.0;
        heroProtectDist = 4.6;
        focusDistance = _camPos.distanceTo(_faceWorld);
      } else if (effectiveMode === 'chase') {
        // Chase Camera (Opus P0-6 + Opus #4 pull-ahead + Opus T2-4 boss side-shift):
        // Rear-wheel ground contact always visible across cruise/boost/jump!
        const airPull = clamp(jumpTrackY / 2.2, 0, 1);
        const baseBoostZ = 0.32 * boostVis;
        // Temporary chase Z pull-back (+0.90m recovering smoothly to +0.32m over 0.35s on boost/slingshot!)
        const boostPullZ = boostKickActive
          ? baseBoostZ + Math.max(0, 0.90 - baseBoostZ) * boostKickEnv
          : baseBoostZ;
        const zBack =
          4.45 +
          boostPullZ +
          0.48 * airPull +
          0.85 * bossPull +
          0.72 * gameOverPull;
        const camX = clamp(followX + bossSideShift + shakeX, -CAM_MAX_X, CAM_MAX_X);
        const camY =
          1.95 + jumpTrackY * 0.60 + 0.22 * bossPull + 0.26 * gameOverPull + shakeY;
        const camZ = bz - zBack;

        // Subtle landing bias on high jumps keeps the landing cobbles clearly in view
        const highJumpLandingBias = clamp((jumpTrackY - 0.75) * 0.18, 0, 0.24);
        const targetY =
          0.95 +
          jumpTrackY * 0.46 -
          highJumpLandingBias +
          0.14 * bossPull +
          shakeY * 0.28;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          bx * 0.58 + followX * 0.42 + shakeX * 0.35,
          targetY,
          bz + lerp(7.6 + 2.0 * bossPull, 4.2, gameOverPull)
        );

        targetFov =
          48 +
          portraitExtraFov +
          (3.6 * speedFrac + 6.8 * boostVis + 3.6 * airPull + 2.0 * bossPull) * fovSurgeScale;
        dofStrength = 0.0; // Clean gameplay sharpness (skips DoF pass during active chase!)
        motionBlurStrength = controller.reducedMotion
          ? 0.0
          : 0.14 + 0.18 * speedFrac + 0.28 * boostVis;
        const distToFrog = _camPos.distanceTo(_faceWorld);
        heroProtectDist = distToFrog + 1.25;
        focusDistance = distToFrog + 2.1;
      } else if (effectiveMode === 'hero') {
        const camX = clamp(bx - 1.18 + shakeX * 0.5, -CAM_MAX_X, CAM_MAX_X);
        const camY = 1.24 + jumpTrackY * 0.56 + shakeY * 0.5;
        const camZ = bz + 2.78 + 0.22 * boostVis;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          lerp(bx, _faceWorld.x, 0.85),
          lerp(1.00 + jumpTrackY * 0.58, _faceWorld.y, 0.85),
          lerp(bz + 0.08, _faceWorld.z, 0.85)
        );

        targetFov =
          38 + portraitExtraFov * 0.65 + (2.4 * speedFrac + 4.0 * boostVis) * fovSurgeScale;
        dofStrength = 0.46;
        motionBlurStrength = controller.reducedMotion ? 0.0 : 0.16 + 0.14 * boostVis;
        const distToFrog = _camPos.distanceTo(_faceWorld);
        heroProtectDist = distToFrog + 0.85;
        focusDistance = distToFrog;
      } else {
        // 'wheel': dramatic low-slung wheel chase camera
        const rumbleScale =
          controller.reducedMotion || snapshot.jumpY > 0.05 || snapshot.phase !== 'playing' ? 0 : 1;
        const rumbleX = 0.011 * rumbleScale * fbm1D(tShake * 16.0, 101, 2);
        const rumbleY = 0.009 * rumbleScale * fbm1D(tShake * 19.5, 203, 2);

        const camX = clamp(bx - 1.28 + shakeX * 0.65 + rumbleX, -CAM_MAX_X, CAM_MAX_X);
        const camY = 0.44 + jumpTrackY * 0.38 + shakeY * 0.55 + rumbleY;
        const camZ = bz - 1.62 - 0.16 * boostVis;

        _camPos.set(camX, camY, camZ);
        _camTarget.set(
          bx + 0.10 + shakeX * 0.3,
          0.74 + jumpTrackY * 0.34 + shakeY * 0.3,
          bz + 3.9
        );

        targetFov =
          52 + portraitExtraFov * 0.75 + (3.6 * speedFrac + 6.5 * boostVis) * fovSurgeScale;
        dofStrength = 0.14;
        motionBlurStrength = controller.reducedMotion
          ? 0.0
          : 0.58 + 0.22 * speedFrac + 0.24 * boostVis;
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

      const activeKickFov =
        snapshot.phase === 'playing' &&
        (effectiveMode === 'chase' || effectiveMode === 'hero' || effectiveMode === 'wheel')
          ? (boostFovKick + razorFovPunch) * fovSurgeScale
          : 0;
      const appliedFov = clamp(currentFov + activeKickFov, 28, 82);

      camera.position.copy(_camPos);
      camera.lookAt(_camTarget);

      if (Math.abs(appliedFov - lastFov) > 1e-4 || Math.abs(camera.aspect - lastAspect) > 1e-5) {
        camera.fov = appliedFov;
        lastFov = appliedFov;
        lastAspect = camera.aspect;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld(true);

      frameOut.fov = appliedFov;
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
