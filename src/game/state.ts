import { clamp, fbm1D, lerp, SeededRNG, smootherstep, smoothstep } from '../rng.ts';
import {
  BASE_SPEED_Z,
  bikeAx,
  bikeVx,
  bikeX,
  GEAR_RATIO,
  WHEEL_RADIUS,
  WHEELBASE,
  type BikeKinematics,
  type FrogActionState
} from '../timeline.ts';
import {
  BOOST_MIN_CHARGE,
  COMBO_DURATION,
  GAME_LANE_HALF_WIDTH,
  MAX_COMBO,
  MAX_HEARTS,
  type CollectibleItem,
  type CollectibleKind,
  type GameCameraMode,
  type GameEngine,
  type GameEvent,
  type GameInput,
  type GamePhase,
  type GameSnapshot,
  type GameStats,
  type ObstacleItem,
  type ObstacleKind,
  type PigeonFlockItem
} from './types.ts';

const HIGH_SCORE_STORAGE_KEY = 'ribbit-ride-highscore-v1';

// Core gameplay tuning constants
const BASE_START_SPEED = 5.8; // m/s (~20.9 km/h)
const BASE_MAX_SPEED = 12.2; // m/s (~43.9 km/h)
const BOOST_SPEED_BONUS = 4.8; // m/s extra during Turbo Boost
const SPEED_RAMP_DISTANCE = 420.0; // meters to cover ~63% of speed ramp

// Bunny-hop physics (peak height ~1.08m, total airtime ~0.68s)
const CROUCH_DURATION = 0.065; // 65ms anticipation crouch
const JUMP_BUFFER_TIME = 0.12; // 120ms pre-landing input buffer
const COYOTE_TIME = 0.09; // 90ms forgiving edge window
const JUMP_GRAVITY = 18.68; // m/s^2
const JUMP_LAUNCH_VY = 6.35; // m/s -> peak ~1.079m

// Bike collision core (slightly inset for fair, forgiving dodging)
const BIKE_HALF_X = 0.30;
const BIKE_HALF_Z = 0.56;

// Street lanes inside drivable [-2.35, +2.35]
const LANES: readonly number[] = [-1.48, 0.0, 1.48];
const CAMERA_MODES: readonly GameCameraMode[] = ['chase', 'hero', 'wheel'];

// Active object caps (staying safely under src/game/props.ts pool budgets)
const MAX_ACTIVE_APPLES = 42;
const MAX_ACTIVE_CROISSANTS = 10;
const MAX_ACTIVE_CRATES = 16;
const MAX_ACTIVE_BARRELS = 12;
const MAX_ACTIVE_SIGNS = 9;
const MAX_ACTIVE_PUDDLES = 12;
const MAX_ACTIVE_RAMPS = 8;
const MAX_ACTIVE_SPRINGS = 8;
const MAX_ACTIVE_BRIDGES = 4;
const MAX_ACTIVE_BOOST_PADS = 8;
const MAX_ACTIVE_RINGS = 8;
const MAX_ACTIVE_CARTS = 6;
const MAX_ACTIVE_PIGEONS = 12;

type JumpState = 'grounded' | 'crouch' | 'airborne';

function pulseBellCurve(t: number, center: number, halfWidth: number): number {
  const d = Math.abs(t - center) / halfWidth;
  if (d >= 1) return 0;
  const c = 1 - d * d;
  return c * c * c;
}

function blinkEnvelope(t: number, center: number): number {
  const dt = t - center;
  if (dt < -0.18 || dt > 0.22) return 0;
  if (dt < -0.03) return smootherstep(-0.18, -0.03, dt);
  if (dt <= 0.03) return 1.0;
  return 1.0 - smootherstep(0.03, 0.22, dt);
}

function readStoredHighScore(): number {
  try {
    const raw = globalThis.localStorage?.getItem(HIGH_SCORE_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeStoredHighScore(score: number): void {
  try {
    globalThis.localStorage?.setItem(HIGH_SCORE_STORAGE_KEY, String(Math.max(0, Math.floor(score))));
  } catch {
    // Ignore storage errors in private/sandboxed/headless browsers
  }
}

export function createGameEngine(seed = 202604): GameEngine {
  const baseSeed = seed >>> 0 || 202604;
  let runCounter = 0;
  let rng = new SeededRNG(baseSeed);

  let phase: GamePhase = 'title';
  let cameraMode: GameCameraMode = 'chase';
  let elapsed = 0;
  let titleElapsed = 0;

  // Rider physical state
  let x = 0;
  let z = 0;
  let vx = 0;
  let vz = BASE_SPEED_Z;
  let ax = 0;
  let roll = 0;
  let steer = 0;
  let yaw = 0;
  let arcLength = 0;
  let wheelAngle = 0;
  let crankAngle = 0;

  // Bunny-hop & squash/stretch state
  let jumpState: JumpState = 'grounded';
  let jumpY = 0;
  let jumpVy = 0;
  let jumpPitch = 0;
  let crouchTimer = 0;
  let jumpBufferTimer = 0;
  let coyoteTimer = COYOTE_TIME;
  let squash = 0;
  let squashVel = 0;

  // Action timers & input edge memory
  let bellPulse = 0;
  let bellAnimAge = 99;
  let bellCooldown = 0;
  let waveAge = 99;
  let waveCooldown = 0;
  let puddleSlowTimer = 0;
  let hitSlowTimer = 0;
  let speedPadTimer = 0;
  let supportY = 0;
  let onRampPitch = 0;
  let boostDuration = 2.2;
  let boostBlend = 0;
  let distanceScoreRemainder = 0;
  let runStartHighScore = readStoredHighScore();
  let lastSavedHighScore = runStartHighScore;

  // Blinking scheduler
  let nextBlinkTime = 2.6;
  let currentBlinkCenter = -10;

  // Input rising-edge latches
  let prevJumpPressed = false;
  let prevBellPressed = false;
  let prevWavePressed = false;

  // Procedural wave generator cursor & fairness tracking
  let nextWaveZ = 24.0;
  let waveIndex = 0;
  let lastOpenLane = 1; // 0 = right (-1.48), 1 = center (0), 2 = left (+1.48)
  let nextObstacleId = 1;
  let nextCollectibleId = 1;
  let nextPigeonId = 1;

  // Active arrays + recycle free-lists for zero steady-state GC
  const obstacles: ObstacleItem[] = [];
  const obstaclePool: ObstacleItem[] = [];
  const collectibles: CollectibleItem[] = [];
  const collectiblePool: CollectibleItem[] = [];
  const pigeons: PigeonFlockItem[] = [];
  const pigeonPool: PigeonFlockItem[] = [];

  const events: GameEvent[] = [];
  const pendingEvents: GameEvent[] = [];

  // Active kind counters so we strictly respect props.ts pool sizes
  const obstacleCounts: Record<ObstacleKind, number> = {
    crate: 0,
    barrel: 0,
    sign: 0,
    puddle: 0,
    ramp: 0,
    spring: 0,
    bridge: 0,
    boost_pad: 0,
    ring: 0,
    cart: 0
  };
  const collectibleCounts: Record<CollectibleKind, number> = {
    apple: 0,
    croissant: 0
  };

  // Pre-allocated mutable snapshot sub-objects (mutated in place -> zero per-frame allocations)
  const kinematics: BikeKinematics = {
    t: 0,
    x: 0,
    z: 0,
    yaw: 0,
    roll: 0,
    steer: 0,
    arcLength: 0,
    speed: BASE_SPEED_Z,
    wheelAngle: 0,
    crankAngle: 0,
    curvature: 0
  };

  const frogAction: FrogActionState = {
    bodyBob: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    breath: 0.5,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    blink: 0,
    throatPuff: 0,
    puffAnticipate: 0,
    waveBlend: 0,
    waveAnticipate: 0,
    waveOsc: 0,
    waveWristOsc: 0,
    bellFlick: 0
  };

  const stats: GameStats = {
    score: 0,
    highScore: runStartHighScore,
    distance: 0,
    speed: BASE_SPEED_Z,
    apples: 0,
    croissants: 0,
    pigeonsFlushed: 0,
    combo: 1,
    maxCombo: 1,
    comboTimer: 0,
    hearts: MAX_HEARTS,
    maxHearts: MAX_HEARTS,
    boostCharge: 0,
    boostActive: 0,
    invulnTimer: 0,
    hitFlash: 0,
    isNewBest: false
  };

  const snapshot: GameSnapshot = {
    phase,
    elapsed,
    kinematics,
    frogAction,
    jumpY,
    jumpPitch,
    squash,
    stats,
    obstacles,
    collectibles,
    pigeons,
    events,
    cameraMode,
    bellPulse
  };

  function emit(ev: GameEvent): void {
    events.push(ev);
  }

  function queueEvent(ev: GameEvent): void {
    pendingEvents.push(ev);
    events.push(ev);
  }

  function addScore(points: number, persistNow = false): void {
    if (points <= 0) return;
    stats.score += Math.round(points);
    if (stats.score > stats.highScore) {
      stats.highScore = stats.score;
      if (stats.score > runStartHighScore) {
        stats.isNewBest = true;
      }
      if (persistNow || stats.highScore - lastSavedHighScore >= 100) {
        lastSavedHighScore = stats.highScore;
        writeStoredHighScore(stats.highScore);
      }
    }
  }

  function bumpCombo(): void {
    if (stats.comboTimer > 0) {
      stats.combo = Math.min(MAX_COMBO, stats.combo + 1);
    } else {
      stats.combo = 1;
    }
    if (stats.combo > stats.maxCombo) {
      stats.maxCombo = stats.combo;
    }
    stats.comboTimer = COMBO_DURATION;
  }

  function clearWorldItems(): void {
    while (obstacles.length > 0) {
      const item = obstacles.pop()!;
      obstaclePool.push(item);
    }
    while (collectibles.length > 0) {
      const item = collectibles.pop()!;
      collectiblePool.push(item);
    }
    while (pigeons.length > 0) {
      const item = pigeons.pop()!;
      pigeonPool.push(item);
    }
    obstacleCounts.crate = 0;
    obstacleCounts.barrel = 0;
    obstacleCounts.sign = 0;
    obstacleCounts.puddle = 0;
    obstacleCounts.ramp = 0;
    obstacleCounts.spring = 0;
    obstacleCounts.bridge = 0;
    obstacleCounts.boost_pad = 0;
    obstacleCounts.ring = 0;
    obstacleCounts.cart = 0;
    collectibleCounts.apple = 0;
    collectibleCounts.croissant = 0;
  }

  function canSpawnObstacle(kind: ObstacleKind): boolean {
    switch (kind) {
      case 'crate':
        return obstacleCounts.crate < MAX_ACTIVE_CRATES;
      case 'barrel':
        return obstacleCounts.barrel < MAX_ACTIVE_BARRELS;
      case 'sign':
        return obstacleCounts.sign < MAX_ACTIVE_SIGNS;
      case 'puddle':
        return obstacleCounts.puddle < MAX_ACTIVE_PUDDLES;
      case 'ramp':
        return obstacleCounts.ramp < MAX_ACTIVE_RAMPS;
      case 'spring':
        return obstacleCounts.spring < MAX_ACTIVE_SPRINGS;
      case 'bridge':
        return obstacleCounts.bridge < MAX_ACTIVE_BRIDGES;
      case 'boost_pad':
        return obstacleCounts.boost_pad < MAX_ACTIVE_BOOST_PADS;
      case 'ring':
        return obstacleCounts.ring < MAX_ACTIVE_RINGS;
      case 'cart':
        return obstacleCounts.cart < MAX_ACTIVE_CARTS;
    }
  }

  interface ObstacleExtras {
    y?: number;
    radiusZ?: number;
    patrolAmp?: number;
    patrolSpeed?: number;
    patrolPhase?: number;
  }

  function spawnObstacle(kind: ObstacleKind, ox: number, oz: number, oyaw = 0, extras?: ObstacleExtras): void {
    if (!canSpawnObstacle(kind)) return;
    const item = obstaclePool.pop() ?? {
      id: 0,
      kind,
      x: 0,
      z: 0,
      radiusX: 0.45,
      radiusZ: 0.45,
      height: 0.7,
      yaw: 0,
      hit: false,
      cleared: false
    };
    item.id = nextObstacleId++;
    item.kind = kind;
    item.x = clamp(ox, -GAME_LANE_HALF_WIDTH + 0.15, GAME_LANE_HALF_WIDTH - 0.15);
    item.z = oz;
    item.yaw = oyaw;
    item.hit = false;
    item.cleared = false;
    item.y = extras?.y;
    item.baseX = item.x;
    item.patrolAmp = extras?.patrolAmp ?? 0;
    item.patrolSpeed = extras?.patrolSpeed ?? 0;
    item.patrolPhase = extras?.patrolPhase ?? 0;
    item.vx = 0;

    if (kind === 'crate') {
      item.radiusX = 0.46;
      item.radiusZ = 0.46;
      item.height = 0.68;
    } else if (kind === 'barrel') {
      item.radiusX = 0.42;
      item.radiusZ = 0.42;
      item.height = 0.84;
    } else if (kind === 'sign') {
      item.radiusX = 0.42;
      item.radiusZ = 0.34;
      item.height = 0.86;
    } else if (kind === 'puddle') {
      item.radiusX = 1.02;
      item.radiusZ = 1.22;
      item.height = 0.08;
    } else if (kind === 'ramp') {
      // Wooden cobblestone jump ramp (3.3m long, launches ~2.3m high!)
      item.radiusX = 0.74;
      item.radiusZ = 1.65;
      item.height = 0.82;
      item.yaw = 0;
    } else if (kind === 'spring') {
      // Striped European trampoline bounce pad
      item.radiusX = 0.74;
      item.radiusZ = 0.80;
      item.height = 0.28;
      item.yaw = 0;
    } else if (kind === 'bridge') {
      // Elevated festival timber market catwalk bridge (13m long, 1.05m high, passable under & over!)
      item.radiusX = 0.90;
      item.radiusZ = extras?.radiusZ ?? 6.5;
      item.height = 1.05;
      item.yaw = 0;
    } else if (kind === 'boost_pad') {
      // Glowing golden chevron speed strip
      item.radiusX = 0.76;
      item.radiusZ = 1.38;
      item.height = 0.05;
      item.yaw = 0;
    } else if (kind === 'ring') {
      // Overhead golden floral festival hoop
      item.radiusX = 0.96;
      item.radiusZ = 0.55;
      item.height = 0.96;
      item.y = extras?.y ?? 2.18;
      item.yaw = 0;
    } else {
      // Rolling wooden European bakery cart (moving hazard)
      item.radiusX = 0.52;
      item.radiusZ = 0.54;
      item.height = 0.80;
    }

    obstacles.push(item);
    obstacleCounts[kind]++;
  }

  function spawnCollectible(kind: CollectibleKind, cx: number, cy: number, cz: number): void {
    if (kind === 'apple' && collectibleCounts.apple >= MAX_ACTIVE_APPLES) return;
    if (kind === 'croissant' && collectibleCounts.croissant >= MAX_ACTIVE_CROISSANTS) return;

    const item = collectiblePool.pop() ?? {
      id: 0,
      kind,
      x: 0,
      y: 0.65,
      z: 0,
      collected: false,
      collectAge: 0
    };
    item.id = nextCollectibleId++;
    item.kind = kind;
    item.x = clamp(cx, -GAME_LANE_HALF_WIDTH + 0.12, GAME_LANE_HALF_WIDTH - 0.12);
    item.y = cy;
    item.z = cz;
    item.collected = false;
    item.collectAge = 0;

    collectibles.push(item);
    collectibleCounts[kind]++;
  }

  function spawnPigeonFlock(px: number, pz: number): void {
    if (pigeons.length >= MAX_ACTIVE_PIGEONS) return;
    const item = pigeonPool.pop() ?? {
      id: 0,
      x: 0,
      z: 0,
      seed: 0,
      startled: false,
      startleTime: 0,
      yaw: 0
    };
    item.id = nextPigeonId++;
    item.x = clamp(px, -GAME_LANE_HALF_WIDTH + 0.2, GAME_LANE_HALF_WIDTH - 0.2);
    item.z = pz;
    item.seed = rng.int(1, 99999);
    item.startled = false;
    item.startleTime = 0;
    item.yaw = rng.range(-Math.PI, Math.PI);

    pigeons.push(item);
  }

  function pickReachableLane(prevLane: number): number {
    // Allow staying in lane or moving 1 lane over (never forces impossible cross-road teleport)
    const candidates: number[] = [];
    for (let i = 0; i < 3; i++) {
      if (Math.abs(i - prevLane) <= 1) candidates.push(i);
    }
    return rng.pick(candidates);
  }

  function spawnAppleArc(startX: number, endX: number, startZ: number, count: number, spacingZ: number, arcHeight = 0): void {
    for (let i = 0; i < count; i++) {
      const u = count > 1 ? i / (count - 1) : 0.5;
      const axPos = lerp(startX, endX, smootherstep(0, 1, u));
      const ayPos = 0.68 + Math.sin(u * Math.PI) * arcHeight;
      spawnCollectible('apple', axPos, ayPos, startZ + i * spacingZ);
    }
  }

  function spawnNextWave(): void {
    const wz = nextWaveZ;
    const difficulty = clamp(wz / 380.0, 0, 1);
    const waveGap = lerp(17.0, 13.0, difficulty);
    const solidKinds: readonly ObstacleKind[] = ['crate', 'barrel', 'sign'];

    // Wave 0: Welcome apple curve + pigeon flock + Speed Pad straight into first Wooden Jump Ramp & Sky Arc!
    if (waveIndex === 0) {
      spawnAppleArc(0, LANES[1], wz, 3, 2.3, 0);
      spawnPigeonFlock(LANES[0] * 0.9, wz + 4.5);
      spawnObstacle('boost_pad', LANES[1], wz + 9.2);
      spawnObstacle('ramp', LANES[1], wz + 14.5);
      // Crate sits right behind ramp lip so jumping feels heroic!
      spawnObstacle('crate', LANES[1], wz + 18.2, 0.08);
      spawnCollectible('apple', LANES[1], 1.55, wz + 17.5);
      spawnCollectible('apple', LANES[1], 2.15, wz + 19.6);
      spawnCollectible('croissant', LANES[1], 2.05, wz + 21.8);
      spawnObstacle('ring', LANES[1], wz + 19.8, 0, { y: 2.15 });
      lastOpenLane = 1;
      nextWaveZ = wz + 29.0;
      waveIndex++;
      return;
    }

    // Wave 1: Elevated Festival Sky Bridge setpiece (Jump Ramp -> 13m Elevated Bridge + barrels below!)
    if (waveIndex === 1) {
      const bLane = 2; // Left sunlit lane
      const bx = LANES[bLane] * 0.88;
      const sideX = LANES[0] * 0.85;
      spawnObstacle('ramp', bx, wz + 3.0);
      spawnObstacle('bridge', bx, wz + 13.0, 0, { radiusZ: 6.2 });
      // Elevated apples + croissant along the sunlit bridge deck (y = 1.05 + 0.68 = 1.73m)
      spawnCollectible('apple', bx, 1.78, wz + 8.5);
      spawnCollectible('apple', bx, 1.78, wz + 10.8);
      spawnCollectible('croissant', bx, 1.88, wz + 13.2);
      spawnCollectible('apple', bx, 1.78, wz + 15.6);
      spawnCollectible('apple', bx, 1.78, wz + 17.9);
      // Ground-level alternative route & atmosphere underneath
      spawnObstacle('barrel', bx, wz + 12.2, 0.14);
      spawnObstacle('puddle', sideX, wz + 11.5, 0.1);
      spawnCollectible('apple', sideX, 0.95, wz + 9.4);
      spawnCollectible('apple', sideX, 1.32, wz + 11.5);
      spawnPigeonFlock(LANES[1], wz + 5.5);
      lastOpenLane = bLane;
      nextWaveZ = wz + 27.5;
      waveIndex++;
      return;
    }

    // Wave 2: Bouncy Bistro Spring Pad -> Overhead Sky Hoop + Rolling Bakery Cart below!
    if (waveIndex === 2) {
      spawnObstacle('spring', LANES[1], wz + 3.2);
      spawnObstacle('cart', LANES[1], wz + 7.2, Math.PI * 0.5, {
        patrolAmp: 1.55,
        patrolSpeed: 1.85,
        patrolPhase: 0.4
      });
      spawnObstacle('ring', LANES[1], wz + 7.6, 0, { y: 2.02 });
      spawnCollectible('apple', LANES[1], 1.72, wz + 5.6);
      spawnCollectible('croissant', LANES[1], 2.05, wz + 7.6);
      spawnCollectible('apple', LANES[1], 1.68, wz + 9.8);
      spawnPigeonFlock(LANES[0] * 0.92, wz + 12.8);
      lastOpenLane = 1;
      nextWaveZ = wz + 21.0;
      waveIndex++;
      return;
    }

    // Weighted setpiece selection for constantly engaging, vertical European street flow
    const rollPattern = rng.next();

    if (rollPattern < 0.17) {
      // Setpiece 1: Sky Bridge Run (Ramp or Spring -> 13m Elevated Timber Bridge -> Exit Golden Hoop!)
      const bLane = pickReachableLane(lastOpenLane);
      const bx = LANES[bLane] * 0.88;
      const useSpring = rng.chance(0.45);
      if (useSpring) {
        spawnObstacle('spring', bx, wz + 3.2);
      } else {
        spawnObstacle('ramp', bx, wz + 3.0);
      }
      spawnObstacle('bridge', bx, wz + 13.0, 0, { radiusZ: 6.2 });
      spawnCollectible('apple', bx, 1.78, wz + 8.6);
      spawnCollectible('apple', bx, 1.78, wz + 10.9);
      spawnCollectible(rng.chance(0.65) ? 'croissant' : 'apple', bx, 1.88, wz + 13.2);
      spawnCollectible('apple', bx, 1.78, wz + 15.5);
      spawnCollectible('apple', bx, 1.78, wz + 17.8);
      if (rng.chance(0.7)) {
        spawnObstacle('ring', bx, wz + 21.2, 0, { y: 2.0 });
      }
      // Ground hazards below/beside keep the low route lively too
      const lowLane = bLane === 0 ? 2 : bLane === 2 ? 0 : rng.chance(0.5) ? 0 : 2;
      spawnObstacle(rng.pick(solidKinds), bx, wz + 12.8, rng.range(-0.2, 0.2));
      spawnObstacle(rng.pick(solidKinds), LANES[lowLane], wz + 16.0, rng.range(-0.2, 0.2));
      if (rng.chance(0.6)) {
        spawnPigeonFlock(LANES[lowLane] * 0.85, wz + 7.5);
      }
      lastOpenLane = bLane;
      nextWaveZ = wz + 28.5;
    } else if (rollPattern < 0.34) {
      // Setpiece 2: Speed Pad Turbo Ramp -> Overhead Sky Hoop over wide hazard + Rolling Cart!
      const jLane = pickReachableLane(lastOpenLane);
      const jx = LANES[jLane] * 0.85;
      spawnObstacle('boost_pad', jx, wz + 1.8);
      spawnObstacle('ramp', jx, wz + 7.2);
      // Obstacles to sail heroically over!
      spawnObstacle('puddle', jx, wz + 12.2, rng.range(-0.15, 0.15));
      spawnObstacle(rng.pick(solidKinds), jx, wz + 14.6, rng.range(-0.18, 0.18));
      spawnObstacle('ring', jx, wz + 13.2, 0, { y: 2.24 });
      spawnCollectible('apple', jx, 1.82, wz + 10.8);
      spawnCollectible(rng.chance(0.65) ? 'croissant' : 'apple', jx, 2.26, wz + 13.2);
      spawnCollectible('apple', jx, 1.78, wz + 15.6);
      // Side lane stays open for cautious ground riders
      const sideLane = jLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
      spawnCollectible('apple', LANES[sideLane], 0.68, wz + 11.5);
      spawnCollectible('apple', LANES[sideLane], 0.68, wz + 14.0);
      lastOpenLane = jLane;
      nextWaveZ = wz + 23.0;
    } else if (rollPattern < 0.50) {
      // Setpiece 3: Double Spring-Pad Aerial Chain!
      const lane1 = pickReachableLane(lastOpenLane);
      const lane2 = pickReachableLane(lane1);
      const x1 = LANES[lane1] * 0.84;
      const x2 = LANES[lane2] * 0.84;
      spawnObstacle('spring', x1, wz + 2.6);
      spawnObstacle(rng.pick(solidKinds), x1, wz + 6.4, rng.range(-0.2, 0.2));
      spawnCollectible('apple', lerp(x1, x2, 0.35), 1.82, wz + 5.6);
      spawnCollectible('apple', lerp(x1, x2, 0.65), 1.86, wz + 7.8);
      // Second spring pad catches your landing for a chained double-boing into a Golden Hoop!
      const chainGap = lerp(9.4, 11.2, difficulty);
      spawnObstacle('spring', x2, wz + 2.6 + chainGap);
      spawnObstacle('ring', x2, wz + 2.6 + chainGap + 4.4, 0, { y: 2.08 });
      spawnCollectible('croissant', x2, 2.08, wz + 2.6 + chainGap + 4.4);
      spawnPigeonFlock(LANES[lane2 === 0 ? 2 : 0] * 0.85, wz + 2.6 + chainGap + 7.8);
      lastOpenLane = lane2;
      nextWaveZ = wz + chainGap + 15.5;
    } else if (rollPattern < 0.66) {
      // Setpiece 4: Rolling European Bakery Carts Slalom (moving timing hazards + curving apple ribbon!)
      const startLane = lastOpenLane;
      const endLane = pickReachableLane(startLane);
      spawnObstacle('cart', 0, wz + 4.5, Math.PI * 0.5, {
        patrolAmp: 1.62,
        patrolSpeed: lerp(1.75, 2.45, difficulty),
        patrolPhase: rng.range(0, Math.PI * 2)
      });
      spawnObstacle('cart', 0, wz + 13.5, -Math.PI * 0.5, {
        patrolAmp: 1.62,
        patrolSpeed: lerp(1.85, 2.6, difficulty),
        patrolPhase: rng.range(0, Math.PI * 2)
      });
      spawnAppleArc(LANES[startLane], LANES[endLane], wz + 1.5, 6, 2.7, 0.28);
      if (rng.chance(0.65)) {
        spawnPigeonFlock(LANES[endLane === 0 ? 2 : 0] * 0.88, wz + 17.5);
      }
      lastOpenLane = endLane;
      nextWaveZ = wz + 22.5;
    } else if (rollPattern < 0.79) {
      // Setpiece 5: Bistro 2-Lane Gate + Optional Ramp Over Left/Right Barricade!
      const openLane = pickReachableLane(lastOpenLane);
      const blockedLanes: number[] = [];
      for (let i = 0; i < 3; i++) {
        if (i !== openLane) blockedLanes.push(i);
      }
      const hopLane = blockedLanes[0];
      spawnObstacle('ramp', LANES[hopLane], wz + 1.6);
      spawnObstacle(rng.pick(solidKinds), LANES[hopLane], wz + 5.8, rng.range(-0.2, 0.2));
      spawnObstacle(rng.pick(solidKinds), LANES[blockedLanes[1]], wz + 5.8, rng.range(-0.22, 0.22));
      spawnObstacle('ring', LANES[hopLane], wz + 6.8, 0, { y: 2.18 });
      spawnCollectible('croissant', LANES[hopLane], 2.18, wz + 6.8);

      // Safe low ground line through the open lane
      spawnCollectible('apple', LANES[openLane], 0.68, wz + 2.5);
      spawnCollectible('apple', LANES[openLane], 0.68, wz + 5.5);
      spawnCollectible('apple', LANES[openLane], 0.68, wz + 8.5);
      lastOpenLane = openLane;
      nextWaveZ = wz + waveGap + 3.5;
    } else if (rollPattern < 0.90) {
      // Setpiece 6: Sunlit Pigeon Plaza + Golden Speed Pad Runway!
      const startLane = lastOpenLane;
      const endLane = pickReachableLane(startLane);
      spawnObstacle('boost_pad', LANES[startLane], wz + 2.2);
      spawnAppleArc(LANES[startLane], LANES[endLane], wz + 4.0, 5, 2.4, 0);
      const flockLaneA = startLane === 0 ? 2 : 0;
      const flockLaneB = endLane === 1 ? (flockLaneA === 0 ? 2 : 0) : 1;
      spawnPigeonFlock(LANES[flockLaneA] * 0.88, wz + 5.0);
      spawnPigeonFlock(LANES[flockLaneB] * 0.82, wz + 11.2);
      const sideBlock = endLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
      spawnObstacle(rng.pick(solidKinds), LANES[sideBlock], wz + 14.0, rng.range(-0.2, 0.2));
      lastOpenLane = endLane;
      nextWaveZ = wz + waveGap + 4.0;
    } else {
      // Setpiece 7: Rhythm Puddle-Hop + Crate Sprint
      const pLane = pickReachableLane(lastOpenLane);
      const px = LANES[pLane] * 0.84;
      spawnObstacle('puddle', px, wz + 3.5, rng.range(-0.22, 0.22));
      spawnCollectible('apple', px, 0.94, wz + 1.3);
      spawnCollectible(rng.chance(0.6) ? 'croissant' : 'apple', px, 1.34, wz + 3.5);
      spawnCollectible('apple', px, 0.94, wz + 5.7);

      const nextLane = pickReachableLane(pLane);
      const hopGap = lerp(10.5, 9.0, difficulty);
      spawnObstacle('crate', LANES[nextLane], wz + 3.5 + hopGap, rng.range(-0.14, 0.14));
      spawnCollectible('apple', LANES[nextLane], 1.34, wz + 3.5 + hopGap);
      lastOpenLane = nextLane;
      nextWaveZ = wz + hopGap + waveGap;
    }

    waveIndex++;
  }

  function ensureWavesAhead(): void {
    const horizonZ = z + 96.0;
    let guard = 0;
    while (nextWaveZ < horizonZ && guard < 12) {
      spawnNextWave();
      guard++;
    }
  }

  function pruneOldItems(dt: number): void {
    const cullZ = z - 14.0;

    // Obstacles (account for radiusZ so long elevated bridges don't pop out while still underfoot!)
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const obs = obstacles[i];
      if (obs.z + obs.radiusZ < cullZ) {
        obstacleCounts[obs.kind] = Math.max(0, obstacleCounts[obs.kind] - 1);
        const last = obstacles.pop()!;
        if (i < obstacles.length) obstacles[i] = last;
        obstaclePool.push(obs);
      }
    }

    // Collectibles
    for (let i = collectibles.length - 1; i >= 0; i--) {
      const col = collectibles[i];
      if (col.collected) {
        col.collectAge += dt;
      }
      if (col.z < cullZ || (col.collected && col.collectAge > 0.45)) {
        collectibleCounts[col.kind] = Math.max(0, collectibleCounts[col.kind] - 1);
        const last = collectibles.pop()!;
        if (i < collectibles.length) collectibles[i] = last;
        collectiblePool.push(col);
      }
    }

    // Street Pigeons
    for (let i = pigeons.length - 1; i >= 0; i--) {
      const p = pigeons[i];
      const expiredFlight = p.startled && elapsed - p.startleTime > 5.0;
      if (p.z < cullZ - 3.0 || expiredFlight) {
        const last = pigeons.pop()!;
        if (i < pigeons.length) pigeons[i] = last;
        pigeonPool.push(p);
      }
    }
  }

  function updateBlink(t: number): number {
    if (t >= nextBlinkTime) {
      currentBlinkCenter = t + 0.18;
      nextBlinkTime = t + rng.range(3.0, 5.1);
    }
    return blinkEnvelope(t, currentBlinkCenter);
  }

  function syncSnapshotFields(): void {
    kinematics.t = phase === 'title' ? titleElapsed : elapsed;
    kinematics.x = x;
    kinematics.z = z;
    kinematics.yaw = yaw;
    kinematics.roll = roll;
    kinematics.steer = steer;
    kinematics.arcLength = arcLength;
    kinematics.speed = Math.hypot(vx, vz);
    kinematics.wheelAngle = wheelAngle;
    kinematics.crankAngle = crankAngle;
    const spd = Math.max(0.5, kinematics.speed);
    kinematics.curvature = (vz * ax) / (spd * spd * spd);

    stats.speed = kinematics.speed;

    snapshot.phase = phase;
    snapshot.elapsed = phase === 'title' ? titleElapsed : elapsed;
    snapshot.jumpY = jumpY;
    snapshot.jumpPitch = jumpPitch;
    snapshot.squash = squash;
    snapshot.cameraMode = cameraMode;
    snapshot.bellPulse = bellPulse;
  }

  function resetRunState(targetPhase: GamePhase): void {
    runCounter++;
    rng = new SeededRNG(baseSeed + runCounter * 7919);

    clearWorldItems();
    events.length = 0;
    pendingEvents.length = 0;

    phase = targetPhase;
    elapsed = 0;
    x = 0;
    z = 0;
    vx = 0;
    vz = targetPhase === 'title' ? BASE_SPEED_Z : BASE_START_SPEED;
    ax = 0;
    roll = 0;
    steer = 0;
    yaw = 0;
    arcLength = 0;
    wheelAngle = 0;
    crankAngle = 0;

    jumpState = 'grounded';
    jumpY = 0;
    jumpVy = 0;
    jumpPitch = 0;
    crouchTimer = 0;
    jumpBufferTimer = 0;
    coyoteTimer = COYOTE_TIME;
    squash = 0;
    squashVel = 0;

    bellPulse = 0;
    bellAnimAge = 99;
    bellCooldown = 0;
    waveAge = 99;
    waveCooldown = 0;
    puddleSlowTimer = 0;
    hitSlowTimer = 0;
    speedPadTimer = 0;
    supportY = 0;
    onRampPitch = 0;
    boostBlend = 0;
    distanceScoreRemainder = 0;

    nextBlinkTime = 2.4;
    currentBlinkCenter = -10;

    prevJumpPressed = false;
    prevBellPressed = false;
    prevWavePressed = false;

    nextWaveZ = 22.0;
    waveIndex = 0;
    lastOpenLane = 1;

    runStartHighScore = Math.max(stats.highScore, readStoredHighScore());
    lastSavedHighScore = runStartHighScore;

    stats.score = 0;
    stats.highScore = runStartHighScore;
    stats.distance = 0;
    stats.speed = vz;
    stats.apples = 0;
    stats.croissants = 0;
    stats.pigeonsFlushed = 0;
    stats.combo = 1;
    stats.maxCombo = 1;
    stats.comboTimer = 0;
    stats.hearts = MAX_HEARTS;
    stats.maxHearts = MAX_HEARTS;
    stats.boostCharge = 0;
    stats.boostActive = 0;
    stats.invulnTimer = 0;
    stats.hitFlash = 0;
    stats.isNewBest = false;

    if (targetPhase === 'playing') {
      ensureWavesAhead();
      queueEvent({ type: 'start', x: 0, y: 0.9, z: 0 });
    }

    syncSnapshotFields();
  }

  function stepTitle(dt: number): void {
    titleElapsed += dt;
    const t = titleElapsed;

    const targetX = bikeX(t);
    const targetVx = bikeVx(t);
    const targetAx = bikeAx(t);

    x = targetX;
    vx = targetVx;
    vz = BASE_SPEED_Z;
    ax = targetAx;
    z += vz * dt;

    const speed = Math.hypot(vx, vz);
    const ds = speed * dt;
    arcLength += ds;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle = wheelAngle / GEAR_RATIO;

    yaw = Math.atan2(vx, vz);
    const curvature = (vz * ax) / (speed * speed * speed);
    const lateralAccel = speed * speed * curvature;
    const idealLean = Math.atan2(lateralAccel, 9.81);
    const pedalSway = 0.022 * Math.sin(crankAngle);
    roll = clamp(-idealLean * 1.35 + pedalSway, -0.16, 0.16);
    steer = clamp(Math.atan(WHEELBASE * curvature) * 1.45 + 0.015 * fbm1D(t * 0.9, 41), -0.26, 0.26);

    jumpY = 0;
    jumpPitch = 0;
    squash = 0;
    bellPulse = 0;

    // Warm living frog animation on title screen: blinks, subtle smile glances, occasional friendly ribbit wave!
    const stroke2 = crankAngle * 2;
    const breath = 0.5 + 0.5 * Math.sin(t * 2.15 + 0.4);
    const blink = updateBlink(t);

    // Every 8.5s do a cute gentle throat-puff & mini wave so the title screen feels alive
    const cycleT = t % 8.5;
    const puffAnticipate = pulseBellCurve(cycleT, 4.12, 0.14);
    const throatPuff = clamp(
      Math.max(0.72 * pulseBellCurve(cycleT, 4.30, 0.24), 0.95 * pulseBellCurve(cycleT, 4.56, 0.30)),
      0,
      1
    );
    const waveAnticipate = pulseBellCurve(cycleT, 5.55, 0.14);
    const waveBlend = smootherstep(5.65, 6.02, cycleT) * (1.0 - smootherstep(7.15, 7.65, cycleT));
    const waveOsc = Math.sin((cycleT - 6.02) * Math.PI * 3.1) * waveBlend;
    const waveWristOsc = Math.sin((cycleT - 6.02 - 0.055) * Math.PI * 3.1) * waveBlend;

    frogAction.bodyBob = 0.015 * Math.sin(stroke2 - 0.35) + 0.004 * Math.cos(crankAngle) + 0.0025 * (breath - 0.5);
    frogAction.bodyPitch = 0.016 * Math.cos(stroke2) + 0.024 * waveAnticipate - 0.028 * waveBlend;
    frogAction.bodyRoll = 0.028 * Math.sin(crankAngle) - 0.018 * waveAnticipate + 0.032 * waveBlend;
    frogAction.breath = breath;
    // Glance warmly toward the front-right (-X) hero establishing camera
    frogAction.headYaw = -0.15 + 0.09 * Math.sin(t * 0.72);
    frogAction.headPitch = -0.05 + 0.025 * Math.sin(t * 1.1) + 0.08 * puffAnticipate - 0.11 * throatPuff;
    frogAction.headRoll = 0.06 * Math.sin(t * 0.85 + 0.4) - 0.05 * puffAnticipate + 0.14 * throatPuff - 0.08 * waveBlend;
    frogAction.blink = blink;
    frogAction.throatPuff = throatPuff;
    frogAction.puffAnticipate = puffAnticipate;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = waveAnticipate;
    frogAction.waveOsc = waveOsc;
    frogAction.waveWristOsc = waveWristOsc;
    frogAction.bellFlick = 0;

    syncSnapshotFields();
  }

  function stepGameOver(dt: number): void {
    elapsed += dt;
    // Gently coast to a playful stop while keeping breathing & blinking alive behind the Game Over card
    vz = Math.max(0, vz * Math.exp(-3.4 * dt));
    vx *= Math.exp(-5.5 * dt);
    ax = 0;
    z += vz * dt;
    x = clamp(x + vx * dt, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);

    const speed = Math.hypot(vx, vz);
    const ds = speed * dt;
    arcLength += ds;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle += (ds * 0.35) / (WHEEL_RADIUS * GEAR_RATIO);

    roll *= Math.exp(-5.0 * dt);
    steer *= Math.exp(-5.0 * dt);
    yaw = speed > 0.2 ? Math.atan2(vx, vz) : yaw * Math.exp(-5.0 * dt);
    jumpY = Math.max(0, jumpY - 5.5 * dt);
    jumpPitch *= Math.exp(-8.0 * dt);
    squash *= Math.exp(-8.0 * dt);
    stats.hitFlash = Math.max(0, stats.hitFlash - dt * 2.6);
    bellPulse = Math.max(0, bellPulse - dt * 1.8);

    // Keep collected pop animations & flying pigeons updating cleanly
    pruneOldItems(dt);

    const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.2);
    const blink = updateBlink(elapsed);
    frogAction.bodyBob = 0.004 * (breath - 0.5);
    frogAction.bodyPitch = 0.04;
    frogAction.bodyRoll = 0.02 * Math.sin(elapsed * 1.1);
    frogAction.breath = breath;
    frogAction.headYaw = 0.12 * Math.sin(elapsed * 0.8);
    frogAction.headPitch = 0.04;
    frogAction.headRoll = 0.11 * Math.sin(elapsed * 0.65);
    frogAction.blink = blink;
    frogAction.throatPuff = 0;
    frogAction.puffAnticipate = 0;
    frogAction.waveBlend = 0;
    frogAction.waveAnticipate = 0;
    frogAction.waveOsc = 0;
    frogAction.waveWristOsc = 0;
    frogAction.bellFlick = 0;

    syncSnapshotFields();
  }

  function stepPlaying(dt: number, input: GameInput): void {
    elapsed += dt;

    // 1. Decay timers
    if (stats.comboTimer > 0) {
      stats.comboTimer = Math.max(0, stats.comboTimer - dt);
      if (stats.comboTimer === 0) {
        stats.combo = 1;
      }
    }
    if (stats.invulnTimer > 0) {
      stats.invulnTimer = Math.max(0, stats.invulnTimer - dt);
    }
    if (stats.hitFlash > 0) {
      stats.hitFlash = Math.max(0, stats.hitFlash - dt * 2.8);
    }
    if (puddleSlowTimer > 0) {
      puddleSlowTimer = Math.max(0, puddleSlowTimer - dt);
    }
    if (hitSlowTimer > 0) {
      hitSlowTimer = Math.max(0, hitSlowTimer - dt);
    }
    if (speedPadTimer > 0) {
      speedPadTimer = Math.max(0, speedPadTimer - dt);
    }
    if (bellCooldown > 0) {
      bellCooldown = Math.max(0, bellCooldown - dt);
    }
    if (waveCooldown > 0) {
      waveCooldown = Math.max(0, waveCooldown - dt);
    }
    bellPulse = Math.max(0, bellPulse - dt * 1.65);
    bellAnimAge += dt;
    waveAge += dt;

    // 2. Rising-edge input actions
    const jumpEdge = input.jumpPressed && !prevJumpPressed;
    const bellEdge = input.bellPressed && !prevBellPressed;
    const waveEdge = input.wavePressed && !prevWavePressed;
    prevJumpPressed = input.jumpPressed;
    prevBellPressed = input.bellPressed;
    prevWavePressed = input.wavePressed;

    if (jumpEdge) {
      jumpBufferTimer = JUMP_BUFFER_TIME;
    } else if (jumpBufferTimer > 0) {
      jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    }

    // Turbo Boost activation (works cleanly on tap or hold once boostCharge >= 0.35)
    if (input.boostPressed && stats.boostActive <= 0 && stats.boostCharge >= BOOST_MIN_CHARGE) {
      boostDuration = 1.9 + 0.7 * stats.boostCharge; // ~2.15s..2.6s
      stats.boostActive = boostDuration;
      stats.boostCharge = 0;
      emit({
        type: 'boost',
        combo: stats.combo,
        x,
        y: jumpY + 0.65,
        z,
        label: 'TURBO BOOST!'
      });
    }

    if (stats.boostActive > 0) {
      stats.boostActive = Math.max(0, stats.boostActive - dt);
    }
    const targetBoostBlend = stats.boostActive > 0 ? smoothstep(0, 0.28, stats.boostActive) : 0;
    boostBlend += (targetBoostBlend - boostBlend) * (1 - Math.exp(-10.0 * dt));

    // Brass Bell activation -> startle all street pigeons within 14m ahead!
    if (bellEdge && bellCooldown <= 0) {
      bellCooldown = 0.38;
      bellAnimAge = 0;
      bellPulse = 1.0;
      emit({ type: 'bell', x, y: jumpY + 1.02, z });

      for (let i = 0; i < pigeons.length; i++) {
        const p = pigeons[i];
        const dz = p.z - z;
        if (!p.startled && dz >= -1.5 && dz <= 14.0) {
          p.startled = true;
          p.startleTime = elapsed;
          bumpCombo();
          stats.pigeonsFlushed++;
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.14);
          const pts = 150 * stats.combo;
          addScore(pts, true);
          emit({
            type: 'pigeon_flush',
            combo: stats.combo,
            points: pts,
            x: p.x,
            y: 0.35,
            z: p.z,
            label: `+${pts} PIGEON FLUSH!`
          });
        }
      }
    }

    // Ribbit Wave Trick (F/Q) -> +75 * combo when airborne, boosting, or near collectibles/pigeons!
    if (waveEdge && waveCooldown <= 0) {
      waveAge = 0;
      waveCooldown = 1.25;

      let isStylish = jumpY > 0.10 || stats.boostActive > 0;
      if (!isStylish) {
        for (let i = 0; i < collectibles.length; i++) {
          const c = collectibles[i];
          if (!c.collected && Math.abs(c.z - z) < 5.5 && Math.abs(c.x - x) < 2.2) {
            isStylish = true;
            break;
          }
        }
      }
      if (!isStylish) {
        for (let i = 0; i < pigeons.length; i++) {
          const p = pigeons[i];
          if (Math.abs(p.z - z) < 6.0) {
            isStylish = true;
            break;
          }
        }
      }

      if (isStylish) {
        bumpCombo();
        const isBigAir = jumpY > 1.25;
        const pts = (isBigAir ? 150 : 75) * stats.combo;
        addScore(pts, true);
        stats.boostCharge = Math.min(1, stats.boostCharge + (isBigAir ? 0.14 : 0.08));
        emit({
          type: 'wave',
          combo: stats.combo,
          points: pts,
          x,
          y: jumpY + 1.28,
          z,
          label: isBigAir ? `+${pts} AIR RIBBIT!` : `+${pts} RIBBIT!`
        });
      } else {
        emit({
          type: 'wave',
          combo: stats.combo,
          points: 0,
          x,
          y: jumpY + 1.28,
          z,
          label: 'RIBBIT!'
        });
      }
    }

    // 3. Progressive forward speed & smooth lateral bicycle steering
    const baseSpeed = BASE_START_SPEED + (BASE_MAX_SPEED - BASE_START_SPEED) * (1 - Math.exp(-stats.distance / SPEED_RAMP_DISTANCE));
    let targetVz = baseSpeed + BOOST_SPEED_BONUS * boostBlend;
    if (speedPadTimer > 0) targetVz += 3.5 * Math.min(1, speedPadTimer / 0.45);
    if (puddleSlowTimer > 0) targetVz -= 1.8 * (puddleSlowTimer / 0.65);
    if (hitSlowTimer > 0) targetVz -= 2.6 * (hitSlowTimer / 0.85);
    targetVz = Math.max(3.8, targetVz);
    vz += (targetVz - vz) * (1 - Math.exp(-6.5 * dt));

    // Steering: steerAxis -1 = left (+X), +1 = right (-X); steerLeft -> +X, steerRight -> -X
    const digital = (input.steerRight ? 1 : 0) - (input.steerLeft ? 1 : 0);
    const analog = Number.isFinite(input.steerAxis) ? clamp(input.steerAxis, -1, 1) : 0;
    const rawSteer = clamp(digital !== 0 ? digital : analog, -1, 1);
    const steerDir = -rawSteer; // +1 = +X (rider's left), -1 = -X (rider's right)

    const maxLatSpeed = 4.35 + 0.16 * Math.max(0, vz - BASE_START_SPEED);
    const targetVx = steerDir * maxLatSpeed;
    const grounded = jumpState !== 'airborne';
    let latAccelRate = rawSteer !== 0 ? 15.5 : 13.5;
    if (!grounded) latAccelRate *= 0.62;

    const prevVx = vx;
    vx += (targetVx - vx) * (1 - Math.exp(-latAccelRate * dt));
    ax = dt > 1e-5 ? (vx - prevVx) / dt : 0;

    // Integrate road position
    x += vx * dt;
    if (x > GAME_LANE_HALF_WIDTH) {
      x = GAME_LANE_HALF_WIDTH;
      if (vx > 0) vx = 0;
      ax = Math.min(0, ax);
    } else if (x < -GAME_LANE_HALF_WIDTH) {
      x = -GAME_LANE_HALF_WIDTH;
      if (vx < 0) vx = 0;
      ax = Math.max(0, ax);
    }

    const dzStep = vz * dt;
    z += dzStep;
    stats.distance += dzStep;

    // Passive riding distance points (+1 per 0.4m)
    distanceScoreRemainder += dzStep * 2.5;
    if (distanceScoreRemainder >= 1.0) {
      const distPts = Math.floor(distanceScoreRemainder);
      distanceScoreRemainder -= distPts;
      addScore(distPts, false);
    }

    // Exact arcLength / wheelAngle / crankAngle integration (ZERO tire sliding on cobblestones!)
    const speed = Math.hypot(vx, vz);
    const ds = speed * dt;
    arcLength += ds;
    wheelAngle = arcLength / WHEEL_RADIUS;
    if (grounded) {
      crankAngle += ds / (WHEEL_RADIUS * GEAR_RATIO);
    } else {
      crankAngle += (ds * 0.45) / (WHEEL_RADIUS * GEAR_RATIO);
    }

    // Heading, banking roll into turns, and authentic fork steer + subtle counter-steer turn-in
    yaw = clamp(Math.atan2(vx, Math.max(0.5, vz)), -0.52, 0.52);
    const curvature = (vz * ax) / Math.max(1.0, speed * speed * speed);

    // Negative roll tilts bike toward +X (left); positive roll tilts toward -X (right)
    const leanDrive = ax * 0.58 + vx * 2.15;
    const idealLean = Math.atan2(leanDrive, 9.81);
    const pedalSway = 0.022 * Math.sin(crankAngle) * (grounded ? 1.0 : 0.25);
    const targetRoll = clamp(-idealLean * 1.18 + pedalSway, -0.35, 0.35);
    const leanError = targetRoll - roll;
    roll += leanError * (1 - Math.exp(-13.5 * dt));

    // Brief authentic counter-steer transient on turn initiation + steady turn tracking
    const steadySteer = Math.atan(WHEELBASE * curvature) * 1.15 + steerDir * 0.16;
    const counterSteer = clamp(leanError * 0.62, -0.095, 0.095);
    const targetSteer = clamp(steadySteer + counterSteer, -0.34, 0.34);
    steer += (targetSteer - steer) * (1 - Math.exp(-22.0 * dt));

    // 4A. Animate moving bakery carts & compute vertical deck support (ramps + elevated sky bridges!)
    supportY = 0;
    onRampPitch = 0;
    let rampLaunchedThisFrame = false;

    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (obs.kind === 'cart' && !obs.hit && obs.patrolAmp && obs.patrolSpeed) {
        const prevObsX = obs.x;
        const nextObsX = clamp(
          (obs.baseX ?? 0) + Math.sin(elapsed * obs.patrolSpeed + (obs.patrolPhase ?? 0)) * obs.patrolAmp,
          -GAME_LANE_HALF_WIDTH + 0.25,
          GAME_LANE_HALF_WIDTH - 0.25
        );
        obs.x = nextObsX;
        obs.vx = dt > 1e-5 ? (nextObsX - prevObsX) / dt : 0;
        obs.yaw = obs.vx >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      } else if (obs.kind === 'ramp') {
        const dx = Math.abs(obs.x - x);
        const startZ = obs.z - obs.radiusZ;
        const endZ = obs.z + obs.radiusZ;
        if (dx < obs.radiusX + 0.24 && z >= startZ - 0.15 && z <= endZ + 0.32) {
          const u = clamp((z - startZ) / Math.max(0.1, endZ - startZ), 0, 1);
          const deckY = u * obs.height;
          if (jumpY <= deckY + 0.32 && jumpVy <= 2.4) {
            if (deckY > supportY) supportY = deckY;
            onRampPitch = -0.28;
            if (!obs.cleared && (u >= 0.84 || (u >= 0.36 && jumpBufferTimer > 0))) {
              const isSuper = jumpBufferTimer > 0;
              jumpBufferTimer = 0;
              obs.cleared = true;
              obs.hit = true;
              rampLaunchedThisFrame = true;
              jumpState = 'airborne';
              jumpY = Math.max(jumpY, deckY + 0.06);
              jumpVy = isSuper ? 10.1 : 9.15;
              speedPadTimer = Math.max(speedPadTimer, isSuper ? 0.90 : 0.48);
              squash = 0.18;
              squashVel = -0.35;
              jumpPitch = -0.34;
              bumpCombo();
              const pts = (isSuper ? 300 : 200) * stats.combo;
              addScore(pts, true);
              stats.boostCharge = Math.min(1, stats.boostCharge + (isSuper ? 0.18 : 0.13));
              emit({
                type: 'ramp_launch',
                combo: stats.combo,
                points: pts,
                x,
                y: jumpY,
                z,
                label: isSuper ? `+${pts} SUPER LAUNCH!` : `+${pts} BIG AIR!`
              });
            }
          }
        }
      } else if (obs.kind === 'bridge') {
        const dx = Math.abs(obs.x - x);
        if (dx < obs.radiusX + 0.22 && z >= obs.z - obs.radiusZ - 0.25 && z <= obs.z + obs.radiusZ + 0.32) {
          if (jumpY >= obs.height - 0.38 && jumpVy <= 2.4) {
            if (obs.height > supportY) supportY = obs.height;
            if (!obs.cleared) {
              obs.cleared = true;
              bumpCombo();
              const pts = 160 * stats.combo;
              addScore(pts, true);
              stats.boostCharge = Math.min(1, stats.boostCharge + 0.12);
              emit({
                type: 'bridge_ride',
                combo: stats.combo,
                points: pts,
                x,
                y: obs.height + 0.4,
                z,
                label: `+${pts} SKY BRIDGE!`
              });
            }
          }
        }
      }
    }

    // 4B. Bunny-Hop State Machine (tracks dynamic ramp & elevated bridge supportY!)
    if (!rampLaunchedThisFrame) {
      if (jumpState === 'grounded') {
        if (jumpY > supportY + 0.06) {
          // Rode off the edge of a sky bridge -> enter smooth airborne glide with coyote window!
          jumpState = 'airborne';
          jumpVy = 0;
          coyoteTimer = COYOTE_TIME;
        } else {
          jumpY = supportY;
          coyoteTimer = COYOTE_TIME;
          if (jumpBufferTimer > 0) {
            jumpState = 'crouch';
            crouchTimer = CROUCH_DURATION;
            jumpBufferTimer = 0;
            coyoteTimer = 0;
          }
        }
      } else if (jumpState === 'crouch') {
        jumpY = Math.max(jumpY, supportY);
        crouchTimer -= dt;
        const uCrouch = clamp(1 - crouchTimer / CROUCH_DURATION, 0, 1);
        squash = lerp(squash, -0.16 * smootherstep(0, 1, uCrouch), 0.65);
        squashVel = 0;
        jumpPitch = lerp(jumpPitch, 0.05 * uCrouch, 0.5);

        if (crouchTimer <= 0) {
          jumpState = 'airborne';
          jumpY = Math.max(jumpY, supportY) + 0.001;
          jumpVy = JUMP_LAUNCH_VY;
          squash = 0.15;
          squashVel = -0.3;
          jumpPitch = -0.24; // Crisp nose-UP wheelie on takeoff!
          emit({ type: 'jump', x, y: jumpY, z });
        }
      } else {
        // Airborne parabola (supports coyote jump right off bridge lips!)
        if (coyoteTimer > 0) {
          coyoteTimer = Math.max(0, coyoteTimer - dt);
          if (jumpBufferTimer > 0 && jumpVy <= 0.5) {
            jumpBufferTimer = 0;
            coyoteTimer = 0;
            jumpVy = JUMP_LAUNCH_VY;
            squash = 0.15;
            jumpPitch = -0.24;
            emit({ type: 'jump', x, y: jumpY, z });
          }
        }
        jumpY += jumpVy * dt - 0.5 * JUMP_GRAVITY * dt * dt;
        jumpVy -= JUMP_GRAVITY * dt;

        // Negative pitch = nose UP on ascent; positive pitch = nose DOWN on descent
        const targetAirPitch = clamp(-jumpVy * 0.044, -0.34, 0.19);
        jumpPitch += (targetAirPitch - jumpPitch) * (1 - Math.exp(-14.0 * dt));

        if (jumpY <= supportY && jumpVy <= 0) {
          jumpY = supportY;
          jumpVy = 0;
          jumpState = 'grounded';
          coyoteTimer = COYOTE_TIME;
          squash = -0.22;
          squashVel = 1.65;
          jumpPitch = 0.08;
          emit({ type: 'land', x, y: supportY, z });

          // Instant buffered re-hop if player tapped jump right before touchdown!
          if (jumpBufferTimer > 0) {
            jumpState = 'crouch';
            crouchTimer = CROUCH_DURATION;
            jumpBufferTimer = 0;
          }
        }
      }
    }

    // Damped spring recovery for squash & grounded pitch (respects ramp incline!)
    if (jumpState !== 'crouch') {
      const springAcc = -185.0 * squash - 21.0 * squashVel;
      squashVel += springAcc * dt;
      squash = clamp(squash + squashVel * dt, -0.24, 0.20);
      if (Math.abs(squash) < 0.001 && Math.abs(squashVel) < 0.005) {
        squash = 0;
        squashVel = 0;
      }
    }
    if (jumpState === 'grounded') {
      const targetGroundedPitch = onRampPitch;
      jumpPitch += (targetGroundedPitch - jumpPitch) * (1 - Math.exp(-16.0 * dt));
      if (Math.abs(jumpPitch) < 0.001 && targetGroundedPitch === 0) jumpPitch = 0;
    }

    // 5. Procedural world waves ahead & old item pruning
    ensureWavesAhead();

    // 6. Collectible pickup checks
    const riderCenterY = jumpY + 0.68;
    for (let i = 0; i < collectibles.length; i++) {
      const c = collectibles[i];
      if (c.collected) continue;
      if (
        Math.abs(c.z - z) < 0.96 &&
        Math.abs(c.x - x) < 0.78 &&
        Math.abs(c.y - riderCenterY) < 0.98
      ) {
        c.collected = true;
        c.collectAge = 0.001;
        bumpCombo();
        if (c.kind === 'apple') {
          stats.apples++;
          const pts = 50 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.075);
          emit({
            type: 'apple',
            combo: stats.combo,
            points: pts,
            x: c.x,
            y: c.y,
            z: c.z,
            label: stats.combo > 1 ? `+${pts} x${stats.combo}` : `+${pts}`
          });
        } else {
          stats.croissants++;
          const pts = 200 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.22);
          let healed = false;
          if (stats.hearts < stats.maxHearts) {
            stats.hearts++;
            healed = true;
          }
          emit({
            type: 'croissant',
            healed,
            combo: stats.combo,
            points: pts,
            x: c.x,
            y: c.y,
            z: c.z,
            label: healed ? 'CROISSANT +HEART!' : `+${pts} CROISSANT!`
          });
        }
      }
    }

    // 7. Close-proximity natural pigeon takeoff (so bike never clips through perched birds)
    for (let i = 0; i < pigeons.length; i++) {
      const p = pigeons[i];
      if (!p.startled && p.z - z < 2.6 && p.z - z > -1.0 && Math.abs(p.x - x) < 1.85) {
        p.startled = true;
        p.startleTime = elapsed;
      }
    }

    // 8. Obstacle collisions, clean hops, puddle splashes & near misses
    let triggeredGameOver = false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const dx = Math.abs(obs.x - x);
      const dz = Math.abs(obs.z - z);
      const overlapX = dx < obs.radiusX + BIKE_HALF_X;
      const overlapZ = dz < obs.radiusZ + BIKE_HALF_Z;

      if (obs.kind === 'ramp' || obs.kind === 'bridge') {
        // Vertical surface support & launch already handled in 4A!
        continue;
      }

      if (obs.kind === 'spring') {
        if (!obs.cleared && overlapX && overlapZ && jumpY < 0.52) {
          obs.cleared = true;
          obs.hit = true;
          jumpState = 'airborne';
          jumpY = Math.max(jumpY, 0.30);
          jumpVy = 8.75;
          squash = 0.20;
          squashVel = -0.35;
          jumpPitch = -0.32;
          bumpCombo();
          const pts = 180 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.14);
          emit({
            type: 'spring_bounce',
            combo: stats.combo,
            points: pts,
            x: obs.x,
            y: 0.32,
            z: obs.z,
            label: `+${pts} BOING!`
          });
        }
        continue;
      }

      if (obs.kind === 'boost_pad') {
        if (!obs.cleared && overlapX && overlapZ && jumpY < 0.36) {
          obs.cleared = true;
          obs.hit = true;
          speedPadTimer = 1.15;
          bumpCombo();
          const pts = 150 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.24);
          emit({
            type: 'speed_pad',
            combo: stats.combo,
            points: pts,
            x: obs.x,
            y: 0.12,
            z: obs.z,
            label: `+${pts} SPEED PAD!`
          });
        }
        continue;
      }

      if (obs.kind === 'ring') {
        const ringY = obs.y ?? 2.15;
        if (!obs.cleared && dz < 1.15 && dx < obs.radiusX + 0.26 && Math.abs(jumpY + 0.68 - ringY) < 0.96) {
          obs.cleared = true;
          obs.hit = true;
          bumpCombo();
          const pts = 350 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.24);
          emit({
            type: 'ring_through',
            combo: stats.combo,
            points: pts,
            x: obs.x,
            y: ringY,
            z: obs.z,
            label: `+${pts} SKY HOOP!`
          });
        }
        continue;
      }

      if (obs.kind === 'puddle') {
        if (!obs.hit && !obs.cleared && overlapX && overlapZ) {
          if (jumpY < 0.14) {
            obs.hit = true;
            puddleSlowTimer = 0.65;
            emit({
              type: 'puddle_splash',
              x,
              y: 0.05,
              z: obs.z,
              label: 'SPLASH!'
            });
          } else {
            obs.cleared = true;
            bumpCombo();
            const pts = 120 * stats.combo;
            addScore(pts, true);
            stats.boostCharge = Math.min(1, stats.boostCharge + 0.10);
            emit({
              type: 'clean_hop',
              combo: stats.combo,
              points: pts,
              x,
              y: jumpY + 0.55,
              z: obs.z,
              label: `+${pts} CLEAN HOP!`
            });
          }
        }
        continue;
      }

      // Solid hazards: crate / barrel / bistro sign
      if (!obs.hit && overlapX && overlapZ) {
        if (jumpY < obs.height * 0.72) {
          obs.hit = true;
          if (stats.invulnTimer <= 0) {
            stats.hearts = Math.max(0, stats.hearts - 1);
            stats.combo = 1;
            stats.comboTimer = 0;
            stats.invulnTimer = 1.6;
            stats.hitFlash = 1.0;
            hitSlowTimer = 0.85;
            squash = -0.18;
            squashVel = 1.45;
            emit({
              type: 'hit',
              x: obs.x,
              y: obs.height * 0.6,
              z: obs.z,
              label: 'BONK!'
            });
            if (stats.hearts <= 0) {
              triggeredGameOver = true;
            }
          }
        } else if (!obs.cleared) {
          obs.cleared = true;
          bumpCombo();
          const pts = 120 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.11);
          emit({
            type: 'clean_hop',
            combo: stats.combo,
            points: pts,
            x,
            y: jumpY + 0.65,
            z: obs.z,
            label: `+${pts} CLEAN HOP!`
          });
        }
      } else if (!obs.hit && !obs.cleared && z > obs.z + obs.radiusZ * 0.45 && z < obs.z + obs.radiusZ + 1.8) {
        // Near-miss check once rider passes safely alongside a solid obstacle
        const latGap = dx - (obs.radiusX + BIKE_HALF_X);
        if (latGap >= 0 && latGap <= 0.45) {
          obs.cleared = true;
          bumpCombo();
          const pts = 100 * stats.combo;
          addScore(pts, true);
          stats.boostCharge = Math.min(1, stats.boostCharge + 0.09);
          emit({
            type: 'near_miss',
            combo: stats.combo,
            points: pts,
            x,
            y: jumpY + 0.85,
            z,
            label: `+${pts} CLOSE CALL!`
          });
        } else if (z > obs.z + obs.radiusZ + 0.9) {
          obs.cleared = true;
        }
      }
    }

    pruneOldItems(dt);

    // 9. Update expressive game-driven FrogActionState
    const stroke2 = crankAngle * 2;
    const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + 0.3);
    const crouchNorm = jumpState === 'crouch' ? clamp(1 - crouchTimer / CROUCH_DURATION, 0, 1) : 0;

    // Twin brass-bell thumb flick ("ding-ding!")
    const bellFlick =
      bellAnimAge < 0.55
        ? Math.max(pulseBellCurve(bellAnimAge, 0.06, 0.075), pulseBellCurve(bellAnimAge, 0.24, 0.075))
        : 0;

    // Ribbit wave + throat-sac puff choreography
    let puffAnticipate = 0;
    let throatPuff = 0;
    let waveAnticipate = 0;
    let waveBlend = 0;
    let waveOsc = 0;
    let waveWristOsc = 0;
    if (waveAge < 1.35) {
      puffAnticipate = pulseBellCurve(waveAge, 0.10, 0.11);
      throatPuff = clamp(
        Math.max(0.75 * pulseBellCurve(waveAge, 0.24, 0.18), 1.0 * pulseBellCurve(waveAge, 0.48, 0.22)),
        0,
        1
      );
      waveAnticipate = pulseBellCurve(waveAge, 0.08, 0.10);
      const up = smootherstep(0.10, 0.30, waveAge);
      const down = 1.0 - smootherstep(0.88, 1.22, waveAge);
      waveBlend = up * down;
      waveOsc = Math.sin((waveAge - 0.28) * Math.PI * 3.8) * waveBlend;
      waveWristOsc = Math.sin((waveAge - 0.28 - 0.055) * Math.PI * 3.8) * waveBlend;
    }

    const baseBlink = updateBlink(elapsed);
    const hitSquint = stats.hitFlash * 0.85;

    frogAction.bodyBob =
      (grounded ? 0.015 * Math.sin(stroke2 - 0.35) + 0.004 * Math.cos(crankAngle) : 0.004) +
      0.0025 * (breath - 0.5) -
      0.042 * crouchNorm;
    frogAction.bodyPitch =
      0.016 * Math.cos(stroke2) * (grounded ? 1 : 0.2) +
      0.11 * crouchNorm +
      0.11 * boostBlend -
      0.06 * clamp(jumpVy / JUMP_LAUNCH_VY, -0.5, 1.0) +
      0.025 * waveAnticipate -
      0.03 * waveBlend;
    frogAction.bodyRoll =
      0.024 * Math.sin(crankAngle) * (grounded ? 1 : 0.2) +
      roll * 0.25 -
      0.02 * waveAnticipate +
      0.035 * waveBlend;
    frogAction.breath = breath;
    frogAction.headYaw = clamp(steerDir * 0.22 + 0.05 * Math.sin(elapsed * 1.1), -0.32, 0.32);
    frogAction.headPitch =
      -0.05 -
      0.06 * boostBlend -
      0.08 * (jumpState === 'airborne' ? 1 : 0) +
      0.08 * puffAnticipate -
      0.11 * throatPuff +
      0.16 * stats.hitFlash;
    frogAction.headRoll =
      clamp(-roll * 0.45, -0.18, 0.18) - 0.05 * puffAnticipate + 0.16 * throatPuff - 0.09 * waveBlend;
    frogAction.blink = clamp(Math.max(baseBlink, hitSquint), 0, 1);
    frogAction.throatPuff = throatPuff;
    frogAction.puffAnticipate = puffAnticipate;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = waveAnticipate;
    frogAction.waveOsc = waveOsc;
    frogAction.waveWristOsc = waveWristOsc;
    frogAction.bellFlick = bellFlick;

    if (triggeredGameOver) {
      phase = 'gameover';
      if (stats.score >= stats.highScore && stats.score > 0) {
        stats.highScore = stats.score;
        lastSavedHighScore = stats.highScore;
        writeStoredHighScore(stats.highScore);
      }
      emit({
        type: 'gameover',
        points: stats.score,
        x,
        y: jumpY + 0.9,
        z
      });
    }

    syncSnapshotFields();
  }

  // Initialize title pose cleanly at t = 0
  stepTitle(0);

  return {
    start() {
      resetRunState('playing');
    },
    pause() {
      if (phase === 'playing') {
        phase = 'paused';
        snapshot.phase = phase;
        if (stats.highScore > lastSavedHighScore) {
          lastSavedHighScore = stats.highScore;
          writeStoredHighScore(stats.highScore);
        }
      }
    },
    resume() {
      if (phase === 'paused') {
        phase = 'playing';
        prevJumpPressed = false;
        prevBellPressed = false;
        prevWavePressed = false;
        snapshot.phase = phase;
      }
    },
    togglePause() {
      if (phase === 'playing') {
        phase = 'paused';
        snapshot.phase = phase;
      } else if (phase === 'paused') {
        phase = 'playing';
        prevJumpPressed = false;
        prevBellPressed = false;
        prevWavePressed = false;
        snapshot.phase = phase;
      }
    },
    restart() {
      resetRunState('playing');
    },
    returnToTitle() {
      resetRunState('title');
      stepTitle(0);
    },
    cycleCameraMode() {
      const idx = CAMERA_MODES.indexOf(cameraMode);
      cameraMode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
      snapshot.cameraMode = cameraMode;
      return cameraMode;
    },
    setCameraMode(mode: GameCameraMode) {
      cameraMode = mode;
      snapshot.cameraMode = cameraMode;
    },
    getSnapshot() {
      return snapshot;
    },
    step(dtRaw: number, input: GameInput) {
      const dt = Number.isFinite(dtRaw) ? clamp(dtRaw, 0, 0.05) : 0;

      // Flush per-frame events cleanly while delivering any pending imperative events (e.g. 'start')
      events.length = 0;
      if (pendingEvents.length > 0) {
        for (let i = 0; i < pendingEvents.length; i++) {
          events.push(pendingEvents[i]);
        }
        pendingEvents.length = 0;
      }

      if (phase === 'title') {
        stepTitle(dt);
      } else if (phase === 'playing') {
        stepPlaying(dt, input);
      } else if (phase === 'gameover') {
        stepGameOver(dt);
      } else {
        // Paused: hold everything frozen with zero events
        snapshot.phase = phase;
      }

      return snapshot;
    }
  };
}
