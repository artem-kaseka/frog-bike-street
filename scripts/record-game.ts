import { spawn, execFileSync, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { chromium } from 'playwright';
import { createGameEngine } from '../src/game/state.ts';
import {
  BOOST_MIN_CHARGE,
  GAME_LANE_HALF_WIDTH,
  type GameCameraMode,
  type GameEvent,
  type GameInput,
  type GamePhase,
  type GameSnapshot
} from '../src/game/types.ts';
import { clamp, SeededRNG } from '../src/rng.ts';

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 60;
const DT = 1 / FPS;
const DURATION = 27.0;
const TOTAL_FRAMES = Math.round(DURATION * FPS); // 1440 frames
const DEMO_SEED = 202604;
const SAMPLE_RATE = 48000;
const NUM_SAMPLES = Math.round(DURATION * SAMPLE_RATE);

const DIST_DIR = path.resolve('dist');
const DEMO_DIR = path.resolve('demo');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

interface RecordedFrameStep {
  frame: number;
  time: number;
  startGame?: boolean;
  hoverPlay?: boolean;
  pressPlay?: boolean;
  cameraMode?: GameCameraMode;
  input: GameInput;
  phase: GamePhase;
  speed: number;
  jumpY: number;
  boostActive: number;
  hearts: number;
  score: number;
  distance: number;
  combo: number;
  events: GameEvent[];
}

interface SimSummary {
  steps: RecordedFrameStep[];
  finalScore: number;
  finalDistance: number;
  apples: number;
  croissants: number;
  pigeonsFlushed: number;
  maxCombo: number;
  gameOverTime: number | null;
  eventCounts: Record<string, number>;
}

// ============================================================================
// 1. DETERMINISTIC AUTOPILOT AI CHOREOGRAPHER
// ============================================================================

const CANDIDATE_XS = [-2.05, -1.48, -0.78, 0.0, 0.78, 1.48, 2.05];

function scoreLaneCandidate(
  candX: number,
  snap: GameSnapshot,
  seekCrash: boolean
): number {
  const bz = snap.kinematics.z;
  const bx = snap.kinematics.x;
  let score = -Math.abs(candX - bx) * 1.15 - Math.abs(candX) * 0.25;

  for (const ob of snap.obstacles) {
    if (ob.hit) continue;
    const dz = ob.z - bz;
    if (dz < -0.5 || dz > 16.0) continue;
    const latDist = Math.abs(candX - ob.x);
    const hitSpan = ob.radiusX + 0.56;

    if (seekCrash) {
      const isSolid = ob.kind === 'crate' || ob.kind === 'barrel' || ob.kind === 'sign' || ob.kind === 'cart';
      if (isSolid && dz > 0.6 && dz < 16.0) {
        const proximity = Math.max(0, 1 - dz / 16.0);
        score += Math.max(0, 1 - latDist / 2.2) * (24.0 + 36.0 * proximity);
      } else if ((ob.kind === 'ramp' || ob.kind === 'spring') && dz > 0.2 && dz < 10.0 && latDist < 1.0) {
        // Stay grounded during finale crash-seek so we don't accidentally fly over obstacles!
        score -= 45.0;
      }
      continue;
    }

    // Actively attract our autopilot toward fun jump spots, speed pads, bridges & sky hoops!
    if (ob.kind === 'ramp' || ob.kind === 'spring' || ob.kind === 'boost_pad') {
      if (dz > 0.2 && dz < 15.0 && latDist < 1.35) {
        const w = ob.kind === 'ramp' ? 32.0 : ob.kind === 'spring' ? 28.0 : 22.0;
        score += w * Math.max(0.25, 1 - dz / 15.5) * (1 - latDist / 1.5);
      }
      continue;
    }
    if (ob.kind === 'bridge' || ob.kind === 'ring') {
      if (dz > -ob.radiusZ && dz < 14.0 && latDist < 1.25 && snap.jumpY > 0.45) {
        score += 24.0 * (1 - latDist / 1.4);
      }
      continue;
    }

    if (ob.kind === 'puddle') {
      if (latDist < hitSpan) {
        score -= dz < 5.5 ? 2.5 : 1.0;
      }
    } else if (latDist < hitSpan) {
      // Ignore low hazards underneath while riding high on a bridge or airborne!
      if (snap.jumpY > ob.height * 0.8) continue;
      const urgency = dz < 4.5 ? 55.0 : dz < 9.0 ? 28.0 : 12.0;
      score -= urgency * (1.15 - latDist / (hitSpan + 0.2));
    } else if (latDist < hitSpan + 0.45 && dz < 8.0) {
      score += 1.6;
    }
  }

  if (!seekCrash) {
    for (const col of snap.collectibles) {
      if (col.collected) continue;
      const dz = col.z - bz;
      if (dz < 0.3 || dz > 16.0) continue;
      const latDist = Math.abs(candX - col.x);
      const weight = col.kind === 'croissant' ? 14.0 : 6.2;
      const distWeight = Math.max(0.15, 1.0 - dz / 16.5);
      if (latDist < 1.15) {
        score += weight * distWeight * (1.0 - latDist / 1.35);
      }
    }
  }

  return score;
}

function simulateDemoRun(): SimSummary {
  const engine = createGameEngine(DEMO_SEED);
  const steps: RecordedFrameStep[] = [];
  const eventCounts: Record<string, number> = {};

  const TITLE_END_FRAME = Math.round(2.35 * FPS); // 2.35s title showcase
  const HERO_CAM_START_FRAME = Math.round(11.9 * FPS);
  const HERO_CAM_END_FRAME = Math.round(14.2 * FPS);
  const CRASH_SEEK_START_TIME = 15.2;

  let smoothTargetX = 0;
  let lastBellFrame = -999;
  let lastJumpFrame = -999;
  let lastWaveFrame = -999;
  let boostCount = 0;
  let gameOverTime: number | null = null;
  let activeCam: GameCameraMode = 'chase';

  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const t = f * DT;
    const input: GameInput = {
      steerLeft: false,
      steerRight: false,
      steerAxis: 0,
      jumpPressed: false,
      bellPressed: false,
      boostPressed: false,
      wavePressed: false
    };

    let startGame = false;
    let hoverPlay = false;
    let pressPlay = false;
    let cameraMode: GameCameraMode | undefined;

    if (f >= TITLE_END_FRAME - 24 && f < TITLE_END_FRAME - 7) {
      hoverPlay = true;
    } else if (f >= TITLE_END_FRAME - 7 && f < TITLE_END_FRAME) {
      pressPlay = true;
    }

    if (f === TITLE_END_FRAME) {
      engine.start();
      startGame = true;
    }

    const pre = engine.getSnapshot();

    if (pre.phase === 'playing') {
      const bz = pre.kinematics.z;
      const bx = pre.kinematics.x;
      const speed = pre.stats.speed;

      // Camera choreography: brief hero close-up around 11.9-14.3s to show joyful frog wave & face!
      if (f === HERO_CAM_START_FRAME && activeCam !== 'hero') {
        engine.setCameraMode('hero');
        activeCam = 'hero';
        cameraMode = 'hero';
      } else if (f === HERO_CAM_END_FRAME && activeCam !== 'chase') {
        engine.setCameraMode('chase');
        activeCam = 'chase';
        cameraMode = 'chase';
      }

      const seekCrash = t >= CRASH_SEEK_START_TIME && t <= 17.2;

      // Pick best lateral target X
      let bestX = 0;
      let bestScore = -1e9;
      for (const cx of CANDIDATE_XS) {
        const s = scoreLaneCandidate(cx, pre, seekCrash);
        if (s > bestScore) {
          bestScore = s;
          bestX = cx;
        }
      }

      // If seeking a dramatic finale, pre-align with the first solid obstacle arriving after invulnerability ends!
      if (seekCrash) {
        const minHitDz = Math.max(0.5, pre.stats.invulnTimer * speed + 0.15);
        let nearestObX: number | null = null;
        let nearestDz = 999;
        for (const ob of pre.obstacles) {
          const isSolid = ob.kind === 'crate' || ob.kind === 'barrel' || ob.kind === 'sign' || ob.kind === 'cart';
          if (ob.hit || !isSolid) continue;
          const dz = ob.z - bz;
          if (dz >= minHitDz && dz < nearestDz && dz < 36.0) {
            nearestDz = dz;
            nearestObX = ob.x;
          }
        }
        if (nearestObX !== null) {
          bestX = clamp(nearestObX, -GAME_LANE_HALF_WIDTH + 0.15, GAME_LANE_HALF_WIDTH - 0.15);
        }
      }

      smoothTargetX += (bestX - smoothTargetX) * (seekCrash ? 0.5 : 0.22);
      // Remember: -1 steers LEFT (+X), +1 steers RIGHT (-X)
      const dx = smoothTargetX - bx;
      input.steerAxis = clamp(-dx / 0.72, -1, 1);

      // Bunny-hop over puddles, airborne apple arcs, or unavoidable close hazards (when not seeking finale crash)
      if (!seekCrash && pre.jumpY <= 0.02 && f - lastJumpFrame > 46) {
        let wantJump = false;
        const jumpLead = clamp(speed * 0.28, 1.5, 3.6);
        for (const ob of pre.obstacles) {
          if (ob.hit) continue;
          if (ob.kind === 'boost_pad' || ob.kind === 'bridge' || ob.kind === 'ring' || ob.kind === 'spring') continue;
          const dz = ob.z - bz;
          const lat = Math.abs(ob.x - bx);
          // Super-launch timing when halfway up a ramp!
          if (ob.kind === 'ramp' && dz > -0.6 && dz < 0.7 && lat < ob.radiusX + 0.2) {
            wantJump = true;
            break;
          }
          if (ob.kind !== 'ramp' && dz > 0.9 && dz < jumpLead + ob.radiusZ && lat < ob.radiusX + 0.44) {
            wantJump = true;
            break;
          }
        }
        if (!wantJump) {
          // Jump for high floating apples / croissants (y > 1.15m)
          for (const col of pre.collectibles) {
            if (col.collected || col.y < 1.12) continue;
            const dz = col.z - bz;
            const lat = Math.abs(col.x - bx);
            if (dz > 1.0 && dz < jumpLead && lat < 0.75) {
              wantJump = true;
              break;
            }
          }
        }
        if (wantJump) {
          input.jumpPressed = true;
          lastJumpFrame = f;
        }
      }

      // Ring brass bell when pigeons are perched 3.5-12m ahead (or on cue during hero camera!)
      if (f - lastBellFrame > 95) {
        let pigeonsAhead = false;
        for (const pg of pre.pigeons) {
          if (pg.startled) continue;
          const dz = pg.z - bz;
          if (dz > 3.0 && dz < 12.2) {
            pigeonsAhead = true;
            break;
          }
        }
        if (pigeonsAhead || f === HERO_CAM_START_FRAME + 22) {
          input.bellPressed = true;
          lastBellFrame = f;
        }
      }

      // Fire Turbo Boost once charged well (showcases boost FOV + golden trail!)
      if (
        !seekCrash &&
        pre.stats.boostActive <= 0 &&
        pre.stats.boostCharge >= Math.max(BOOST_MIN_CHARGE, boostCount === 0 ? 0.55 : 0.75) &&
        t > 6.2 &&
        t < 15.6 &&
        activeCam === 'chase'
      ) {
        input.boostPressed = true;
        boostCount++;
      }

      // Cheeky Ribbit Wave during the Hero Camera shot (and once earlier if airborne!)
      if (
        f - lastWaveFrame > 180 &&
        (f === HERO_CAM_START_FRAME + 36 || (!seekCrash && t > 5.0 && t < 8.0 && pre.jumpY > 0.55))
      ) {
        input.wavePressed = true;
        lastWaveFrame = f;
      }
    }

    const post = engine.step(DT, input);
    const clonedEvents = post.events.map((ev) => ({ ...ev }));
    for (const ev of clonedEvents) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      if (ev.type === 'gameover' && gameOverTime === null) {
        gameOverTime = t;
      }
    }

    steps.push({
      frame: f,
      time: t,
      startGame,
      hoverPlay,
      pressPlay,
      cameraMode,
      input: { ...input },
      phase: post.phase,
      speed: post.stats.speed,
      jumpY: post.jumpY,
      boostActive: post.stats.boostActive,
      hearts: post.stats.hearts,
      score: post.stats.score,
      distance: post.stats.distance,
      combo: post.stats.combo,
      events: clonedEvents
    });
  }

  const last = engine.getSnapshot();
  return {
    steps,
    finalScore: last.stats.score,
    finalDistance: last.stats.distance,
    apples: last.stats.apples,
    croissants: last.stats.croissants,
    pigeonsFlushed: last.stats.pigeonsFlushed,
    maxCombo: last.stats.maxCombo,
    gameOverTime,
    eventCounts
  };
}

// ============================================================================
// 2. FRAME-ACCURATE PROCEDURAL GAME AUDIO SYNTHESIZER (48 kHz STEREO WAV)
// ============================================================================

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function addUkulelePluck(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  freq: number,
  duration: number,
  gain: number,
  pan: number,
  rng: SeededRNG,
  brightness = 0.54
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(duration * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  if (len <= 0) return;

  const period = Math.max(8, Math.round(SAMPLE_RATE / freq));
  const ring = new Float32Array(period);
  let prevNoise = 0;
  for (let i = 0; i < period; i++) {
    const raw = rng.range(-1, 1);
    prevNoise = prevNoise * 0.65 + raw * 0.35;
    ring[i] = prevNoise * 0.64 + Math.sin((i / period) * Math.PI * 2) * 0.42;
  }

  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  const damping = 0.9958 - Math.min(0.0025, freq * 0.0000018);

  let idx = 0;
  let lpOut = 0;
  for (let n = 0; n < len; n++) {
    const nextIdx = (idx + 1) % period;
    const curr = ring[idx];
    const next = ring[nextIdx];
    ring[idx] = (curr * brightness + next * (1 - brightness)) * damping;
    idx = nextIdx;

    lpOut = lpOut * 0.28 + curr * 0.72;
    const envIn = n < 100 ? n / 100 : 1.0;
    const envOut = n > len - 1400 ? Math.max(0, (len - n) / 1400) : 1.0;
    const s = lpOut * envIn * envOut;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addBassPluck(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  freq: number,
  dur: number,
  gain: number
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const env = Math.min(1, dt / 0.008) * Math.exp(-dt * 4.8);
    const s = (Math.sin(2 * Math.PI * freq * dt) * 0.8 + Math.sin(4 * Math.PI * freq * dt) * 0.28) * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addShakerTick(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  gain: number,
  pan: number,
  rng: SeededRNG
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.055 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  let hp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const white = rng.range(-1, 1);
    hp = hp * 0.62 + white * 0.38;
    const s = (white - hp) * Math.sin(u * Math.PI) * Math.pow(1 - u, 1.5);
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addToneChime(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  freq: number,
  dur: number,
  gain: number,
  pan = 0
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const env = Math.min(1, dt / 0.004) * Math.exp(-dt * (5.2 / Math.max(0.18, dur)));
    const s =
      (Math.sin(2 * Math.PI * freq * dt) * 0.72 +
        Math.sin(2 * Math.PI * freq * 2.0 * dt) * 0.24 * Math.exp(-dt * 9.0) +
        Math.sin(2 * Math.PI * freq * 3.0 * dt) * 0.1 * Math.exp(-dt * 15.0)) *
      env;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addBrassBell(bufL: Float32Array, bufR: Float32Array, startTime: number, gain: number): void {
  const hits = [0, 0.145];
  const modes: Array<[number, number, number]> = [
    [2093.0, 1.0, 2.5],
    [2100.8, 0.56, 2.7],
    [4328.0, 0.4, 4.4],
    [6715.0, 0.2, 7.2]
  ];
  for (let h = 0; h < hits.length; h++) {
    const t0 = startTime + hits[h];
    const startIdx = Math.floor(t0 * SAMPLE_RATE);
    if (startIdx < 0 || startIdx >= NUM_SAMPLES) continue;
    const len = Math.min(Math.floor(1.35 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
    const ampScale = h === 0 ? gain : gain * 0.92;
    for (let n = 0; n < len; n++) {
      const dt = n / SAMPLE_RATE;
      let s = 0;
      for (const [f, a, d] of modes) {
        s += Math.sin(2 * Math.PI * f * dt) * a * Math.exp(-dt * d);
      }
      if (dt < 0.004) s += Math.sin(2 * Math.PI * 5200 * dt) * (1 - dt / 0.004) * 0.8;
      const v = s * Math.min(1, dt / 0.0012) * ampScale;
      bufL[startIdx + n] += v * 0.76;
      bufR[startIdx + n] += v * 0.66;
    }
  }
}

function addFrogRibbit(bufL: Float32Array, bufR: Float32Array, baseTime: number, gain: number): void {
  const syllables = [
    { dt: 0.0, dur: 0.13, f0: 175, f1: 330, fm1: 540, fm2: 1200, amp: 0.8 },
    { dt: 0.16, dur: 0.19, f0: 215, f1: 485, fm1: 660, fm2: 1460, amp: 1.0 }
  ];
  for (const syl of syllables) {
    const startIdx = Math.floor((baseTime + syl.dt) * SAMPLE_RATE);
    if (startIdx < 0 || startIdx >= NUM_SAMPLES) continue;
    const len = Math.min(Math.floor(syl.dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
    let y1a = 0,
      y2a = 0,
      y1b = 0,
      y2b = 0,
      phase = 0;
    for (let n = 0; n < len; n++) {
      const u = n / len;
      const f = syl.f0 * Math.pow(syl.f1 / syl.f0, Math.pow(u, 0.8));
      phase += (f / SAMPLE_RATE) * Math.PI * 2;
      const trill = 0.55 + 0.45 * Math.sin(2 * Math.PI * 56 * (n / SAMPLE_RATE));
      const exc = (Math.sin(phase) + 0.6 * Math.sin(phase * 2) + 0.35 * Math.sin(phase * 3)) * trill;
      const w1 = (2 * Math.PI * (syl.fm1 + u * 210)) / SAMPLE_RATE;
      const out1 = exc * 0.055 + 2 * 0.945 * Math.cos(w1) * y1a - 0.945 * 0.945 * y2a;
      y2a = y1a;
      y1a = out1;
      const w2 = (2 * Math.PI * (syl.fm2 + u * 320)) / SAMPLE_RATE;
      const out2 = exc * 0.08 + 2 * 0.92 * Math.cos(w2) * y1b - 0.92 * 0.92 * y2b;
      y2b = y1b;
      y1b = out2;
      const env = Math.sin(u * Math.PI);
      const s = (out1 * 0.72 + out2 * 0.45) * env * syl.amp * gain;
      bufL[startIdx + n] += s * 0.72;
      bufR[startIdx + n] += s * 0.72;
    }
  }
}

function addPigeonFlutters(bufL: Float32Array, bufR: Float32Array, t0: number, rng: SeededRNG, gain: number): void {
  const birds = [
    { dt: 0.0, dur: 0.85, hz: 12.6, p0: -0.6, p1: 0.7, g: 0.9 },
    { dt: 0.08, dur: 0.8, hz: 13.4, p0: 0.55, p1: -0.65, g: 0.8 },
    { dt: 0.15, dur: 0.75, hz: 11.8, p0: -0.3, p1: 0.4, g: 0.7 }
  ];
  for (const b of birds) {
    const startIdx = Math.floor((t0 + b.dt) * SAMPLE_RATE);
    if (startIdx < 0 || startIdx >= NUM_SAMPLES) continue;
    const len = Math.min(Math.floor(b.dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
    let lp1 = 0,
      lp2 = 0;
    const ph = rng.range(0, Math.PI * 2);
    for (let n = 0; n < len; n++) {
      const u = n / len;
      const dt = n / SAMPLE_RATE;
      const w = rng.range(-1, 1);
      lp1 = lp1 * 0.82 + w * 0.18;
      lp2 = lp2 * 0.96 + lp1 * 0.04;
      const flap = Math.pow(Math.max(0, Math.sin(2 * Math.PI * b.hz * dt + ph)), 2.1);
      const s = (lp1 - lp2) * 1.5 * flap * Math.min(1, u / 0.12) * Math.pow(1 - u, 1.3) * b.g * gain;
      const pan = (b.p0 + (b.p1 - b.p0) * u + 1) * 0.5;
      bufL[startIdx + n] += s * Math.cos(pan * Math.PI * 0.5);
      bufR[startIdx + n] += s * Math.sin(pan * Math.PI * 0.5);
    }
  }
}

function addJumpWhoosh(bufL: Float32Array, bufR: Float32Array, t0: number, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.18 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const freq = 210 + 380 * Math.pow(u, 0.72);
    phase += (freq / SAMPLE_RATE) * Math.PI * 2;
    const env = Math.sin(u * Math.PI) * Math.pow(1 - u, 0.5);
    const s = Math.sin(phase) * env * gain;
    bufL[startIdx + n] += s * 0.7;
    bufR[startIdx + n] += s * 0.7;
  }
}

function addLandThud(bufL: Float32Array, bufR: Float32Array, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.12 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  let lp = 0;
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const f = 128 - 72 * u;
    phase += (f / SAMPLE_RATE) * Math.PI * 2;
    lp = lp * 0.82 + rng.range(-1, 1) * 0.18;
    const env = Math.min(1, u / 0.06) * Math.exp(-u * 6.5);
    const s = (Math.sin(phase) * 0.78 + lp * 0.45) * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addBoostSwell(bufL: Float32Array, bufR: Float32Array, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.75 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const dt = n / SAMPLE_RATE;
    lp = lp * (0.94 - u * 0.15) + rng.range(-1, 1) * (0.06 + u * 0.15);
    const env = Math.sin(u * Math.PI) * Math.pow(1 - u, 0.45);
    const chord =
      (Math.sin(2 * Math.PI * 523.25 * dt) +
        Math.sin(2 * Math.PI * 659.25 * dt) * 0.8 +
        Math.sin(2 * Math.PI * 783.99 * dt) * 0.7) *
      0.22;
    const s = (lp * 0.95 + chord) * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addSplash(bufL: Float32Array, bufR: Float32Array, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.32 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  let bp1 = 0,
    bp2 = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const w = rng.range(-1, 1);
    bp1 = bp1 * 0.72 + w * 0.28;
    bp2 = bp2 * 0.94 + bp1 * 0.06;
    const env = Math.min(1, u / 0.08) * Math.pow(1 - u, 1.6);
    const s = (bp1 - bp2) * 1.45 * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addCrateBonk(bufL: Float32Array, bufR: Float32Array, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(0.28 * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  let phase = 0;
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const f = 195 * Math.pow(0.42, u);
    phase += (f / SAMPLE_RATE) * Math.PI * 2;
    lp = lp * 0.75 + rng.range(-1, 1) * 0.25;
    const env = Math.min(1, u / 0.025) * Math.exp(-u * 6.0);
    const wood = Math.sin(phase) * 0.7 + Math.sin(phase * 2.42) * 0.32 * Math.exp(-u * 12) + lp * 0.35 * Math.exp(-u * 14);
    const s = wood * env * gain;
    bufL[startIdx + n] += s * 0.75;
    bufR[startIdx + n] += s * 0.75;
  }
}

function synthesizeGameDemoAudio(steps: RecordedFrameStep[], outWav: string): void {
  const rng = new SeededRNG(90210);
  const bufL = new Float32Array(NUM_SAMPLES);
  const bufR = new Float32Array(NUM_SAMPLES);

  // 1. Dynamic sunny European ukulele + walking bass + brush shaker groove
  const chords = [
    { root: 48, notes: [60, 64, 67, 72] }, // C
    { root: 43, notes: [59, 62, 67, 71] }, // G
    { root: 45, notes: [60, 64, 69, 72] }, // Am
    { root: 41, notes: [60, 65, 69, 72] } // F
  ];
  const melodyScale = [72, 74, 76, 79, 81, 84, 79, 76];

  let beatTime = 0.08;
  let eighthIdx = 0;
  while (beatTime < DURATION - 0.15) {
    const f = Math.min(steps.length - 1, Math.floor(beatTime * FPS));
    const st = steps[f];
    const barIdx = Math.floor(eighthIdx / 8) % chords.length;
    const stepInBar = eighthIdx % 8;
    const chord = chords[barIdx];

    // Dynamic tempo scales smoothly with speed during active play
    const bpm = st.phase === 'title' ? 106 : clamp(114 + (st.speed - 5.8) * 2.5, 114, 136);
    const eighthSec = 60 / bpm / 2;

    if (st.phase === 'title') {
      // Cozy sunlit arpeggio on Title screen
      const note = chord.notes[stepInBar % chord.notes.length];
      addUkulelePluck(bufL, bufR, beatTime, midiToFreq(note), 0.75, 0.14, -0.22 + (stepInBar % 4) * 0.14, rng, 0.50);
      if (stepInBar === 0) {
        addBassPluck(bufL, bufR, beatTime, midiToFreq(chord.root), 0.55, 0.13);
      }
    } else if (st.phase === 'playing') {
      // Full bouncy cycling groove!
      const isStrum = stepInBar === 0 || stepInBar === 3 || stepInBar === 4 || stepInBar === 6;
      if (isStrum) {
        const accent = stepInBar === 0 || stepInBar === 4 ? 0.135 : 0.095;
        for (let s = 0; s < chord.notes.length; s++) {
          addUkulelePluck(
            bufL,
            bufR,
            beatTime + s * 0.011,
            midiToFreq(chord.notes[s]),
            0.52,
            accent,
            -0.35 + s * 0.22,
            rng,
            0.56
          );
        }
      }
      // Sunny lead melody notes on syncopated beats
      if (stepInBar === 0 || stepInBar === 2 || stepInBar === 5 || stepInBar === 7) {
        const mNote = melodyScale[(eighthIdx + barIdx * 2) % melodyScale.length];
        addUkulelePluck(bufL, bufR, beatTime, midiToFreq(mNote), 0.45, 0.12, 0.24, rng, 0.62);
      }
      // Upright walking bass on beats 1 & 3
      if (stepInBar === 0 || stepInBar === 4) {
        const bassMidi = stepInBar === 0 ? chord.root : chord.root + 7;
        addBassPluck(bufL, bufR, beatTime, midiToFreq(bassMidi), 0.42, 0.19);
      }
      // Crisp brush shaker
      addShakerTick(bufL, bufR, beatTime, stepInBar % 2 === 0 ? 0.06 : 0.036, stepInBar % 2 === 0 ? -0.35 : 0.35, rng);
    }

    beatTime += eighthSec;
    eighthIdx++;
  }

  // 2. Continuous subtle cobblestone rumble & freewheel tick (muted cleanly when airborne!)
  let lpCobble = 0;
  let tickPhase = 0;
  for (let n = 0; n < NUM_SAMPLES; n++) {
    const f = Math.min(steps.length - 1, Math.floor((n / SAMPLE_RATE) * FPS));
    const st = steps[f];
    if (st.phase === 'gameover') continue;
    const grounded = st.jumpY < 0.05 ? 1.0 : 0.0;
    const speedNorm = clamp(st.speed / 12.0, 0.15, 1.35);
    const white = rng.range(-1, 1);
    lpCobble = lpCobble * 0.965 + white * 0.035;
    const rumble = lpCobble * 0.14 * speedNorm * grounded * (st.phase === 'title' ? 0.5 : 1.0);

    tickPhase += (10.5 * speedNorm) / SAMPLE_RATE;
    let tick = 0;
    if (tickPhase >= 1.0) {
      tickPhase -= 1.0;
      tick = 0.032 * grounded;
    }
    bufL[n] += rumble + tick;
    bufR[n] += rumble + tick;
  }

  // 3. Exact frame-synced GameEvent SFX!
  const pentatonic = [72, 74, 76, 79, 81, 84, 86, 88];
  for (const st of steps) {
    for (const ev of st.events) {
      const t0 = st.time;
      switch (ev.type) {
        case 'start':
          [60, 64, 67, 72].forEach((m, i) =>
            addUkulelePluck(bufL, bufR, t0 + i * 0.035, midiToFreq(m), 0.75, 0.24, -0.2 + i * 0.14, rng, 0.64)
          );
          break;
        case 'apple': {
          const idx = clamp((ev.combo ?? 1) - 1, 0, pentatonic.length - 1);
          addToneChime(bufL, bufR, t0, midiToFreq(pentatonic[idx]), 0.24, 0.26, 0.12);
          break;
        }
        case 'croissant':
          [72, 76, 79, 83, 86].forEach((m, i) =>
            addToneChime(bufL, bufR, t0 + i * 0.048, midiToFreq(m), 0.38, 0.24, -0.25 + i * 0.12)
          );
          break;
        case 'bell':
          addBrassBell(bufL, bufR, t0, 0.26);
          break;
        case 'wave':
          addFrogRibbit(bufL, bufR, t0, 0.42);
          break;
        case 'jump':
          addJumpWhoosh(bufL, bufR, t0, 0.24);
          break;
        case 'land':
          addLandThud(bufL, bufR, t0, rng, 0.26);
          break;
        case 'pigeon_flush':
          addPigeonFlutters(bufL, bufR, t0, rng, 0.34);
          addToneChime(bufL, bufR, t0 + 0.05, midiToFreq(84), 0.28, 0.18, 0);
          break;
        case 'clean_hop':
        case 'near_miss':
          addToneChime(bufL, bufR, t0, midiToFreq(79), 0.18, 0.19, -0.15);
          addToneChime(bufL, bufR, t0 + 0.06, midiToFreq(86), 0.24, 0.2, 0.15);
          break;
        case 'boost':
          addBoostSwell(bufL, bufR, t0, rng, 0.34);
          break;
        case 'puddle_splash':
          addSplash(bufL, bufR, t0, rng, 0.3);
          break;
        case 'ramp_launch':
        case 'spring_bounce':
          addJumpWhoosh(bufL, bufR, t0, 0.30);
          addToneChime(bufL, bufR, t0 + 0.04, midiToFreq(81), 0.24, 0.22, 0);
          addToneChime(bufL, bufR, t0 + 0.10, midiToFreq(88), 0.28, 0.22, 0.15);
          break;
        case 'speed_pad':
          addBoostSwell(bufL, bufR, t0, rng, 0.28);
          addToneChime(bufL, bufR, t0, midiToFreq(84), 0.22, 0.22, 0);
          break;
        case 'ring_through':
          [72, 76, 79, 83, 88].forEach((m, i) =>
            addToneChime(bufL, bufR, t0 + i * 0.04, midiToFreq(m), 0.36, 0.24, -0.25 + i * 0.12)
          );
          break;
        case 'bridge_ride':
          addToneChime(bufL, bufR, t0, midiToFreq(79), 0.22, 0.2, -0.15);
          addToneChime(bufL, bufR, t0 + 0.07, midiToFreq(84), 0.26, 0.2, 0.15);
          break;
        case 'hit':
          addCrateBonk(bufL, bufR, t0, rng, 0.44);
          break;
        case 'gameover':
          [72, 69, 65, 60].forEach((m, i) =>
            addToneChime(bufL, bufR, t0 + i * 0.14, midiToFreq(m), 0.48, 0.26, 0)
          );
          break;
      }
    }
  }

  // Soft-clip master limiter + clean fade in/out
  let peak = 0;
  for (let n = 0; n < NUM_SAMPLES; n++) {
    const fadeIn = n < 2400 ? n / 2400 : 1.0;
    const fadeOut = n > NUM_SAMPLES - 9600 ? Math.max(0, (NUM_SAMPLES - n) / 9600) : 1.0;
    bufL[n] = Math.tanh(bufL[n] * 1.15) * 0.88 * fadeIn * fadeOut;
    bufR[n] = Math.tanh(bufR[n] * 1.15) * 0.88 * fadeIn * fadeOut;
    peak = Math.max(peak, Math.abs(bufL[n]), Math.abs(bufR[n]));
  }

  // Write 16-bit PCM Stereo WAV
  const dataSize = NUM_SAMPLES * 4;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let off = 44;
  for (let i = 0; i < NUM_SAMPLES; i++) {
    buffer.writeInt16LE(Math.round(clamp(bufL[i], -1, 1) * 32767), off);
    buffer.writeInt16LE(Math.round(clamp(bufR[i], -1, 1) * 32767), off + 2);
    off += 4;
  }

  fs.mkdirSync(path.dirname(outWav), { recursive: true });
  fs.writeFileSync(outWav, buffer);
  console.log(`Generated game demo audio: ${outWav} (${DURATION}s, 48000 Hz stereo, peak=${peak.toFixed(3)})`);
}

// ============================================================================
// 3. STATIC SERVER & DETERMINISTIC 1080p60 WEBGPU + UI CAPTURE
// ============================================================================

function startStaticServer(rootDir: string, httpErrors: string[]): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const rel = parsed.pathname === '/' ? 'index.html' : parsed.pathname.replace(/^\/+/, '');
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath)) {
        httpErrors.push(`HTTP 404 ${parsed.pathname}`);
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('Failed to bind server'));
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function run(): Promise<void> {
  const simOnly = process.argv.includes('--sim-only');
  const outMp4 = path.join(DEMO_DIR, 'ribbit-ride-game-demo.mp4');
  const outProbe = path.join(DEMO_DIR, 'ribbit-ride-game-ffprobe.txt');
  const outMidPng = path.join(DEMO_DIR, 'ribbit-ride-game-mid.png');
  const audioWav = path.join(DEMO_DIR, 'ribbit-ride-game-audio.wav');
  const qaDir = path.join(DEMO_DIR, 'qa-game');

  console.log(`Pre-simulating ${TOTAL_FRAMES} frames (${DURATION}s @ ${FPS}fps, seed=${DEMO_SEED})...`);
  const sim = simulateDemoRun();
  console.log(
    `Simulation summary: score=${sim.finalScore}, dist=${Math.round(sim.finalDistance)}m, ` +
      `apples=${sim.apples}, croissants=${sim.croissants}, pigeons=${sim.pigeonsFlushed}, ` +
      `maxCombo=x${sim.maxCombo}, gameOverAt=${sim.gameOverTime !== null ? sim.gameOverTime.toFixed(2) + 's' : 'NONE'}`
  );
  console.log('Event counts:', JSON.stringify(sim.eventCounts));

  if (simOnly) {
    for (const s of sim.steps) {
      const interesting = s.events.filter((e) => e.type !== 'apple' && e.type !== 'land');
      if (interesting.length > 0 || s.cameraMode) {
        const tag = interesting.map((e) => `${e.type}${e.points ? `(+${e.points})` : ''}`).join(', ');
        console.log(
          `  t=${s.time.toFixed(2)}s | phase=${s.phase} | hearts=${s.hearts} | score=${s.score} | combo=x${s.combo}` +
            (s.cameraMode ? ` | cam=${s.cameraMode}` : '') +
            (tag ? ` | ${tag}` : '')
        );
      }
    }
    return;
  }

  console.log('Ensuring fresh dist bundle...');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });

  fs.mkdirSync(DEMO_DIR, { recursive: true });
  synthesizeGameDemoAudio(sim.steps, audioWav);

  const errors: string[] = [];
  const { server, url } = await startStaticServer(DIST_DIR, errors);
  const browser = await chromium.launch({
    executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined,
    headless: true,
    args: [
      '--enable-unsafe-webgpu',
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
      '--no-sandbox',
      `--window-size=${WIDTH},${HEIGHT}`
    ]
  });

  try {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto(`${url}/?game_capture=1&seed=${DEMO_SEED}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __frogApp?: unknown; __frogGame?: unknown }).__frogGame),
      { timeout: 45000 }
    );
    await page.evaluate(async () => {
      const app = (window as unknown as { __frogApp?: { ready?: Promise<void> } }).__frogApp;
      if (app?.ready) await app.ready;
      localStorage.clear();
    });

    const diag = await page.evaluate(() =>
      (window as unknown as { __frogApp: { getDiagnostics(): unknown } }).__frogApp.getDiagnostics()
    );
    console.log('Game capture diagnostics:', JSON.stringify(diag));

    const cdp = await context.newCDPSession(page);

    console.log(`Recording ${TOTAL_FRAMES} composited frames (3D WebGPU + Café UI) -> ${outMp4}`);
    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-r', String(FPS),
      '-i', 'pipe:0',
      '-i', audioWav,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-crf', '20',
      '-preset', 'medium',
      '-movflags', '+faststart',
      '-c:a', 'aac',
      '-ar', '48000',
      '-ac', '2',
      '-b:a', '192k',
      '-shortest',
      outMp4
    ];

    const ff: ChildProcessByStdio<Writable, null, null> = spawn('ffmpeg', ffmpegArgs, {
      stdio: ['pipe', 'inherit', 'inherit']
    });
    const ffDone = new Promise<void>((resolve, reject) => {
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });

    const tStart = Date.now();

    for (let f = 0; f < TOTAL_FRAMES; f++) {
      const step = sim.steps[f];
      await page.evaluate(
        ({ dt, s }) => {
          const g = (
            window as unknown as {
              __frogGame: {
                start(): void;
                setCameraMode(m: GameCameraMode): void;
                stepFrame(dt: number, input: GameInput): GameSnapshot;
              };
            }
          ).__frogGame;

          const playBtn = document.querySelector('.rr-title .rr-btn-primary') as HTMLButtonElement | null;
          if (playBtn) {
            if (s.pressPlay) {
              playBtn.style.transform = 'translateY(2px) scale(0.985)';
              playBtn.style.filter = 'brightness(1.06)';
            } else if (s.hoverPlay) {
              playBtn.style.transform = 'translateY(-2px) scale(1.02)';
              playBtn.style.filter = 'brightness(1.08)';
            } else {
              playBtn.style.transform = '';
              playBtn.style.filter = '';
            }
          }

          if (s.startGame) g.start();
          if (s.cameraMode) g.setCameraMode(s.cameraMode);
          g.stepFrame(dt, s.input);
        },
        {
          dt: DT,
          s: {
            startGame: step.startGame,
            hoverPlay: step.hoverPlay,
            pressPlay: step.pressPlay,
            cameraMode: step.cameraMode,
            input: step.input
          }
        }
      );

      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 98 });
      const jpgBuf = Buffer.from(data, 'base64');
      if (!ff.stdin.write(jpgBuf)) {
        await new Promise<void>((resolve) => ff.stdin.once('drain', resolve));
      }

      if ((f + 1) % 180 === 0 || f === TOTAL_FRAMES - 1) {
        const elapsed = (Date.now() - tStart) / 1000;
        const rate = (f + 1) / Math.max(0.01, elapsed);
        console.log(
          `  frame ${f + 1}/${TOTAL_FRAMES} (t=${(f / FPS).toFixed(2)}s, phase=${step.phase}, score=${step.score}) | ${rate.toFixed(1)} fps | ${elapsed.toFixed(1)}s elapsed`
        );
      }
    }

    ff.stdin.end();
    await ffDone;

    if (errors.length > 0) {
      console.error('Browser errors occurred during game recording:', errors);
      process.exitCode = 1;
    }

    const probeText = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', outMp4],
      { encoding: 'utf-8' }
    );
    fs.writeFileSync(outProbe, probeText);
    console.log(`Saved ffprobe output -> ${outProbe}`);

    fs.mkdirSync(qaDir, { recursive: true });
    const qaTimes = [1.0, 8.0, 9.95, 11.55, 12.55, 19.15, 25.4];
    for (const sec of qaTimes) {
      const outPath = path.join(qaDir, `qa_${sec.toFixed(1).replace('.', '_')}s.png`);
      execFileSync(
        'ffmpeg',
        ['-y', '-ss', sec.toFixed(3), '-i', outMp4, '-frames:v', '1', '-q:v', '2', outPath],
        { stdio: 'ignore' }
      );
    }
    execFileSync(
      'ffmpeg',
      ['-y', '-ss', '9.950', '-i', outMp4, '-frames:v', '1', '-q:v', '2', outMidPng],
      { stdio: 'ignore' }
    );
    console.log(`Extracted QA frames (${qaTimes.join(', ')}s) + mid (9.95s) -> ${qaDir}`);
    console.log(`Total game recording time: ${((Date.now() - tStart) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close();
    server.close();
  }
}

void run().catch((err) => {
  console.error(err);
  process.exit(1);
});
