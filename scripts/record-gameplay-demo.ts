/**
 * Ribbit Ride — long-form gameplay demo recorder.
 *
 * Five long, unbroken real-time takes (no slow motion, no flashes, no jump cuts):
 *   1. Title -> Bakery Morning      2. Bike Workshop      3. Sunset Canal Market
 *   4. Rainy Lantern Twilight       5. Starlight Carnival Flow -> Baron Bullfrog -> 3-star Victory
 *
 * Every take is a deterministic autopilot run: it is simulated in Node first, asserted, then the identical
 * inputs are replayed in headless Chrome (WebGPU) and captured frame by frame into FFmpeg.
 *
 *   npx tsx scripts/record-gameplay-demo.ts              full 1080p60 render + QA frames
 *   npx tsx scripts/record-gameplay-demo.ts --sim-only   simulate + assert + print the timeline (about 1 s)
 *   npx tsx scripts/record-gameplay-demo.ts --audio-only simulate + synthesize the soundtrack
 *   npx tsx scripts/record-gameplay-demo.ts --preview    1080p draft at 5 fps, for layout checks (writes *-preview.mp4)
 *   npx tsx scripts/record-gameplay-demo.ts --qa-only    re-extract QA frames from the existing MP4
 */
import { spawn, execFileSync, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { chromium, type CDPSession, type Page } from 'playwright';
import { createGameEngine } from '../src/game/state.ts';
import {
  BOOST_MIN_CHARGE,
  type BikePaintId,
  type BikeUpgradeKey,
  type GameEvent,
  type GameEventType,
  type GameInput,
  type GamePhase,
  type GameSnapshot,
  type LevelId,
  type MusicThemeId,
  type ObstacleItem
} from '../src/game/types.ts';
import { clamp, SeededRNG } from '../src/rng.ts';

const FPS = 60;
const DT = 1 / FPS;
const SAMPLE_RATE = 48000;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT, 'dist');
const DEMO_DIR = path.join(ROOT, 'demo');

// ============================================================================
// 1. TYPES
// ============================================================================

type ScriptAction =
  | { type: 'openGarage' }
  | { type: 'setGarageFocus'; part: BikeUpgradeKey | 'frame' | null }
  | { type: 'grantCoins'; amount: number }
  | { type: 'unlockAllLevels' }
  | { type: 'selectPaint'; id: BikePaintId }
  | { type: 'buyUpgrade'; key: BikeUpgradeKey }
  | { type: 'selectLevel'; id: LevelId }
  | { type: 'start' }
  | { type: 'skipStageIntro' };

/** The subset of the engine API that also exists on window.__frogGame, so one action list drives both. */
type ActionTarget = Pick<ReturnType<typeof createGameEngine>, ScriptAction['type']>;

export interface SimStep {
  time: number;
  actions: ScriptAction[];
  input: GameInput;
  phase: GamePhase;
  musicTheme: MusicThemeId;
  rainStrength: number;
  bossActive: boolean;
  bossPhase: 1 | 2 | 3;
  bossDefeated: boolean;
  bossAiState: string;
  x: number;
  z: number;
  steer: number;
  speed: number;
  jumpY: number;
  boostActive: number;
  score: number;
  stars: number;
  combo: number;
  flowActive: boolean;
  events: GameEvent[];
}

export type RunId = 'bakery' | 'sunset' | 'rainy' | 'carnival';

/** One engine instance / browser page: a seed, its scripted menu actions and its autopilot tuning. */
export interface RunSpec {
  id: RunId;
  seed: number;
  totalSec: number;
  script: Map<number, ScriptAction[]>;
  pilot: PilotConfig;
}

export interface RunSim {
  spec: RunSpec;
  steps: SimStep[];
}

export interface PilotConfig {
  /** Lateral cruise speed ceiling (m/s) and position gain (1/s) of the steering controller. */
  latSpeed: number;
  gain: number;
  /** How much the rider enjoys hopping a crate (score) versus steering around it. */
  hopLove: number;
  /** Score advantage a new line must have before the rider changes their mind. */
  commit: number;
  /** Minimum seconds between two bell rings outside the boss fight. */
  bellGap: number;
  /** Earliest engine time at which Turbo Boost may be used (Infinity = never before the boss). */
  boostFrom: number;
  /** Engine time from which one flat double-hop + aerial trick is performed when the road ahead is clear. */
  doubleHopFrom: number;
  /** Amplitude (m) and period (s) of the relaxed weave on empty road. */
  weave: number;
  weavePeriod: number;
  /** Extra attraction to puddles while carving (hydroplane skims on wet cobbles). */
  skimLove: number;
}

// ============================================================================
// 2. AUTOPILOT — lookahead line choice + smooth S-curve steering (reads like a relaxed, skilled player)
// ============================================================================

const LINES = [-1.95, -1.56, -1.3, -0.9, -0.45, 0, 0.45, 0.9, 1.3, 1.56, 1.95];
const SOLID = new Set(['crate', 'barrel', 'sign', 'cart']);
const SMASHABLE = new Set(['crate', 'barrel', 'sign']);

const IDLE_INPUT: Readonly<GameInput> = {
  steerLeft: false,
  steerRight: false,
  steerAxis: 0,
  jumpPressed: false,
  bellPressed: false,
  boostPressed: false,
  wavePressed: false
};

export class Pilot {
  private targetX = 0;
  private axis = 0;
  private lastSwitch = -9;
  private lastJump = -9;
  private lastBell = -9;
  private lastTrick = -9;
  private queuedHop = -1;
  private queuedTrick = -1;
  private didDoubleHop = false;
  private startedAt = 0;

  constructor(private readonly cfg: PilotConfig) {}

  reset(t: number): void {
    this.startedAt = t;
    this.targetX = 0;
    this.axis = 0;
    this.lastSwitch = this.lastJump = this.lastBell = this.lastTrick = -9;
    this.queuedHop = this.queuedTrick = -1;
  }

  /** Where the bike will be laterally after `tau` seconds if it commits to `line` now. */
  private lateralAt(bx: number, line: number, tau: number): number {
    const v = this.cfg.latSpeed;
    const k = this.cfg.gain;
    const d = line - bx;
    const lag = Math.max(0, tau - 0.07);
    const far = Math.abs(d) - v / k;
    if (far <= 0) return line - d * Math.exp(-k * lag);
    const tFar = far / v;
    if (lag <= tFar) return bx + Math.sign(d) * v * lag;
    return line - Math.sign(d) * (v / k) * Math.exp(-k * (lag - tFar));
  }

  private scoreLine(line: number, s: GameSnapshot): number {
    const { x: bx, z: bz } = s.kinematics;
    const vz = Math.max(4, s.stats.speed);
    const boosting = s.stats.boostActive > 0.12;
    const flying = s.jumpY > 0.4;
    let score = -Math.abs(line - bx) * 1.6 - Math.max(0, Math.abs(line) - 1.6) * 6;

    for (const ob of s.obstacles) {
      if (ob.hit) continue;
      const dz = ob.z - bz;
      const reach = ob.kind === 'bridge' ? ob.radiusZ : 0;
      if (dz < -reach - 0.4 || dz > 30) continue;
      const tau = Math.max(0, dz - reach) / vz;
      const lat = Math.abs(this.lateralAt(bx, line, tau) - ob.x);
      const near = Math.max(0.2, 1 - dz / 32);

      if (ob.kind === 'ramp' || ob.kind === 'spring') {
        if (dz > 0.3 && lat < 0.75) score += 46 * near * (1 - lat / 1.1);
      } else if (ob.kind === 'bridge') {
        if (lat < 0.9 && (flying || s.jumpY > 0.2)) score += 90 * (1 - lat / 1.0);
      } else if (ob.kind === 'ring') {
        if (dz > 0 && lat < 0.8) score += (flying ? 60 : 6) * near * (1 - lat / 0.9);
      } else if (ob.kind === 'boost_pad') {
        if (dz > 0 && lat < 0.7) score += 14 * near;
      } else if (ob.kind === 'puddle') {
        if (dz > 0 && lat < ob.radiusX + 0.25 && !flying) score += this.cfg.skimLove * near;
      } else if (SOLID.has(ob.kind)) {
        const span = ob.radiusX + 0.46;
        if (boosting && SMASHABLE.has(ob.kind)) {
          if (dz > 0.4 && lat < 0.7) score += 85 * near * (1 - lat / 1.0);
          continue;
        }
        if (lat >= span) continue;
        if (flying && s.jumpY > ob.height + 0.2 && tau < 0.25) continue;
        const hoppable = ob.kind !== 'cart' && tau > 0.45 && s.jumpY < 0.05;
        score -= hoppable ? 34 - this.cfg.hopLove : 120 * (1.2 - lat / (span + 0.2));
      }
    }

    for (const e of s.enemies) {
      if (e.state === 'defeated' || e.state === 'stunned') continue;
      const dz = e.z - bz;
      if (dz < -0.8 || dz > 26) continue;
      const tau = Math.max(0, dz) / Math.max(3, vz - e.vz);
      if (tau > 2.2) continue;
      const ex = e.kind === 'gull' ? e.targetX : clamp(e.x + e.vx * Math.min(tau, 0.8), -2.2, 2.2);
      const lat = Math.abs(this.lateralAt(bx, line, tau) - ex);
      if (boosting && !e.reinforced) {
        if (lat < 0.9) score += 55 * (1 - lat / 1.1);
      } else if (lat < e.radiusX + 0.62) {
        score -= 95 * (1.2 - lat / (e.radiusX + 0.8));
      }
    }

    for (const c of s.collectibles) {
      if (c.collected) continue;
      const dz = c.z - bz;
      if (dz < 0.3 || dz > 24) continue;
      if (c.y > 1.25 && !flying) continue;
      const lat = Math.abs(this.lateralAt(bx, line, dz / vz) - c.x);
      if (lat < 0.8) score += (c.kind === 'croissant' ? 22 : 9) * Math.max(0.2, 1 - dz / 26) * (1 - lat / 1.0);
    }

    const b = s.boss;
    if (b.active && !b.defeated) {
      if (b.aiState === 'warning' || b.aiState === 'attack') {
        for (const lane of b.warningLanes) {
          const d = Math.abs(line - lane);
          if (d < 1.15) score -= (b.attackKind === 'steam_sweep' ? 170 : 105) * (1.2 - d / 1.2);
        }
      }
      if (s.stats.boostActive <= 0 && b.z - bz < 6 && b.aiState !== 'vulnerable' && Math.abs(line - b.x) < 1.45) {
        score -= 70;
      }
    }
    return score;
  }

  private pickLine(s: GameSnapshot, t: number): void {
    const b = s.boss;
    const bossFight = b.active && !b.defeated;
    if (bossFight && (b.aiState === 'recovery' || b.aiState === 'vulnerable')) {
      // Boiler opening: glide into the exposed lane and hold steady for the lock, unless a wheel still blocks it.
      let line = b.counterTargetX ?? b.x;
      const { x: bx, z: bz } = s.kinematics;
      for (const e of s.enemies) {
        if (e.state === 'defeated' || e.state === 'stunned' || e.launched) continue;
        const dz = e.z - bz;
        if (dz > -0.6 && dz < 9 && Math.abs(e.x - line) < e.radiusX + 0.7) {
          line = Math.abs(bx - e.x) < e.radiusX + 0.7 ? (line > 0 ? line - 1.5 : line + 1.5) : bx;
          break;
        }
      }
      this.targetX = line;
      this.lastSwitch = t;
      return;
    }

    // Committed to an aerial route: stay centred on the Sky Bridge deck or the next hoop until it is behind us.
    const { x: bx, z: bz } = s.kinematics;
    if (s.jumpY > 0.45 || s.stats.speed < 1) {
      const route =
        s.obstacles.find((o) => o.kind === 'bridge' && Math.abs(o.x - bx) < 1.1 && bz > o.z - o.radiusZ - 9 && bz < o.z + o.radiusZ - 0.5) ??
        s.obstacles.find((o) => o.kind === 'ring' && !o.hit && Math.abs(o.x - bx) < 1.1 && o.z > bz && o.z < bz + 10);
      if (route) {
        this.targetX = route.x;
        this.lastSwitch = t;
        return;
      }
    }

    // Open road: relaxed weaving so the rider never sits frozen in one lane.
    const sight = bz + s.stats.speed * 1.5;
    const busy =
      s.obstacles.some((o) => !o.hit && o.z > bz && o.z < sight) ||
      s.enemies.some((e) => e.state !== 'defeated' && e.state !== 'stunned' && e.z > bz && e.z < sight + 3) ||
      s.collectibles.some((c) => !c.collected && c.z > bz && c.z < sight - 2);
    if (!busy && !bossFight) {
      this.targetX = this.cfg.weave * Math.sin(((t - this.startedAt) / this.cfg.weavePeriod) * Math.PI * 2);
      return;
    }

    const lines = [...LINES];
    for (const o of s.obstacles) {
      const wanted = o.kind === 'ramp' || o.kind === 'spring' || o.kind === 'boost_pad' || o.kind === 'puddle';
      if (wanted && !o.hit && o.z > bz && o.z < bz + 26) lines.push(o.x);
    }
    for (const c of s.collectibles) {
      if (!c.collected && c.y < 1.25 && c.z > bz + 1 && c.z < bz + 14) lines.push(clamp(c.x, -1.95, 1.95));
    }

    let best = this.targetX;
    let bestScore = -1e9;
    for (const line of lines) {
      const sc = this.scoreLine(line, s);
      if (sc > bestScore) {
        bestScore = sc;
        best = line;
      }
    }
    const held = this.scoreLine(this.targetX, s);
    const danger = held < -45;
    if (best !== this.targetX && (danger || (bestScore > held + this.cfg.commit && t - this.lastSwitch > 0.42))) {
      this.targetX = best;
      this.lastSwitch = t;
    }
  }

  private wantsHop(s: GameSnapshot): boolean {
    const { x: bx, z: bz } = s.kinematics;
    const vz = s.stats.speed;
    const vx = Math.sin(s.kinematics.yaw) * vz;
    const boosting = s.stats.boostActive > 0.25;
    for (const ob of s.obstacles) {
      if (ob.hit || !SOLID.has(ob.kind)) continue;
      if (boosting && SMASHABLE.has(ob.kind)) continue;
      const tau = (ob.z - bz) / vz;
      if (tau < 0.12 || tau > 0.36) continue;
      if (Math.abs(bx + vx * tau * 0.8 - ob.x) < ob.radiusX + 0.44) return true;
    }
    for (const e of s.enemies) {
      if (e.state === 'defeated' || e.state === 'stunned' || e.kind === 'gull') continue;
      if (boosting && !e.reinforced) continue;
      const tau = (e.z - bz) / Math.max(3, vz - e.vz);
      if (tau < 0.12 || tau > 0.34) continue;
      if (Math.abs(bx + vx * tau * 0.8 - (e.x + e.vx * tau)) < e.radiusX + 0.42) return true;
    }
    return false;
  }

  private roadClear(s: GameSnapshot, metres: number, halfWidth: number): boolean {
    const { x: bx, z: bz } = s.kinematics;
    const blocks = (x: number, z: number) => z - bz > 0 && z - bz < metres && Math.abs(x - bx) < halfWidth;
    return (
      !s.obstacles.some((o: ObstacleItem) => !o.hit && o.kind !== 'puddle' && blocks(o.x, o.z)) &&
      !s.enemies.some((e) => e.state !== 'defeated' && blocks(e.x, e.z))
    );
  }

  drive(s: GameSnapshot, t: number): GameInput {
    const input: GameInput = { ...IDLE_INPUT };
    const { x: bx, z: bz } = s.kinematics;
    const b = s.boss;
    const bossFight = b.active && !b.defeated;
    this.pickLine(s, t);

    // Phase 3: line up with the giant reinforced wheel so the bell can reflect it straight into the boiler.
    let gain = this.cfg.gain;
    let latSpeed = this.cfg.latSpeed;
    let reflecting = false;
    if (bossFight && b.phase === 3) {
      const wheel = s.enemies.find(
        (e) => e.kind === 'cheese' && e.reinforced && e.state === 'active' && e.z - bz > 1 && e.z - bz < 14
      );
      if (wheel) {
        reflecting = true;
        this.targetX = wheel.x;
        const dz = wheel.z - bz;
        if (s.stats.bellCooldown <= 0 && t - this.lastBell > 0.6 && dz > 1.4 && dz < 7.2 && Math.abs(wheel.x - bx) < 0.75) {
          input.bellPressed = true;
          this.lastBell = t;
        }
      }
    }
    if (bossFight) {
      gain *= 1.25;
      latSpeed *= 1.12;
    }

    // Smooth steering: proportional pull toward the chosen line, speed-limited, then slew-limited.
    const maxLat = 4.6 + 0.18 * Math.max(0, s.stats.speed - s.level.startSpeed);
    const wantVx = clamp((this.targetX - bx) * gain, -latSpeed, latSpeed);
    const wantAxis = clamp(-wantVx / maxLat, -1, 1);
    const maxStep = 7.5 * DT;
    this.axis += clamp(wantAxis - this.axis, -maxStep, maxStep);
    input.steerAxis = Math.abs(this.axis) < 0.02 ? 0 : this.axis;

    // Hops, double-hops and tricks.
    const grounded = s.jumpY <= 0.02;
    if (t >= this.queuedHop && this.queuedHop > 0) {
      input.jumpPressed = true;
      this.queuedHop = -1;
    } else if (grounded && t - this.lastJump > 0.75 && !reflecting) {
      if (this.wantsHop(s)) {
        input.jumpPressed = true;
        this.lastJump = t;
      } else if (!this.didDoubleHop && t >= this.cfg.doubleHopFrom && this.roadClear(s, 15, 1.3)) {
        input.jumpPressed = true;
        this.lastJump = t;
        this.didDoubleHop = true;
        this.queuedHop = t + 0.25;
        this.queuedTrick = t + 0.36;
      }
    }
    const vy = s.frogAction.jumpVy ?? 0;
    const bigAir = s.jumpY > 1.15 && vy > 1.5 && s.stats.activeTrickKind === 'none' && t - this.lastTrick > 1.1;
    if ((this.queuedTrick > 0 && t >= this.queuedTrick) || (bigAir && !bossFight && this.queuedTrick < 0)) {
      input.wavePressed = true;
      this.lastTrick = t;
      this.queuedTrick = -1;
    }

    // Sonic Brass Bell: one deliberate ring per threat.
    if (!bossFight && !b.defeated && s.stats.bellCooldown <= 0 && t - this.lastBell > this.cfg.bellGap) {
      const vz = s.stats.speed;
      const hit = s.enemies.some((e) => {
        if (e.state === 'defeated' || e.state === 'stunned') return false;
        const dz = e.z - bz;
        const tau = dz / Math.max(3, vz - e.vz);
        return dz > 2 && dz < s.level.startSpeed + 3 && tau < 1.0;
      });
      if (hit) {
        input.bellPressed = true;
        this.lastBell = t;
      }
    }

    // Turbo Boost: save it for a line of crates.
    const charged = s.stats.boostCharge >= BOOST_MIN_CHARGE && s.stats.boostActive <= 0 && s.stats.boostRecovery <= 0;
    if (charged && !bossFight && !b.defeated && t >= this.cfg.boostFrom && grounded) {
      const targets = s.obstacles.filter(
        (o) => !o.hit && SMASHABLE.has(o.kind) && o.z - bz > 5 && o.z - bz < 26 && Math.abs(o.x - bx) < 2.2
      ).length;
      if (targets >= 2) input.boostPressed = true;
    }

    // Boss counters: Phase 1 = Bell Blast, Phase 2 = Turbo Bash, Phase 3 = Bell again if the reflect was missed.
    // Strikes wait a beat after the boiler opens so the telegraph -> dodge -> lock -> strike rhythm stays readable.
    if (bossFight && b.aiState === 'vulnerable' && b.invulnTimer <= 0 && b.stateAge >= 0.38) {
      const locked = (b.counterLockTicks ?? 0) >= (b.counterLockRequired ?? 18);
      if (locked && Math.abs(b.x - bx) < 0.56) {
        if (b.phase === 2) {
          if (charged) input.boostPressed = true;
        } else if (b.phase === 1 && s.stats.bellCooldown <= 0 && t - this.lastBell > 0.6) {
          input.bellPressed = true;
          this.lastBell = t;
        }
      }
    }
    return input;
  }
}

// ============================================================================
// 3. DETERMINISTIC RUNS
// ============================================================================

function applyAction(target: ActionTarget, act: ScriptAction): void {
  switch (act.type) {
    case 'openGarage':
      target.openGarage();
      break;
    case 'setGarageFocus':
      target.setGarageFocus(act.part);
      break;
    case 'grantCoins':
      target.grantCoins(act.amount);
      break;
    case 'unlockAllLevels':
      target.unlockAllLevels();
      break;
    case 'selectPaint':
      target.selectPaint(act.id);
      break;
    case 'buyUpgrade':
      target.buyUpgrade(act.key);
      break;
    case 'selectLevel':
      target.selectLevel(act.id);
      break;
    case 'start':
      target.start();
      break;
    case 'skipStageIntro':
      target.skipStageIntro();
      break;
  }
}

function at(m: Map<number, ScriptAction[]>, sec: number, ...acts: ScriptAction[]): void {
  const f = Math.round(sec * FPS);
  m.set(f, [...(m.get(f) ?? []), ...acts]);
}

const PART_ORDER: readonly BikeUpgradeKey[] = ['drivetrain', 'suspension', 'bell', 'magnet', 'armor'];

function buyToMax(key: BikeUpgradeKey): ScriptAction[] {
  return [0, 1, 2].map(() => ({ type: 'buyUpgrade', key }) as const);
}

/** Off-camera copy of the Workshop build shown in take 2, so later stages ride the same maxed gold bike. */
function maxedGoldBike(m: Map<number, ScriptAction[]>, sec: number): void {
  at(
    m,
    sec,
    { type: 'grantCoins', amount: 7500 },
    { type: 'unlockAllLevels' },
    { type: 'openGarage' },
    { type: 'selectPaint', id: 'gold' },
    ...PART_ORDER.flatMap(buyToMax)
  );
}

export function simulateRun(spec: RunSpec): RunSim {
  const engine = createGameEngine(spec.seed);
  const pilot = new Pilot(spec.pilot);
  const steps: SimStep[] = [];
  const total = Math.round(spec.totalSec * FPS);
  for (let f = 0; f < total; f++) {
    const t = f * DT;
    const actions = spec.script.get(f) ?? [];
    for (const act of actions) {
      applyAction(engine, act);
      if (act.type === 'start') pilot.reset(t);
    }
    const pre = engine.getSnapshot();
    const input = pre.phase === 'playing' ? pilot.drive(pre, t) : { ...IDLE_INPUT };
    const s = engine.step(DT, input);
    steps.push({
      time: t,
      actions,
      input,
      phase: s.phase,
      musicTheme: s.activeTheme.musicTheme,
      rainStrength: s.activeTheme.rainStrength,
      bossActive: s.boss.active,
      bossPhase: s.boss.phase,
      bossDefeated: s.boss.defeated,
      bossAiState: s.boss.aiState,
      x: s.kinematics.x,
      z: s.kinematics.z,
      steer: s.kinematics.steer,
      speed: s.stats.speed,
      jumpY: s.jumpY,
      boostActive: s.stats.boostActive,
      score: s.stats.score,
      stars: s.stats.starsEarned,
      combo: s.stats.combo,
      flowActive: s.stats.flowActive,
      events: s.events.map((ev) => ({ ...ev }))
    });
  }
  return { spec, steps };
}

const BASE_PILOT = { boostFrom: Infinity, doubleHopFrom: Infinity, skimLove: 4 } as const;

/** Musical anchors: the title screen lasts exactly one bar of the opening theme (112 BPM). */
const TITLE_SEC = 128 / FPS;
const WORKSHOP_AT = 13.95;
/** Workshop clicks, seconds after the take starts: top to bottom through the parts list, then the gold paint. */
const WORKSHOP_CLICKS: ReadonlyArray<{ at: number; selector: string; actions: ScriptAction[] }> = [
  ...PART_ORDER.map((key, i) => ({
    at: 0.9 + i * 0.72,
    selector: `[data-upgrade-buy="${key}"]`,
    actions: buyToMax(key)
  })),
  { at: 4.72, selector: '[data-paint-id="gold"]', actions: [{ type: 'selectPaint', id: 'gold' }] }
];
const WORKSHOP_TAKE_AT = WORKSHOP_AT + 2 * DT;

function bakeryRun(): RunSpec {
  const script = new Map<number, ScriptAction[]>();
  at(script, TITLE_SEC, { type: 'selectLevel', id: 'bakery-morning' }, { type: 'start' });
  at(script, WORKSHOP_AT, { type: 'grantCoins', amount: 7500 }, { type: 'unlockAllLevels' }, { type: 'openGarage' });
  for (const c of WORKSHOP_CLICKS) at(script, WORKSHOP_TAKE_AT + c.at, ...c.actions);
  return {
    id: 'bakery',
    seed: 103245,
    totalSec: 21.5,
    script,
    pilot: { ...BASE_PILOT, latSpeed: 3.3, gain: 3.35, hopLove: 24.41, commit: 9.72, bellGap: 2.79, weave: 1.34, weavePeriod: 3.31 }
  };
}

function stageRun(id: RunId, level: LevelId, seed: number, totalSec: number, pilot: PilotConfig): RunSpec {
  const script = new Map<number, ScriptAction[]>();
  maxedGoldBike(script, 0);
  at(script, 2 * DT, { type: 'selectLevel', id: level }, { type: 'start' });
  return { id, seed, totalSec, script, pilot };
}

function buildRuns(): Record<RunId, RunSpec> {
  return {
    bakery: bakeryRun(),
    sunset: stageRun('sunset', 'sunset-market', 100988, 16.5, {
      latSpeed: 3.66, gain: 3.3, hopLove: 31.4, commit: 11.68, bellGap: 2.84, skimLove: 19.25,
      weave: 1.21, weavePeriod: 3.59, boostFrom: 8.48, doubleHopFrom: 5.94
    }),
    rainy: stageRun('rainy', 'rainy-twilight', 100051, 45, {
      latSpeed: 3.63, gain: 3.12, hopLove: 21.36, commit: 12.25, bellGap: 2.71, skimLove: 17.74,
      weave: 1.32, weavePeriod: 3.92, boostFrom: 4.77, doubleHopFrom: Infinity
    }),
    carnival: stageRun('carnival', 'carnival-night', 100335, 53, {
      latSpeed: 3.77, gain: 3.35, hopLove: 31.55, commit: 9.94, bellGap: 2.69, skimLove: 15.97,
      weave: 1.38, weavePeriod: 3.72, boostFrom: 7.02, doubleHopFrom: Infinity
    })
  };
}

// ============================================================================
// 4. EDIT: FIVE UNBROKEN TAKES JOINED BY SOFT DIPS
// ============================================================================

interface CursorKey {
  /** Seconds after the take starts. */
  at: number;
  /** Element to glide to, or a viewport position in [0..1]. */
  to: string | readonly [number, number];
  click?: boolean;
}

interface Take {
  name: string;
  run: RunId;
  from: number;
  to: number;
  /** Soft dip to dark plum at the head / tail of the take, in seconds. */
  fadeIn: number;
  fadeOut: number;
  caption?: { kicker: string; title: string };
  cursor?: CursorKey[];
  /** In-take menu transition (Play) softened with a short dip, seconds after the take starts. */
  dipAt?: number;
}

interface TimelineFrame {
  outTime: number;
  takeIndex: number;
  step: SimStep;
}

function firstEvent(sim: RunSim, type: GameEventType, after = 0): number {
  return sim.steps.find((s) => s.time >= after && s.events.some((e) => e.type === type))?.time ?? -1;
}

function buildTakes(sims: Record<RunId, RunSim>): Take[] {
  const bossAt = firstEvent(sims.carnival, 'boss_spawn');
  const wonAt = firstEvent(sims.carnival, 'level_complete');
  return [
    {
      name: '1_title_bakery',
      run: 'bakery',
      from: 0,
      to: TITLE_SEC + 11.75,
      fadeIn: 0.4,
      fadeOut: 0.32,
      cursor: [
        { at: 0, to: [0.46, 0.93] },
        { at: 0.75, to: [0.46, 0.93] },
        { at: 1.45, to: '[data-ui="btn-play"]' },
        { at: 1.78, to: '[data-ui="btn-play"]', click: true }
      ],
      dipAt: TITLE_SEC
    },
    {
      name: '2_workshop',
      run: 'bakery',
      from: WORKSHOP_TAKE_AT,
      to: WORKSHOP_TAKE_AT + 7.2,
      fadeIn: 0.34,
      fadeOut: 0.32,
      cursor: [
        { at: 0, to: [0.36, 0.3] },
        ...WORKSHOP_CLICKS.map((c) => ({ at: c.at, to: c.selector, click: true })),
        { at: 5.0, to: '[data-paint-id="gold"]' },
        { at: 6.0, to: [0.36, 0.9] }
      ]
    },
    {
      name: '3_sunset_market',
      run: 'sunset',
      from: 4.03,
      to: 15.55,
      fadeIn: 0.34,
      fadeOut: 0.32,
      caption: { kicker: 'Stage 2', title: 'Sunset Canal Market' }
    },
    {
      name: '4_rainy_twilight',
      run: 'rainy',
      from: 33.53,
      to: 43.45,
      fadeIn: 0.34,
      fadeOut: 0.32,
      caption: { kicker: 'Stage 3', title: 'Rainy Lantern Twilight' }
    },
    {
      name: '5_carnival_baron_victory',
      run: 'carnival',
      from: bossAt - 6.5,
      to: wonAt + 4.6,
      fadeIn: 0.34,
      fadeOut: 0.7,
      caption: { kicker: 'Finale', title: 'Starlight Carnival' }
    }
  ];
}

function takeFrames(take: Take): { first: number; count: number } {
  const first = Math.round(take.from * FPS);
  return { first, count: Math.round(take.to * FPS) - first };
}

function buildTimeline(takes: Take[], sims: Record<RunId, RunSim>): TimelineFrame[] {
  const out: TimelineFrame[] = [];
  takes.forEach((take, takeIndex) => {
    const { first, count } = takeFrames(take);
    for (let i = 0; i < count; i++) {
      out.push({ outTime: out.length * DT, takeIndex, step: sims[take.run].steps[first + i] });
    }
  });
  return out;
}

/** Fails loudly if a game change ever breaks the choreography, before any rendering time is spent. */
function assertTakes(takes: Take[], sims: Record<RunId, RunSim>): void {
  const need = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`DEMO ASSERTION FAILED: ${msg}`);
  };
  const eventsOf = (i: number) => {
    const { first, count } = takeFrames(takes[i]);
    return sims[takes[i].run].steps.slice(first, first + count).flatMap((s) => s.events);
  };
  const has = (i: number, type: GameEventType, min = 1) => {
    const n = eventsOf(i).filter((e) => e.type === type).length;
    need(n >= min, `take ${takes[i].name} expected >= ${min} ${type}, got ${n}`);
  };
  takes.forEach((take, i) => {
    const { first, count } = takeFrames(take);
    need(first >= 0 && first + count <= sims[take.run].steps.length, `take ${take.name} runs past its simulation`);
    need(count * DT >= 6.5, `take ${take.name} is only ${(count * DT).toFixed(2)}s long`);
    const bad = eventsOf(i).find((e) => ['hit', 'shield_break', 'trick_fail', 'gameover', 'boss_overtime'].includes(e.type));
    need(!bad, `take ${take.name} contains ${bad?.type}`);
  });
  for (const t of ['carve_snap', 'croissant_line', 'clean_hop', 'bell', 'enemy_stun', 'pigeon_flush'] as const) has(0, t);
  has(1, 'upgrade_buy', 16);
  for (const t of ['double_hop', 'trick_land', 'boost', 'bridge_ride', 'ring_through'] as const) has(2, t);
  has(2, 'boost_bash', 3);
  for (const t of ['hydroplane_skim', 'perfect_bell', 'high_line', 'ring_through', 'carve_snap'] as const) has(3, t);
  has(4, 'firework_chain', 4);
  has(4, 'ring_through', 2);
  has(4, 'boss_hit', 3);
  has(4, 'boss_defeat');
  const labels = eventsOf(4).filter((e) => e.type === 'boss_hit').map((e) => e.label);
  need(labels.join() === 'BELL BLAST!,TURBO BASH!,CHEESE REFLECT!', `boss takedown was ${labels.join()}`);
  need(sims.carnival.steps.some((s) => s.combo === 8 && s.flowActive), 'Carnival never reached Flow x8');
  const end = sims.carnival.steps[sims.carnival.steps.length - 1];
  need(end.phase === 'victory' && end.stars === 3, `finale ended ${end.phase} with ${end.stars} stars`);
}

// ============================================================================
// 5. SOUNDTRACK — procedural instruments (shared with record-aaa-demo.ts), a melody per district, synced SFX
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

/** When each victory star pops in, seconds after the finish line (shared by the picture and the chimes). */
const STAR_POPS = [0.5, 0.85, 1.2] as const;

type Style = 'bakery' | 'workshop' | 'sunset' | 'rainy' | 'carnival' | 'boss' | 'parade' | 'victory';

interface Chord {
  root: number;
  notes: readonly [number, number, number, number];
}
const C: Chord = { root: 48, notes: [60, 64, 67, 72] };
const G: Chord = { root: 43, notes: [59, 62, 67, 71] };
const Am: Chord = { root: 45, notes: [60, 64, 69, 72] };
const F: Chord = { root: 41, notes: [60, 65, 69, 72] };
const Dm: Chord = { root: 50, notes: [62, 65, 69, 74] };
const Em: Chord = { root: 40, notes: [59, 64, 67, 71] };
const E: Chord = { root: 40, notes: [59, 64, 68, 71] };

/** Melody lines as [midi (0 = rest), beats]; all in C major / A minor so districts flow into each other. */
type Line = ReadonlyArray<readonly [number, number]>;
const SONG: Record<Style, { bpm: number; chords: readonly Chord[]; line: Line }> = {
  bakery: {
    bpm: 112,
    chords: [C, C, Am, F, G, C, Am, G],
    line: [
      [0, 2], [67, 0.5], [71, 0.5], [74, 1],
      [76, 0.5], [79, 0.5], [84, 1], [83, 0.5], [81, 0.5], [79, 1],
      [81, 0.5], [84, 0.5], [88, 1], [86, 0.5], [84, 0.5], [81, 1],
      [77, 0.5], [81, 0.5], [84, 1], [81, 1], [79, 0.5], [77, 0.5],
      [79, 0.5], [83, 0.5], [86, 1], [83, 1], [79, 1],
      [84, 1.5], [83, 0.5], [81, 1], [79, 1],
      [81, 1], [84, 1], [88, 2],
      [86, 2], [83, 2]
    ]
  },
  workshop: {
    bpm: 100,
    chords: [C, F, C, G],
    line: [[79, 1], [84, 1], [83, 1], [79, 1], [81, 1], [84, 1], [88, 1], [84, 1], [91, 2], [88, 2]]
  },
  sunset: {
    bpm: 116,
    chords: [Am, F, C, G, Am, E],
    line: [
      [81, 1.5], [83, 0.5], [84, 1], [88, 1],
      [86, 1.5], [84, 0.5], [81, 2],
      [79, 1.5], [81, 0.5], [84, 1], [88, 1],
      [86, 2.5], [83, 0.5], [79, 1],
      [84, 1.5], [83, 0.5], [81, 1], [76, 1],
      [80, 1], [83, 1], [81, 2]
    ]
  },
  rainy: {
    bpm: 90,
    chords: [Am, F, C, G],
    line: [[76, 1], [79, 1], [83, 2], [81, 1.5], [79, 0.5], [76, 2], [79, 1], [84, 1], [88, 1], [86, 1], [83, 4]]
  },
  carnival: {
    bpm: 138,
    chords: [C, F, G, C],
    line: [
      [84, 0.5], [83, 0.5], [84, 0.5], [88, 0.5], [91, 1], [88, 1],
      [89, 0.5], [88, 0.5], [89, 0.5], [93, 0.5], [96, 1], [93, 1],
      [91, 0.5], [89, 0.5], [86, 0.5], [83, 0.5], [79, 1], [83, 1],
      [84, 2], [79, 2]
    ]
  },
  boss: {
    bpm: 138,
    chords: [Am, Am, F, E, Am, Dm, E, Am],
    line: [
      [69, 0.5], [0, 0.5], [69, 0.5], [72, 0.5], [76, 1], [75, 1],
      [76, 0.5], [75, 0.5], [72, 0.5], [71, 0.5], [69, 2],
      [77, 0.5], [0, 0.5], [77, 0.5], [76, 0.5], [74, 1], [72, 1],
      [71, 1], [68, 1], [71, 1], [76, 1],
      [81, 0.5], [0, 0.5], [81, 0.5], [79, 0.5], [76, 1], [75, 1],
      [74, 0.5], [76, 0.5], [77, 0.5], [81, 0.5], [77, 2],
      [76, 1], [80, 1], [83, 1], [80, 1],
      [81, 2], [76, 2]
    ]
  },
  parade: {
    bpm: 138,
    chords: [C, F, G],
    line: [[79, 0.5], [84, 0.5], [88, 1], [86, 0.5], [84, 0.5], [88, 1], [89, 1], [93, 1], [91, 1], [89, 1], [91, 2], [95, 2]]
  },
  victory: {
    bpm: 112,
    chords: [C, F, C],
    line: [[0, 2], [79, 0.5], [84, 0.5], [88, 1], [86, 1], [84, 1], [81, 2], [84, 4]]
  }
};

interface Section {
  style: Style;
  start: number;
  end: number;
}

function musicSections(timeline: TimelineFrame[], takes: Take[]): Section[] {
  const styleOf = (fr: TimelineFrame): Style => {
    const s = fr.step;
    if (takes[fr.takeIndex].run === 'bakery') return s.phase === 'garage' ? 'workshop' : 'bakery';
    if (s.phase === 'victory') return 'victory';
    if (s.bossDefeated) return 'parade';
    if (s.bossActive) return 'boss';
    return takes[fr.takeIndex].run as 'sunset' | 'rainy' | 'carnival';
  };
  const out: Section[] = [];
  for (const fr of timeline) {
    const style = styleOf(fr);
    const last = out[out.length - 1];
    if (last && last.style === style) last.end = fr.outTime + DT;
    else out.push({ style, start: fr.outTime, end: fr.outTime + DT });
  }
  return out;
}

/** Small stereo Schroeder reverb so the dry synth voices sit together in one room. */
function addReverb(l: Float32Array, r: Float32Array, wet: number): void {
  const run = (buf: Float32Array, spread: number): Float32Array => {
    const out = new Float32Array(buf.length);
    for (const [ms, fb] of [[29.7, 0.78], [37.1, 0.76], [41.1, 0.74], [43.7, 0.72]] as const) {
      const d = Math.round((ms / 1000) * SAMPLE_RATE) + spread;
      const line = new Float32Array(d);
      let lp = 0;
      for (let n = 0, i = 0; n < buf.length; n++, i = i + 1 === d ? 0 : i + 1) {
        const y = line[i];
        lp = y * 0.62 + lp * 0.38;
        line[i] = buf[n] + lp * fb;
        out[n] += y * 0.25;
      }
    }
    for (const ms of [5, 1.7]) {
      const d = Math.round((ms / 1000) * SAMPLE_RATE) + (spread >> 2);
      const line = new Float32Array(d);
      for (let n = 0, i = 0; n < out.length; n++, i = i + 1 === d ? 0 : i + 1) {
        const y = line[i];
        const x = out[n];
        line[i] = x + y * 0.6;
        out[n] = y - x * 0.6;
      }
    }
    return out;
  };
  const wl = run(l, 0);
  const wr = run(r, 23);
  for (let n = 0; n < l.length; n++) {
    l[n] += wl[n] * wet;
    r[n] += wr[n] * wet;
  }
}

function composeSection(L: Float32Array, R: Float32Array, sec: Section, timeline: TimelineFrame[], rng: SeededRNG): void {
  const N = L.length;
  const { bpm, chords, line } = SONG[sec.style];
  const beat = 60 / bpm;
  const eighth = beat / 2;
  const style = sec.style;
  const hz = midiToFreq;

  // Rhythm section, one eighth note at a time.
  for (let i = 0; sec.start + i * eighth < sec.end - 0.05; i++) {
    const t = sec.start + i * eighth;
    const pos = i % 8;
    const c = chords[Math.floor(i / 8) % chords.length];
    const strum = (gain: number, dur: number) =>
      c.notes.forEach((m, k) => addPluck(L, R, N, t + k * 0.012, hz(m), dur, gain, -0.34 + k * 0.22, rng, 0.55));
    const shaker = (gain: number) => addShakerTick(L, R, N, t, gain, pos % 2 === 0 ? -0.35 : 0.35, rng);

    if (style === 'bakery') {
      if (i === 0) c.notes.forEach((m, k) => addToneChime(L, R, N, t + k * 0.07, hz(m + 12), 1.6, 0.1, -0.3 + k * 0.2));
      if (i < 8) {
        if (pos % 2 === 0) addPluck(L, R, N, t, hz(c.notes[(pos / 2) % 4]), 0.9, 0.17, -0.2 + pos * 0.05, rng, 0.52);
        continue;
      }
      if (pos % 4 === 0) addBassPluck(L, R, N, t, hz(pos === 0 ? c.root : c.root + 7), 0.46, 0.21);
      if (pos % 4 === 2) strum(0.105, 0.42);
      shaker(pos % 2 === 0 ? 0.035 : 0.05);
    } else if (style === 'workshop') {
      addPluck(L, R, N, t, hz(c.notes[[0, 2, 1, 3, 2, 1, 3, 2][pos]]), 0.6, 0.13, -0.3 + (pos % 4) * 0.2, rng, 0.58);
      if (pos === 0 || pos === 5) addBassPluck(L, R, N, t, hz(c.root), 0.5, 0.19);
      if (pos % 4 === 2) addClave(L, R, N, t, 0.05, 0.3);
    } else if (style === 'sunset') {
      if (pos % 4 === 0) addKickThump(L, R, N, t, 108, 48, 0.17, 0.2);
      if (pos === 0 || pos === 3 || pos === 6) addBassPluck(L, R, N, t, hz(pos === 6 ? c.root + 7 : c.root), 0.42, 0.24);
      if (pos === 0 || pos === 3 || pos === 6) addClave(L, R, N, t, 0.075, 0.35);
      if (pos === 2 || pos === 5 || pos === 7) strum(0.1, 0.45);
      shaker(0.05);
    } else if (style === 'rainy') {
      if (pos === 0) {
        addBassPluck(L, R, N, t, hz(c.root), 1.4, 0.24);
        c.notes.slice(0, 3).forEach((m, k) => addAccordionNote(L, R, N, t, hz(m), beat * 3.9, 0.05, -0.4 + k * 0.4));
      }
      if (pos === 5) addBassPluck(L, R, N, t, hz(c.root + 7), 0.7, 0.15);
      addPluck(L, R, N, t, hz(c.notes[[0, 1, 2, 3, 2, 3, 1, 2][pos]] + 12), 0.7, 0.06, pos % 2 ? 0.4 : -0.4, rng, 0.48);
    } else if (style === 'carnival' || style === 'parade') {
      if (pos % 4 === 0) {
        addKickThump(L, R, N, t, 120, 48, 0.18, 0.28);
        addBrassNote(L, R, N, t, hz(pos === 0 ? c.root : c.root + 7), 0.26, 0.24, 0);
      }
      if (pos % 4 === 2) c.notes.slice(0, 3).forEach((m, k) => addBrassNote(L, R, N, t, hz(m), 0.16, 0.085, -0.35 + k * 0.35));
      shaker(0.07);
    } else if (style === 'boss') {
      // The arrangement climbs one layer with every phase of the fight.
      const phase = timeline[Math.min(timeline.length - 1, Math.floor(t * FPS))].step.bossPhase;
      if (pos % (phase === 3 ? 2 : 4) === 0) addKickThump(L, R, N, t, 126, 46, 0.2, 0.33);
      addBassPluck(L, R, N, t, hz(c.root + (pos % 4 === 3 ? 12 : 0)), 0.2, 0.22);
      if (pos % 4 === 2) c.notes.slice(0, 3).forEach((m, k) => addBrassNote(L, R, N, t, hz(m), 0.17, 0.1, -0.35 + k * 0.35));
      if (phase >= 2) addPluck(L, R, N, t, hz(c.notes[pos % 4] + 12), 0.2, 0.09, pos % 2 ? 0.45 : -0.45, rng, 0.6);
      shaker(phase === 1 ? 0.06 : 0.09);
    } else {
      if (pos === 0) {
        addBassPluck(L, R, N, t, hz(c.root), 1.1, 0.22);
        c.notes.forEach((m, k) => addBrassNote(L, R, N, t, hz(m), beat * 3.6, 0.07, -0.4 + k * 0.27));
      }
      if (pos % 4 === 0) addKickThump(L, R, N, t, 112, 48, 0.17, 0.16);
      if (pos % 2 === 0) addToneChime(L, R, N, t, hz(c.notes[(pos / 2) % 4] + 12), 0.5, 0.07, pos % 4 ? 0.3 : -0.3);
      shaker(0.04);
    }
  }

  // Melody.
  let t = sec.start;
  for (let k = 0; t < sec.end - 0.12; k = (k + 1) % line.length) {
    const [m, beats] = line[k];
    const dur = beats * beat;
    if (m > 0) {
      const held = Math.min(dur * 0.94, sec.end - t);
      if (style === 'bakery') {
        addAccordionNote(L, R, N, t, hz(m), held, 0.115, 0.12);
        addToneChime(L, R, N, t, hz(m), 0.3, 0.03, 0.12);
      } else if (style === 'workshop') addToneChime(L, R, N, t, hz(m), 0.9, 0.1, 0.18);
      else if (style === 'sunset') {
        addPluck(L, R, N, t, hz(m), Math.max(0.5, dur), 0.17, 0.2, rng, 0.62);
        addAccordionNote(L, R, N, t, hz(m), held, 0.05, -0.2);
      } else if (style === 'rainy') {
        addToneChime(L, R, N, t, hz(m), 1.5, 0.1, 0.2);
        addAccordionNote(L, R, N, t, hz(m - 12), held, 0.075, -0.15);
      } else if (style === 'boss') addBrassNote(L, R, N, t, hz(m), Math.min(held, 0.55), 0.17, 0.08);
      else {
        addBrassNote(L, R, N, t, hz(m - 12), Math.min(held, 0.6), 0.13, 0.1);
        addToneChime(L, R, N, t, hz(m), 0.35, 0.085, 0.22);
      }
    }
    t += dur;
  }
}

function addSfx(
  L: Float32Array,
  R: Float32Array,
  timeline: TimelineFrame[],
  takes: Take[],
  rng: SeededRNG,
  duck: (t: number, hold: number, release: number, floor: number) => void
): void {
  const N = L.length;
  const penta = [72, 74, 76, 79, 81, 84, 86, 88];
  const arp = (t: number, notes: readonly number[], step: number, dur: number, gain: number) =>
    notes.forEach((m, k) => addToneChime(L, R, N, t + k * step, midiToFreq(m), dur, gain, -0.2 + k * 0.1));
  const firework = (t: number) => {
    addKickThump(L, R, N, t, 140, 50, 0.2, 0.16);
    addNoiseCrack(L, R, N, t, 0.3, 0.55, rng, 0.14);
    for (let k = 0; k < 7; k++) addToneChime(L, R, N, t + 0.05 + k * 0.035, rng.range(2100, 4300), 0.16, 0.03, rng.range(-0.8, 0.8));
  };

  // Pointer clicks on the title screen and in the Workshop.
  let start = 0;
  for (const take of takes) {
    for (const key of take.cursor ?? []) if (key.click) addClave(L, R, N, start + key.at, 0.16, 0.1);
    start += takeFrames(take).count * DT;
  }

  let lastRatchet = -1;
  for (const { outTime: t, step } of timeline) {
    for (const ev of step.events) {
      switch (ev.type) {
        case 'start':
          arp(t, [67, 72, 76, 79], 0.05, 0.4, 0.13);
          break;
        case 'upgrade_buy':
          if (t - lastRatchet < 0.2) break;
          lastRatchet = t;
          addRatchetTick(L, R, N, t, 0.26);
          if (ev.label === 'GOLD') arp(t + 0.08, [72, 76, 79, 84, 88, 91], 0.055, 0.9, 0.17);
          else arp(t + 0.1, [79, 84], 0.06, 0.35, 0.09);
          break;
        case 'apple':
          addToneChime(L, R, N, t, midiToFreq(penta[clamp((ev.combo ?? 1) - 1, 0, 7)]), 0.18, 0.13, 0.12);
          break;
        case 'croissant':
          arp(t, [72, 76, 79, 84], 0.04, 0.3, 0.15);
          break;
        case 'croissant_line':
          arp(t, [76, 79, 84, 88, 91], 0.045, 0.4, 0.14);
          break;
        case 'bell':
          addBrassBell(L, R, N, t, 0.2);
          break;
        case 'perfect_bell':
          addToneChime(L, R, N, t, 1760, 0.5, 0.24, 0);
          break;
        case 'pigeon_flush':
          for (let k = 0; k < 14; k++) addShakerTick(L, R, N, t + 0.03 + k * 0.058 * (1 + k * 0.03), 0.2 * (1 - k / 16), k % 2 ? 0.5 : -0.3, rng);
          break;
        case 'enemy_stun':
          addToneChime(L, R, N, t, 1174.7, 0.22, 0.17, -0.15);
          addToneChime(L, R, N, t + 0.06, 1568, 0.26, 0.17, 0.15);
          break;
        case 'enemy_stomp':
        case 'slingshot':
          addJumpWhoosh(L, R, N, t, 0.26, 0.85);
          break;
        case 'wave':
          addFrogRibbit(L, R, N, t, 0.15);
          break;
        case 'jump':
          addJumpWhoosh(L, R, N, t, 0.2, 1);
          break;
        case 'double_hop':
          addJumpWhoosh(L, R, N, t, 0.26, 1.38);
          addToneChime(L, R, N, t + 0.02, 1046.5, 0.22, 0.16, 0);
          break;
        case 'land':
          addKickThump(L, R, N, t, 120, 60, 0.09, 0.2);
          addClave(L, R, N, t, 0.035, 0);
          break;
        case 'trick_start':
          addJumpWhoosh(L, R, N, t, 0.18, 1.5);
          if (ev.trickKind === 'ribbit') addFrogRibbit(L, R, N, t + 0.03, 0.11);
          break;
        case 'trick_land':
          arp(t, [76, 81, 88], 0.035, 0.26, 0.17);
          break;
        case 'clean_hop':
        case 'near_miss':
          addToneChime(L, R, N, t, 1318.5, 0.2, 0.12, 0.2);
          break;
        case 'carve_snap':
          addShakerTick(L, R, N, t, 0.3, 0, rng);
          addJumpWhoosh(L, R, N, t, 0.14, 1.8);
          break;
        case 'flow_enter':
          [60, 67, 72, 79].forEach((m, k) => addBrassNote(L, R, N, t + k * 0.04, midiToFreq(m), 0.45, 0.16, -0.25 + k * 0.16));
          break;
        case 'boost':
          addBoostSwell(L, R, N, t, rng, 0.36);
          break;
        case 'speed_pad':
          addBoostSwell(L, R, N, t, rng, 0.24);
          break;
        case 'boost_bash':
          addKickThump(L, R, N, t, 160, 52, 0.22, 0.34);
          addNoiseCrack(L, R, N, t, 0.26, 0.65, rng, 0.38);
          addClave(L, R, N, t + 0.05, 0.12, -0.3);
          addClave(L, R, N, t + 0.11, 0.09, 0.35);
          break;
        case 'puddle_splash':
          addNoiseCrack(L, R, N, t, 0.3, 0.35, rng, 0.17);
          break;
        case 'hydroplane_skim':
          addNoiseCrack(L, R, N, t, 0.5, 0.3, rng, 0.15);
          arp(t + 0.04, [81, 86, 91], 0.05, 0.4, 0.11);
          break;
        case 'ramp_launch':
        case 'spring_bounce':
          addJumpWhoosh(L, R, N, t, 0.27, 1.18);
          addToneChime(L, R, N, t + 0.04, 880, 0.22, 0.15, 0);
          break;
        case 'bridge_ride':
        case 'high_line':
          addKickThump(L, R, N, t, 180, 72, 0.12, 0.22);
          arp(t, [72, 79, 84], 0.05, 0.4, 0.13);
          break;
        case 'ring_through':
          arp(t, [72, 76, 79, 83, 88], 0.032, 0.32, 0.18);
          break;
        case 'firework_chain':
          firework(t);
          break;
        case 'boss_spawn':
          addSteamWhistle(L, R, N, t, rng, 0.38);
          addKickThump(L, R, N, t, 90, 34, 0.6, 0.4);
          break;
        case 'boss_telegraph':
          addBrassNote(L, R, N, t, 110, 0.3, 0.2, -0.1);
          addBrassNote(L, R, N, t + 0.16, 103.8, 0.4, 0.2, 0.1);
          break;
        case 'boss_vulnerable':
          arp(t, [81, 88], 0.09, 0.3, 0.15);
          break;
        case 'boss_lock':
          addRatchetTick(L, R, N, t, 0.26);
          break;
        case 'boss_phase':
          addSteamWhistle(L, R, N, t + 0.3, rng, 0.26);
          break;
        case 'boss_hit':
          duck(t, 0.22, 0.25, 0.5);
          addKickThump(L, R, N, t, 155, 46, 0.34, 0.54);
          addNoiseCrack(L, R, N, t, 0.36, 0.58, rng, 0.5);
          addBrassNote(L, R, N, t, 220, 0.34, 0.3, 0);
          addToneChime(L, R, N, t + 0.02, 587.3, 0.4, 0.24, 0.2);
          break;
        case 'boss_defeat':
          duck(t, 0.4, 0.5, 0.25);
          addKickThump(L, R, N, t, 150, 34, 0.7, 0.6);
          addNoiseCrack(L, R, N, t, 1.1, 0.7, rng, 0.5);
          [392, 523.3, 659.3, 784].forEach((f, k) => addBrassNote(L, R, N, t + 0.1 + k * 0.09, f, 0.9, 0.24, -0.3 + k * 0.2));
          for (let k = 0; k < 3; k++) firework(t + 0.35 + k * 0.3);
          break;
        case 'level_complete':
          duck(t, 0.7, 0.6, 0.45);
          [523.3, 659.3, 784, 1046.5].forEach((f, k) => addBrassNote(L, R, N, t + k * 0.11, f, 1.7 - k * 0.11, 0.24, -0.25 + k * 0.16));
          // The three victory stars pop in one after another on the card.
          [84, 88, 91].forEach((m, k) => addToneChime(L, R, N, t + STAR_POPS[k] + 0.12, midiToFreq(m), 0.8, 0.2, -0.2 + k * 0.2));
          firework(t + 1.7);
          firework(t + 2.5);
          break;
      }
    }
  }
}

function writeWav(file: string, l: Float32Array, r: Float32Array): void {
  const data = l.length * 4;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  for (let i = 0; i < l.length; i++) {
    b.writeInt16LE(Math.round(clamp(l[i], -1, 1) * 32767), 44 + i * 4);
    b.writeInt16LE(Math.round(clamp(r[i], -1, 1) * 32767), 46 + i * 4);
  }
  fs.writeFileSync(file, b);
}

/** Two-pass loudness normalisation to -14 LUFS; aims at -2 dBTP so the AAC encode stays under -1.5 dBTP. */
function master(rawWav: string, outWav: string): void {
  const pre = 'highpass=f=35,acompressor=threshold=-20dB:ratio=2.2:attack=10:release=180:makeup=2';
  const goal = 'loudnorm=I=-14:TP=-2:LRA=9';
  const pass1 = spawnSync('ffmpeg', ['-hide_banner', '-i', rawWav, '-af', `${pre},${goal}:print_format=json`, '-f', 'null', '-'], {
    encoding: 'utf-8'
  });
  const json = pass1.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/)?.[0];
  if (!json) throw new Error(`loudnorm analysis failed:\n${pass1.stderr.slice(-800)}`);
  const m = JSON.parse(json) as Record<string, string>;
  execFileSync('ffmpeg', [
    '-y', '-v', 'error', '-i', rawWav,
    '-af',
    `${pre},${goal}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:` +
      `measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=false`,
    '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', outWav
  ]);
}

function synthesizeSoundtrack(timeline: TimelineFrame[], takes: Take[], outWav: string): void {
  const duration = timeline.length * DT;
  const N = Math.round(duration * SAMPLE_RATE);
  const rng = new SeededRNG(40967);
  const [mL, mR, sL, sR] = [0, 1, 2, 3].map(() => new Float32Array(N));
  const gain = new Float32Array(N).fill(1);

  // Every section is rendered on its own stem so its tail can fade under the next one instead of being cut off.
  const sections = musicSections(timeline, takes);
  for (const sec of sections) {
    const from = Math.floor(sec.start * SAMPLE_RATE);
    const to = Math.min(N, Math.ceil((sec.end + 0.9) * SAMPLE_RATE));
    const l = new Float32Array(N);
    const r = new Float32Array(N);
    composeSection(l, r, sec, timeline, rng);
    const endN = sec.end * SAMPLE_RATE;
    for (let n = from; n < to; n++) {
      const g = n < endN || sec.end >= duration - 0.01 ? 1 : Math.pow(1 - (n - endN) / (0.9 * SAMPLE_RATE), 2);
      mL[n] += l[n] * g;
      mR[n] += r[n] * g;
    }
  }
  addReverb(mL, mR, 0.3);

  // Tyres on cobbles and rain, both easing in and out rather than switching.
  let rain = 0;
  let roll = 0;
  let r1 = 0;
  let r2 = 0;
  let c1 = 0;
  for (let n = 0; n < N; n++) {
    const s = timeline[Math.min(timeline.length - 1, Math.floor((n / SAMPLE_RATE) * FPS))].step;
    const w = rng.range(-1, 1);
    rain += (s.rainStrength - rain) / (0.25 * SAMPLE_RATE);
    roll += ((s.phase === 'playing' && s.jumpY < 0.05 ? clamp(s.speed / 12, 0.2, 1.4) : 0) - roll) / (0.03 * SAMPLE_RATE);
    r1 = r1 * 0.72 + w * 0.28;
    r2 = r2 * 0.94 + r1 * 0.06;
    c1 = c1 * 0.965 + w * 0.035;
    const drizzle = (r1 - r2) * 0.095 * rain;
    const cobble = c1 * 0.1 * roll;
    sL[n] += drizzle * 0.95 + cobble;
    sR[n] += drizzle * 1.05 + cobble;
  }

  addSfx(sL, sR, timeline, takes, rng, (t, hold, release, floor) => {
    const a = Math.floor(t * SAMPLE_RATE);
    const h = Math.floor(hold * SAMPLE_RATE);
    const rel = Math.floor(release * SAMPLE_RATE);
    for (let i = 0; i < h + rel && a + i < N; i++) {
      const g = i < 480 ? 1 - (1 - floor) * (i / 480) : i < h ? floor : floor + (1 - floor) * ((i - h) / rel);
      gain[a + i] = Math.min(gain[a + i], g);
    }
  });

  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  for (let n = 0; n < N; n++) {
    const fade = Math.min(1, n / 2400, (N - n) / (0.6 * SAMPLE_RATE));
    outL[n] = Math.tanh((mL[n] * gain[n] + sL[n] * 0.85) * 1.05) * 0.9 * fade;
    outR[n] = Math.tanh((mR[n] * gain[n] + sR[n] * 0.85) * 1.05) * 0.9 * fade;
  }
  const raw = outWav.replace(/\.wav$/, '.raw.wav');
  writeWav(raw, outL, outR);
  try {
    master(raw, outWav);
  } finally {
    fs.unlinkSync(raw);
  }
  console.log(`Soundtrack: ${sections.map((s) => `${s.style}@${s.start.toFixed(1)}s`).join(', ')} -> ${outWav}`);
}

// ============================================================================
// 6. CAPTURE
// ============================================================================

const DIP_COLOR = '0x0c0816';

const CAPTURE_CSS = `
  .rr-intro-skip, .rr-rec-pill, .rr-gameover-actions, .rr-title-topbar, [data-ui="title-keybar"],
  [data-ui="btn-mute"], [data-ui="btn-camera"], [data-ui="btn-pause"] { display: none !important; }
  /* Viewers watch in a small player: enlarge the native UI for the recording only. */
  .rr-title-main, .rr-garage-panel, .rr-victory-card { zoom: 1.4; }
  .rr-hud-top, .rr-trick-chip, .rr-minor-toasts, .rr-onboarding, .rr-intro-banner { zoom: 1.25; }
  /* Hold each victory star back until its own pop, one per chime. */
  .rr-vstar.is-earned { animation-fill-mode: both !important; animation-delay: ${STAR_POPS[0]}s !important; }
  .rr-vstar:nth-child(2).is-earned { animation-delay: ${STAR_POPS[1]}s !important; }
  .rr-vstar:nth-child(3).is-earned { animation-delay: ${STAR_POPS[2]}s !important; }
  .rr-hero-toast { font-size: 21px !important; padding: 11px 28px !important; }
  .rr-rider-ticker { font-size: 17px !important; line-height: 1 !important; padding: 5px 14px !important; }
  #demo-layer { position: fixed; inset: 0; pointer-events: none; z-index: 99999; }
  #demo-dip { position: absolute; inset: 0; background: #0c0816; opacity: 0; }
  #demo-caption {
    position: absolute; left: 56px; bottom: 56px; padding: 14px 26px 15px; border-radius: 18px; opacity: 0;
    background: linear-gradient(180deg, rgba(35, 16, 41, 0.86), rgba(24, 11, 29, 0.84));
    border: 1.5px solid rgba(247, 200, 92, 0.6);
    font-family: 'Avenir Next', 'Trebuchet MS', system-ui, sans-serif; font-weight: 900; text-transform: uppercase;
  }
  #demo-caption .k { font-size: 15px; letter-spacing: 0.2em; color: #ffd875; }
  #demo-caption .t { font-size: 32px; letter-spacing: 0.04em; line-height: 1.15; color: #fffaf0; }
  #demo-cursor { position: absolute; left: 0; top: 0; width: 38px; height: 38px; opacity: 0; filter: drop-shadow(0 3px 5px rgba(0,0,0,.5)); }
  #demo-ring { position: absolute; width: 64px; height: 64px; margin: -32px 0 0 -32px; border-radius: 50%; border: 4px solid #ffe08a; opacity: 0; }
`;

const CAPTURE_HTML =
  '<div id="demo-dip"></div><div id="demo-caption"><div class="k"></div><div class="t"></div></div><div id="demo-ring"></div>' +
  '<svg id="demo-cursor" viewBox="0 0 24 24"><path d="M4 2l15 11.2-6.6.9 3.8 7-3 1.6-3.7-7.1L4.6 20z" fill="#fffaf0" stroke="#2a1230" stroke-width="1.6" stroke-linejoin="round"/></svg>';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp'
};

function startStaticServer(rootDir: string, errors: string[]): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      const file = path.join(rootDir, pathname === '/' ? 'index.html' : pathname);
      if (!file.startsWith(rootDir + path.sep) || !fs.existsSync(file)) {
        errors.push(`HTTP 404 ${pathname}`);
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      res.setHeader('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') reject(new Error('Failed to bind static server'));
      else resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

interface DemoWindow extends Window {
  __frogApp: { ready: Promise<void>; getDiagnostics(): { backend: string } };
  __frogGame: ActionTarget & {
    stepFrame(dt: number, input: GameInput): GameSnapshot;
    getSnapshot(): GameSnapshot;
  };
  __demo: { step(actions: ScriptAction[], input: GameInput, dt: number): void; overlay(o: OverlayState): void };
}

interface OverlayState {
  caption: number;
  dip: number;
  cursor: { from: CursorKey['to']; to: CursorKey['to']; u: number; ring: number; press: string | null } | null;
}

/** Installed in the page once. Everything visible advances on simulated time, never on the wall clock. */
function installPageHarness(args: { css: string; html: string; caption: { kicker: string; title: string } | null }): void {
  const w = window as unknown as DemoWindow;
  const style = document.createElement('style');
  style.textContent = args.css;
  document.head.appendChild(style);
  const layer = document.createElement('div');
  layer.id = 'demo-layer';
  layer.innerHTML = args.html;
  document.body.appendChild(layer);
  const el = (sel: string) => layer.querySelector(sel) as HTMLElement;
  if (args.caption) {
    el('#demo-caption .k').textContent = args.caption.kicker;
    el('#demo-caption .t').textContent = args.caption.title;
  }

  // Capture runs slower than real time, so CSS transitions/animations are paused and advanced by hand;
  // otherwise HUD pops, toasts and the victory stars would flash past in a frame or two.
  const cssTime = new WeakMap<Animation, number>();
  const advanceCss = (ms: number) => {
    for (const a of document.getAnimations()) {
      const seen = cssTime.get(a);
      if (seen === undefined) {
        a.pause();
        a.currentTime = 0;
        cssTime.set(a, 0);
        continue;
      }
      if (a.playState === 'finished') continue;
      const t = seen + ms;
      cssTime.set(a, t);
      const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
      if (t >= end) a.finish();
      else a.currentTime = t;
    }
  };

  let pressed: HTMLElement | null = null;
  const point = (to: string | readonly [number, number]): [number, number] => {
    if (typeof to !== 'string') return [to[0] * innerWidth, to[1] * innerHeight];
    const r = document.querySelector(to)?.getBoundingClientRect();
    if (!r || r.width === 0) return [innerWidth * 0.5, innerHeight * 0.9];
    return [r.left + r.width * 0.62, r.top + r.height * 0.55];
  };

  w.__demo = {
    step(actions, input, dt) {
      const g = w.__frogGame as unknown as Record<string, (arg?: unknown) => void>;
      for (const act of actions) {
        const { type, ...rest } = act;
        g[type](Object.values(rest)[0]);
      }
      w.__frogGame.stepFrame(dt, input);
      advanceCss(dt * 1000);
    },
    overlay(o) {
      el('#demo-dip').style.opacity = String(o.dip);
      const cap = el('#demo-caption');
      cap.style.opacity = String(o.caption);
      cap.style.transform = `translateY(${((1 - o.caption) * 12).toFixed(2)}px)`;
      if (pressed) {
        pressed.style.transform = '';
        pressed.style.filter = '';
        pressed = null;
      }
      const cur = el('#demo-cursor');
      const ring = el('#demo-ring');
      cur.style.opacity = o.cursor ? '1' : '0';
      ring.style.opacity = '0';
      if (!o.cursor) return;
      const a = point(o.cursor.from);
      const b = point(o.cursor.to);
      const x = a[0] + (b[0] - a[0]) * o.cursor.u;
      const y = a[1] + (b[1] - a[1]) * o.cursor.u;
      cur.style.transform = `translate(${(x - 6).toFixed(2)}px, ${(y - 3).toFixed(2)}px) scale(${o.cursor.press ? 0.86 : 1})`;
      if (o.cursor.ring > 0) {
        ring.style.opacity = String((1 - o.cursor.ring) * 0.9);
        ring.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${(0.3 + o.cursor.ring * 0.9).toFixed(3)})`;
      }
      if (o.cursor.press) {
        pressed = document.querySelector(o.cursor.press);
        if (pressed) {
          pressed.style.transform = 'scale(0.96)';
          pressed.style.filter = 'brightness(1.12)';
        }
      }
    }
  };
}

const ease = (u: number): number => {
  const c = clamp(u, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
};

function overlayAt(take: Take, t: number): OverlayState {
  const caption = take.caption ? ease((t - 0.45) / 0.4) * (1 - ease((t - 3.2) / 0.5)) : 0;
  const sinceDip = t - (take.dipAt ?? Infinity);
  const dip = sinceDip < 0 ? ease(1 + sinceDip / 0.22) : 1 - ease(sinceDip / 0.4);
  const keys = take.cursor;
  if (!keys) return { caption, dip, cursor: null };
  const last = keys[keys.length - 1];
  // The pointer leaves with the menu it clicked, and stays off-screen during riding.
  if (t > last.at + (last.click ? 0.34 : 0.2)) return { caption, dip, cursor: null };
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].at <= t) i++;
  const from = keys[i];
  const to = keys[Math.min(i + 1, keys.length - 1)];
  // Rest briefly on each click before gliding on.
  const depart = from.at + (from.click ? 0.12 : 0);
  const u = to.at > depart ? ease((t - depart) / (to.at - 0.06 - depart)) : 1;
  const click = keys.find((k) => k.click && t >= k.at - 0.05 && t < k.at + 0.42);
  const ring = click ? clamp((t - click.at) / 0.42, 0, 1) : 0;
  const press = click && t < click.at + 0.12 && typeof click.to === 'string' ? click.to : null;
  return { caption, dip, cursor: { from: from.to, to: to.to, u, ring, press } };
}

interface CaptureOptions {
  width: number;
  height: number;
  /** Capture every n-th frame (1 = full 60 fps). */
  stride: number;
}

function closed(proc: ReturnType<typeof spawn>, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${what} exited with code ${code}`))));
  });
}

/** Replays one take in its own Chrome and stores it as a lossless intermediate. Returns when verified. */
async function captureTake(
  take: Take,
  sim: RunSim,
  baseUrl: string,
  outFile: string,
  opt: CaptureOptions,
  errors: string[]
): Promise<void> {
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
      `--window-size=${opt.width},${opt.height}`
    ]
  });
  try {
    const ctx = await browser.newContext({ viewport: { width: opt.width, height: opt.height }, deviceScaleFactor: 1 });
    const page: Page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`[${take.name}] pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`[${take.name}] console.error: ${m.text()}`);
    });
    // tsx/esbuild wraps named functions in a __name() helper that does not exist inside the page.
    await page.addInitScript('globalThis.__name = (fn) => fn;');
    await page.goto(`${baseUrl}/?game_capture=1&seed=${sim.spec.seed}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean((window as unknown as DemoWindow).__frogGame), undefined, { timeout: 45000 });
    await page.evaluate(() => (window as unknown as DemoWindow).__frogApp.ready);
    const backend = await page.evaluate(() => (window as unknown as DemoWindow).__frogApp.getDiagnostics().backend);
    if (backend !== 'WebGPU') throw new Error(`Expected the WebGPU backend, got ${backend}`);
    await page.evaluate(installPageHarness, { css: CAPTURE_CSS, html: CAPTURE_HTML, caption: take.caption ?? null });
    const cdp: CDPSession = await ctx.newCDPSession(page);

    const { first, count } = takeFrames(take);
    const dt = DT;
    const send = (s: SimStep, overlay: OverlayState | null) =>
      page.evaluate(
        ({ actions, input, dt, overlay }) => {
          const d = (window as unknown as DemoWindow).__demo;
          d.step(actions, input, dt);
          if (overlay) d.overlay(overlay);
        },
        { actions: s.actions, input: s.input, dt, overlay }
      );
    const presented = () =>
      page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

    // Reach the take off-camera, letting the compositor breathe so the GPU queue never piles up.
    for (let f = 0; f < first; f++) {
      await send(sim.steps[f], null);
      if (f % 30 === 29) await presented();
    }

    const ff: ChildProcessByStdio<Writable, null, null> = spawn(
      'ffmpeg',
      [
        '-y', '-v', 'error',
        '-f', 'image2pipe', '-framerate', String(FPS / opt.stride), '-c:v', 'png', '-i', 'pipe:0',
        '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0', outFile
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] }
    );
    const done = closed(ff, `ffmpeg (${take.name})`);
    const started = Date.now();
    for (let i = 0; i < count; i++) {
      await send(sim.steps[first + i], overlayAt(take, i * DT));
      if (i % opt.stride !== 0) continue;
      await presented();
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
      if (!ff.stdin.write(Buffer.from(data, 'base64'))) {
        await new Promise<void>((resolve) => ff.stdin.once('drain', resolve));
      }
      if (i % 180 === 0 && i > 0) {
        console.log(`  ${take.name}: ${i}/${count} frames (${((i / opt.stride) / ((Date.now() - started) / 1000)).toFixed(1)} fps)`);
      }
    }
    ff.stdin.end();
    await done;

    // The browser must have played exactly the run that was simulated, asserted and scored.
    const live = await page.evaluate(() => {
      const s = (window as unknown as DemoWindow).__frogGame.getSnapshot();
      return { phase: s.phase, score: s.stats.score, stars: s.stats.starsEarned, x: s.kinematics.x, z: s.kinematics.z };
    });
    const want = sim.steps[first + count - 1];
    if (
      live.phase !== want.phase ||
      live.score !== want.score ||
      live.stars !== want.stars ||
      Math.abs(live.x - want.x) > 1e-6 ||
      Math.abs(live.z - want.z) > 1e-6
    ) {
      throw new Error(`${take.name}: browser drifted from simulation: ${JSON.stringify(live)}`);
    }
    console.log(`  ${take.name}: ${count} frames done, parity OK (phase=${live.phase} score=${live.score} stars=${live.stars})`);
  } finally {
    await browser.close();
  }
}

function encodeMaster(takes: Take[], parts: string[], audio: string, outFile: string, opt: CaptureOptions): void {
  const inputs = parts.flatMap((p) => ['-i', p]);
  const chains = takes.map((take, i) => {
    const dur = takeFrames(take).count * DT;
    return (
      `[${i}:v]fade=t=in:st=0:d=${take.fadeIn}:color=${DIP_COLOR},` +
      `fade=t=out:st=${(dur - take.fadeOut).toFixed(4)}:d=${take.fadeOut}:color=${DIP_COLOR}[v${i}]`
    );
  });
  const graph =
    `${chains.join(';')};${takes.map((_, i) => `[v${i}]`).join('')}concat=n=${takes.length}:v=1:a=0,` +
    'scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p[v]';
  execFileSync(
    'ffmpeg',
    [
      '-y', '-v', 'error', '-stats',
      ...inputs, '-i', audio,
      '-filter_complex', graph, '-map', '[v]', '-map', `${takes.length}:a:0`,
      '-r', String(FPS / opt.stride),
      '-c:v', 'libx264', '-preset', opt.stride === 1 ? 'slow' : 'veryfast', '-profile:v', 'high', '-level:v', '4.2',
      '-crf', '18', '-maxrate', '18M', '-bufsize', '36M', '-g', '120', '-bf', '2',
      '-x264-params', 'open-gop=0:aq-mode=3:aq-strength=0.9:rc-lookahead=60',
      '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
      outFile
    ],
    { stdio: 'inherit' }
  );
}

// ============================================================================
// 7. QA + MAIN
// ============================================================================

function extractQa(takes: Take[], sims: Record<RunId, RunSim>, mp4: string, qaDir: string): void {
  fs.mkdirSync(qaDir, { recursive: true });
  for (const f of fs.readdirSync(qaDir)) if (/^(key|sheet)_.*\.(png|jpg)$/.test(f)) fs.unlinkSync(path.join(qaDir, f));
  const grab = (args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

  const starts: number[] = [];
  let acc = 0;
  for (const take of takes) {
    starts.push(acc);
    acc += takeFrames(take).count;
  }
  const inTake = (i: number, engineTime: number) => (starts[i] + Math.round(engineTime * FPS) - takeFrames(takes[i]).first) * DT;
  const ev = (i: number, type: GameEventType, nth = 0, offset = 0.12) => {
    const { from, to, run } = takes[i];
    const hits = sims[run].steps.filter((s) => s.time >= from && s.time < to && s.events.some((e) => e.type === type));
    return inTake(i, hits[Math.min(nth, hits.length - 1)].time + offset);
  };
  const keys: Array<[string, number]> = [
    ['title', 1.3],
    ['title_click_play', 1.82],
    ['bakery_stage_card', TITLE_SEC + 1.2],
    ['bakery_carve', ev(0, 'carve_snap', 1, -0.1)],
    ['bakery_crate_hop', ev(0, 'clean_hop', 0, -0.15)],
    ['bakery_bell_cat', ev(0, 'enemy_stun', 0)],
    ['bakery_pigeon_flush', ev(0, 'pigeon_flush', 0, 0.25)],
    ['workshop_open', inTake(1, WORKSHOP_TAKE_AT + 0.7)],
    ['workshop_parts', inTake(1, WORKSHOP_TAKE_AT + 3.2)],
    ['workshop_gold', inTake(1, WORKSHOP_TAKE_AT + 6.2)],
    ['sunset_double_hop', ev(2, 'double_hop', 0, 0.2)],
    ['sunset_boost', ev(2, 'boost', 0, 0.3)],
    ['sunset_bash', ev(2, 'boost_bash', 1, 0.08)],
    ['sunset_bridge', ev(2, 'bridge_ride', 0)],
    ['rainy_skim', ev(3, 'hydroplane_skim', 0)],
    ['rainy_bell', ev(3, 'bell', 0, 0.2)],
    ['rainy_high_line', ev(3, 'high_line', 0, 0)],
    ['carnival_hoop_1', ev(4, 'ring_through', 0, 0.05)],
    ['carnival_hoop_2', ev(4, 'ring_through', 1, 0.05)],
    ['boss_reveal', ev(4, 'boss_spawn', 0, 0.7)],
    ['boss_dodge', ev(4, 'boss_telegraph', 0, 1.5)],
    ['boss_hit_1_bell', ev(4, 'boss_hit', 0)],
    ['boss_hit_2_turbo', ev(4, 'boss_hit', 1)],
    ['boss_hit_3_reflect', ev(4, 'boss_hit', 2)],
    ['victory_ramp', ev(4, 'firework_chain', 99, 0.05)],
    ['victory_stars', acc * DT - 1.2]
  ];
  keys.forEach(([name, sec], i) =>
    grab(['-ss', sec.toFixed(3), '-i', mp4, '-frames:v', '1', path.join(qaDir, `key_${String(i + 1).padStart(2, '0')}_${name}.png`)])
  );

  // One thumbnail per second across the whole video, then every take boundary frame by frame.
  grab(['-i', mp4, '-vf', 'fps=1,scale=480:-2,tile=8x9', '-frames:v', '1', '-q:v', '3', path.join(qaDir, 'sheet_every_second.jpg')]);
  const around = [-24, -12, -3, -1, 0, 1, 6, 18, 30];
  const pick = starts.slice(1).flatMap((s) => around.map((d) => `eq(n\\,${s + d})`)).join('+');
  grab([
    '-i', mp4, '-vf', `select='${pick}',scale=400:-2,tile=${around.length}x${starts.length - 1}`,
    '-fps_mode', 'passthrough', '-frames:v', '1', path.join(qaDir, 'sheet_chapter_boundaries.png')
  ]);
  console.log(`QA frames -> ${qaDir}`);
}

async function main(): Promise<void> {
  const flag = (name: string) => process.argv.includes(`--${name}`);
  const only = process.argv.find((a) => a.startsWith('--takes='))?.slice(8).split(',').map(Number);
  const preview = flag('preview');
  const suffix = preview ? '-preview' : '';
  const outMp4 = path.join(DEMO_DIR, `ribbit-ride-gameplay-demo${suffix}.mp4`);
  const outWav = path.join(DEMO_DIR, 'ribbit-ride-gameplay-audio.wav');
  const outProbe = path.join(DEMO_DIR, 'ribbit-ride-gameplay-ffprobe.txt');
  const qaDir = path.join(DEMO_DIR, 'qa-gameplay-demo');
  // Lossless intermediates, kept so `--takes=3` can re-shoot one take without repeating the others.
  const cacheDir = path.join(ROOT, 'node_modules', '.cache', `gameplay-demo${suffix}`);

  const specs = buildRuns();
  const sims = Object.fromEntries(
    (Object.keys(specs) as RunId[]).map((id) => [id, simulateRun(specs[id])])
  ) as Record<RunId, RunSim>;
  const takes = buildTakes(sims);
  const timeline = buildTimeline(takes, sims);
  console.log(`Timeline: ${takes.length} unbroken takes, ${takes.length - 1} cuts, ${(timeline.length * DT).toFixed(2)}s`);
  let cursor = 0;
  for (const take of takes) {
    const dur = takeFrames(take).count * DT;
    console.log(`  ${cursor.toFixed(2).padStart(5)} - ${(cursor + dur).toFixed(2).padStart(5)}s  ${dur.toFixed(2).padStart(5)}s  ${take.name}`);
    if (flag('sim-only')) {
      const { first, count } = takeFrames(take);
      const beats = sims[take.run].steps.slice(first, first + count).flatMap((s, i) =>
        s.events
          .filter((e) => !['apple', 'coin_pickup', 'land'].includes(e.type))
          .map((e) => `${(i * DT).toFixed(1)} ${e.type}`)
      );
      console.log(`      ${beats.join(' | ')}`);
    }
    cursor += dur;
  }
  assertTakes(takes, sims);
  console.log('All choreography assertions passed.');
  if (flag('sim-only')) return;
  if (flag('qa-only')) return extractQa(takes, sims, outMp4, qaDir);

  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  synthesizeSoundtrack(timeline, takes, outWav);
  if (flag('audio-only')) return;

  execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  const errors: string[] = [];
  const opt: CaptureOptions = { width: 1920, height: 1080, stride: preview ? 12 : 1 };
  const parts = takes.map((t) => path.join(cacheDir, `${t.name}.mkv`));
  const { server, url } = await startStaticServer(DIST_DIR, errors);
  const t0 = Date.now();
  try {
    const jobs = takes.map((_, i) => i).filter((i) => !only || only.includes(i + 1) || !fs.existsSync(parts[i]));
    // Longest take first; a small worker pool keeps the GPU busy without starving any single browser.
    jobs.sort((a, b) => takeFrames(takes[b]).count - takeFrames(takes[a]).count);
    const worker = async () => {
      for (let i = jobs.shift(); i !== undefined; i = jobs.shift()) {
        await captureTake(takes[i], sims[takes[i].run], url, parts[i], opt, errors);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    server.close();
  }
  if (errors.length > 0) throw new Error(`Browser reported ${errors.length} error(s):\n${errors.slice(0, 20).join('\n')}`);
  console.log(`Captured with 0 browser errors in ${((Date.now() - t0) / 1000).toFixed(0)}s. Encoding...`);
  encodeMaster(takes, parts, outWav, outMp4, opt);
  if (preview) return;
  fs.writeFileSync(
    outProbe,
    execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', outMp4], { encoding: 'utf-8' })
  );
  extractQa(takes, sims, outMp4, qaDir);
  console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(0)}s -> ${outMp4}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
