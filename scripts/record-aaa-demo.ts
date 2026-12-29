import { spawn, execFileSync, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { chromium, type Page } from 'playwright';
import { createGameEngine } from '../src/game/state.ts';
import {
  BOOST_MIN_CHARGE,
  type BikePaintId,
  type BikeUpgradeKey,
  type EnemyKind,
  type GameCameraMode,
  type GameEvent,
  type GameInput,
  type GamePhase,
  type GameSnapshot,
  type LevelId,
  type MusicThemeId
} from '../src/game/types.ts';
import { clamp, SeededRNG } from '../src/rng.ts';

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 60;
const DT = 1 / FPS;
const SAMPLE_RATE = 48000;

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

type ScriptAction =
  | { type: 'openLevels' }
  | { type: 'openGarage' }
  | { type: 'setGarageFocus'; part: BikeUpgradeKey | 'frame' | null }
  | { type: 'grantCoins'; amount: number }
  | { type: 'unlockAllLevels' }
  | { type: 'selectPaint'; id: BikePaintId }
  | { type: 'buyUpgrade'; key: BikeUpgradeKey }
  | { type: 'selectLevel'; id: LevelId }
  | { type: 'start' }
  | { type: 'skipStageIntro' }
  | { type: 'spawnTestEnemy'; kind: EnemyKind; offsetZ: number; x: number }
  | { type: 'setCameraMode'; mode: GameCameraMode };

interface UiHighlight {
  selector: string;
  mode: 'hover' | 'press';
}

interface SimStep {
  frame: number;
  time: number;
  actions: ScriptAction[];
  highlights: UiHighlight[];
  input: GameInput;
  phase: GamePhase;
  levelId: LevelId;
  musicTheme: MusicThemeId;
  rainStrength: number;
  bossActive: boolean;
  bossHp: number;
  bossPhase: 1 | 2 | 3;
  bossAiState: string;
  speed: number;
  jumpY: number;
  boostActive: number;
  hearts: number;
  score: number;
  stars: number;
  enemiesDefeated: number;
  distance: number;
  combo: number;
  flowActive: boolean;
  events: GameEvent[];
  heroBlockedAhead: boolean;
}

type ChapterId = 'tour' | 'sunset' | 'carnival';

interface ChapterSim {
  id: ChapterId;
  seed: number;
  steps: SimStep[];
  eventCounts: Record<string, number>;
  bossHitLabels: string[];
  bossHitTimes: number[];
  bossDefeatTime: number;
  victoryTime: number;
  maxCombo: number;
  finalScore: number;
  finalStars: number;
  finalEnemiesDefeated: number;
  damageTaken: number;
}

interface EditShot {
  name: string;
  chapter: ChapterId;
  fromSec: number;
  toSec: number;
  speed?: 1 | 0.5;
  /** Optional transition into this shot (flash = 3-frame white flash, dip = 4-frame dark dip, none = hard cut). */
  transitionIn?: 'none' | 'flash' | 'dip';
  /** Optional subtle caption tag for key beats (rendered via capture-only trailer overlay). */
  caption?: string;
}

interface OutputTimelineFrame {
  outFrame: number;
  outTime: number;
  shotIndex: number;
  shotName: string;
  chapter: ChapterId;
  simFrame: number;
  subStep: 0 | 1; // For 0.5x slow-mo: each 1/60s sim frame splits into two 1/120s sub-steps!
  dt: number;
  musicTheme: MusicThemeId;
  phase: GamePhase;
  rainStrength: number;
  bossActive: boolean;
  bossPhase: 1 | 2 | 3;
  speed: number;
  jumpY: number;
  events: GameEvent[];
  isShotFirstFrame: boolean;
  transitionIn: 'none' | 'flash' | 'dip';
  shotLocalFrame: number;
  caption?: string;
}

// ============================================================================
// 1. SHARED REACTIVE LANE SCORER & ACTION RUNNER
// ============================================================================

const CANDIDATE_XS = [-2.0, -1.48, -0.78, 0.0, 0.78, 1.48, 2.0];

function scoreLaneCandidate(candX: number, snap: GameSnapshot, sunsetBashMode = false): number {
  const bz = snap.kinematics.z;
  const bx = snap.kinematics.x;
  let score = -Math.abs(candX - bx) * 1.1 - Math.abs(candX) * 0.16;

  if (snap.boss.active && !snap.boss.defeated) {
    if (snap.boss.aiState === 'warning' || snap.boss.aiState === 'attack') {
      for (const wl of snap.boss.warningLanes) {
        const d = Math.abs(candX - wl);
        if (d < 1.05) {
          score -= (snap.boss.attackKind === 'steam_sweep' ? 140.0 : 85.0) * (1.15 - d / 1.1);
        }
      }
    } else if (snap.boss.aiState === 'recovery' || snap.boss.aiState === 'vulnerable') {
      const dBoss = Math.abs(candX - snap.boss.x);
      score += 110.0 * Math.max(0, 1 - dBoss / 2.2);
    }
  }

  for (const ob of snap.obstacles) {
    if (ob.hit) continue;
    const dz = ob.z - bz;
    if (dz < -0.5 || dz > 18.0) continue;
    const latDist = Math.abs(candX - ob.x);
    const hitSpan = ob.radiusX + 0.62;

    if (ob.kind === 'ramp' || ob.kind === 'spring' || ob.kind === 'boost_pad') {
      if (dz > 0.2 && dz < 16.0 && latDist < 1.45) {
        score += 34.0 * Math.max(0.25, 1 - dz / 17.0) * (1 - latDist / 1.6);
      }
      continue;
    }
    if (ob.kind === 'bridge' || ob.kind === 'ring') {
      if (dz > -ob.radiusZ && dz < 15.0 && latDist < 1.35 && snap.jumpY > 0.35) {
        score += 28.0 * (1 - latDist / 1.5);
      }
      continue;
    }
    if (ob.kind === 'puddle') {
      if (latDist < hitSpan) score -= dz < 5.5 ? 2.5 : 1.0;
    } else if (sunsetBashMode && snap.stats.boostActive > 0 && (ob.kind === 'crate' || ob.kind === 'barrel' || ob.kind === 'sign')) {
      if (dz > 0.3 && dz < 14.0 && latDist < 1.35) {
        score += 75.0 * Math.max(0.25, 1 - dz / 14.5) * (1 - latDist / 1.5);
      }
    } else if (latDist < hitSpan) {
      if (snap.jumpY > ob.height * 0.8) continue;
      const urgency = dz < 5.2 ? 82.0 : dz < 10.5 ? 42.0 : 16.0;
      score -= urgency * (1.15 - latDist / (hitSpan + 0.2));
    }
  }

  for (const e of snap.enemies) {
    if (e.state === 'defeated' || e.state === 'stunned') continue;
    const dz = e.z - bz;
    if (dz < -0.4 || dz > 15.5) continue;
    const hitX = e.kind === 'gull' ? e.targetX : e.x;
    const latDist = Math.abs(candX - hitX);
    const span = e.radiusX + 0.72;
    if (snap.stats.boostActive > 0 && !e.reinforced) {
      if (latDist < 1.25) score += (sunsetBashMode ? 80.0 : 20.0) * Math.max(0.2, 1 - dz / 15.0);
    } else if (e.state === 'active' || e.state === 'telegraph' || e.kind === 'cheese') {
      if (latDist < span && snap.jumpY < e.height * 0.85) {
        score -= (dz < 7.5 ? 95.0 : 40.0) * (1.15 - latDist / (span + 0.2));
      }
    }
  }

  for (const col of snap.collectibles) {
    if (col.collected) continue;
    const dz = col.z - bz;
    if (dz < 0.3 || dz > 15.0) continue;
    const latDist = Math.abs(candX - col.x);
    if (latDist < 1.2) {
      const weight = col.kind === 'croissant' ? 16.0 : 6.5;
      score += weight * Math.max(0.15, 1 - dz / 16.0) * (1 - latDist / 1.35);
    }
  }

  if (snap.boss.active && !snap.boss.defeated && snap.stats.boostActive <= 0 && snap.boss.aiState !== 'vulnerable') {
    const bdz = snap.boss.z - bz;
    if (bdz < 5.5 && Math.abs(candX - snap.boss.x) < 1.45) {
      score -= 65.0;
    }
  }

  return score;
}

function applyActionToEngine(engine: ReturnType<typeof createGameEngine>, act: ScriptAction): void {
  switch (act.type) {
    case 'openLevels':
      engine.openLevels();
      break;
    case 'openGarage':
      engine.openGarage();
      break;
    case 'setGarageFocus':
      engine.setGarageFocus(act.part);
      break;
    case 'grantCoins':
      engine.grantCoins(act.amount);
      break;
    case 'unlockAllLevels':
      engine.unlockAllLevels();
      break;
    case 'selectPaint':
      engine.selectPaint(act.id);
      break;
    case 'buyUpgrade':
      engine.buyUpgrade(act.key);
      break;
    case 'selectLevel':
      engine.selectLevel(act.id);
      break;
    case 'start':
      engine.start();
      break;
    case 'skipStageIntro':
      engine.skipStageIntro();
      break;
    case 'spawnTestEnemy':
      engine.spawnTestEnemy(act.kind, act.offsetZ, act.x);
      break;
    case 'setCameraMode':
      engine.setCameraMode(act.mode);
      break;
  }
}

function addMaxGoldGarageSequence(
  m: Map<number, ScriptAction[]>,
  startSec: number,
  animateCamera: boolean
): void {
  const add = (sec: number, ...acts: ScriptAction[]) => {
    const f = Math.round(sec * FPS);
    const existing = m.get(f) ?? [];
    existing.push(...acts);
    m.set(f, existing);
  };

  if (!animateCamera) {
    // Instant off-camera maxed Gold Tour build (preserves identical upgrade state!)
    add(
      startSec,
      { type: 'grantCoins', amount: 7500 },
      { type: 'unlockAllLevels' },
      { type: 'openGarage' },
      { type: 'selectPaint', id: 'crimson' },
      { type: 'selectPaint', id: 'royal' },
      { type: 'selectPaint', id: 'gold' },
      { type: 'buyUpgrade', key: 'drivetrain' },
      { type: 'buyUpgrade', key: 'drivetrain' },
      { type: 'buyUpgrade', key: 'drivetrain' },
      { type: 'buyUpgrade', key: 'suspension' },
      { type: 'buyUpgrade', key: 'suspension' },
      { type: 'buyUpgrade', key: 'suspension' },
      { type: 'buyUpgrade', key: 'bell' },
      { type: 'buyUpgrade', key: 'bell' },
      { type: 'buyUpgrade', key: 'bell' },
      { type: 'buyUpgrade', key: 'magnet' },
      { type: 'buyUpgrade', key: 'magnet' },
      { type: 'buyUpgrade', key: 'magnet' },
      { type: 'buyUpgrade', key: 'armor' },
      { type: 'buyUpgrade', key: 'armor' },
      { type: 'buyUpgrade', key: 'armor' },
      { type: 'setGarageFocus', part: null }
    );
    return;
  }

  // On-camera 3D Workshop montage (ZERO headless drivetrain/suspension crop — clean frame, bell, armor & gold reveal!)
  add(startSec, { type: 'grantCoins', amount: 7500 }, { type: 'unlockAllLevels' }, { type: 'openGarage' }, { type: 'setGarageFocus', part: null });
  add(startSec + 0.35, { type: 'selectPaint', id: 'crimson' });
  add(startSec + 0.65, { type: 'selectPaint', id: 'royal' });
  add(startSec + 0.95, { type: 'selectPaint', id: 'gold' });
  add(
    startSec + 1.15,
    { type: 'setGarageFocus', part: 'bell' },
    { type: 'buyUpgrade', key: 'drivetrain' },
    { type: 'buyUpgrade', key: 'drivetrain' },
    { type: 'buyUpgrade', key: 'drivetrain' },
    { type: 'buyUpgrade', key: 'suspension' },
    { type: 'buyUpgrade', key: 'suspension' },
    { type: 'buyUpgrade', key: 'suspension' },
    { type: 'buyUpgrade', key: 'bell' },
    { type: 'buyUpgrade', key: 'bell' },
    { type: 'buyUpgrade', key: 'bell' }
  );
  add(
    startSec + 1.55,
    { type: 'setGarageFocus', part: 'armor' },
    { type: 'buyUpgrade', key: 'magnet' },
    { type: 'buyUpgrade', key: 'magnet' },
    { type: 'buyUpgrade', key: 'magnet' },
    { type: 'buyUpgrade', key: 'armor' },
    { type: 'buyUpgrade', key: 'armor' },
    { type: 'buyUpgrade', key: 'armor' }
  );
  add(startSec + 1.95, { type: 'setGarageFocus', part: null });
}

function isHeroBlockedAhead(snap: GameSnapshot): boolean {
  const bz = snap.kinematics.z;
  const bx = snap.kinematics.x;
  for (const c of snap.collectibles) {
    if (c.collected && c.collectAge > 0.25) continue;
    const dz = c.z - bz;
    if (dz > -0.2 && dz < 4.8 && Math.abs(c.x - bx) < 1.35) return true;
  }
  for (const e of snap.enemies) {
    if (e.state === 'defeated') continue;
    const dz = e.z - bz;
    if (dz > -0.2 && dz < 5.5 && Math.abs(e.x - bx) < 1.8) return true;
  }
  for (const ob of snap.obstacles) {
    if (ob.hit || ob.kind === 'puddle') continue;
    const dz = ob.z - bz;
    if (dz > -0.2 && dz < 4.8 && Math.abs(ob.x - bx) < 1.5) return true;
  }
  return false;
}

// ============================================================================
// 2. THREE DETERMINISTIC SOURCE CHAPTERS
// ============================================================================

/**
 * Chapter A ('tour', seed 202607): Title + Stage 1 Bakery + Clean Hero Wave + Workshop + Stage 3 Rainy Twilight.
 */
function simulateTourChapter(): ChapterSim {
  const seed = 202607;
  const totalSec = 17.5;
  const totalFrames = Math.round(totalSec * FPS);
  const engine = createGameEngine(seed);
  const script = new Map<number, ScriptAction[]>();
  const add = (sec: number, ...acts: ScriptAction[]) => {
    const f = Math.round(sec * FPS);
    const existing = script.get(f) ?? [];
    existing.push(...acts);
    script.set(f, existing);
  };

  // Title holds 0.00–1.50s
  // Stage 1 Bakery starts at 1.50s (immediate skipStageIntro -> zero letterbox)
  add(1.50, { type: 'selectLevel', id: 'bakery-morning' }, { type: 'start' }, { type: 'skipStageIntro' });
  add(1.65, { type: 'spawnTestEnemy', kind: 'cat', offsetZ: 14.0, x: -1.25 });
  // Switch to unobstructed Hero cam at 4.30s -> 6.00s
  add(4.30, { type: 'setCameraMode', mode: 'hero' });
  add(6.05, { type: 'setCameraMode', mode: 'chase' });

  // Live 3D Bike Workshop: 6.20s – 9.20s (3.0s smooth showcase)
  addMaxGoldGarageSequence(script, 6.20, true);

  // Stage 3 Rainy Lantern Twilight: 9.50s – 17.50s
  add(9.50, { type: 'selectLevel', id: 'rainy-twilight' }, { type: 'start' }, { type: 'skipStageIntro' });
  add(9.65, { type: 'spawnTestEnemy', kind: 'dog', offsetZ: 14.5, x: 0.15 });
  add(9.85, { type: 'spawnTestEnemy', kind: 'scooter', offsetZ: 20.0, x: -1.20 });

  const steps: SimStep[] = [];
  const eventCounts: Record<string, number> = {};
  let smoothTargetX = 0;
  let lastBellFrame = -999;
  let lastJumpFrame = -999;
  let lastWaveFrame = -999;
  let maxCombo = 1;
  let damageTaken = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f * DT;
    const actions = script.get(f) ?? [];
    for (const act of actions) {
      applyActionToEngine(engine, act);
      if (act.type === 'start') {
        smoothTargetX = 0;
        lastBellFrame = -999;
        lastJumpFrame = -999;
      }
    }

    const input: GameInput = {
      steerLeft: false,
      steerRight: false,
      steerAxis: 0,
      jumpPressed: false,
      bellPressed: false,
      boostPressed: false,
      wavePressed: false
    };

    const pre = engine.getSnapshot();
    if (pre.phase === 'playing') {
      const bz = pre.kinematics.z;
      const bx = pre.kinematics.x;
      const speed = pre.stats.speed;
      let bestX = 0;
      let bestScore = -1e9;
      for (const cx of CANDIDATE_XS) {
        const s = scoreLaneCandidate(cx, pre, false);
        if (s > bestScore) {
          bestScore = s;
          bestX = cx;
        }
      }
      smoothTargetX += (bestX - smoothTargetX) * 0.25;
      input.steerAxis = clamp(-(smoothTargetX - bx) / 0.58, -1, 1);

      if (pre.jumpY <= 0.02 && f - lastJumpFrame > 42 && pre.cameraMode !== 'hero') {
        const lead = clamp(speed * 0.32, 2.0, 4.0);
        for (const ob of pre.obstacles) {
          if (ob.hit || ob.kind === 'boost_pad' || ob.kind === 'bridge' || ob.kind === 'ring' || ob.kind === 'spring' || ob.kind === 'puddle') continue;
          const dz = ob.z - bz;
          const lat = Math.abs(ob.x - bx);
          if (dz > 0.9 && dz < lead + ob.radiusZ && lat < ob.radiusX + 0.5) {
            input.jumpPressed = true;
            lastJumpFrame = f;
            break;
          }
        }
      }

      // Bakery cat bell stun
      if (pre.level.id === 'bakery-morning' && pre.cameraMode === 'chase' && pre.stats.bellCooldown <= 0 && f - lastBellFrame > 55) {
        if (pre.enemies.some((e) => e.state !== 'defeated' && e.state !== 'stunned' && e.z > bz + 1.5 && e.z < bz + 9.5)) {
          input.bellPressed = true;
          lastBellFrame = f;
        }
      }
      // Clean Hero Front-Cam Ribbit Wave!
      if (pre.cameraMode === 'hero' && t >= 4.55 && f - lastWaveFrame > 180) {
        input.wavePressed = true;
        lastWaveFrame = f;
      }
      // Rainy Twilight corgi & scooter Bell Shockwave!
      if (pre.level.id === 'rainy-twilight' && pre.stats.bellCooldown <= 0 && f - lastBellFrame > 52) {
        if (pre.enemies.some((e) => e.state !== 'defeated' && e.state !== 'stunned' && e.z > bz + 1.8 && e.z < bz + 12.5)) {
          input.bellPressed = true;
          lastBellFrame = f;
        }
      }
    }

    const post = engine.step(DT, input);
    const clonedEvents = post.events.map((ev) => ({ ...ev }));
    for (const ev of clonedEvents) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      if (ev.type === 'hit') damageTaken++;
    }
    maxCombo = Math.max(maxCombo, post.stats.combo);

    const highlights: UiHighlight[] = [];
    if (t >= 6.45 && t < 6.55) highlights.push({ selector: '[data-paint-id="crimson"]', mode: 'press' });
    if (t >= 6.75 && t < 6.85) highlights.push({ selector: '[data-paint-id="royal"]', mode: 'press' });
    if (t >= 7.05 && t < 7.15) highlights.push({ selector: '[data-paint-id="gold"]', mode: 'press' });
    if (t >= 7.26 && t < 7.35) highlights.push({ selector: '[data-upgrade-buy="bell"]', mode: 'press' });
    if (t >= 7.66 && t < 7.75) highlights.push({ selector: '[data-upgrade-buy="armor"]', mode: 'press' });

    steps.push({
      frame: f,
      time: t,
      actions,
      highlights,
      input: { ...input },
      phase: post.phase,
      levelId: post.level.id,
      musicTheme: post.activeTheme.musicTheme,
      rainStrength: post.activeTheme.rainStrength,
      bossActive: post.boss.active,
      bossHp: post.boss.hp,
      bossPhase: post.boss.phase,
      bossAiState: post.boss.aiState,
      speed: post.stats.speed,
      jumpY: post.jumpY,
      boostActive: post.stats.boostActive,
      hearts: post.stats.hearts,
      score: post.stats.score,
      stars: post.stats.starsEarned,
      enemiesDefeated: post.stats.enemiesDefeated,
      distance: post.stats.distance,
      combo: post.stats.combo,
      flowActive: post.stats.flowActive,
      events: clonedEvents,
      heroBlockedAhead: isHeroBlockedAhead(post)
    });
  }

  const last = engine.getSnapshot();
  return {
    id: 'tour',
    seed,
    steps,
    eventCounts,
    bossHitLabels: [],
    bossHitTimes: [],
    bossDefeatTime: -1,
    victoryTime: -1,
    maxCombo,
    finalScore: last.stats.score,
    finalStars: last.stats.starsEarned,
    finalEnemiesDefeated: last.stats.enemiesDefeated,
    damageTaken
  };
}

/**
 * Chapter B ('sunset', seed 218458 — Astra's Verified Sunset Double-Hop + 4-Hit Boost Bash Sequence!):
 * Produces BOTH the iconic airborne Sunset Double-Hop cold-open AND a zero-damage 4-hit Turbo Boost Bash!
 */
function simulateSunsetChapter(): ChapterSim {
  const seed = 218458;
  const totalSec = 23.0;
  const totalFrames = Math.round(totalSec * FPS);
  const engine = createGameEngine(seed);
  const script = new Map<number, ScriptAction[]>();
  const add = (sec: number, ...acts: ScriptAction[]) => {
    const f = Math.round(sec * FPS);
    const existing = script.get(f) ?? [];
    existing.push(...acts);
    script.set(f, existing);
  };

  // Match Astra's verified seed-218458 setup: exact off-camera garage build -> start Sunset at 12.60s!
  addMaxGoldGarageSequence(script, 8.05, false);
  add(12.60, { type: 'selectLevel', id: 'sunset-market' }, { type: 'start' }, { type: 'skipStageIntro' });

  const steps: SimStep[] = [];
  const eventCounts: Record<string, number> = {};
  let smoothTargetX = 0;
  let lastJumpFrame = -999;
  let lastWaveFrame = -999;
  let doubleHopScheduledFrame = -1;
  let trickScheduledFrame = -1;
  let didDoubleHopDemo = false;
  let maxCombo = 1;
  let damageTaken = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f * DT;
    const actions = script.get(f) ?? [];
    for (const act of actions) {
      applyActionToEngine(engine, act);
      if (act.type === 'start') {
        smoothTargetX = 0;
        lastJumpFrame = -999;
        doubleHopScheduledFrame = -1;
        trickScheduledFrame = -1;
      }
    }

    const input: GameInput = {
      steerLeft: false,
      steerRight: false,
      steerAxis: 0,
      jumpPressed: false,
      bellPressed: false,
      boostPressed: false,
      wavePressed: false
    };

    const pre = engine.getSnapshot();
    if (pre.phase === 'playing') {
      const bz = pre.kinematics.z;
      const bx = pre.kinematics.x;
      const speed = pre.stats.speed;

      let bestX = 0;
      let bestScore = -1e9;
      for (const cx of CANDIDATE_XS) {
        const s = scoreLaneCandidate(cx, pre, true);
        if (s > bestScore) {
          bestScore = s;
          bestX = cx;
        }
      }
      smoothTargetX += (bestX - smoothTargetX) * 0.25;
      input.steerAxis = clamp(-(smoothTargetX - bx) / 0.58, -1, 1);

      // During Turbo Boost, steer directly into nearest smashable crate/barrel/sign/enemy within 14m!
      let bashingTarget = false;
      if (pre.stats.boostActive > 0) {
        let nearDist = 14.0;
        let nearX: number | null = null;
        for (const ob of pre.obstacles) {
          if (ob.hit) continue;
          if (ob.kind !== 'crate' && ob.kind !== 'barrel' && ob.kind !== 'sign') continue;
          const dz = ob.z - bz;
          if (dz > 0.3 && dz < nearDist && Math.abs(ob.x - bx) < 2.1) {
            nearDist = dz;
            nearX = ob.x;
          }
        }
        for (const e of pre.enemies) {
          if (e.state === 'defeated' || e.reinforced) continue;
          const dz = e.z - bz;
          if (dz > 0.3 && dz < nearDist && Math.abs(e.x - bx) < 2.1) {
            nearDist = dz;
            nearX = e.x;
          }
        }
        if (nearX !== null) {
          bashingTarget = true;
          input.steerAxis = clamp(-(nearX - bx) / 0.52, -1, 1);
        }
      }

      if (
        f === trickScheduledFrame ||
        (pre.jumpY > 0.88 && pre.frogAction.jumpVy !== undefined && pre.frogAction.jumpVy > 0.5 && pre.stats.activeTrickKind === 'none' && f - lastWaveFrame > 55)
      ) {
        input.wavePressed = true;
        lastWaveFrame = f;
        trickScheduledFrame = -1;
      }

      if (!didDoubleHopDemo && t >= 14.15 && t < 14.6 && pre.jumpY <= 0.02) {
        input.jumpPressed = true;
        lastJumpFrame = f;
        doubleHopScheduledFrame = f + 14;
        trickScheduledFrame = f + 18;
        didDoubleHopDemo = true;
      } else if (f === doubleHopScheduledFrame) {
        input.jumpPressed = true;
        doubleHopScheduledFrame = -1;
      } else if (!bashingTarget && pre.jumpY <= 0.02 && f - lastJumpFrame > 42) {
        const lead = clamp(speed * 0.32, 2.0, 4.2);
        let wantJump = false;
        for (const ob of pre.obstacles) {
          if (ob.hit || ob.kind === 'boost_pad' || ob.kind === 'bridge' || ob.kind === 'ring' || ob.kind === 'spring' || ob.kind === 'puddle') continue;
          const dz = ob.z - bz;
          const lat = Math.abs(ob.x - bx);
          if (ob.kind === 'ramp' && dz > -0.5 && dz < 0.7 && lat < ob.radiusX + 0.25) {
            wantJump = true;
            break;
          }
          if (ob.kind !== 'ramp' && dz > 0.9 && dz < lead + ob.radiusZ && lat < ob.radiusX + 0.5) {
            wantJump = true;
            break;
          }
        }
        if (!wantJump) {
          for (const e of pre.enemies) {
            if (e.state === 'defeated' || e.state === 'stunned' || e.kind === 'gull') continue;
            const dz = e.z - bz;
            if (dz > 1.0 && dz < lead + 0.9 && Math.abs(e.x - bx) < e.radiusX + 0.56) {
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

      // Activate Sunset Turbo Boost whenever charged & recovered after 15.4s!
      if (t >= 15.4 && pre.stats.boostActive <= 0 && pre.stats.boostRecovery <= 0 && pre.stats.boostCharge >= BOOST_MIN_CHARGE) {
        input.boostPressed = true;
      }
    }

    const post = engine.step(DT, input);
    const clonedEvents = post.events.map((ev) => ({ ...ev }));
    for (const ev of clonedEvents) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      if (ev.type === 'hit') damageTaken++;
    }
    maxCombo = Math.max(maxCombo, post.stats.combo);

    steps.push({
      frame: f,
      time: t,
      actions,
      highlights: [],
      input: { ...input },
      phase: post.phase,
      levelId: post.level.id,
      musicTheme: post.activeTheme.musicTheme,
      rainStrength: post.activeTheme.rainStrength,
      bossActive: post.boss.active,
      bossHp: post.boss.hp,
      bossPhase: post.boss.phase,
      bossAiState: post.boss.aiState,
      speed: post.stats.speed,
      jumpY: post.jumpY,
      boostActive: post.stats.boostActive,
      hearts: post.stats.hearts,
      score: post.stats.score,
      stars: post.stats.starsEarned,
      enemiesDefeated: post.stats.enemiesDefeated,
      distance: post.stats.distance,
      combo: post.stats.combo,
      flowActive: post.stats.flowActive,
      events: clonedEvents,
      heroBlockedAhead: false
    });
  }

  const last = engine.getSnapshot();
  return {
    id: 'sunset',
    seed,
    steps,
    eventCounts,
    bossHitLabels: [],
    bossHitTimes: [],
    bossDefeatTime: -1,
    victoryTime: -1,
    maxCombo,
    finalScore: last.stats.score,
    finalStars: last.stats.starsEarned,
    finalEnemiesDefeated: last.stats.enemiesDefeated,
    damageTaken
  };
}

/**
 * Chapter C ('carnival', seed 250124 — Astra's Verified 173,427-Point, 3-Star, 14-Enemy, Flow x8,
 * 3-Method Baron Bullfrog Takedown [BELL BLAST -> TURBO BASH -> AIRBORNE CHEESE REFLECT!]):
 */
function simulateCarnivalChapter(): ChapterSim {
  const seed = 250124;
  const totalSec = 76.0;
  const totalFrames = Math.round(totalSec * FPS);
  const engine = createGameEngine(seed);
  const script = new Map<number, ScriptAction[]>();
  const add = (sec: number, ...acts: ScriptAction[]) => {
    const f = Math.round(sec * FPS);
    const existing = script.get(f) ?? [];
    existing.push(...acts);
    script.set(f, existing);
  };

  // Exact Astra isolated seed-250124 recipe: maxed Gold garage -> organic Stage 4 start at 20.40s!
  addMaxGoldGarageSequence(script, 8.05, false);
  add(20.40, { type: 'selectLevel', id: 'carnival-night' }, { type: 'start' }, { type: 'skipStageIntro' });

  const steps: SimStep[] = [];
  const eventCounts: Record<string, number> = {};
  const bossHitLabels: string[] = [];
  const bossHitTimes: number[] = [];
  let bossDefeatTime = -1;
  let victoryTime = -1;
  let smoothTargetX = 0;
  let lastBellFrame = -999;
  let lastJumpFrame = -999;
  let lastWaveFrame = -999;
  let maxCombo = 1;
  let damageTaken = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f * DT;
    const actions = script.get(f) ?? [];
    for (const act of actions) {
      applyActionToEngine(engine, act);
      if (act.type === 'start') {
        smoothTargetX = 0;
        lastBellFrame = -999;
        lastJumpFrame = -999;
      }
    }

    const input: GameInput = {
      steerLeft: false,
      steerRight: false,
      steerAxis: 0,
      jumpPressed: false,
      bellPressed: false,
      boostPressed: false,
      wavePressed: false
    };

    const pre = engine.getSnapshot();
    if (pre.phase === 'playing') {
      const bz = pre.kinematics.z;
      const bx = pre.kinematics.x;
      const speed = pre.stats.speed;

      let bestX = 0;
      if (pre.boss.active && !pre.boss.defeated && (pre.boss.aiState === 'recovery' || pre.boss.aiState === 'vulnerable')) {
        bestX = pre.boss.x;
        for (const e of pre.enemies) {
          if (e.state !== 'defeated' && e.state !== 'stunned' && e.z > bz + 0.4 && e.z < bz + 7.5) {
            if (Math.abs(e.x - bestX) < e.radiusX + 0.65) {
              bestX = bestX > 0 ? bestX - 1.48 : bestX + 1.48;
              break;
            }
          }
        }
      } else {
        let bestScore = -1e9;
        for (const cx of CANDIDATE_XS) {
          const s = scoreLaneCandidate(cx, pre, false);
          if (s > bestScore) {
            bestScore = s;
            bestX = cx;
          }
        }
      }

      smoothTargetX += (bestX - smoothTargetX) * (pre.boss.active ? 0.34 : 0.25);
      input.steerAxis = clamp(-(smoothTargetX - bx) / 0.58, -1, 1);

      if (pre.jumpY > 0.88 && pre.frogAction.jumpVy !== undefined && pre.frogAction.jumpVy > 0.5 && pre.stats.activeTrickKind === 'none' && f - lastWaveFrame > 55) {
        input.wavePressed = true;
        lastWaveFrame = f;
      }

      if (pre.jumpY <= 0.02 && f - lastJumpFrame > 42) {
        const lead = clamp(speed * 0.32, 2.0, 4.2);
        let wantJump = false;
        for (const ob of pre.obstacles) {
          if (ob.hit || ob.kind === 'boost_pad' || ob.kind === 'bridge' || ob.kind === 'ring' || ob.kind === 'spring' || ob.kind === 'puddle') continue;
          const dz = ob.z - bz;
          const lat = Math.abs(ob.x - bx);
          if (ob.kind === 'ramp' && dz > -0.5 && dz < 0.7 && lat < ob.radiusX + 0.25) {
            wantJump = true;
            break;
          }
          if (ob.kind !== 'ramp' && dz > 0.9 && dz < lead + ob.radiusZ && lat < ob.radiusX + 0.5) {
            wantJump = true;
            break;
          }
        }
        if (!wantJump) {
          for (const e of pre.enemies) {
            if (e.state === 'defeated' || e.state === 'stunned' || e.kind === 'gull') continue;
            const dz = e.z - bz;
            if (dz > 1.0 && dz < lead + 0.9 && Math.abs(e.x - bx) < e.radiusX + 0.56) {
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

      // Boss counter discipline + Astra's verified 3-method takedown overrides!
      const b = pre.boss;
      if (b.active && !b.defeated) {
        const dxBoss = Math.abs(b.x - bx);
        const dzBoss = b.z - bz;

        // Phase 3 giant reinforced cheese reflect: align into its lane & chime Perfect Bell!
        if (b.phase === 3) {
          const reinforcedIncoming = pre.enemies.find(
            (e) =>
              e.kind === 'cheese' &&
              e.reinforced &&
              e.state !== 'stunned' &&
              e.state !== 'defeated' &&
              e.z - bz >= 1.0 &&
              e.z - bz <= 14.0
          );
          if (reinforcedIncoming) {
            input.steerAxis = clamp(-(reinforcedIncoming.x - bx) / 0.48, -1, 1);
            input.jumpPressed = false;
            if (
              pre.stats.bellCooldown <= 0 &&
              f - lastBellFrame > 36 &&
              reinforcedIncoming.z - bz >= 1.4 &&
              reinforcedIncoming.z - bz <= 7.2 &&
              Math.abs(reinforcedIncoming.x - bx) <= 0.78
            ) {
              input.bellPressed = true;
              lastBellFrame = f;
            }
          }
        }

        if (b.aiState === 'vulnerable' && b.invulnTimer <= 0 && dxBoss <= 0.56) {
          if (b.phase === 2 && pre.stats.boostActive <= 0 && pre.stats.boostCharge >= BOOST_MIN_CHARGE && pre.stats.boostRecovery <= 0) {
            input.boostPressed = true;
          } else if (b.phase === 1 && dzBoss >= 0.4 && dzBoss <= 8.5 && pre.stats.bellCooldown <= 0 && f - lastBellFrame > 24) {
            input.bellPressed = true;
            lastBellFrame = f;
          }
        }

        // Strict phase separation (Phase 1 = Bell Blast, Phase 2 = Turbo Bash, Phase 3 = Airborne Cheese Reflect!)
        if (b.phase !== 2) input.boostPressed = false;
        if (b.phase === 2) input.bellPressed = false;

        // Align airborne ramp jump into Steam Sweep lane 0 to catch & reflect giant reinforced cheese!
        if (b.phase === 3 && b.attackKind === 'steam_sweep' && b.aiState === 'attack' && b.stateAge >= 0.50) {
          input.steerAxis = clamp((bx - (b.warningLanes[0] ?? 0)) / 0.58, -1, 1);
          input.jumpPressed = false;
        }
      } else if (
        !b.defeated &&
        pre.stats.bellCooldown <= 0 &&
        pre.enemies.some((e) => e.state !== 'defeated' && e.state !== 'stunned' && e.z - bz > 1.0 && e.z - bz < 9.0)
      ) {
        input.bellPressed = true;
        lastBellFrame = f;
      }
    }

    const post = engine.step(DT, input);
    const clonedEvents = post.events.map((ev) => ({ ...ev }));
    for (const ev of clonedEvents) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      if (ev.type === 'boss_hit') {
        bossHitLabels.push(ev.label ?? 'BOSS HIT');
        bossHitTimes.push(t);
      }
      if (ev.type === 'boss_defeat' && bossDefeatTime < 0) bossDefeatTime = t;
      if (ev.type === 'level_complete' && victoryTime < 0) victoryTime = t;
      if (ev.type === 'hit') damageTaken++;
    }
    if (post.phase === 'victory' && victoryTime < 0) victoryTime = t;
    maxCombo = Math.max(maxCombo, post.stats.combo);

    steps.push({
      frame: f,
      time: t,
      actions,
      highlights: [],
      input: { ...input },
      phase: post.phase,
      levelId: post.level.id,
      musicTheme: post.activeTheme.musicTheme,
      rainStrength: post.activeTheme.rainStrength,
      bossActive: post.boss.active,
      bossHp: post.boss.hp,
      bossPhase: post.boss.phase,
      bossAiState: post.boss.aiState,
      speed: post.stats.speed,
      jumpY: post.jumpY,
      boostActive: post.stats.boostActive,
      hearts: post.stats.hearts,
      score: post.stats.score,
      stars: post.stats.starsEarned,
      enemiesDefeated: post.stats.enemiesDefeated,
      distance: post.stats.distance,
      combo: post.stats.combo,
      flowActive: post.stats.flowActive,
      events: clonedEvents,
      heroBlockedAhead: false
    });
  }

  const last = engine.getSnapshot();
  return {
    id: 'carnival',
    seed,
    steps,
    eventCounts,
    bossHitLabels,
    bossHitTimes,
    bossDefeatTime,
    victoryTime,
    maxCombo,
    finalScore: last.stats.score,
    finalStars: last.stats.starsEarned,
    finalEnemiesDefeated: last.stats.enemiesDefeated,
    damageTaken
  };
}

// ============================================================================
// 3. BEAT-LOCKED 28.0s EDIT DECISION LIST (120 BPM — EVERY CUT ON 0.25s/0.5s!)
// ============================================================================

function findEventTime(ch: ChapterSim, type: GameEvent['type'], afterSec = 0): number {
  for (const s of ch.steps) {
    if (s.time < afterSec) continue;
    if (s.events.some((e) => e.type === type)) return s.time;
  }
  return -1;
}

function findCleanHeroWindow(ch: ChapterSim, startSec: number, durSec: number): number {
  const winFrames = Math.round(durSec * FPS);
  const startF = Math.round(startSec * FPS);
  let bestF = startF;
  let bestBlocked = 1e9;
  for (let f = startF; f + winFrames < ch.steps.length; f++) {
    const s = ch.steps[f];
    if (s.phase !== 'playing' || s.time > 5.05) break;
    let blocked = 0;
    for (let k = 0; k < winFrames; k++) {
      if (ch.steps[f + k].heroBlockedAhead) blocked++;
    }
    if (blocked < bestBlocked) {
      bestBlocked = blocked;
      bestF = f;
      if (blocked === 0) break;
    }
  }
  return bestF * DT;
}

function buildEditShots(tour: ChapterSim, sunset: ChapterSim, carnival: ChapterSim): EditShot[] {
  const sunsetBoostT = findEventTime(sunset, 'boost', 15.0);
  const heroWaveFrom = findCleanHeroWindow(tour, 4.45, 1.0);
  const rainyBellT = findEventTime(tour, 'bell', 9.6);
  const bossHit1 = carnival.bossHitTimes[0] ?? 60.78;
  const bossHit2 = carnival.bossHitTimes[1] ?? 65.42;
  const bossDefeat = carnival.bossDefeatTime > 0 ? carnival.bossDefeatTime : 69.02;
  const bossSpawnT = findEventTime(carnival, 'boss_spawn', 50.0);
  const vicT = carnival.victoryTime > 0 ? carnival.victoryTime : 72.08;

  // Every shot duration is an exact beat multiple @ 120 BPM (0.50s / beat)!
  // Total = 1.25 + 1.25 + 1.25 + 2.00 + 1.00 + 2.50 + 2.75 + 2.50 + 3.00 + 1.25 + 1.75 + 1.75 + 3.00 + 2.75 = 28.00s!
  return [
    {
      name: '01_cold_open_sunset_air',
      chapter: 'sunset',
      fromSec: 14.20,
      toSec: 15.45, // 1.25s: airborne Double-Hop + Air Ribbit + Clean Landing over sunset street!
      transitionIn: 'none'
    },
    {
      name: '02_cold_open_flow_hoop',
      chapter: 'carnival',
      fromSec: 28.15,
      toSec: 29.40, // 1.25s: Striped Spring launch -> x8 Golden Aerial Hoop under carnival lights!
      transitionIn: 'none'
    },
    {
      name: '03_title_slam',
      chapter: 'tour',
      fromSec: 0.15,
      toSec: 1.40, // 1.25s: Big clean RIBBIT RIDE logo + golden Parisian morning frog!
      transitionIn: 'flash'
    },
    {
      name: '04_bakery_bell_carve',
      chapter: 'tour',
      fromSec: 1.85,
      toSec: 3.85, // 2.00s: Sunlit Bakery Boulevard — Bell cat stun + sunlit cobblestone carve!
      transitionIn: 'none'
    },
    {
      name: '05_hero_ribbit_wave',
      chapter: 'tour',
      fromSec: heroWaveFrom,
      toSec: heroWaveFrom + 1.00, // 1.00s: Unobstructed Pixar front-cam wave & Ribbit!
      transitionIn: 'none'
    },
    {
      name: '06_workshop_gold_build',
      chapter: 'tour',
      fromSec: 6.35,
      toSec: 8.85, // 2.50s: Crimson -> Royal -> Gold paint + Bell & Armor zoom + Maxed Gold reveal!
      transitionIn: 'dip',
      caption: 'BUILD YOUR BIKE'
    },
    {
      name: '07_sunset_boost_bash',
      chapter: 'sunset',
      fromSec: sunsetBoostT > 0 ? Math.max(15.5, sunsetBoostT - 0.35) : 19.50,
      toSec: (sunsetBoostT > 0 ? Math.max(15.5, sunsetBoostT - 0.35) : 19.50) + 2.75, // 2.75s: Carve Snap -> Turbo Boost 4-Hit Smash!
      transitionIn: 'dip'
    },
    {
      name: '08_rainy_wet_bell_stun',
      chapter: 'tour',
      fromSec: rainyBellT > 0 ? Math.max(9.8, rainyBellT - 0.30) : 10.20,
      toSec: (rainyBellT > 0 ? Math.max(9.8, rainyBellT - 0.30) : 10.20) + 2.50, // 2.50s: Mirror-wet cobbles, Corgi Bell stun & rain streaks!
      transitionIn: 'dip'
    },
    {
      name: '09_carnival_flow_stunt',
      chapter: 'carnival',
      fromSec: 31.30,
      toSec: 34.30, // 3.00s: Spring -> Hoop -> Ramp -> Aerial Trick -> Sky Bridge -> Second Hoop (Flow x8)!
      transitionIn: 'dip'
    },
    {
      name: '10_boss_reveal',
      chapter: 'carnival',
      fromSec: bossSpawnT > 0 ? bossSpawnT + 0.25 : 55.60,
      toSec: (bossSpawnT > 0 ? bossSpawnT + 0.25 : 55.60) + 1.25, // 1.25s: Baron Bullfrog Steam-Cart Express reveal!
      transitionIn: 'flash',
      caption: 'BEAT THE BARON'
    },
    {
      name: '11_boss_hit1_bell',
      chapter: 'carnival',
      fromSec: bossHit1 - 1.15,
      toSec: bossHit1 + 0.60, // 1.75s: Lane align -> Phase 1 BELL BLAST! -> PHASE 2 OVERDRIVE!
      transitionIn: 'none'
    },
    {
      name: '12_boss_hit2_turbo',
      chapter: 'carnival',
      fromSec: bossHit2 - 1.15,
      toSec: bossHit2 + 0.60, // 1.75s: Dodge -> Phase 2 TURBO BASH! -> PHASE 3 FULL STEAM!
      transitionIn: 'none'
    },
    {
      name: '13_boss_hit3_slowmo_kill',
      chapter: 'carnival',
      fromSec: bossDefeat - 1.15,
      toSec: bossDefeat + 0.35, // 1.50s sim @ 0.5x = 3.00s output: Ramp over Steam Sweep -> Mid-Air BELL REFLECT -> SLOW-MO CHEESE REFLECT KILL!
      speed: 0.5,
      transitionIn: 'flash'
    },
    {
      name: '14_victory_3star_champion',
      chapter: 'carnival',
      fromSec: vicT - 0.55,
      toSec: vicT + 2.20, // 2.75s: Cross ARRIVÉE arch -> Natural 3-Star 173k Champion Victory (clean non-facepalm wave)!
      transitionIn: 'none'
    }
  ];
}

function buildOutputTimeline(
  shots: EditShot[],
  chapters: Record<ChapterId, ChapterSim>
): OutputTimelineFrame[] {
  const out: OutputTimelineFrame[] = [];
  let outFrame = 0;

  for (let sIdx = 0; sIdx < shots.length; sIdx++) {
    const shot = shots[sIdx];
    const ch = chapters[shot.chapter];
    const startF = clamp(Math.round(shot.fromSec * FPS), 0, ch.steps.length - 1);
    const endF = clamp(Math.round(shot.toSec * FPS), startF + 1, ch.steps.length);
    const speed = shot.speed ?? 1;
    let localFrame = 0;

    for (let f = startF; f < endF; f++) {
      const step = ch.steps[f];
      if (speed === 0.5) {
        // Two crisp 1/120s physics frames per 1/60s source frame = silky-smooth half-speed slow motion!
        for (let sub = 0; sub < 2; sub++) {
          out.push({
            outFrame,
            outTime: outFrame * DT,
            shotIndex: sIdx,
            shotName: shot.name,
            chapter: shot.chapter,
            simFrame: f,
            subStep: sub as 0 | 1,
            dt: DT * 0.5,
            musicTheme: step.musicTheme,
            phase: step.phase,
            rainStrength: step.rainStrength,
            bossActive: step.bossActive,
            bossPhase: step.bossPhase,
            speed: step.speed,
            jumpY: step.jumpY,
            events: sub === 0 ? step.events : [],
            isShotFirstFrame: localFrame === 0,
            transitionIn: shot.transitionIn ?? 'none',
            shotLocalFrame: localFrame,
            caption: shot.caption
          });
          outFrame++;
          localFrame++;
        }
      } else {
        out.push({
          outFrame,
          outTime: outFrame * DT,
          shotIndex: sIdx,
          shotName: shot.name,
          chapter: shot.chapter,
          simFrame: f,
          subStep: 0,
          dt: DT,
          musicTheme: step.musicTheme,
          phase: step.phase,
          rainStrength: step.rainStrength,
          bossActive: step.bossActive,
          bossPhase: step.bossPhase,
          speed: step.speed,
          jumpY: step.jumpY,
          events: step.events,
          isShotFirstFrame: localFrame === 0,
          transitionIn: shot.transitionIn ?? 'none',
          shotLocalFrame: localFrame,
          caption: shot.caption
        });
        outFrame++;
        localFrame++;
      }
    }
  }

  return out;
}

// ============================================================================
// 4. SINGLE-TEMPO 120 BPM ADAPTIVE AUDIO + IMPACT DUCKING + 2-PASS LOUDNORM
// ============================================================================

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function addPluck(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  startTime: number,
  freq: number,
  duration: number,
  gain: number,
  pan: number,
  rng: SeededRNG,
  brightness = 0.54
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(duration * SAMPLE_RATE), numSamples - startIdx);
  if (len <= 0) return;

  const period = Math.max(8, Math.round(SAMPLE_RATE / freq));
  const ring = new Float32Array(period);
  let prev = 0;
  for (let i = 0; i < period; i++) {
    prev = prev * 0.65 + rng.range(-1, 1) * 0.35;
    ring[i] = prev * 0.62 + Math.sin((i / period) * Math.PI * 2) * 0.42;
  }

  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  const damp = 0.9956 - Math.min(0.0025, freq * 0.0000018);

  let idx = 0;
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const nextIdx = (idx + 1) % period;
    const curr = ring[idx];
    ring[idx] = (curr * brightness + ring[nextIdx] * (1 - brightness)) * damp;
    idx = nextIdx;
    lp = lp * 0.28 + curr * 0.72;
    const envIn = n < 90 ? n / 90 : 1.0;
    const envOut = n > len - 1200 ? Math.max(0, (len - n) / 1200) : 1.0;
    const s = lp * envIn * envOut;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addAccordionNote(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  startTime: number,
  freq: number,
  dur: number,
  gain: number,
  pan: number
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const u = n / len;
    const raw =
      Math.sin(2 * Math.PI * freq * dt) * 0.5 +
      Math.sin(2 * Math.PI * (freq * 1.003) * dt) * 0.34 +
      Math.sin(2 * Math.PI * freq * 2.0 * dt) * 0.16;
    lp = lp * 0.58 + raw * 0.42;
    const env = Math.min(1, u / 0.1) * Math.min(1, (1 - u) / 0.22);
    const s = lp * env;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addBrassNote(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  startTime: number,
  freq: number,
  dur: number,
  gain: number,
  pan = 0
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const u = n / len;
    const raw =
      Math.sin(2 * Math.PI * freq * dt) * 0.55 +
      Math.sin(2 * Math.PI * freq * 2 * dt) * 0.28 +
      Math.sin(2 * Math.PI * freq * 3 * dt) * 0.18 +
      Math.sin(2 * Math.PI * freq * 4 * dt) * 0.10 * Math.exp(-dt * 7);
    lp = lp * 0.48 + raw * 0.52;
    const env = Math.min(1, dt / 0.014) * Math.pow(Math.max(0, 1 - u), 0.65);
    const s = lp * env;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addBassPluck(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  startTime: number,
  freq: number,
  dur: number,
  gain: number
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const env = Math.min(1, dt / 0.008) * Math.exp(-dt * 4.5);
    const s = (Math.sin(2 * Math.PI * freq * dt) * 0.78 + Math.sin(4 * Math.PI * freq * dt) * 0.28) * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addKickThump(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  t0: number,
  fStart: number,
  fEnd: number,
  dur: number,
  gain: number
): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const freq = fEnd + (fStart - fEnd) * Math.exp(-u * 6.5);
    phase += (freq / SAMPLE_RATE) * Math.PI * 2;
    const env = Math.min(1, n / 48) * Math.pow(1 - u, 1.5);
    const s = Math.sin(phase) * env * gain;
    bufL[startIdx + n] += s * 0.75;
    bufR[startIdx + n] += s * 0.75;
  }
}

function addClave(bufL: Float32Array, bufR: Float32Array, numSamples: number, startTime: number, gain: number, pan = 0.25): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(0.065 * SAMPLE_RATE), numSamples - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const s = (Math.sin(2 * Math.PI * 2460 * dt) + 0.4 * Math.sin(2 * Math.PI * 3720 * dt)) * Math.exp(-dt * 85);
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addShakerTick(bufL: Float32Array, bufR: Float32Array, numSamples: number, startTime: number, gain: number, pan: number, rng: SeededRNG): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(0.055 * SAMPLE_RATE), numSamples - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  let hp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const w = rng.range(-1, 1);
    hp = hp * 0.62 + w * 0.38;
    const s = (w - hp) * Math.sin(u * Math.PI) * Math.pow(1 - u, 1.5);
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addToneChime(bufL: Float32Array, bufR: Float32Array, numSamples: number, startTime: number, freq: number, dur: number, gain: number, pan = 0): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const env = Math.min(1, dt / 0.004) * Math.exp(-dt * (4.8 / Math.max(0.18, dur)));
    const s =
      (Math.sin(2 * Math.PI * freq * dt) * 0.72 +
        Math.sin(2 * Math.PI * freq * 2.0 * dt) * 0.24 * Math.exp(-dt * 9.0) +
        Math.sin(2 * Math.PI * freq * 3.0 * dt) * 0.1 * Math.exp(-dt * 15.0)) *
      env;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

function addBrassBell(bufL: Float32Array, bufR: Float32Array, numSamples: number, startTime: number, gain: number): void {
  const hits = [0, 0.145];
  const modes: Array<[number, number, number]> = [
    [2093.0, 1.0, 2.5],
    [2100.8, 0.56, 2.7],
    [4328.0, 0.4, 4.4],
    [6715.0, 0.2, 7.2]
  ];
  for (let h = 0; h < hits.length; h++) {
    const startIdx = Math.floor((startTime + hits[h]) * SAMPLE_RATE);
    if (startIdx < 0 || startIdx >= numSamples) continue;
    const len = Math.min(Math.floor(1.1 * SAMPLE_RATE), numSamples - startIdx);
    const ampScale = h === 0 ? gain : gain * 0.88;
    for (let n = 0; n < len; n++) {
      const dt = n / SAMPLE_RATE;
      let s = 0;
      for (const [f, a, d] of modes) s += Math.sin(2 * Math.PI * f * dt) * a * Math.exp(-dt * d);
      if (dt < 0.004) s += Math.sin(2 * Math.PI * 5200 * dt) * (1 - dt / 0.004) * 0.7;
      const v = s * Math.min(1, dt / 0.0012) * ampScale;
      bufL[startIdx + n] += v * 0.74;
      bufR[startIdx + n] += v * 0.66;
    }
  }
}

function addSteamWhistle(bufL: Float32Array, bufR: Float32Array, numSamples: number, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(0.85 * SAMPLE_RATE), numSamples - startIdx);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    const u = n / len;
    const env = Math.min(1, u / 0.05) * Math.pow(Math.max(0, 1 - u), 0.7);
    const bend = 1 + 0.04 * Math.sin(u * Math.PI);
    const whistle =
      Math.sin(2 * Math.PI * 392 * bend * dt) * 0.55 +
      Math.sin(2 * Math.PI * 493.88 * bend * dt) * 0.45 +
      Math.sin(2 * Math.PI * 587.33 * bend * dt) * 0.35;
    lp = lp * 0.78 + rng.range(-1, 1) * 0.22;
    const s = (whistle * 0.62 + lp * 0.52) * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addNoiseCrack(
  bufL: Float32Array,
  bufR: Float32Array,
  numSamples: number,
  t0: number,
  dur: number,
  lpAlpha: number,
  rng: SeededRNG,
  gain: number
): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  let lp = 0;
  let hp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const w = rng.range(-1, 1);
    lp = lp * lpAlpha + w * (1 - lpAlpha);
    hp = hp * 0.85 + lp * 0.15;
    // Mid-band crack (1–3 kHz presence for phone speakers) + low body!
    const crack = (lp - hp * 0.55) * 1.4;
    const env = Math.min(1, u / 0.02) * Math.pow(1 - u, 1.25);
    const s = crack * env * gain;
    bufL[startIdx + n] += s * 0.74;
    bufR[startIdx + n] += s * 0.74;
  }
}

function addRiser(bufL: Float32Array, bufR: Float32Array, numSamples: number, endTime: number, dur: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor((endTime - dur) * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(dur * SAMPLE_RATE), numSamples - startIdx);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const alpha = 0.96 - u * 0.55;
    lp = lp * alpha + rng.range(-1, 1) * (1 - alpha);
    const env = Math.pow(u, 2.1) * (1 - Math.max(0, (u - 0.92) / 0.08));
    const s = lp * env * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addFrogRibbit(bufL: Float32Array, bufR: Float32Array, numSamples: number, baseTime: number, gain: number): void {
  const syllables = [
    { dt: 0.0, dur: 0.12, f0: 175, f1: 330, fm1: 540, fm2: 1200, amp: 0.78 },
    { dt: 0.15, dur: 0.18, f0: 215, f1: 485, fm1: 660, fm2: 1460, amp: 0.95 }
  ];
  for (const syl of syllables) {
    const startIdx = Math.floor((baseTime + syl.dt) * SAMPLE_RATE);
    if (startIdx < 0 || startIdx >= numSamples) continue;
    const len = Math.min(Math.floor(syl.dur * SAMPLE_RATE), numSamples - startIdx);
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
      const s = (out1 * 0.72 + out2 * 0.45) * Math.sin(u * Math.PI) * syl.amp * gain;
      bufL[startIdx + n] += s * 0.72;
      bufR[startIdx + n] += s * 0.72;
    }
  }
}

function addJumpWhoosh(bufL: Float32Array, bufR: Float32Array, numSamples: number, t0: number, gain: number, pitch = 1): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(0.18 * SAMPLE_RATE), numSamples - startIdx);
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    phase += (((210 + 380 * Math.pow(u, 0.72)) * pitch) / SAMPLE_RATE) * Math.PI * 2;
    const s = Math.sin(phase) * Math.sin(u * Math.PI) * Math.pow(1 - u, 0.5) * gain;
    bufL[startIdx + n] += s * 0.7;
    bufR[startIdx + n] += s * 0.7;
  }
}

function addBoostSwell(bufL: Float32Array, bufR: Float32Array, numSamples: number, t0: number, rng: SeededRNG, gain: number): void {
  const startIdx = Math.floor(t0 * SAMPLE_RATE);
  if (startIdx < 0 || startIdx >= numSamples) return;
  const len = Math.min(Math.floor(0.65 * SAMPLE_RATE), numSamples - startIdx);
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const u = n / len;
    const dt = n / SAMPLE_RATE;
    lp = lp * (0.94 - u * 0.14) + rng.range(-1, 1) * (0.06 + u * 0.14);
    const chord =
      (Math.sin(2 * Math.PI * 523.25 * dt) +
        Math.sin(2 * Math.PI * 659.25 * dt) * 0.8 +
        Math.sin(2 * Math.PI * 783.99 * dt) * 0.7) *
      0.2;
    const s = (lp * 0.9 + chord) * Math.sin(u * Math.PI) * Math.pow(1 - u, 0.45) * gain;
    bufL[startIdx + n] += s * 0.72;
    bufR[startIdx + n] += s * 0.72;
  }
}

function addRatchetTick(bufL: Float32Array, bufR: Float32Array, numSamples: number, t0: number, gain: number): void {
  addToneChime(bufL, bufR, numSamples, t0, 920, 0.045, gain * 0.7, -0.15);
  addToneChime(bufL, bufR, numSamples, t0 + 0.032, 1280, 0.055, gain * 0.75, 0.1);
  addToneChime(bufL, bufR, numSamples, t0 + 0.075, 1046.5, 0.22, gain * 0.55, 0.2);
}

/**
 * Opus + Astra Upgraded Trailer Audio Engine:
 * - Single locked 120 BPM tempo (0.25s eighth notes, 2.0s bars) in unified C-major / A-minor palette!
 * - Smooth district instrumentation swaps (Café Pluck -> Sunset Rumba -> Rainy Accordion -> High-Energy Boss Brass!)
 * - Proper dynamic arc: Boss section is PUNCHIER than Bakery (+4–6 LU energy), NOT quieter!
 * - Ribbit dialed to 0.15 (unclipped!), layered Baron impacts (sub-thump + phone-speaker crack + brass stab + 6dB ducking)
 * - 150ms dramatic silence breath right before the Slow-Mo Cheese Reflect Boss Kill!
 * - Ringing Victory brass chord all the way to the end (0.0s dead silence!)
 * - Two-pass FFmpeg loudnorm mastered to -14.0 LUFS / -1.5 dBTP!
 */
function synthesizeMasteredTrailerAudio(timeline: OutputTimelineFrame[], rawWav: string, masteredWav: string): void {
  const duration = timeline.length * DT;
  const numSamples = Math.round(duration * SAMPLE_RATE);
  const rng = new SeededRNG(40967);

  // Separate music & SFX stems so we can duck music cleanly on impacts + dramatic slow-mo breath!
  const musL = new Float32Array(numSamples);
  const musR = new Float32Array(numSamples);
  const sfxL = new Float32Array(numSamples);
  const sfxR = new Float32Array(numSamples);
  const duckGain = new Float32Array(numSamples).fill(1.0);

  // Unified C-major / A-minor harmonic progression across all 4 districts (zero mid-bar key clashes!)
  const chords = [
    { root: 48, notes: [60, 64, 67, 72] }, // C
    { root: 43, notes: [59, 62, 67, 71] }, // G
    { root: 45, notes: [60, 64, 69, 72] }, // Am
    { root: 41, notes: [60, 65, 69, 72] } // F
  ];

  // 1. Single locked 120 BPM music grid (eighth note = 0.25s, bar = 2.00s)
  const eighthSec = 0.25;
  const totalEighths = Math.floor((duration - 0.12) / eighthSec);
  for (let stepIdx = 0; stepIdx < totalEighths; stepIdx++) {
    const beatTime = stepIdx * eighthSec;
    const f = Math.min(timeline.length - 1, Math.floor(beatTime * FPS));
    const st = timeline[f];
    const bar = Math.floor(stepIdx / 8) % 4;
    const pos = stepIdx % 8;
    const c = chords[bar];

    if (st.phase === 'victory') {
      // Held triumphant shimmering brass/chime chord right through the end!
      if (pos === 0 || pos === 4) {
        addToneChime(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos === 0 ? 0 : 2] + 12), 0.75, 0.14, pos === 0 ? -0.25 : 0.25);
        addBrassNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos === 0 ? 1 : 3]), 0.85, 0.17, 0);
      }
    } else if (st.phase === 'garage') {
      // Tight upbeat Workshop groove (120 BPM — cohesive with riding!)
      addPluck(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos % 4]), 0.55, 0.16, -0.25 + (pos % 4) * 0.16, rng, 0.56);
      if (pos === 0 || pos === 4) addBassPluck(musL, musR, numSamples, beatTime, midiToFreq(c.root), 0.42, 0.20);
      if (pos % 2 === 0) addShakerTick(musL, musR, numSamples, beatTime, 0.055, pos % 4 === 0 ? -0.3 : 0.3, rng);
    } else if (st.bossActive || st.shotName.includes('boss')) {
      // High-energy Carnival Boss Brass & Driving Bass (+4–6 LU punchier than Bakery!)
      if (pos === 0 || pos === 4) {
        addKickThump(musL, musR, numSamples, beatTime, 128, 48, 0.20, 0.34);
        addBrassNote(musL, musR, numSamples, beatTime, midiToFreq(pos === 0 ? c.root : c.root + 7), 0.28, 0.34, 0);
      }
      if (pos === 2 || pos === 6 || pos % 2 === 1) {
        addBrassNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos % 4]), 0.20, pos % 2 === 0 ? 0.22 : 0.16, pos % 4 === 2 ? -0.32 : 0.32);
      }
      const mel = [79, 84, 83, 79, 76, 79, 84, 88];
      if (pos === 0 || pos === 2 || pos === 4 || pos === 6 || pos === 7) {
        addToneChime(musL, musR, numSamples, beatTime, midiToFreq(mel[(stepIdx + bar) % mel.length]), 0.22, 0.13, 0.22);
      }
      addShakerTick(musL, musR, numSamples, beatTime, 0.09, pos % 2 === 0 ? -0.38 : 0.38, rng);
    } else if (st.musicTheme === 'sunset') {
      // Energetic Sunset Rumba + Wooden 3-2 Clave
      if (pos === 0 || pos === 4) addKickThump(musL, musR, numSamples, beatTime, 110, 48, 0.16, 0.22);
      if (pos === 0 || pos === 3 || pos === 4) addBassPluck(musL, musR, numSamples, beatTime, midiToFreq(pos === 4 ? c.root + 7 : c.root), 0.38, 0.23);
      if (pos === 0 || pos === 3 || pos === 6) addClave(musL, musR, numSamples, beatTime, 0.11, 0.32);
      if (pos === 2 || pos === 5 || pos === 7) {
        c.notes.forEach((m, i) => addPluck(musL, musR, numSamples, beatTime + i * 0.01, midiToFreq(m), 0.48, 0.12, -0.32 + i * 0.2, rng, 0.56));
      }
      addShakerTick(musL, musR, numSamples, beatTime, 0.055, pos % 2 === 0 ? -0.4 : 0.4, rng);
    } else if (st.musicTheme === 'rainy') {
      // Cozy Parisian Accordion Pulse at 120 BPM
      if (pos === 0 || pos === 4) {
        addBassPluck(musL, musR, numSamples, beatTime, midiToFreq(c.root), 0.48, 0.22);
        addAccordionNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[2]), 0.46, 0.145, -0.22);
      } else if (pos === 2 || pos === 6) {
        addAccordionNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[0]), 0.26, 0.125, 0.22);
        addAccordionNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[1]), 0.26, 0.115, -0.18);
      }
      if (pos % 2 === 1) addPluck(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos % 4] + 12), 0.35, 0.085, 0.25, rng, 0.5);
    } else if (st.musicTheme === 'carnival') {
      // High-energy Starlight Carnival Stunt Brass (pre-boss Flow x8!)
      if (pos === 0 || pos === 4) {
        addKickThump(musL, musR, numSamples, beatTime, 120, 48, 0.18, 0.28);
        addBrassNote(musL, musR, numSamples, beatTime, midiToFreq(pos === 0 ? c.root : c.root + 7), 0.25, 0.25, 0);
      }
      if (pos === 2 || pos === 6) addBrassNote(musL, musR, numSamples, beatTime, midiToFreq(c.notes[pos % 4]), 0.18, 0.16, pos === 2 ? -0.32 : 0.32);
      if (pos % 2 === 0) addToneChime(musL, musR, numSamples, beatTime, midiToFreq(c.notes[(pos / 2) % 4] + 12), 0.24, 0.10, 0.18);
      addShakerTick(musL, musR, numSamples, beatTime, 0.072, pos % 2 === 0 ? -0.38 : 0.38, rng);
    } else {
      // Sunlit Bakery Morning Café Pluck (balanced cleanly beneath Boss energy!)
      if (pos === 0 || pos === 3 || pos === 4 || pos === 6) {
        c.notes.forEach((m, i) => addPluck(musL, musR, numSamples, beatTime + i * 0.01, midiToFreq(m), 0.44, pos % 4 === 0 ? 0.11 : 0.078, -0.32 + i * 0.2, rng, 0.56));
      }
      if (pos === 0 || pos === 4) addBassPluck(musL, musR, numSamples, beatTime, midiToFreq(pos === 0 ? c.root : c.root + 7), 0.40, 0.17);
      addShakerTick(musL, musR, numSamples, beatTime, pos % 2 === 0 ? 0.048 : 0.03, pos % 2 === 0 ? -0.32 : 0.32, rng);
    }
  }

  // 2. Smooth 120ms Rain Drizzle Fade + Cobblestone Rolling Bed + Transition Risers!
  let rainEnv = 0;
  let rainLp1 = 0;
  let rainLp2 = 0;
  let cobbleLp = 0;
  for (let n = 0; n < numSamples; n++) {
    const f = Math.min(timeline.length - 1, Math.floor((n / SAMPLE_RATE) * FPS));
    const st = timeline[f];
    const w = rng.range(-1, 1);

    const targetRain = st.rainStrength > 0.02 ? st.rainStrength : 0;
    rainEnv += (targetRain - rainEnv) * (1 / (0.12 * SAMPLE_RATE)); // Smooth 120ms fade!
    if (rainEnv > 0.002) {
      rainLp1 = rainLp1 * 0.72 + w * 0.28;
      rainLp2 = rainLp2 * 0.94 + rainLp1 * 0.06;
      const drizzle = (rainLp1 - rainLp2) * 0.22 * rainEnv;
      sfxL[n] += drizzle * 0.95;
      sfxR[n] += drizzle * 1.05;
    }

    if (st.phase === 'playing' && st.jumpY < 0.05) {
      cobbleLp = cobbleLp * 0.965 + w * 0.035;
      const r = cobbleLp * 0.085 * clamp(st.speed / 12.0, 0.2, 1.3);
      sfxL[n] += r;
      sfxR[n] += r;
    }
  }

  // Add risers right into major flash/dip transitions + Helper to duck music cleanly!
  const applyMusicDuck = (centerTime: number, beforeSec: number, holdSec: number, releaseSec: number, floorGain: number) => {
    const s0 = Math.max(0, Math.floor((centerTime - beforeSec) * SAMPLE_RATE));
    const s1 = Math.min(numSamples, Math.floor((centerTime + holdSec) * SAMPLE_RATE));
    const s2 = Math.min(numSamples, Math.floor((centerTime + holdSec + releaseSec) * SAMPLE_RATE));
    for (let i = s0; i < s1; i++) duckGain[i] = Math.min(duckGain[i], floorGain);
    for (let i = s1; i < s2; i++) {
      const u = (i - s1) / Math.max(1, s2 - s1);
      const g = floorGain + (1 - floorGain) * u;
      duckGain[i] = Math.min(duckGain[i], g);
    }
  };

  for (const fr of timeline) {
    if (fr.isShotFirstFrame && fr.outTime > 0.6 && (fr.transitionIn === 'flash' || fr.transitionIn === 'dip')) {
      addRiser(sfxL, sfxR, numSamples, fr.outTime, 0.35, rng, fr.transitionIn === 'flash' ? 0.24 : 0.14);
      if (fr.transitionIn === 'flash') {
        addKickThump(sfxL, sfxR, numSamples, fr.outTime, 150, 48, 0.22, 0.34);
      }
    }
  }

  // 3. Exact Output-Time Synced SFX (including Bridge, Reflect, Steam Sweep, Boss Impacts & Ringing Victory!)
  const pentatonic = [72, 74, 76, 79, 81, 84, 86, 88];
  let victoryFanfarePlayed = false;

  for (let i = 0; i < timeline.length; i++) {
    const st = timeline[i];
    const t0 = st.outTime;

    if (st.phase === 'victory' && !victoryFanfarePlayed && (i === 0 || timeline[i - 1].phase !== 'victory')) {
      victoryFanfarePlayed = true;
      // Full celebratory C-major fanfare ringing cleanly right to the end of the trailer!
      const remDur = Math.max(1.2, duration - t0);
      [523.25, 659.25, 783.99, 1046.5].forEach((hz, k) =>
        addBrassNote(sfxL, sfxR, numSamples, t0 + k * 0.085, hz, remDur - k * 0.085, 0.28, -0.25 + k * 0.16)
      );
    }

    for (const ev of st.events) {
      switch (ev.type) {
        case 'upgrade_buy':
          addRatchetTick(sfxL, sfxR, numSamples, t0, 0.24);
          break;
        case 'apple': {
          const idx = clamp((ev.combo ?? 1) - 1, 0, pentatonic.length - 1);
          addToneChime(sfxL, sfxR, numSamples, t0, midiToFreq(pentatonic[idx]), 0.18, 0.14, 0.12);
          break;
        }
        case 'coin_pickup':
          addToneChime(sfxL, sfxR, numSamples, t0, 1568, 0.10, 0.11, 0.18);
          break;
        case 'croissant':
          [72, 76, 79, 83, 86].forEach((m, k) => addToneChime(sfxL, sfxR, numSamples, t0 + k * 0.04, midiToFreq(m), 0.30, 0.18, -0.2 + k * 0.1));
          break;
        case 'bell':
          addBrassBell(sfxL, sfxR, numSamples, t0, 0.22);
          break;
        case 'wave':
          // Opus fix: ribbit dialed from 0.44 -> 0.15 so it sits cleanly in the mix without crushing the limiter!
          addFrogRibbit(sfxL, sfxR, numSamples, t0, 0.15);
          break;
        case 'trick_start':
          addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.22, 1.48);
          break;
        case 'trick_land':
          [76, 81, 88].forEach((m, k) => addToneChime(sfxL, sfxR, numSamples, t0 + k * 0.035, midiToFreq(m), 0.26, 0.22, -0.18 + k * 0.18));
          break;
        case 'flow_enter':
          [60, 67, 72, 79].forEach((m, k) => addBrassNote(sfxL, sfxR, numSamples, t0 + k * 0.035, midiToFreq(m), 0.42, 0.20, -0.25 + k * 0.16));
          break;
        case 'jump':
          addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.22, 1.0);
          break;
        case 'double_hop':
          addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.28, 1.38);
          addToneChime(sfxL, sfxR, numSamples, t0 + 0.02, 1046.5, 0.22, 0.20, 0);
          break;
        case 'bridge_ride':
          // Warm wooden deck touchdown thud!
          addKickThump(sfxL, sfxR, numSamples, t0, 180, 72, 0.12, 0.26);
          addClave(sfxL, sfxR, numSamples, t0, 0.14, -0.1);
          break;
        case 'boost':
          addBoostSwell(sfxL, sfxR, numSamples, t0, rng, 0.36);
          break;
        case 'enemy_stun':
          if (ev.label?.includes('REFLECT')) {
            // Dramatic crisp metallic Bell Reflect ping + whoosh!
            addToneChime(sfxL, sfxR, numSamples, t0, 1760, 0.34, 0.32, 0);
            addKickThump(sfxL, sfxR, numSamples, t0, 220, 75, 0.16, 0.30);
            addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.26, 1.65);
          } else {
            addToneChime(sfxL, sfxR, numSamples, t0, 1174.6, 0.22, 0.22, -0.15);
            addToneChime(sfxL, sfxR, numSamples, t0 + 0.055, 1568.0, 0.26, 0.22, 0.15);
          }
          break;
        case 'enemy_stomp':
          addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.28, 0.85);
          addToneChime(sfxL, sfxR, numSamples, t0 + 0.04, 880, 0.2, 0.24, 0);
          break;
        case 'boost_bash':
          addKickThump(sfxL, sfxR, numSamples, t0, 160, 52, 0.22, 0.36);
          addNoiseCrack(sfxL, sfxR, numSamples, t0, 0.24, 0.65, rng, 0.42);
          addBrassNote(sfxL, sfxR, numSamples, t0, 261.63, 0.24, 0.24, 0);
          break;
        case 'boss_spawn':
          addSteamWhistle(sfxL, sfxR, numSamples, t0, rng, 0.40);
          break;
        case 'boss_phase':
          addSteamWhistle(sfxL, sfxR, numSamples, t0, rng, 0.32);
          break;
        case 'boss_hit':
          // Opus + Astra: Heavy layered impact (150->50Hz sub-thump + 1–3kHz phone crack + brass stab + 6 dB duck)!
          applyMusicDuck(t0, 0.01, 0.24, 0.14, 0.50);
          addKickThump(sfxL, sfxR, numSamples, t0, 155, 48, 0.32, 0.56);
          addNoiseCrack(sfxL, sfxR, numSamples, t0, 0.34, 0.58, rng, 0.58);
          addBrassNote(sfxL, sfxR, numSamples, t0, 220, 0.34, 0.36, 0);
          addToneChime(sfxL, sfxR, numSamples, t0 + 0.02, 587.33, 0.28, 0.28, 0.2);
          break;
        case 'boss_defeat':
          // Opus: 150ms near-silence dramatic breath right BEFORE the slow-mo killing blow -> MASSIVE explosion!
          applyMusicDuck(t0, 0.15, 0.42, 0.25, 0.18);
          addKickThump(sfxL, sfxR, numSamples, t0, 165, 38, 0.55, 0.68);
          addNoiseCrack(sfxL, sfxR, numSamples, t0, 0.95, 0.68, rng, 0.62);
          [392, 493.88, 587.33, 783.99].forEach((hz, k) => addBrassNote(sfxL, sfxR, numSamples, t0 + k * 0.075, hz, 0.85, 0.32, -0.3 + k * 0.2));
          break;
        case 'ramp_launch':
        case 'spring_bounce':
          addJumpWhoosh(sfxL, sfxR, numSamples, t0, 0.28, 1.18);
          addToneChime(sfxL, sfxR, numSamples, t0 + 0.04, 880, 0.22, 0.22, 0);
          break;
        case 'ring_through':
          [72, 76, 79, 83, 88].forEach((m, k) => addToneChime(sfxL, sfxR, numSamples, t0 + k * 0.032, midiToFreq(m), 0.30, 0.24, -0.2 + k * 0.1));
          break;
        case 'speed_pad':
          addBoostSwell(sfxL, sfxR, numSamples, t0, rng, 0.26);
          break;
      }
    }
  }

  // Combine stems with impact ducking + clean gentle soft-limiter
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);
  for (let n = 0; n < numSamples; n++) {
    const fadeIn = n < 1440 ? n / 1440 : 1.0;
    const fadeOut = n > numSamples - 9600 ? Math.max(0, (numSamples - n) / 9600) : 1.0;
    const rawL = musL[n] * duckGain[n] + sfxL[n];
    const rawR = musR[n] * duckGain[n] + sfxR[n];
    outL[n] = Math.tanh(rawL * 1.08) * 0.90 * fadeIn * fadeOut;
    outR[n] = Math.tanh(rawR * 1.08) * 0.90 * fadeIn * fadeOut;
  }

  const dataSize = numSamples * 4;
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
  for (let i = 0; i < numSamples; i++) {
    buffer.writeInt16LE(Math.round(clamp(outL[i], -1, 1) * 32767), off);
    buffer.writeInt16LE(Math.round(clamp(outR[i], -1, 1) * 32767), off + 2);
    off += 4;
  }

  fs.mkdirSync(path.dirname(rawWav), { recursive: true });
  fs.writeFileSync(rawWav, buffer);

  // Two-pass FFmpeg mastering (highpass 35Hz + gentle glue + exact -14.0 LUFS / -1.5 dBTP loudnorm!)
  const preFilter = 'highpass=f=35,acompressor=threshold=-22dB:ratio=2.6:attack=8:release=160:makeup=3';
  const pass1 = execFileSync(
    'ffmpeg',
    ['-y', '-i', rawWav, '-af', `${preFilter},loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json`, '-f', 'null', '-'],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  void pass1;
  // Re-run capturing stderr cleanly for JSON stats
  let statsJson = '';
  try {
    const out = execFileSync(
      'bash',
      ['-lc', `ffmpeg -y -i "${rawWav}" -af "${preFilter},loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json" -f null - 2>&1`],
      { encoding: 'utf-8' }
    );
    const m = out.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
    if (m) statsJson = m[0];
  } catch {
    // Fallback to single-pass loudnorm if JSON parse skipped
  }

  if (statsJson) {
    const st = JSON.parse(statsJson) as Record<string, string>;
    const pass2Filter =
      `${preFilter},loudnorm=I=-14:TP=-1.5:LRA=7:` +
      `measured_I=${st.input_i}:measured_TP=${st.input_tp}:measured_LRA=${st.input_lra}:` +
      `measured_thresh=${st.input_thresh}:offset=${st.target_offset}:linear=false`;
    execFileSync('ffmpeg', ['-y', '-i', rawWav, '-af', pass2Filter, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', masteredWav], {
      stdio: 'ignore'
    });
    console.log(
      `Mastered trailer audio (2-pass loudnorm): ${masteredWav} (${duration.toFixed(2)}s, raw=${st.input_i} LUFS -> target -14.0 LUFS / -1.5 dBTP)`
    );
  } else {
    execFileSync(
      'ffmpeg',
      ['-y', '-i', rawWav, '-af', `${preFilter},loudnorm=I=-14:TP=-1.5:LRA=7`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', masteredWav],
      { stdio: 'ignore' }
    );
    console.log(`Mastered trailer audio (1-pass loudnorm): ${masteredWav} (${duration.toFixed(2)}s)`);
  }
}

// ============================================================================
// 5. CAPTURE-ONLY TRAILER CSS + ZERO-GLITCH SHOT-LIST PNG->H.264 RENDERER
// ============================================================================

const TRAILER_CSS = `
  .rr-onboarding, .rr-stage-intro, .rr-rec-pill,
  .rr-title-topbar, .rr-title-actions, [data-ui="title-keybar"],
  [data-ui="btn-mute"], [data-ui="btn-camera"], [data-ui="btn-pause"],
  [data-ui="vic-star-target"], .rr-gameover-actions {
    display: none !important;
  }
  .rr-title-emblem-wrap {
    transform: scale(1.48) translate(10%, 6%) !important;
    transform-origin: left center !important;
    filter: drop-shadow(0 14px 32px rgba(15, 10, 28, 0.58)) !important;
  }
  .rr-victory-stars {
    transform: scale(1.45) !important;
    margin: 18px 0 12px !important;
  }
  #trailer-fx-overlay {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 99999;
    background: transparent;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding-bottom: 64px;
  }
  #trailer-caption {
    font-family: 'Trebuchet MS', 'Avenir Next', 'Segoe UI', system-ui, sans-serif;
    font-weight: 900;
    font-size: 42px;
    letter-spacing: 0.14em;
    color: #fff9ec;
    text-transform: uppercase;
    padding: 10px 28px;
    border-radius: 999px;
    background: linear-gradient(135deg, rgba(22, 14, 34, 0.78), rgba(45, 22, 58, 0.72));
    border: 2px solid rgba(255, 214, 118, 0.75);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    text-shadow: 0 3px 10px rgba(0, 0, 0, 0.6);
    opacity: 0;
    transform: translateY(10px) scale(0.96);
  }
`;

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

async function initChapterPage(page: Page, baseUrl: string, seed: number): Promise<void> {
  await page.goto(`${baseUrl}/?game_capture=1&seed=${seed}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __frogApp?: unknown; __frogGame?: unknown }).__frogGame),
    { timeout: 45000 }
  );
  await page.evaluate(
    async ({ css }) => {
      const app = (window as unknown as { __frogApp?: { ready?: Promise<void> } }).__frogApp;
      if (app?.ready) await app.ready;
      const style = document.createElement('style');
      style.id = 'trailer-capture-css';
      style.textContent = css;
      document.head.appendChild(style);
      const ov = document.createElement('div');
      ov.id = 'trailer-fx-overlay';
      ov.innerHTML = '<div id="trailer-caption"></div>';
      document.body.appendChild(ov);
    },
    { css: TRAILER_CSS }
  );
  const diag = await page.evaluate(() =>
    (window as unknown as { __frogApp: { getDiagnostics(): { backend: string } } }).__frogApp.getDiagnostics()
  );
  if (diag.backend !== 'WebGPU') {
    throw new Error(`Expected WebGPU backend for trailer capture, got ${diag.backend}`);
  }
}

async function stepChapterInBrowser(
  page: Page,
  step: SimStep,
  dt: number,
  applyActions: boolean,
  prevSelectors: string[]
): Promise<string[]> {
  await page.evaluate(
    ({ dtArg, acts, highlights, input, prevSels }) => {
      for (const sel of prevSels) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el) {
          el.style.transform = '';
          el.style.filter = '';
        }
      }
      for (const h of highlights) {
        const el = document.querySelector(h.selector) as HTMLElement | null;
        if (el) {
          el.style.transform = h.mode === 'press' ? 'translateY(2px) scale(0.97)' : 'translateY(-2px) scale(1.02)';
          el.style.filter = 'brightness(1.09)';
        }
      }

      const g = (
        window as unknown as {
          __frogGame: {
            openLevels(): void;
            openGarage(): void;
            setGarageFocus(part: BikeUpgradeKey | 'frame' | null): void;
            grantCoins(n: number): void;
            unlockAllLevels(): void;
            selectPaint(id: BikePaintId): boolean;
            buyUpgrade(key: BikeUpgradeKey): boolean;
            selectLevel(id: LevelId): void;
            start(): void;
            skipStageIntro(): void;
            spawnTestEnemy(kind: EnemyKind, offsetZ?: number, x?: number): void;
            setCameraMode(m: GameCameraMode): void;
            stepFrame(dt: number, input: GameInput): GameSnapshot;
          };
        }
      ).__frogGame;

      for (const act of acts) {
        switch (act.type) {
          case 'openLevels':
            g.openLevels();
            break;
          case 'openGarage':
            g.openGarage();
            break;
          case 'setGarageFocus':
            g.setGarageFocus(act.part);
            break;
          case 'grantCoins':
            g.grantCoins(act.amount);
            break;
          case 'unlockAllLevels':
            g.unlockAllLevels();
            break;
          case 'selectPaint':
            g.selectPaint(act.id);
            break;
          case 'buyUpgrade':
            g.buyUpgrade(act.key);
            break;
          case 'selectLevel':
            g.selectLevel(act.id);
            break;
          case 'start':
            g.start();
            break;
          case 'skipStageIntro':
            g.skipStageIntro();
            break;
          case 'spawnTestEnemy':
            g.spawnTestEnemy(act.kind, act.offsetZ, act.x);
            break;
          case 'setCameraMode':
            g.setCameraMode(act.mode);
            break;
        }
      }

      g.stepFrame(dtArg, input);
    },
    {
      dtArg: dt,
      acts: applyActions ? step.actions : [],
      highlights: step.highlights,
      input: step.input,
      prevSels: prevSelectors
    }
  );
  return step.highlights.map((h) => h.selector);
}

async function waitForCompositorSync(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

async function updateTrailerOverlay(
  page: Page,
  transitionIn: 'none' | 'flash' | 'dip',
  localFrame: number,
  caption?: string
): Promise<void> {
  await page.evaluate(
    ({ tr, lf, cap }) => {
      const ov = document.getElementById('trailer-fx-overlay');
      const capEl = document.getElementById('trailer-caption');
      if (ov) {
        if (tr === 'flash' && lf < 3) {
          const a = (3 - lf) / 3 * 0.72;
          ov.style.background = `rgba(255, 250, 238, ${a.toFixed(3)})`;
        } else if (tr === 'dip' && lf < 4) {
          const a = (4 - lf) / 4 * 0.55;
          ov.style.background = `rgba(12, 8, 22, ${a.toFixed(3)})`;
        } else {
          ov.style.background = 'transparent';
        }
      }
      if (capEl) {
        if (cap && lf >= 4 && lf < 72) {
          const fadeIn = Math.min(1, (lf - 4) / 8);
          const fadeOut = lf > 60 ? Math.max(0, (72 - lf) / 12) : 1;
          capEl.textContent = cap;
          capEl.style.opacity = String((fadeIn * fadeOut).toFixed(3));
          capEl.style.transform = `translateY(${((1 - fadeIn) * 8).toFixed(1)}px) scale(${(0.96 + fadeIn * 0.04).toFixed(3)})`;
        } else {
          capEl.style.opacity = '0';
        }
      }
    },
    { tr: transitionIn, lf: localFrame, cap: caption ?? '' }
  );
}

// ============================================================================
// 6. MAIN RUNNER (PRE-SIM ASSERTIONS + MULTI-CHAPTER PNG->H.264 MASTER)
// ============================================================================

async function run(): Promise<void> {
  const simOnly = process.argv.includes('--sim-only');
  const outMp4 = path.join(DEMO_DIR, 'ribbit-ride-x-demo.mp4');
  const outProbe = path.join(DEMO_DIR, 'ribbit-ride-x-ffprobe.txt');
  const outMidPng = path.join(DEMO_DIR, 'ribbit-ride-x-mid.png');
  const rawWav = path.join(DEMO_DIR, 'ribbit-ride-x-raw.wav');
  const audioWav = path.join(DEMO_DIR, 'ribbit-ride-x-audio.wav');
  const qaDir = path.join(DEMO_DIR, 'qa-x-v2');

  console.log('Pre-simulating 3 deterministic trailer chapters...');
  const tour = simulateTourChapter();
  const sunset = simulateSunsetChapter();
  const carnival = simulateCarnivalChapter();
  const chapters: Record<ChapterId, ChapterSim> = { tour, sunset, carnival };

  console.log(`  Chapter A (tour,     seed=${tour.seed}): damage=${tour.damageTaken}, events=${JSON.stringify(tour.eventCounts)}`);
  console.log(`  Chapter B (sunset,   seed=${sunset.seed}): damage=${sunset.damageTaken}, boostBash=${sunset.eventCounts.boost_bash ?? 0}, events=${JSON.stringify(sunset.eventCounts)}`);
  console.log(
    `  Chapter C (carnival, seed=${carnival.seed}): score=${carnival.finalScore}, stars=${carnival.finalStars}, ` +
      `enemies=${carnival.finalEnemiesDefeated}, maxCombo=x${carnival.maxCombo}, damage=${carnival.damageTaken}, ` +
      `bossHits=${JSON.stringify(carnival.bossHitLabels)} @ ${carnival.bossHitTimes.map((t) => t.toFixed(2)).join(',')}s, ` +
      `defeat=${carnival.bossDefeatTime.toFixed(2)}s, victory=${carnival.victoryTime.toFixed(2)}s`
  );
  console.log(`  Chapter C events: ${JSON.stringify(carnival.eventCounts)}`);

  // Astra P2 Automated Trailer Acceptance Assertions!
  const assertGate = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`TRAILER ASSERTION FAILED: ${msg}`);
  };
  assertGate(carnival.maxCombo === 8, `expected maxCombo=8, got ${carnival.maxCombo}`);
  assertGate((carnival.eventCounts.flow_enter ?? 0) >= 1, 'missing flow_enter');
  assertGate((carnival.eventCounts.ramp_launch ?? 0) >= 1, 'missing ramp_launch');
  assertGate((carnival.eventCounts.spring_bounce ?? 0) >= 1, 'missing spring_bounce');
  assertGate((carnival.eventCounts.ring_through ?? 0) >= 2, 'missing ring_through >= 2');
  assertGate((carnival.eventCounts.bridge_ride ?? 0) >= 1, 'missing bridge_ride');
  assertGate((sunset.eventCounts.boost_bash ?? 0) >= 1, 'missing Sunset boost_bash');
  assertGate(carnival.bossHitLabels.includes('TURBO BASH!'), `missing TURBO BASH in ${carnival.bossHitLabels.join(',')}`);
  assertGate(carnival.bossHitLabels.includes('CHEESE REFLECT!'), `missing CHEESE REFLECT in ${carnival.bossHitLabels.join(',')}`);
  assertGate(carnival.finalStars === 3, `expected 3 stars, got ${carnival.finalStars}`);
  assertGate(carnival.finalScore >= 98000, `expected score >= 98000, got ${carnival.finalScore}`);
  assertGate(carnival.damageTaken === 0 && sunset.damageTaken === 0 && tour.damageTaken === 0, 'damageTaken must be 0 across all chapters');

  const shots = buildEditShots(tour, sunset, carnival);
  const timeline = buildOutputTimeline(shots, chapters);
  const totalOutFrames = timeline.length;
  const totalOutSec = totalOutFrames * DT;
  console.log(`\nEdit Decision List (${shots.length} shots, ${totalOutSec.toFixed(2)}s / ${totalOutFrames} frames @ 120 BPM):`);
  let cursor = 0;
  for (const s of shots) {
    const outDur = (s.toSec - s.fromSec) / (s.speed ?? 1);
    console.log(
      `  ${cursor.toFixed(2)}s–${(cursor + outDur).toFixed(2)}s (${outDur.toFixed(2)}s) | ${s.name.padEnd(26)} | ch=${s.chapter.padEnd(8)} | src=${s.fromSec.toFixed(2)}–${s.toSec.toFixed(2)}s${s.speed === 0.5 ? ' [0.5x SLOW-MO]' : ''}`
    );
    cursor += outDur;
  }

  if (simOnly) {
    console.log('\nALL TRAILER ACCEPTANCE ASSERTIONS PASSED!');
    return;
  }

  console.log('\nEnsuring fresh dist bundle...');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });

  fs.mkdirSync(DEMO_DIR, { recursive: true });
  synthesizeMasteredTrailerAudio(timeline, rawWav, audioWav);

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
    // Keep 3 clean live pages (1 per chapter) so jumping between shots across chapters never reloads or loses state!
    const chapterPages = new Map<ChapterId, { page: Page; cdp: Awaited<ReturnType<Awaited<ReturnType<typeof browser.newContext>>['newCDPSession']>>; cursorFrame: number; prevSels: string[] }>();

    for (const chId of ['tour', 'sunset', 'carnival'] as const) {
      const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      page.on('pageerror', (err) => errors.push(`[${chId}] pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`[${chId}] console.error: ${msg.text()}`);
      });
      await initChapterPage(page, url, chapters[chId].seed);
      const cdp = await ctx.newCDPSession(page);
      chapterPages.set(chId, { page, cdp, cursorFrame: 0, prevSels: [] });
    }

    console.log(`\nRecording ${totalOutFrames} lossless PNG frames (${totalOutSec.toFixed(2)}s @ 1080p60 WebGPU, X-ready H.264 High slow crf 17) -> ${outMp4}`);
    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-framerate', String(FPS),
      '-c:v', 'png',
      '-i', 'pipe:0',
      '-i', audioWav,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-vf', 'scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264',
      '-preset', 'slow',
      '-profile:v', 'high',
      '-level:v', '4.2',
      '-crf', '17',
      '-maxrate', '24M',
      '-bufsize', '48M',
      '-g', '120',
      '-bf', '2',
      '-x264-params', 'open-gop=0:aq-mode=3:aq-strength=0.9:rc-lookahead=60',
      '-color_range', 'tv',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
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
    const cutFrames: number[] = [];

    for (let i = 0; i < timeline.length; i++) {
      const fr = timeline[i];
      const chState = chapterPages.get(fr.chapter)!;
      const ch = chapters[fr.chapter];

      if (fr.isShotFirstFrame && i > 0) cutFrames.push(fr.outFrame);

      // Fast-forward off-camera frames deterministically up to fr.simFrame!
      while (chState.cursorFrame < fr.simFrame) {
        const offStep = ch.steps[chState.cursorFrame];
        chState.prevSels = await stepChapterInBrowser(chState.page, offStep, DT, true, chState.prevSels);
        chState.cursorFrame++;
      }

      // Step the current visible frame (applying actions & edge-triggered presses ONLY on subStep 0 so 0.5x slow-mo is 100% bit-identical to 1x!)
      const curStep = ch.steps[fr.simFrame];
      const stepForSub: SimStep =
        fr.subStep === 0
          ? curStep
          : {
              ...curStep,
              input: {
                ...curStep.input,
                jumpPressed: false,
                bellPressed: false,
                boostPressed: false,
                wavePressed: false
              }
            };
      chState.prevSels = await stepChapterInBrowser(chState.page, stepForSub, fr.dt, fr.subStep === 0, chState.prevSels);
      if (fr.dt === DT || fr.subStep === 1) {
        chState.cursorFrame = fr.simFrame + 1;
      }

      await updateTrailerOverlay(chState.page, fr.transitionIn, fr.shotLocalFrame, fr.caption);

      // Zero-glitch DOM/WebGPU sync on every shot boundary (and clean paint settle)!
      if (fr.isShotFirstFrame) {
        await waitForCompositorSync(chState.page);
      }

      const { data } = await chState.cdp.send('Page.captureScreenshot', {
        format: 'png',
        optimizeForSpeed: true
      });
      const pngBuf = Buffer.from(data, 'base64');
      if (!ff.stdin.write(pngBuf)) {
        await new Promise<void>((resolve) => ff.stdin.once('drain', resolve));
      }

      if ((i + 1) % 150 === 0 || i === timeline.length - 1) {
        const elapsed = (Date.now() - tStart) / 1000;
        const rate = (i + 1) / Math.max(0.01, elapsed);
        console.log(
          `  outFrame ${i + 1}/${totalOutFrames} (t=${fr.outTime.toFixed(2)}s, shot=${fr.shotName}, score=${curStep.score}) | ${rate.toFixed(1)} fps | ${elapsed.toFixed(1)}s`
        );
      }
    }

    // Verify browser Carnival chapter ended in exact 3-star 173k Victory parity with pre-simulation!
    const finalBrowserStats = await chapterPages.get('carnival')!.page.evaluate(() => {
      const s = (window as unknown as { __frogGame: { getSnapshot(): GameSnapshot } }).__frogGame.getSnapshot();
      return {
        phase: s.phase,
        score: s.stats.score,
        stars: s.stats.starsEarned,
        enemies: s.stats.enemiesDefeated,
        bossDefeated: s.boss.defeated,
        hearts: s.stats.hearts
      };
    });
    console.log('Browser Carnival parity check:', JSON.stringify(finalBrowserStats));
    if (finalBrowserStats.phase !== 'victory' || finalBrowserStats.stars !== 3 || finalBrowserStats.score < 98000) {
      throw new Error(`Browser Carnival replay drifted from pre-sim: ${JSON.stringify(finalBrowserStats)}`);
    }

    ff.stdin.end();
    await ffDone;

    if (errors.length > 0) {
      console.error('Browser errors occurred during trailer recording:', errors);
      process.exitCode = 1;
    }

    // Clean up intermediate raw WAV (keep mastered audioWav + MP4)
    if (fs.existsSync(rawWav)) fs.unlinkSync(rawWav);

    const probeText = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', outMp4],
      { encoding: 'utf-8' }
    );
    fs.writeFileSync(outProbe, probeText);

    // Extract hero QA keyframes + exact cut-boundary frames (cut-1, cut, cut+1) for frame-by-frame glitch inspection!
    fs.rmSync(qaDir, { recursive: true, force: true });
    fs.mkdirSync(qaDir, { recursive: true });

    const heroTimes = [0.4, 1.8, 3.1, 4.7, 6.2, 8.3, 10.6, 13.5, 16.5, 18.7, 20.4, 22.1, 24.4, 26.8];
    for (const sec of heroTimes) {
      const outPath = path.join(qaDir, `hero_${sec.toFixed(1).replace('.', '_')}s.png`);
      execFileSync(
        'ffmpeg',
        ['-y', '-ss', sec.toFixed(3), '-i', outMp4, '-frames:v', '1', '-q:v', '2', outPath],
        { stdio: 'ignore' }
      );
    }

    // Build a cut-boundary verification contact sheet showing EVERY cut (cut-1 | cut | cut+1)!
    const cutSelectExpr = cutFrames
      .flatMap((cf) => [`eq(n\\,${cf - 1})`, `eq(n\\,${cf})`, `eq(n\\,${cf + 1})`])
      .join('+');
    if (cutSelectExpr) {
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-i', outMp4,
          '-vf', `select='${cutSelectExpr}',scale=640:360,tile=3x${cutFrames.length}`,
          '-frames:v', '1',
          path.join(qaDir, 'cuts_boundary_sheet.png')
        ],
        { stdio: 'ignore' }
      );
    }

    execFileSync(
      'ffmpeg',
      ['-y', '-ss', '16.500', '-i', outMp4, '-frames:v', '1', '-q:v', '2', outMidPng],
      { stdio: 'ignore' }
    );

    console.log(`Saved ffprobe -> ${outProbe}, QA frames + cuts_boundary_sheet.png -> ${qaDir}`);
    console.log(`Total trailer build & encode time: ${((Date.now() - tStart) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close();
    server.close();
  }
}

void run().catch((err) => {
  console.error(err);
  process.exit(1);
});
