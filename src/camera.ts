import * as THREE from 'three/webgpu';
import { fbm1D, lerp, smootherstep } from './rng.ts';
import { LOOP_DURATION, getBikeKinematics, getCameraCut, type CameraCutId } from './timeline.ts';
import type { BikeRig } from './bike.ts';
import type { FrogRig } from './frog.ts';

export const CAMERA_NEAR = 0.12;
export const CAMERA_FAR = 320.0;

export interface CameraShotParams {
  cutId: CameraCutId;
  fov: number;
  focusDistance: number;
  dofStrength: number;
  motionBlurStrength: number;
  /** Objects closer than this distance have reduced background-velocity blur so hero stays sharp */
  heroProtectDist: number;
  /** True on exact cut boundary frames so motion blur resets cleanly */
  isCutFrame: boolean;
}

export interface CinematicCameraController {
  camera: THREE.PerspectiveCamera;
  /** -1 = auto timeline cuts, 0..6 = manual locked shot via 'C' key */
  overrideCut: -1 | CameraCutId;
  /** Honors prefers-reduced-motion: removes handheld micro-shake & softens rapid sweeps */
  reducedMotion: boolean;
  cycleCamera(): void;
  update(t: number, bike: BikeRig, frog: FrogRig): CameraShotParams;
  /** Compute pure camera ViewProjection matrix at arbitrary time t (used for exact deterministic velocity motion blur!) */
  computePoseAt(
    t: number,
    cutId: CameraCutId,
    bikeX: number,
    bikeZ: number,
    facePos: THREE.Vector3,
    outPos: THREE.Vector3,
    outTarget: THREE.Vector3
  ): { fov: number; dofStrength: number; motionBlurStrength: number; heroProtectDist: number; focusOffset: number };
}

// Pre-allocated zero-GC scratch vectors for camera rig updates
const _faceWorld = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _frontHubPos = new THREE.Vector3();

export function createCinematicCamera(
  aspect: number,
  duration = LOOP_DURATION,
  reducedMotion = false
): CinematicCameraController {
  const camera = new THREE.PerspectiveCamera(38, aspect, CAMERA_NEAR, CAMERA_FAR);
  const isExt = duration > 20.0;
  const maxCut: CameraCutId = isExt ? 6 : 4;
  let lastFov = camera.fov;
  let lastAspect = camera.aspect;

  const controller: CinematicCameraController = {
    camera,
    overrideCut: -1,
    reducedMotion,
    cycleCamera() {
      if (controller.overrideCut === -1) controller.overrideCut = 0;
      else if (controller.overrideCut === maxCut) controller.overrideCut = -1;
      else controller.overrideCut = (controller.overrideCut + 1) as CameraCutId;
    },
    computePoseAt(t, cutId, bx, bz, facePos, outPos, outTarget) {
      if (cutId === 0) {
        // Act 1: Low wide tracking shot from side; frog enters from left, sunlit street stretches behind!
        const dur0 = isExt ? 4.5 : 3.0;
        const u = Math.max(0, Math.min(1, t / dur0));
        const enterEase = smootherstep(0.0, isExt ? 1.55 : 1.15, t);
        const camX = Math.max(-2.72, bx - 2.68);
        const camZLead = lerp(3.55, 2.45, enterEase);
        const targetZOffset = lerp(0.85, -1.35, enterEase);
        outPos.set(camX, 0.72 + 0.16 * smootherstep(0, dur0, t), bz + camZLead);
        outTarget.set(bx + 0.45, 0.92, bz + targetZOffset);
        return {
          fov: 42,
          dofStrength: 0.18,
          motionBlurStrength: 0.28,
          heroProtectDist: 4.8,
          focusOffset: 0
        };
      }

      if (cutId === 1) {
        // Act 2: Smooth dolly in to front 3/4 close-up on frog's face, shallow depth of field.
        const t0 = isExt ? 4.5 : 3.0;
        const t1 = isExt ? 9.0 : 6.0;
        const u = smootherstep(t0, t1, t);
        const dx = lerp(-1.26, -0.62, u);
        const dy = lerp(1.18, 1.32, u);
        const dz = lerp(2.14, 1.06, u);
        outPos.set(bx + dx, dy, bz + dz);
        outTarget.set(
          lerp(bx, facePos.x, 0.94),
          lerp(1.18, facePos.y - 0.01, 0.50 + 0.50 * u),
          lerp(bz + 0.05, facePos.z, 0.94)
        );
        return {
          fov: lerp(35, 31, u),
          dofStrength: lerp(0.72, 1.0, u),
          motionBlurStrength: 0.18,
          heroProtectDist: 2.6,
          focusOffset: 0
        };
      }

      if (cutId === 2) {
        // Act 3: Fast low ground-level shot right next to spinning front wheel, cobblestones blur past.
        // Slight seeded handheld micro-shake ONLY on this ground shot (zeroed under prefers-reduced-motion)!
        const t0 = isExt ? 9.0 : 6.0;
        const t1 = isExt ? 12.5 : 8.0;
        const u = smootherstep(t0, t1, t);
        const shakeScale = controller.reducedMotion ? 0.0 : 1.0;
        const shakeX = 0.011 * shakeScale * fbm1D(t * 14.0, 101, 2);
        const shakeY = 0.009 * shakeScale * fbm1D(t * 17.5, 203, 2);
        const shakeZ = 0.008 * shakeScale * fbm1D(t * 12.0, 307, 2);

        outPos.set(
          bx + lerp(-1.26, -1.08, u) + shakeX,
          lerp(0.34, 0.39, u) + shakeY,
          bz + lerp(1.72, 1.50, u) + shakeZ
        );
        outTarget.set(
          bx + 0.04 + shakeX * 0.45,
          lerp(0.68, 0.72, u) + shakeY * 0.45,
          bz + 0.10
        );
        return {
          fov: 48,
          dofStrength: 0.22,
          motionBlurStrength: controller.reducedMotion ? 0.25 : 1.12,
          heroProtectDist: 2.25,
          focusOffset: -0.18
        };
      }

      if (cutId === 3) {
        // Act 4: High crane shot from above the rooftops pulling smoothly down to street; pigeons take off!
        const t0 = isExt ? 12.5 : 8.0;
        const t1 = isExt ? 17.0 : 11.0;
        const u = smootherstep(t0, t1, t);
        const hCurve = Math.pow(1 - u, 2.35);
        const y = lerp(1.50, 10.6, hCurve);
        const dx = lerp(-0.78, -1.55, hCurve);
        const dz = lerp(2.85, 8.8, hCurve);
        outPos.set(bx + dx, y, bz + dz);
        outTarget.set(
          bx,
          lerp(0.92, 2.15, hCurve),
          bz + lerp(0.05, -0.85, hCurve)
        );
        return {
          fov: lerp(44, 38, u),
          dofStrength: lerp(0.06, 0.28, u),
          motionBlurStrength: 0.22,
          heroProtectDist: 4.6,
          focusOffset: 0
        };
      }

      if (cutId === 5) {
        // Act 5 (17.0-20.5s in 30s cut): Dynamic Rear-3/4 Chase Shot behind the frog's fluttering red scarf,
        // looking forward down the golden European avenue into the sunlit morning sky!
        const u = smootherstep(17.0, 20.5, t);
        const camX = Math.max(-2.65, Math.min(2.65, bx + lerp(-1.32, 1.22, u)));
        outPos.set(camX, lerp(1.18, 1.38, u), bz + lerp(-3.05, -3.35, u));
        outTarget.set(bx * 0.65, lerp(0.92, 1.00, u), bz + 2.6);
        return {
          fov: 42,
          dofStrength: 0.28,
          motionBlurStrength: 0.30,
          heroProtectDist: 4.1,
          focusOffset: 0
        };
      }

      if (cutId === 6) {
        // Act 6 (20.5-24.5s in 30s cut): Sweeping Steadicam Side-Front Arc gliding gracefully from the sunlit
        // +X side around the front wicker basket of glossy red apples while a 2nd pigeon flock takes off!
        const u = smootherstep(20.5, 24.5, t);
        const ang = lerp(Math.PI * 0.42, -Math.PI * 0.14, u); // sweeps from rider's left-side around front!
        const radius = lerp(2.65, 2.45, u);
        const rawX = bx + Math.sin(ang) * radius;
        // Keep safely inside the curbs [-2.70, +2.70] so zero street lamps ever cross!
        const camX = Math.max(-2.70, Math.min(2.70, rawX));
        const camZ = bz + Math.cos(ang) * radius + 0.35;
        outPos.set(camX, lerp(0.92, 1.18, u), camZ);
        outTarget.set(bx, lerp(0.92, 1.06, u), bz + 0.15);
        return {
          fov: lerp(40, 36, u),
          dofStrength: lerp(0.32, 0.56, u),
          motionBlurStrength: 0.26,
          heroProtectDist: 3.3,
          focusOffset: 0
        };
      }

      // Final Act (11-14s in 14s mode; 24.5-30.0s in 30s mode): Front tracking hero wave -> clean hold!
      const tStart = isExt ? 24.5 : 11.0;
      const tHoldStart = isExt ? 28.0 : 12.5; // Last 2.0s (30s) or 1.5s (14s) ease into rock-steady hold!
      const uHold = smootherstep(tStart, tHoldStart, t);
      outPos.set(
        bx + lerp(-0.36, -0.14, uHold),
        lerp(1.06, 0.98, uHold),
        bz + lerp(3.14, 3.34, uHold)
      );
      outTarget.set(
        bx + lerp(-0.03, 0.0, uHold),
        lerp(0.82, 0.78, uHold),
        bz + 0.06
      );
      return {
        fov: lerp(37, 35, uHold),
        dofStrength: 0.44,
        motionBlurStrength: 0.24,
        heroProtectDist: 3.9,
        focusOffset: 0
      };
    },

    update(t, bike, frog) {
      const cutId: CameraCutId =
        controller.overrideCut === -1 ? getCameraCut(t, duration) : controller.overrideCut;
      const prevCutId: CameraCutId =
        controller.overrideCut === -1 ? getCameraCut(Math.max(0, t - 1 / 60), duration) : controller.overrideCut;
      const isCutFrame = t < 1 / 59 || cutId !== prevCutId;

      frog.faceTarget.getWorldPosition(_faceWorld);

      const kin = getBikeKinematics(t);
      const spec = controller.computePoseAt(t, cutId, kin.x, kin.z, _faceWorld, _camPos, _camTarget);

      camera.position.copy(_camPos);
      camera.lookAt(_camTarget);
      // Only rebuild projection matrix when lens parameters actually change!
      if (Math.abs(spec.fov - lastFov) > 1e-5 || Math.abs(camera.aspect - lastAspect) > 1e-5) {
        camera.fov = spec.fov;
        lastFov = spec.fov;
        lastAspect = camera.aspect;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld(true);

      // Focus directly on frog's face (or front wheel on cut 2)
      let focusDist = camera.position.distanceTo(_faceWorld) + spec.focusOffset;
      if (cutId === 2) {
        bike.anchors.frontHub.getWorldPosition(_frontHubPos);
        focusDist = camera.position.distanceTo(_frontHubPos) * 0.65 + camera.position.distanceTo(_faceWorld) * 0.35;
      }

      return {
        cutId,
        fov: spec.fov,
        focusDistance: Math.max(0.5, focusDist),
        dofStrength: spec.dofStrength,
        motionBlurStrength: spec.motionBlurStrength,
        heroProtectDist: spec.heroProtectDist,
        isCutFrame
      };
    }
  };

  return controller;
}
