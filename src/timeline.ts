import { clamp, fbm1D, smootherstep, smoothstep } from './rng.ts';

/**
 * Single source of truth for the deterministic 14-second animation timeline.
 * Shared by both the 3D scene and the procedural audio synthesizer.
 *
 * Coordinate convention (right-handed, Y-up):
 *   +Z = forward down the street
 *   +Y = up
 *   +X = rider's LEFT  (-X = rider's RIGHT)
 *   When camera is on -X side looking toward +X, +Z runs left-to-right across screen!
 */

export const LOOP_DURATION = 14.0;
export const EXTENDED_DURATION = 30.0;
export const FPS = 60;
export const TOTAL_FRAMES = Math.round(LOOP_DURATION * FPS); // 840

// Physical bicycle parameters (meters)
export const WHEEL_RADIUS = 0.34;
export const WHEELBASE = 1.06;
export const GEAR_RATIO = 2.2; // 44T chainring / 20T rear cog -> exact chain & wheel sync
export const CRANK_RADIUS = 0.165;

// Forward cruising speed along +Z
// Picked so crank rotates at ~55.7 RPM (~111 BPM half-strokes, matching ~110 BPM ukulele groove)
export const BASE_SPEED_Z = 4.35; // m/s (~15.7 km/h)

// Gentle S-curve amplitude on the cobblestone street
export const S_CURVE_AMP = 0.58; // meters laterally
export const S_CURVE_OMEGA = (Math.PI * 2) / LOOP_DURATION;
export const S_CURVE_PHASE = -0.35;

// Key story timestamps
export const PIGEON_TAKEOFF_TIME = 8.1;
export const THROAT_PUFF_CENTER = 9.12;
export const BELL_RING_TIME = 11.0;
export const WAVE_START_TIME = 10.65;
export const WAVE_PEAK_START = 11.05;
export const WAVE_PEAK_END = 12.65;
export const WAVE_END_TIME = 13.15;

export interface BikeKinematics {
  t: number;
  /** World X position of rear-wheel ground contact point */
  x: number;
  /** World Z position of bike center */
  z: number;
  /** Heading yaw around +Y (rad, 0 = straight +Z) */
  yaw: number;
  /** Roll / bank lean angle into turns around local +Z (rad) */
  roll: number;
  /** Front fork steering angle around fork steerer axis (rad) */
  steer: number;
  /** Exact arc length traveled along road surface from t=0 (meters) */
  arcLength: number;
  /** Instantaneous linear ground speed (m/s) */
  speed: number;
  /** Exact wheel rotation angle around local +X (rad, rolls forward with zero sliding) */
  wheelAngle: number;
  /** Exact crank rotation angle around local +X (rad) */
  crankAngle: number;
  /** Road curvature kappa (1/m) */
  curvature: number;
}

export function bikeZ(t: number): number {
  return BASE_SPEED_Z * t;
}

export function bikeX(t: number): number {
  return (
    S_CURVE_AMP * Math.sin(S_CURVE_OMEGA * t + S_CURVE_PHASE) +
    0.14 * Math.sin(S_CURVE_OMEGA * 2 * t + 0.7)
  );
}

export function bikeVx(t: number): number {
  return (
    S_CURVE_AMP * S_CURVE_OMEGA * Math.cos(S_CURVE_OMEGA * t + S_CURVE_PHASE) +
    0.14 * (S_CURVE_OMEGA * 2) * Math.cos(S_CURVE_OMEGA * 2 * t + 0.7)
  );
}

export function bikeAx(t: number): number {
  return (
    -S_CURVE_AMP * S_CURVE_OMEGA * S_CURVE_OMEGA * Math.sin(S_CURVE_OMEGA * t + S_CURVE_PHASE) -
    0.14 * Math.pow(S_CURVE_OMEGA * 2, 2) * Math.sin(S_CURVE_OMEGA * 2 * t + 0.7)
  );
}

export function bikeSpeed(t: number): number {
  const vx = bikeVx(t);
  return Math.hypot(vx, BASE_SPEED_Z);
}

/**
 * Exact deterministic arc-length integral from 0 to t using composite 4-point Gauss-Legendre quadrature.
 * Accurate to < 1e-8 m, guaranteeing zero wheel sliding at any t!
 */
const GL_NODES = [-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526];
const GL_WEIGHTS = [0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538];

export function bikeArcLength(t: number): number {
  if (t === 0) return 0;
  const segments = Math.max(4, Math.ceil(Math.abs(t) * 4));
  const h = t / segments;
  let sum = 0;
  for (let s = 0; s < segments; s++) {
    const a = s * h;
    const mid = a + 0.5 * h;
    const half = 0.5 * h;
    for (let k = 0; k < 4; k++) {
      sum += GL_WEIGHTS[k] * bikeSpeed(mid + half * GL_NODES[k]);
    }
  }
  return sum * (0.5 * h);
}

export function getBikeKinematics(t: number): BikeKinematics {
  const x = bikeX(t);
  const z = bikeZ(t);
  const vx = bikeVx(t);
  const vz = BASE_SPEED_Z;
  const ax = bikeAx(t);
  const speed = Math.hypot(vx, vz);

  // Heading: rotating +Z by yaw around +Y gives (sin(yaw), 0, cos(yaw))
  const yaw = Math.atan2(vx, vz);

  // Signed curvature: positive when turning toward +X (left), negative toward -X (right)
  // For (x(t), z(t)) with z'' = 0: kappa = (z' * x'' - x' * z'') / speed^3 = vz * ax / speed^3
  const curvature = (vz * ax) / (speed * speed * speed);

  // Natural bicycle lean into the turn:
  // When turning toward +X (left, curvature > 0), bike leans toward +X.
  // Rotation around +Z by negative roll tilts +Y toward +X: R_z(-phi)*(0,1,0) = (sin(phi), cos(phi), 0).
  const lateralAccel = speed * speed * curvature;
  const g = 9.81;
  const idealLean = Math.atan2(lateralAccel, g);
  // Subtle joyful pedal sway added to lean
  const arcLength = bikeArcLength(t);
  const wheelAngle = arcLength / WHEEL_RADIUS;
  const crankAngle = wheelAngle / GEAR_RATIO;
  const pedalSway = 0.022 * Math.sin(crankAngle);
  const roll = clamp(-idealLean * 1.35 + pedalSway, -0.15, 0.15);

  // Front fork steer angle around steerer axis (+Y-ish):
  // Positive steer turns front wheel toward +X (left)
  const steer = clamp(Math.atan(WHEELBASE * curvature) * 1.45 + 0.015 * fbm1D(t * 0.9, 41), -0.26, 0.26);

  return {
    t,
    x,
    z,
    yaw,
    roll,
    steer,
    arcLength,
    speed,
    wheelAngle,
    crankAngle,
    curvature
  };
}

export interface FrogActionState {
  /** Body vertical bob (m) */
  bodyBob: number;
  /** Upper body forward lean pitch adjustment (rad) */
  bodyPitch: number;
  /** Subtle hip/torso roll sway (rad) */
  bodyRoll: number;
  /** Subtle organic breathing chest expansion [0..1] for living stillness during holds */
  breath: number;
  /** Head yaw (+ = left, - = right, rad) */
  headYaw: number;
  /** Head pitch (+ = down, - = up, rad) */
  headPitch: number;
  /** Head roll tilt (rad) */
  headRoll: number;
  /** Eyelid closure [0 = wide open, 1 = fully closed] for two slow blinks */
  blink: number;
  /** Throat sac puff amount [0..1], peaks at ~9.1s (with subtle pre-ribbit anticipation!) */
  throatPuff: number;
  /** Pre-ribbit intake anticipation dip [0..1] (~140ms before throat puff) */
  puffAnticipate: number;
  /** Right hand wave lift blend [0 = on handlebar, 1 = raised waving] */
  waveBlend: number;
  /** Pre-wave anticipation elbow/shoulder dip [0..1] (~130ms before lift) */
  waveAnticipate: number;
  /** Wave lateral hand oscillation angle (rad) */
  waveOsc: number;
  /** Delayed wrist follow-through oscillation (lags arm by ~55ms for hand-animated overlap!) */
  waveWristOsc: number;
  /** Left thumb bell-ring flick [0..1] around 11.0s */
  bellFlick: number;
}

function pulseBell(t: number, center: number, halfWidth: number): number {
  const d = Math.abs(t - center) / halfWidth;
  if (d >= 1) return 0;
  const c = 1 - d * d;
  return c * c * c;
}

function slowBlink(t: number, center: number): number {
  // Smooth slow blink: ~0.18s close, 0.08s hold, 0.22s open (total ~0.48s)
  const dt = t - center;
  if (dt < -0.22 || dt > 0.26) return 0;
  if (dt < -0.04) return smootherstep(-0.22, -0.04, dt);
  if (dt <= 0.04) return 1.0;
  return 1.0 - smootherstep(0.04, 0.26, dt);
}

export function getFrogActionState(t: number, crankAngle: number, duration = LOOP_DURATION): FrogActionState {
  // Two gentle body bobs per full crank revolution (once per downstroke) + organic living-stillness breathing
  const stroke2 = crankAngle * 2;
  const breath = 0.5 + 0.5 * Math.sin(t * 2.15 + 0.4);
  const bodyBob = 0.015 * Math.sin(stroke2 - 0.35) + 0.004 * Math.cos(crankAngle) + 0.0025 * (breath - 0.5);
  let bodyPitch = 0.016 * Math.cos(stroke2);
  let bodyRoll = 0.028 * Math.sin(crankAngle);

  if (duration > 20.0) {
    // --- 30-SECOND EXTENDED DIRECTOR'S CUT CHOREOGRAPHY ---
    // Three natural slow blinks: 6.4s (close-up), 22.4s (side-front arc), 27.9s (hero hold)
    const blink = Math.max(slowBlink(t, 6.4), slowBlink(t, 22.4), slowBlink(t, 27.9));

    // Pre-ribbit anticipation (~140ms chin tuck intake before throat puff!) + double joyful puff
    const puffAnticipate = clamp(Math.max(pulseBell(t, 14.42, 0.16), pulseBell(t, 22.86, 0.14)), 0, 1);
    const puff1 = 0.74 * pulseBell(t, 14.62, 0.28);
    const puff2 = 1.0 * pulseBell(t, 14.92, 0.36);
    const puff3 = 0.55 * pulseBell(t, 23.05, 0.28);
    const throatPuff = clamp(Math.max(puff1, puff2, puff3), 0, 1);

    let headYaw = 0.14 * Math.sin(t * 0.75) + 0.06 * Math.cos(t * 1.35);
    let headPitch = -0.04 + 0.03 * Math.sin(t * 1.1);
    let headRoll = 0.05 * Math.sin(t * 0.85 + 0.5);

    // 4.5-9.0s close-up: warm playful eye contact with front-3/4 camera
    const wClose = smoothstep(4.3, 4.9, t) * (1 - smoothstep(8.7, 9.2, t));
    headYaw = headYaw * (1 - wClose) + (-0.16 + 0.09 * Math.sin((t - 4.5) * 1.1)) * wClose;
    headPitch = headPitch * (1 - wClose) + (-0.05 + 0.03 * Math.sin((t - 4.5) * 1.0)) * wClose;
    headRoll = headRoll * (1 - wClose) + (0.10 * Math.sin((t - 4.5) * 0.8 + 0.3)) * wClose;

    // 13.0-16.5s crane pigeons & throat-sac puff: glance up at pigeons + anticipation dip + cute head tilt!
    const wPigeon = smoothstep(12.9, 13.5, t) * (1 - smoothstep(16.0, 16.8, t));
    headYaw += 0.13 * wPigeon;
    headPitch += -0.14 * wPigeon + 0.09 * puffAnticipate - 0.13 * throatPuff;
    headRoll += -0.06 * puffAnticipate + 0.19 * throatPuff;

    // 17.0-20.5s rear chase: frog looks cheerily left & right admiring the sunlit balconies!
    const wChase = smoothstep(16.9, 17.5, t) * (1 - smoothstep(20.1, 20.7, t));
    headYaw = headYaw * (1 - wChase) + (0.28 * Math.sin((t - 17.0) * 1.45)) * wChase;
    headPitch = headPitch * (1 - wChase) + (-0.08 * Math.abs(Math.sin((t - 17.0) * 1.45))) * wChase;

    // 20.5-24.5s sweeping side-front arc: looks warmly toward camera side as it arcs across
    const wArc = smoothstep(20.4, 21.0, t) * (1 - smoothstep(24.1, 24.6, t));
    headYaw = headYaw * (1 - wArc) + (0.18 * Math.cos((t - 20.5) * 0.78)) * wArc;
    headRoll += 0.12 * puff3;

    // 24.5-30.0s front hero wave & clean 2s living-stillness hold!
    const wHero = smoothstep(24.4, 25.0, t);
    headYaw = headYaw * (1 - wHero) + (0.04 * Math.sin((t - 25.0) * 2.0)) * wHero;
    headPitch = headPitch * (1 - wHero) + (-0.06 - 0.02 * Math.sin((t - 25.0) * 1.4)) * wHero;
    headRoll = headRoll * (1 - wHero) + (-0.12 * smoothstep(24.8, 25.3, t) * (1 - 0.55 * smoothstep(27.4, 28.5, t))) * wHero;

    // Right hand wave at 25.0s - 27.3s with crisp ~130ms anticipation dip & ~55ms overlapping wrist follow-through!
    const waveAnticipate = pulseBell(t, 24.58, 0.15);
    const waveUp = smootherstep(24.65, 25.05, t);
    const waveDown = 1.0 - smootherstep(27.25, 27.85, t);
    const waveBlend = waveUp * waveDown;
    const waveOsc = Math.sin((t - 25.05) * Math.PI * 3.2) * waveBlend;
    const waveWristOsc = Math.sin((t - 25.05 - 0.055) * Math.PI * 3.2) * waveBlend;

    // Subtle counter-lean & chest lift during anticipation + wave reveal
    bodyPitch += 0.028 * waveAnticipate - 0.032 * waveBlend;
    bodyRoll += -0.022 * waveAnticipate + 0.038 * waveBlend;

    // Left thumb rings brass bell "ding ding" right at 25.00s and 25.24s!
    const bellFlick = Math.max(pulseBell(t, 25.0, 0.08), pulseBell(t, 25.24, 0.08));

    return {
      bodyBob,
      bodyPitch,
      bodyRoll,
      breath,
      headYaw,
      headPitch,
      headRoll,
      blink,
      throatPuff,
      puffAnticipate,
      waveBlend,
      waveAnticipate,
      waveOsc,
      waveWristOsc,
      bellFlick
    };
  }

  // Two slow blinks:
  // 1) During the 3-6s front 3/4 close-up at t=4.45s (clearly visible!)
  // 2) During the 11-14s hero shot at t=12.45s (not during QA 11.5 or 13.5, cleanly visible in motion!)
  const blink = Math.max(slowBlink(t, 4.45), slowBlink(t, 12.45));

  // Pre-ribbit anticipation (~140ms chin tuck intake before throat puff!) + two cute swells matching "rib-bit!"
  const puffAnticipate = pulseBell(t, 8.76, 0.15);
  const puff1 = 0.72 * pulseBell(t, 8.95, 0.28);
  const puff2 = 1.0 * pulseBell(t, 9.24, 0.34);
  const throatPuff = clamp(Math.max(puff1, puff2), 0, 1);

  // Head look-around choreography matching each cinematic shot:
  let headYaw = 0.14 * Math.sin(t * 0.85) + 0.07 * Math.cos(t * 1.45);
  let headPitch = -0.04 + 0.03 * Math.sin(t * 1.2);
  let headRoll = 0.05 * Math.sin(t * 0.9 + 0.6);

  // 3-6s close-up: glance warmly toward camera (camera on rider's right-front, -X)
  const wClose = smoothstep(2.9, 3.4, t) * (1 - smoothstep(5.8, 6.2, t));
  headYaw = headYaw * (1 - wClose) + (-0.16 + 0.08 * Math.sin((t - 3) * 1.3)) * wClose;
  headPitch = headPitch * (1 - wClose) + (-0.06 + 0.03 * Math.sin((t - 3) * 1.1)) * wClose;
  headRoll = headRoll * (1 - wClose) + (0.09 * Math.sin((t - 3) * 0.9 + 0.4)) * wClose;

  // 8-10.2s pigeons & throat puff: look slightly up at pigeons + anticipation dip + cute head tilt at 9.1s!
  const wPigeon = smoothstep(8.0, 8.5, t) * (1 - smoothstep(9.9, 10.5, t));
  headYaw += 0.12 * wPigeon;
  headPitch += -0.14 * wPigeon + 0.09 * puffAnticipate - 0.12 * throatPuff;
  headRoll += -0.06 * puffAnticipate + 0.19 * throatPuff;

  // 10.6-14s hero wave: lock joyful eye contact forward toward camera
  const wHero = smoothstep(10.6, 11.1, t);
  headYaw = headYaw * (1 - wHero) + (0.04 * Math.sin((t - 11) * 2.2)) * wHero;
  headPitch = headPitch * (1 - wHero) + (-0.07 - 0.02 * Math.sin((t - 11) * 1.6)) * wHero;
  headRoll = headRoll * (1 - wHero) + (-0.12 * smoothstep(10.8, 11.3, t) * (1 - 0.4 * smoothstep(12.8, 13.6, t))) * wHero;

  // Right hand lifts off handlebar at ~11s with crisp ~130ms anticipation dip & ~55ms overlapping wrist follow-through!
  const waveAnticipate = pulseBell(t, WAVE_START_TIME - 0.08, 0.14);
  const waveUp = smootherstep(WAVE_START_TIME, WAVE_PEAK_START, t);
  const waveDown = 1.0 - smootherstep(WAVE_PEAK_END, WAVE_END_TIME, t);
  const waveBlend = waveUp * waveDown;
  // ~3 crisp joyful waves during the raised interval + overlapping wrist lag
  const waveOsc = Math.sin((t - WAVE_PEAK_START) * Math.PI * 3.4) * waveBlend;
  const waveWristOsc = Math.sin((t - WAVE_PEAK_START - 0.055) * Math.PI * 3.4) * waveBlend;

  // Subtle counter-lean & chest lift during anticipation + wave reveal
  bodyPitch += 0.028 * waveAnticipate - 0.032 * waveBlend;
  bodyRoll += -0.022 * waveAnticipate + 0.038 * waveBlend;

  // Left thumb flicks the brass bell right at t=11.00 and 11.24
  const bellFlick = Math.max(pulseBell(t, 11.0, 0.08), pulseBell(t, 11.24, 0.08));

  return {
    bodyBob,
    bodyPitch,
    bodyRoll,
    breath,
    headYaw,
    headPitch,
    headRoll,
    blink,
    throatPuff,
    puffAnticipate,
    waveBlend,
    waveAnticipate,
    waveOsc,
    waveWristOsc,
    bellFlick
  };
}

export type CameraCutId = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export function getCameraCut(t: number, duration = LOOP_DURATION): CameraCutId {
  if (duration > 20.0) {
    // 30-second 7-act cinematic timeline
    if (t < 4.5) return 0;  // 0.0-4.5s: low wide side tracking shot
    if (t < 9.0) return 1;  // 4.5-9.0s: dolly in to front 3/4 close-up (shallow DoF)
    if (t < 12.5) return 2; // 9.0-12.5s: low ground-level spinning front wheel (handheld shake)
    if (t < 17.0) return 3; // 12.5-17.0s: high crane descent + pigeons + throat puff
    if (t < 20.5) return 5; // 17.0-20.5s: dynamic rear-3/4 chase shot behind fluttering scarf
    if (t < 24.5) return 6; // 20.5-24.5s: sweeping low side-front arc + 2nd pigeon flock
    return 4;               // 24.5-30.0s: front tracking hero wave + clean 2s hold
  }
  if (t < 3.0) return 0; // 0-3s: low wide side tracking shot
  if (t < 6.0) return 1; // 3-6s: dolly in to front 3/4 close-up
  if (t < 8.0) return 2; // 6-8s: low ground-level spinning front wheel
  if (t < 11.0) return 3; // 8-11s: high crane shot from above rooftops down to street
  return 4; // 11-14s: front tracking hero shot with wave & clean 1.5s hold
}
