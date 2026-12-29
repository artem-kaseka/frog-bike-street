import { clamp, lerp, SeededRNG } from '../rng.ts';
import { POOL_BUDGETS } from './budgets.ts';
import {
  BOSS_START_Z,
  computeLaneMaskForSpan,
  COURSE_LANES,
  ENDLESS_LEG_LENGTH,
  ENDLESS_TOUR_LENGTH,
  overlapsEndlessRestArea,
  overlapsStage4BossRecovery,
  xToCourseLane,
  type CourseAuthority
} from './course.ts';
import {
  BOSS_STEAM_ACTIVE_DUR,
  BOSS_STEAM_LEAD,
  BOSS_STEAM_REACH,
  BOSS_STEAM_WARN_DUR,
  GAME_LANE_HALF_WIDTH,
  type BossState,
  type EnemyItem,
  type EnemyKind,
  type GameEvent,
  type LevelId,
  type ObstacleItem
} from './types.ts';

// Centralized pool caps imported from src/game/budgets.ts (zero runtime overflow!)
export const MAX_CATS = POOL_BUDGETS.CATS;
export const MAX_GULLS = POOL_BUDGETS.GULLS;
export const MAX_SCOOTERS = POOL_BUDGETS.SCOOTERS;
export const MAX_CHEESE = POOL_BUDGETS.CHEESE;
export const MAX_DOGS = POOL_BUDGETS.DOGS;

const MAX_BY_KIND: Record<EnemyKind, number> = {
  cat: MAX_CATS,
  gull: MAX_GULLS,
  scooter: MAX_SCOOTERS,
  cheese: MAX_CHEESE,
  dog: MAX_DOGS
};

const BIKE_HALF_X = 0.30;
const BIKE_HALF_Z = 0.56;
const ENDLESS_BOSS_TIMEOUT_SEC = 26.0;
const ENDLESS_BOSS_TIMEOUT_DIST = 340.0;

// Fixed-120Hz Baron Bullfrog timing constants (ticks / 120)
const BOSS_ENTRANCE_DEFAULT_DUR = 90 / 120; // 0.75s default (seeded 60..132t per run)
const BOSS_STAGGER_DEFAULT_DUR = 54 / 120; // 0.45s default (seeded 36..84t per phase)
const BOSS_LOCK_REQUIRED_TICKS = 18;
const STOMP_CHAIN_POINTS: readonly [number, number, number] = [400, 550, 750];

export interface EnemyBellWaveOptions {
  serial?: number;
  bellTier?: number;
  isTouchInput?: boolean;
  bikeVz?: number;
  bikeX?: number;
  perfectBellCooldownRefund?: number;
  perfectBellBonusPulse?: boolean;
}

export interface EnemyCollisionContext {
  dt: number;
  elapsed: number;
  levelId: LevelId;
  bikeX: number;
  bikeZ: number;
  bikeVz: number;
  bikeVx?: number;
  jumpY: number;
  jumpVy: number;
  boostActive: number;
  invulnTimer: number;
  goalDistance: number;
  hasBoss: boolean;
  bellWaveRadius: number;
  bellWaveActive: boolean;
  bellStunDuration: number;
  endlessTour: number;
  obstacles: readonly ObstacleItem[];
  isTouchInput?: boolean;
  bellTier?: number;
  bellSerial?: number;
  bellFreshEdge?: boolean;
  boostFreshEdge?: boolean;
  perfectBellCooldownRefund?: number;
  perfectBellBonusPulse?: boolean;
}

export interface EnemyStepCallbacks {
  onEvent(ev: GameEvent): void;
  onSkillScore(
    family: 'enemy' | 'bell' | 'precision',
    points: number,
    coins: number,
    ledgerKind: 'skill' | 'boss',
    advanceSkill: boolean
  ): void;
  onEnemyDefeated(): void;
  onStompBounce(vy: number): void;
  onHitStop(seconds: number): void;
  onPlayerDamage(obsX: number, obsY: number, obsZ: number, label: string): void;
  onBoostGain(amount: number): void;
  onMedalProgress(kind: 'scooter_overtake' | 'rain_counter' | 'boss_hit_reg'): void;
  onEndlessBossEnd?(bikeZ: number, defeated: boolean): void;
  onPerfectBell?(refundFrac: number, bonusPulse: boolean): void;
  onDraftSlingshot?(points: number, coins: number, boostGain: number, x: number, z: number): void;
  onMasteryMarker?(markerId: string): void;
  onBossLock?(): void;
  onDraftProgress?(charge: number): void;
  onStompChain?(chain: number, x: number, y: number, z: number): void;
}

export interface EnemyDirector {
  readonly enemies: EnemyItem[];
  readonly boss: BossState;
  reset(): void;
  clearAll(): void;
  setSpawnCursor(z: number): void;
  spawnEnemy(
    kind: EnemyKind,
    x: number,
    z: number,
    rng: SeededRNG,
    targetXOverride?: number,
    reinforced?: boolean
  ): EnemyItem | null;
  spawnTestEnemy(
    kind: EnemyKind,
    bikeX: number,
    bikeZ: number,
    rng: SeededRNG,
    offsetZ?: number,
    x?: number
  ): EnemyItem | null;
  activateBoss(
    goalDistance: number,
    bikeZ: number,
    onEvent: (ev: GameEvent) => void,
    isEndlessMiniBoss?: boolean,
    elapsedNow?: number
  ): void;
  triggerBossOvertime(onEvent: (ev: GameEvent) => void): void;
  applyShieldBreakStun(
    bikeX: number,
    bikeZ: number,
    radius: number,
    cb: EnemyStepCallbacks
  ): number;
  applyBellWave(
    bikeX: number,
    bikeZ: number,
    waveRadius: number,
    stunDuration: number,
    cb: EnemyStepCallbacks,
    opts?: EnemyBellWaveOptions
  ): boolean;
  step(
    ctx: EnemyCollisionContext,
    enabledEnemies: readonly EnemyKind[],
    distance: number,
    isEndless: boolean,
    course: CourseAuthority,
    rng: SeededRNG,
    cb: EnemyStepCallbacks
  ): void;
}

export function createEnemyDirector(): EnemyDirector {
  const enemies: EnemyItem[] = [];
  const pool: EnemyItem[] = [];
  const pendingHopClearIds = new Set<number>();
  const resolvedIds = new Set<number>();
  const bowlingConsumedIds = new Set<number>();
  const dogDelayedIds = new Set<number>();
  const dogDelayTimers = new Map<number, number>();
  const draftGraceTimers = new Map<number, number>();
  const nonScooterScratch: EnemyKind[] = [];
  const validLaneScratch: (0 | 1 | 2)[] = [];
  const reusableBellOpts: EnemyBellWaveOptions = {};

  let nextEnemyId = 1;
  let nextSpawnZ = 38.0;
  let lastLane: 0 | 1 | 2 = 1;
  let s2EarlyScootersSpawned = 0;
  let s2CorridorScootersSpawned = 0;

  // Bell & Stomp chain tracking
  let lastBellSerial = -1;
  let syntheticBellSerial = 0;
  let inLegacyBellWave = false;
  let freshBellBossEligibleSerial = -1;
  let lastStepBikeVz = 10.0;
  let lastStepBellTier = 0;
  let lastStepTouchInput = false;
  let prevBikeX = 0;
  let hasPrevBikeX = false;
  let enemyStompChain = 0;
  let stompChainIdleTimer = 0;
  let bossSawManualBoostEdge = false;

  // Boss state & dedicated seeded RNG stream (100% deterministic)
  let bossSpawned = false;
  let lastMiniBossTour = 0;
  let bossAttackStep = 0;
  let lastDamagedSerial = -1;
  let bossHitCount = 0;
  let lastCounterLane: -1 | 0 | 1 | 2 = -1;
  let lastCounterX = 0;
  let bossPhaseEmitted: 1 | 2 | 3 = 1;
  let bossAttackFiredInState = false;
  let bossSecondWheelFired = false;
  let bossSwerveTargetX = 0;
  let bossVulnerableX = 1.48;
  let bossCurbSweepX: number | null = null;
  let bossSteamHarmX0 = 0;
  let bossSteamHarmX1 = 0;
  let bossSteamActive = false;
  let bossAttackHitPlayerInCycle = false;

  // Dedicated seeded boss timing & 18-tick steady-aim boiler lock
  let bossRng: SeededRNG | null = null;
  let bossActivationSeedHint = 1;
  let bossCurrentEntranceDur = BOSS_ENTRANCE_DEFAULT_DUR;
  let bossCurrentStaggerDur = BOSS_STAGGER_DEFAULT_DUR;
  let bossCurrentWarnDur = 130 / 120;
  let bossCurrentRecoveryDur = 64 / 120;
  let bossCurrentVulnDur = 135 / 120;
  let bossCurrentAttackExtra = 0;
  let counterLockTicks = 0;
  let bossLockEmittedThisCycle = false;

  // Bounded Endless mini-boss tracking (Astra P0.2)
  let bossIsEndless = false;
  let bossStartElapsed = 0;
  let bossStartZ = 0;

  const counts: Record<EnemyKind, number> = {
    cat: 0,
    gull: 0,
    scooter: 0,
    cheese: 0,
    dog: 0
  };

  const boss: BossState = {
    active: false,
    defeated: false,
    x: 0,
    z: 0,
    vx: 0,
    hp: 3,
    maxHp: 3,
    hitFlash: 0,
    invulnTimer: 0,
    attackCooldown: 1.5,
    wheelAngle: 0,
    steamPulse: 0,
    defeatAge: 0,
    phase: 1,
    aiState: 'entrance',
    stateAge: 0,
    vulnerableTimer: 0,
    attackKind: 'cheese',
    warningLanes: [],
    overtime: false,
    attackSerial: 0,
    recoilPulse: 0,
    hitCount: 0,
    lastCounterLane: -1,
    lastCounterX: 0,
    warningDuration: bossCurrentWarnDur,
    recoveryDuration: bossCurrentRecoveryDur,
    vulnerableDuration: bossCurrentVulnDur,
    counterTargetX: 0,
    counterLockTicks: 0,
    counterLockRequired: BOSS_LOCK_REQUIRED_TICKS,
    counterKind: 'bell'
  };

  function getBossCounterKind(phase: 1 | 2 | 3): 'bell' | 'boost' | 'reflect' {
    return phase === 1 ? 'bell' : phase === 2 ? 'boost' : 'reflect';
  }

  function clearEnemies(): void {
    while (enemies.length > 0) {
      pool.push(enemies.pop()!);
    }
    pendingHopClearIds.clear();
    resolvedIds.clear();
    bowlingConsumedIds.clear();
    dogDelayedIds.clear();
    dogDelayTimers.clear();
    draftGraceTimers.clear();
    counts.cat = 0;
    counts.gull = 0;
    counts.scooter = 0;
    counts.cheese = 0;
    counts.dog = 0;
    enemyStompChain = 0;
    stompChainIdleTimer = 0;
  }

  function resetBoss(): void {
    boss.active = false;
    boss.defeated = false;
    boss.x = 0;
    boss.z = 0;
    boss.vx = 0;
    boss.hp = 3;
    boss.maxHp = 3;
    boss.hitFlash = 0;
    boss.invulnTimer = 0;
    boss.attackCooldown = 1.5;
    boss.wheelAngle = 0;
    boss.steamPulse = 0;
    boss.defeatAge = 0;
    boss.phase = 1;
    boss.aiState = 'entrance';
    boss.stateAge = 0;
    boss.vulnerableTimer = 0;
    boss.attackKind = 'cheese';
    boss.warningLanes.length = 0;
    boss.overtime = false;
    boss.attackSerial = 0;
    boss.recoilPulse = 0;
    boss.hitCount = 0;
    boss.lastCounterLane = -1;
    boss.lastCounterX = 0;
    boss.warningDuration = 130 / 120;
    boss.recoveryDuration = 64 / 120;
    boss.vulnerableDuration = 135 / 120;
    boss.counterTargetX = 0;
    boss.counterLockTicks = 0;
    boss.counterLockRequired = BOSS_LOCK_REQUIRED_TICKS;
    boss.counterKind = 'bell';
    bossSpawned = false;
    bossAttackStep = 0;
    lastDamagedSerial = -1;
    bossHitCount = 0;
    lastCounterLane = -1;
    lastCounterX = 0;
    bossPhaseEmitted = 1;
    bossAttackFiredInState = false;
    bossSecondWheelFired = false;
    bossCurbSweepX = null;
    bossSteamActive = false;
    bossAttackHitPlayerInCycle = false;
    bossIsEndless = false;
    bossStartElapsed = 0;
    bossStartZ = 0;
    bossRng = null;
    bossCurrentEntranceDur = BOSS_ENTRANCE_DEFAULT_DUR;
    bossCurrentStaggerDur = BOSS_STAGGER_DEFAULT_DUR;
    bossCurrentWarnDur = 130 / 120;
    bossCurrentRecoveryDur = 64 / 120;
    bossCurrentVulnDur = 135 / 120;
    bossCurrentAttackExtra = 0;
    counterLockTicks = 0;
    bossLockEmittedThisCycle = false;
    freshBellBossEligibleSerial = -1;
    bossSawManualBoostEdge = false;
  }

  function recycleAt(idx: number): void {
    const item = enemies[idx];
    pendingHopClearIds.delete(item.id);
    resolvedIds.delete(item.id);
    bowlingConsumedIds.delete(item.id);
    dogDelayedIds.delete(item.id);
    dogDelayTimers.delete(item.id);
    draftGraceTimers.delete(item.id);
    counts[item.kind] = Math.max(0, counts[item.kind] - 1);
    const last = enemies.pop()!;
    if (idx < enemies.length) enemies[idx] = last;
    pool.push(item);
  }

  function clearBossCheeseProjectiles(): void {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.kind === 'cheese' && e.state !== 'defeated') {
        e.state = 'defeated';
        e.stateAge = 0;
        e.hit = true;
        e.cleared = true;
        e.perfectWindow = 0;
        e.launched = false;
        e.vx = (e.x >= 0 ? 1 : -1) * 3.5;
        e.y = Math.max(e.y, 0.2);
        resolvedIds.add(e.id);
        pendingHopClearIds.delete(e.id);
      }
    }
  }

  function pickLane(prev: 0 | 1 | 2, rng: SeededRNG): 0 | 1 | 2 {
    if (prev === 0) return rng.chance(0.5) ? 1 : 2;
    if (prev === 2) return rng.chance(0.5) ? 1 : 0;
    return rng.chance(0.5) ? 0 : 2;
  }

  function spawnEnemy(
    kind: EnemyKind,
    rawX: number,
    z: number,
    rng: SeededRNG,
    targetXOverride?: number,
    reinforced = false
  ): EnemyItem | null {
    if (counts[kind] >= MAX_BY_KIND[kind]) return null;

    const item = pool.pop() ?? {
      id: 0,
      kind,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vz: 0,
      yaw: 0,
      radiusX: 0.45,
      radiusZ: 0.5,
      height: 0.7,
      state: 'telegraph',
      stateAge: 0,
      telegraphProgress: 0,
      animPhase: 0,
      seed: 0,
      signalDir: 0,
      targetX: 0,
      hit: false,
      cleared: false,
      reinforced: false,
      aiPhase: 'approach',
      perfectWindow: 0,
      launched: false,
      launchSerial: undefined,
      launchCounterX: undefined,
      draftProgress: 0
    };

    item.id = nextEnemyId++;
    item.kind = kind;
    item.x = clamp(rawX, -GAME_LANE_HALF_WIDTH + 0.25, GAME_LANE_HALF_WIDTH - 0.25);
    item.z = z;
    item.vx = 0;
    item.state = 'telegraph';
    item.stateAge = 0;
    item.telegraphProgress = 0;
    item.animPhase = rng.range(0, Math.PI * 2);
    item.seed = rng.int(1, 99999);
    item.signalDir = 0;
    item.hit = false;
    item.cleared = false;
    item.reinforced = reinforced;
    item.aiPhase = 'approach';
    item.perfectWindow = 0;
    item.launched = false;
    item.launchSerial = undefined;
    item.launchCounterX = undefined;
    item.draftProgress = 0;

    if (kind === 'cat') {
      item.y = 0;
      item.vz = 0;
      item.radiusX = 0.44;
      item.radiusZ = 0.56;
      item.height = 0.62;
      const startSide = item.x >= 0 ? 1 : -1;
      item.targetX = clamp(
        targetXOverride ?? (startSide > 0 ? rng.pick([-1.48, 0.0]) : rng.pick([0.0, 1.48])),
        -1.65,
        1.65
      );
      item.yaw = item.targetX > item.x ? Math.PI * 0.5 : -Math.PI * 0.5;
    } else if (kind === 'gull') {
      item.y = 3.85;
      item.vz = -1.2;
      item.radiusX = 0.43;
      item.radiusZ = 0.52;
      item.height = 0.88;
      item.targetX = clamp(targetXOverride ?? item.x, -1.65, 1.65);
      item.x = clamp(item.targetX + (rng.chance(0.5) ? 1.55 : -1.55), -2.2, 2.2);
      item.yaw = Math.PI;
    } else if (kind === 'scooter') {
      item.y = 0;
      item.vz = rng.range(3.0, 4.1);
      item.radiusX = 0.42;
      item.radiusZ = 0.90;
      item.height = 1.05;
      item.yaw = 0;
      const startLane = xToCourseLane(item.x);
      let destLane: 0 | 1 | 2 = startLane;
      if (targetXOverride !== undefined) {
        const wanted = xToCourseLane(targetXOverride);
        destLane = Math.abs(wanted - startLane) <= 1 ? wanted : 1;
      } else {
        destLane = startLane === 0 ? 1 : startLane === 2 ? 1 : rng.chance(0.5) ? 0 : 2;
      }
      item.targetX = COURSE_LANES[destLane];
      item.signalDir = item.targetX > item.x + 0.15 ? 1 : item.targetX < item.x - 0.15 ? -1 : 0;
    } else if (kind === 'cheese') {
      item.y = 0;
      item.vz = reinforced ? -5.4 : -rng.range(3.4, 4.7);
      item.radiusX = reinforced ? 0.56 : 0.46;
      item.radiusZ = reinforced ? 0.56 : 0.46;
      item.height = reinforced ? 0.88 : 0.72;
      item.targetX = clamp(targetXOverride ?? item.x, -2.15, 2.15);
      item.yaw = 0;
    } else {
      // 'dog'
      item.y = 0;
      item.vz = -1.8;
      item.radiusX = 0.42;
      item.radiusZ = 0.62;
      item.height = 0.68;
      item.targetX = clamp(targetXOverride ?? item.x, -1.65, 1.65);
      item.yaw = Math.PI;
    }

    enemies.push(item);
    counts[kind]++;
    return item;
  }

  function spawnTestEnemy(
    kind: EnemyKind,
    bikeX: number,
    bikeZ: number,
    rng: SeededRNG,
    offsetZ = 15,
    x?: number
  ): EnemyItem | null {
    const laneX = clamp(x ?? bikeX, -1.85, 1.85);
    return spawnEnemy(kind, laneX, bikeZ + Math.max(4, offsetZ), rng, laneX);
  }

  function activateBoss(
    goalDistance: number,
    bikeZ: number,
    onEvent: (ev: GameEvent) => void,
    isEndlessMiniBoss = false,
    elapsedNow = 0
  ): void {
    if (boss.active) return;
    boss.active = true;
    boss.defeated = false;
    boss.hp = boss.maxHp;
    boss.phase = 1;
    boss.aiState = 'entrance';
    boss.stateAge = 0;
    boss.hitFlash = 0;
    boss.invulnTimer = 0.6;
    boss.recoilPulse = 0;
    boss.vulnerableTimer = 0;
    boss.attackCooldown = BOSS_ENTRANCE_DEFAULT_DUR;
    bossCurrentEntranceDur = BOSS_ENTRANCE_DEFAULT_DUR;
    bossCurrentStaggerDur = BOSS_STAGGER_DEFAULT_DUR;
    bossCurrentAttackExtra = 0;
    boss.attackKind = 'cheese';
    boss.warningLanes.length = 0;
    boss.overtime = false;
    boss.attackSerial = 0;
    boss.hitCount = 0;
    boss.lastCounterLane = -1;
    boss.lastCounterX = 0;
    boss.warningDuration = 130 / 120;
    boss.recoveryDuration = 64 / 120;
    boss.vulnerableDuration = 135 / 120;
    boss.counterTargetX = 0;
    boss.counterLockTicks = 0;
    boss.counterLockRequired = BOSS_LOCK_REQUIRED_TICKS;
    boss.counterKind = 'bell';
    boss.x = 0;
    boss.z = bikeZ + 12.0;
    boss.vx = 0;
    boss.defeatAge = 0;
    bossSpawned = true;
    bossAttackStep = 0;
    lastDamagedSerial = -1;
    bossHitCount = 0;
    lastCounterLane = -1;
    lastCounterX = 0;
    bossPhaseEmitted = 1;
    bossAttackFiredInState = false;
    bossSecondWheelFired = false;
    bossCurbSweepX = null;
    bossSteamActive = false;
    bossAttackHitPlayerInCycle = false;
    bossIsEndless = isEndlessMiniBoss;
    bossStartElapsed = elapsedNow;
    bossStartZ = bikeZ;
    bossRng = null; // Derived deterministically from run RNG on first boss step
    bossActivationSeedHint =
      ((Math.round(goalDistance * 13) ^ Math.round(bikeZ * 31) ^ (isEndlessMiniBoss ? 0x51a7 : 0x2c93)) >>> 0) || 1;
    counterLockTicks = 0;
    bossLockEmittedThisCycle = false;
    freshBellBossEligibleSerial = -1;

    if (goalDistance > 0 && boss.z > goalDistance - 10) {
      boss.z = Math.max(bikeZ + 6.0, goalDistance - 10);
    }

    onEvent({
      type: 'boss_spawn',
      bossPhase: 1,
      x: boss.x,
      y: 1.5,
      z: boss.z,
      label: 'BARON BULLFROG!'
    });
  }

  function triggerBossOvertime(onEvent: (ev: GameEvent) => void): void {
    if (!boss.active || boss.defeated || boss.overtime) return;
    boss.overtime = true;
    onEvent({
      type: 'boss_overtime',
      bossPhase: boss.phase,
      x: boss.x,
      y: 1.8,
      z: boss.z,
      label: 'OVERTIME CIRCUIT!'
    });
  }

  function pickRepositionedVulnerableLane(bikeX: number, bRng: SeededRNG | null): 0 | 1 | 2 {
    const riderLane = xToCourseLane(bikeX);
    validLaneScratch.length = 0;

    // 1. Strict pass: collect ALL lanes different from lastCounterLane (>= 1.35m from lastCounterX) AND different from riderLane (>= 1.35m from bikeX)
    for (let i = 0; i < 3; i++) {
      const lane = i as 0 | 1 | 2;
      const lx = COURSE_LANES[lane];
      if (bossHitCount > 0 && (lane === lastCounterLane || Math.abs(lx - lastCounterX) < 1.35)) {
        continue;
      }
      if (lane !== riderLane && Math.abs(lx - bikeX) >= 1.35) {
        validLaneScratch.push(lane);
      }
    }

    // 2. Secondary pass: all lanes different from lastCounterLane (>= 1.35m from lastCounterX) & != riderLane
    if (validLaneScratch.length === 0) {
      for (let i = 0; i < 3; i++) {
        const lane = i as 0 | 1 | 2;
        const lx = COURSE_LANES[lane];
        if (bossHitCount > 0 && (lane === lastCounterLane || Math.abs(lx - lastCounterX) < 1.35)) {
          continue;
        }
        if (lane !== riderLane) {
          validLaneScratch.push(lane);
        }
      }
    }

    // 3. Fallback: all lanes different from lastCounterLane (>= 0.95m from lastCounterX)
    if (validLaneScratch.length === 0) {
      for (let i = 0; i < 3; i++) {
        const lane = i as 0 | 1 | 2;
        const lx = COURSE_LANES[lane];
        if (bossHitCount > 0 && (lane === lastCounterLane || Math.abs(lx - lastCounterX) < 0.95)) {
          continue;
        }
        validLaneScratch.push(lane);
      }
    }

    if (validLaneScratch.length === 0) {
      return riderLane === 0 ? 2 : 0;
    }
    if (bRng && validLaneScratch.length > 1) {
      return validLaneScratch[bRng.int(0, validLaneScratch.length - 1)];
    }
    return validLaneScratch[0];
  }

  function damageBoss(
    cb: EnemyStepCallbacks,
    label: string,
    counterBikeX: number,
    counterBikeZ: number,
    isReflectedWheel = false,
    reflectedSerial?: number
  ): boolean {
    if (!boss.active || boss.defeated) return false;
    if (boss.invulnTimer > 0) return false;
    if (!isReflectedWheel && boss.aiState !== 'vulnerable') return false;
    if (boss.attackSerial === lastDamagedSerial) return false;

    // Astra Pass-4 P1 Steady-Aim Boiler Lock:
    // Bell Blast & Boost/Aerial Bash strictly require 18 ticks of steady-aim lock on counterTargetX!
    // Reflected Phase 3 reinforced cheese wheels bypass counterLockTicks ONLY with matching launchSerial === boss.attackSerial!
    if (isReflectedWheel) {
      if (reflectedSerial !== undefined && reflectedSerial !== boss.attackSerial) {
        return false;
      }
    } else if (counterLockTicks < BOSS_LOCK_REQUIRED_TICKS) {
      return false;
    }

    const riderLane = xToCourseLane(counterBikeX);
    // Astra P0 Exploit A: Require genuine rider lane repositioning between consecutive Baron hits!
    if (bossHitCount > 0 && (riderLane === lastCounterLane || Math.abs(counterBikeX - lastCounterX) < 0.95)) {
      boss.invulnTimer = 0.25;
      boss.recoilPulse = 0.16;
      counterLockTicks = 0;
      bossLockEmittedThisCycle = false;
      boss.counterLockTicks = 0;
      // Immediately steer Baron's vulnerable lane away from riderLane and >= 1.35m from counterBikeX using seeded bossRng!
      bossVulnerableX = COURSE_LANES[pickRepositionedVulnerableLane(counterBikeX, bossRng)];
      boss.counterTargetX = bossVulnerableX;
      cb.onEvent({
        type: 'boss_telegraph',
        bossPhase: boss.phase,
        x: boss.x,
        y: 1.55,
        z: boss.z,
        label: 'CHANGE LANE!'
      });
      return false;
    }

    lastDamagedSerial = boss.attackSerial;
    bossHitCount++;
    lastCounterLane = riderLane;
    lastCounterX = counterBikeX;
    boss.hitCount = bossHitCount;
    boss.lastCounterLane = riderLane;
    boss.lastCounterX = counterBikeX;

    boss.hp = Math.max(0, boss.hp - 1);
    boss.invulnTimer = 1.35;
    boss.hitFlash = 1.0;
    boss.recoilPulse = 0.45;
    boss.vulnerableTimer = 0;
    boss.warningLanes.length = 0;
    bossSteamActive = false;
    counterLockTicks = 0;
    bossLockEmittedThisCycle = false;
    boss.counterLockTicks = 0;

    cb.onSkillScore('enemy', 750, 35, 'boss', true);
    cb.onBoostGain(0.18);
    cb.onHitStop(0.055);
    cb.onMasteryMarker?.('boss_counter');
    if (!boss.overtime) {
      cb.onMedalProgress('boss_hit_reg');
    }
    cb.onEvent({
      type: 'boss_hit',
      bossPhase: boss.phase,
      family: 'enemy',
      points: 750,
      coins: 35,
      x: boss.x,
      y: 1.5,
      z: boss.z,
      label
    });

    if (boss.hp <= 0) {
      boss.defeated = true;
      boss.active = false;
      boss.aiState = 'defeat';
      boss.stateAge = 0;
      boss.defeatAge = 0.001;
      cb.onEnemyDefeated();
      const defeatPts = boss.overtime ? 1000 : 2000;
      cb.onSkillScore('enemy', defeatPts, 140, 'boss', true);
      cb.onBoostGain(0.45);
      cb.onHitStop(0.075);
      clearBossCheeseProjectiles();
      cb.onEvent({
        type: 'boss_defeat',
        bossPhase: 3,
        family: 'enemy',
        points: defeatPts,
        coins: 140,
        x: boss.x,
        y: 1.8,
        z: boss.z,
        label: 'STEAM-CART DEFEATED!'
      });
      if (bossIsEndless) {
        bossIsEndless = false;
        nextSpawnZ = counterBikeZ + 24.0;
        cb.onEndlessBossEnd?.(counterBikeZ, true);
      }
    } else {
      const nextPhase: 1 | 2 | 3 = boss.hp === 2 ? 2 : 3;
      boss.phase = nextPhase;
      boss.counterKind = getBossCounterKind(nextPhase);
      boss.aiState = 'stagger';
      boss.stateAge = 0;
      bossCurrentStaggerDur = bossRng ? bossRng.int(42, 72) / 120 : BOSS_STAGGER_DEFAULT_DUR;
      if (nextPhase !== bossPhaseEmitted) {
        bossPhaseEmitted = nextPhase;
        cb.onEvent({
          type: 'boss_phase',
          bossPhase: nextPhase,
          x: boss.x,
          y: 1.65,
          z: boss.z,
          label: nextPhase === 2 ? 'PHASE 2 · OVERDRIVE!' : 'PHASE 3 · FULL STEAM!'
        });
      }
    }

    return true;
  }

  function applyShieldBreakStun(
    bikeX: number,
    bikeZ: number,
    radius: number,
    cb: EnemyStepCallbacks
  ): number {
    if (radius <= 0.1) return 0;
    let stunnedCount = 0;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.state === 'defeated' || e.state === 'stunned' || e.reinforced) continue;
      if (Math.hypot(e.x - bikeX, e.z - bikeZ) <= radius + 0.45) {
        e.state = 'stunned';
        e.stateAge = 0;
        e.aiPhase = 'recovery';
        e.telegraphProgress = 1;
        e.signalDir = 0;
        e.perfectWindow = 0;
        e.draftProgress = 0;
        e.launched = false;
        e.vx = (e.x - bikeX >= 0 ? 1 : -1) * 1.45;
        e.vz = 0;
        if (!resolvedIds.has(e.id)) {
          resolvedIds.add(e.id);
          e.cleared = true;
          pendingHopClearIds.delete(e.id);
          cb.onEnemyDefeated();
        }
        stunnedCount++;
        cb.onEvent({
          type: 'enemy_stun',
          enemyKind: e.kind,
          family: 'enemy',
          x: e.x,
          y: e.y + e.height * 0.85,
          z: e.z,
          label: 'SHIELD STUN!'
        });
      }
    }
    return stunnedCount;
  }

  function applyStandardBellStun(
    e: EnemyItem,
    bikeX: number,
    cb: EnemyStepCallbacks
  ): boolean {
    // Dog: forgiving early Bell delays commitment ONCE (0.35s, 60 pts) — does not permanently lock out dog!
    if (e.kind === 'dog') {
      if (dogDelayedIds.has(e.id)) return false;
      dogDelayedIds.add(e.id);
      dogDelayTimers.set(e.id, 0.35);
      if (e.state === 'telegraph') {
        e.telegraphProgress = Math.max(0, e.telegraphProgress - 0.35 / 0.75);
      }
      e.vx = 0;
      e.vz = 0;
      cb.onSkillScore('bell', 60, 2, 'skill', true);
      cb.onBoostGain(0.05);
      cb.onMedalProgress('rain_counter');
      cb.onEvent({
        type: 'enemy_stun',
        enemyKind: 'dog',
        family: 'bell',
        points: 60,
        coins: 2,
        x: e.x,
        y: e.y + e.height * 0.85,
        z: e.z,
        label: 'HESITATED!'
      });
      return true;
    }

    e.state = 'stunned';
    e.stateAge = 0;
    e.aiPhase = 'recovery';
    e.telegraphProgress = 1;
    e.signalDir = 0;
    e.perfectWindow = 0;
    e.draftProgress = 0;
    e.launched = false;

    let pts = 60;
    let label = 'STUNNED!';
    if (e.kind === 'cat') {
      const retreatSign = e.x >= 0 ? 1 : -1;
      e.vx = retreatSign * 2.4;
      e.yaw = retreatSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      e.vz = 0;
      pts = 40;
      label = 'SHOO!';
    } else if (e.kind === 'gull') {
      e.vx = (e.x >= bikeX ? 1 : -1) * 2.2;
      e.vz = 0;
      pts = 45;
      label = 'SCARED OFF!';
    } else if (e.kind === 'scooter') {
      // Scooter: freezes merge cleanly in its current lane
      e.targetX = e.x;
      e.vx = 0;
      e.vz = 0;
      pts = 60;
      label = 'MERGE FROZEN!';
    } else {
      // Ordinary cheese
      e.vx = (e.x - bikeX >= 0 ? 1 : -1) * 0.95;
      e.vz = 0;
      pts = 50;
      label = 'STUNNED!';
    }

    if (!resolvedIds.has(e.id) && !e.cleared) {
      resolvedIds.add(e.id);
      e.cleared = true;
      pendingHopClearIds.delete(e.id);
      cb.onEnemyDefeated();
      cb.onSkillScore('bell', pts, 2, 'skill', true);
      cb.onBoostGain(0.05);
      cb.onMedalProgress('rain_counter');
      cb.onEvent({
        type: 'enemy_stun',
        enemyKind: e.kind,
        family: 'bell',
        points: pts,
        coins: 2,
        x: e.x,
        y: e.y + e.height * 0.85,
        z: e.z,
        label
      });
    }
    return true;
  }

  function applyBellWave(
    bikeX: number,
    bikeZ: number,
    waveRadius: number,
    stunDuration: number,
    cb: EnemyStepCallbacks,
    opts?: EnemyBellWaveOptions
  ): boolean {
    if (waveRadius <= 0.1) return false;

    const effBikeX = opts?.bikeX ?? bikeX;
    const effBikeVz = opts?.bikeVz ?? lastStepBikeVz;
    const bellTier = opts?.bellTier ?? lastStepBellTier;
    const isTouchInput = opts?.isTouchInput ?? lastStepTouchInput;
    const perfectBellCooldownRefund = opts?.perfectBellCooldownRefund ?? 0;
    const perfectBellBonusPulse = opts?.perfectBellBonusPulse ?? false;
    const touchBonus = isTouchInput ? 0.05 : 0;
    const tierBonus = bellTier * 0.02;
    const maxBellReach = Math.max(waveRadius + 0.55, 7.5 + bellTier * 2.25);

    let serial: number;
    if (opts?.serial !== undefined) {
      serial = opts.serial;
    } else {
      if (!inLegacyBellWave) {
        syntheticBellSerial++;
        inLegacyBellWave = true;
      }
      serial = syntheticBellSerial;
    }
    const isFreshPress = serial !== lastBellSerial;
    if (isFreshPress) {
      lastBellSerial = serial;
      if (boss.active && !boss.defeated && boss.aiState === 'vulnerable') {
        freshBellBossEligibleSerial = serial;
      }
    }

    let connected = false;
    let triggerBonusPulse = false;

    // 1. Fresh-press press-time TTC evaluation for Perfect Bell & Reinforced Boss Cheese reflection
    if (isFreshPress) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.state === 'stunned' || e.state === 'defeated') continue;
        const dz = e.z - bikeZ;
        if (dz <= 0 || dz > maxBellReach + 0.6) continue;

        const closing = Math.max(4.0, effBikeVz - e.vz);
        const ttc = dz / closing;

        // Reinforced Phase 3 Boss Cheese Wheel: timed aligned Bell deflection!
        if (e.kind === 'cheese' && e.reinforced && boss.active && !boss.defeated) {
          const cheeseMaxTtc = 0.36 + tierBonus + touchBonus;
          const maxReflectZ = Math.max(7.4, closing * cheeseMaxTtc);
          const latAlign = Math.abs(e.x - effBikeX);
          if (dz < 0.8 || dz > maxReflectZ || latAlign > 0.85) continue;
          if (Math.abs(effBikeX) > 1.88 && Math.abs(e.x) < 1.65) continue;

          connected = true;
          e.state = 'stunned';
          e.stateAge = 0;
          e.aiPhase = 'recovery';
          e.telegraphProgress = 1;
          e.perfectWindow = 0;
          e.launched = true;
          e.launchCounterX = effBikeX;
          if (e.launchSerial === undefined) e.launchSerial = boss.attackSerial;
          e.vz = Math.max(18.5, effBikeVz + 8.0);
          e.vx = clamp((boss.x - e.x) * 2.4, -4.5, 4.5);

          if (!resolvedIds.has(e.id) && !e.cleared) {
            resolvedIds.add(e.id);
            e.cleared = true;
            pendingHopClearIds.delete(e.id);
            cb.onEnemyDefeated();
            cb.onSkillScore('bell', 300, 10, 'skill', true);
            cb.onBoostGain(0.14);
            cb.onHitStop(0.05);
            cb.onPerfectBell?.(perfectBellCooldownRefund, perfectBellBonusPulse);
            cb.onMasteryMarker?.('perfect_bell');
            cb.onMedalProgress('rain_counter');
            if (perfectBellBonusPulse) triggerBonusPulse = true;
            cb.onEvent({
              type: 'perfect_bell',
              enemyKind: 'cheese',
              family: 'bell',
              isPerfect: true,
              points: 300,
              coins: 10,
              x: e.x,
              y: e.y + 0.65,
              z: e.z,
              label: 'BELL REFLECT!'
            });
          }
          continue;
        }

        // Check Perfect Bell timing window per enemy archetype
        let isPerfect = false;
        if (e.kind === 'gull') {
          const diveLocked = e.state === 'active' || e.aiPhase === 'telegraph' || e.aiPhase === 'committed';
          const gullMaxTtc = 0.42 + tierBonus + touchBonus;
          isPerfect = diveLocked && dz >= 0.6 && ttc <= gullMaxTtc && Math.abs(e.targetX - effBikeX) <= 0.75;
        } else if (e.kind === 'cheese') {
          const cheeseMaxTtc = 0.36 + tierBonus + touchBonus;
          isPerfect = dz >= 0.8 && ttc <= cheeseMaxTtc && Math.abs(e.x - effBikeX) <= 0.85;
        } else {
          const baseMaxTtc = 0.22 + tierBonus + touchBonus;
          isPerfect = ttc > 0 && ttc <= baseMaxTtc && Math.abs(e.x - effBikeX) <= 1.1;
        }

        if (isPerfect) {
          connected = true;
          e.state = 'stunned';
          e.stateAge = 0;
          e.aiPhase = 'recovery';
          e.telegraphProgress = 1;
          e.signalDir = 0;
          e.perfectWindow = 0;
          e.draftProgress = 0;
          e.launched = true;
          e.vx = 0;
          e.vz = Math.max(19.0, effBikeVz + 8.5);
          dogDelayTimers.delete(e.id);

          const pts = e.kind === 'cheese' ? 300 : 320;
          const coins = e.kind === 'cheese' ? 10 : 8;
          const refundFrac =
            e.kind === 'gull'
              ? Math.max(0.35, perfectBellCooldownRefund)
              : perfectBellCooldownRefund;

          if (!resolvedIds.has(e.id) && !e.cleared) {
            resolvedIds.add(e.id);
            e.cleared = true;
            pendingHopClearIds.delete(e.id);
            cb.onEnemyDefeated();
            cb.onSkillScore('bell', pts, coins, 'skill', true);
            cb.onBoostGain(0.14);
            cb.onHitStop(0.05);
            cb.onPerfectBell?.(refundFrac, perfectBellBonusPulse);
            cb.onMasteryMarker?.('perfect_bell');
            cb.onMedalProgress('rain_counter');
            if (perfectBellBonusPulse) triggerBonusPulse = true;
            cb.onEvent({
              type: 'perfect_bell',
              enemyKind: e.kind,
              family: 'bell',
              isPerfect: true,
              points: pts,
              coins,
              x: e.x,
              y: e.y + e.height * 0.85,
              z: e.z,
              label: e.kind === 'cheese' ? 'CHEESE DEFLECT!' : 'PERFECT BELL!'
            });
          }
        }
      }
    }

    // 2. Expanding Bell Wave forgiving standard stun for ordinary enemies outside Perfect window
    const stunReach = triggerBonusPulse ? maxBellReach + 3.0 : waveRadius + 0.55;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.state === 'stunned' || e.state === 'defeated') continue;
      if (e.kind === 'cheese' && e.reinforced) continue; // Reinforced cheese strictly requires aligned fresh-press reflection
      const distXZ = Math.hypot(e.x - effBikeX, e.z - bikeZ);
      if (distXZ <= stunReach && e.z >= bikeZ - 1.5) {
        if (applyStandardBellStun(e, effBikeX, cb)) {
          connected = true;
        }
      }
    }

    // 3. Directional Sonic Bell Blast on Baron Bullfrog's exposed boiler:
    // Strictly requires fresh Bell press during 'vulnerable' + 18-tick steady-aim boiler lock + <= 0.65m alignment!
    if (
      boss.active &&
      !boss.defeated &&
      boss.aiState === 'vulnerable' &&
      boss.invulnTimer <= 0 &&
      serial === freshBellBossEligibleSerial &&
      counterLockTicks >= BOSS_LOCK_REQUIRED_TICKS
    ) {
      const dzBoss = boss.z - bikeZ;
      const dxBoss = Math.min(Math.abs(boss.x - effBikeX), Math.abs(bossVulnerableX - effBikeX));
      const effectiveReach = isFreshPress
        ? boss.phase === 3
          ? Math.min(maxBellReach + 0.6, 6.4)
          : Math.min(maxBellReach + 1.25, 8.8)
        : boss.phase === 3
          ? Math.min(waveRadius + 0.6, 6.4)
          : Math.min(waveRadius + 1.25, 8.8);
      if (dzBoss >= 0 && dzBoss <= effectiveReach && dxBoss <= 0.65) {
        if (damageBoss(cb, 'BELL BLAST!', effBikeX, bikeZ, false)) {
          connected = true;
        }
      }
    }

    void stunDuration;
    return connected;
  }

  function ensureBossRng(fallbackRng: SeededRNG): SeededRNG {
    if (!bossRng) {
      const derived = ((fallbackRng.int(1, 0x7fffffff) ^ bossActivationSeedHint ^ 0x4b41524f) >>> 0) || 0x13579bdf;
      bossRng = new SeededRNG(derived);
      bossCurrentEntranceDur = bossRng.int(66, 114) / 120;
      bossCurrentStaggerDur = bossRng.int(42, 72) / 120;
    }
    return bossRng;
  }

  function startBossWarning(rng: SeededRNG, bikeX: number): void {
    const bRng = ensureBossRng(rng);
    boss.aiState = 'warning';
    boss.stateAge = 0;
    boss.attackSerial++;
    bossAttackStep++;
    bossAttackFiredInState = false;
    bossSecondWheelFired = false;
    bossSteamActive = false;
    bossAttackHitPlayerInCycle = false;
    bossCurbSweepX = null;
    boss.warningLanes.length = 0;
    counterLockTicks = 0;
    bossLockEmittedThisCycle = false;
    boss.counterLockTicks = 0;
    boss.counterKind = getBossCounterKind(boss.phase);

    // Sample independent fixed-120Hz durations from dedicated seeded Boss RNG (decorrelated spread,
    // warning >= 0.85s for fair 225ms human dodges, worst-case 3-phase clear <= 12.8s pre-overtime!).
    const warnTicks =
      boss.phase === 1
        ? bRng.int(104, 146)
        : boss.phase === 2
          ? bRng.int(102, 142)
          : bRng.int(102, 138);
    const recoveryTicks = bRng.int(48, 84);
    const vulnTicks = bRng.int(120, 156);

    bossCurrentWarnDur = Math.max(BOSS_STEAM_WARN_DUR, warnTicks / 120);
    bossCurrentRecoveryDur = recoveryTicks / 120;
    bossCurrentVulnDur = vulnTicks / 120;
    bossCurrentAttackExtra = bRng.int(-10, 10) / 120;
    boss.warningDuration = bossCurrentWarnDur;
    boss.recoveryDuration = bossCurrentRecoveryDur;
    boss.vulnerableDuration = bossCurrentVulnDur;

    const riderLane = xToCourseLane(bikeX);
    const riderPinnedCurb = Math.abs(bikeX) > 1.75;
    const otherA: 0 | 1 | 2 = ((riderLane + 1) % 3) as 0 | 1 | 2;
    const otherB: 0 | 1 | 2 = ((riderLane + 2) % 3) as 0 | 1 | 2;
    // Guaranteed safe open lane strictly != riderLane (so Baron ALWAYS threatens rider's current lane!)
    const openLane: 0 | 1 | 2 =
      riderPinnedCurb && riderLane !== 1 ? 1 : bRng.chance(0.5) ? otherA : otherB;
    const otherThreat: 0 | 1 | 2 = (3 - openLane - riderLane) as 0 | 1 | 2;

    if (boss.phase === 1) {
      const p1Roll = bRng.int(0, 2);
      if (p1Roll === 0) {
        boss.attackKind = 'cheese';
        // Always aim directly down riderLane (leaving 2 open lanes != riderLane)
        boss.warningLanes.push(COURSE_LANES[riderLane]);
        bossSwerveTargetX = COURSE_LANES[riderLane];
      } else {
        boss.attackKind = p1Roll === 1 ? 'swerve' : 'stagger_cheese';
        // Put riderLane FIRST so wheel 1 always threatens riderLane, leaving openLane 100% clear!
        boss.warningLanes.push(COURSE_LANES[riderLane], COURSE_LANES[otherThreat]);
        bossSwerveTargetX = COURSE_LANES[p1Roll === 1 ? otherThreat : riderLane];
      }
      if (riderPinnedCurb) {
        bossCurbSweepX = clamp(bikeX, -2.08, 2.08);
      }
      bossVulnerableX = COURSE_LANES[pickRepositionedVulnerableLane(bikeX, bRng)];
    } else if (boss.phase === 2) {
      boss.attackKind = bRng.chance(0.5) ? 'stagger_cheese' : 'swerve';
      // Always threaten riderLane first + otherThreat, leaving openLane 100% clear!
      boss.warningLanes.push(COURSE_LANES[riderLane], COURSE_LANES[otherThreat]);
      bossSwerveTargetX = COURSE_LANES[boss.attackKind === 'swerve' ? otherThreat : riderLane];
      if (riderPinnedCurb) {
        bossCurbSweepX = clamp(bikeX, -2.08, 2.08);
      }
      bossVulnerableX = COURSE_LANES[pickRepositionedVulnerableLane(bikeX, bRng)];
    } else {
      // Phase 3: Always include riderLane + otherThreat in warningLanes, leaving openLane 100% clear!
      let primaryLane: 0 | 1 | 2 = riderLane;
      let secondaryLane: 0 | 1 | 2 = otherThreat;
      // Ensure Phase 3 reinforced cheese wheel rolls down a lane != lastCounterLane so skilled reflections always register!
      if (bossHitCount > 0 && primaryLane === lastCounterLane && secondaryLane !== lastCounterLane) {
        const tmp = primaryLane;
        primaryLane = secondaryLane;
        secondaryLane = tmp;
      }
      boss.attackKind = bRng.chance(0.5) ? 'steam_sweep' : 'mega_cheese';
      boss.warningLanes.push(COURSE_LANES[primaryLane], COURSE_LANES[secondaryLane]);
      bossSteamHarmX0 = COURSE_LANES[primaryLane];
      bossSteamHarmX1 = COURSE_LANES[secondaryLane];
      bossSwerveTargetX = COURSE_LANES[primaryLane];
      if (riderPinnedCurb) {
        bossCurbSweepX = clamp(bikeX, -2.08, 2.08);
      }
      bossVulnerableX = COURSE_LANES[pickRepositionedVulnerableLane(bikeX, bRng)];
    }
    boss.counterTargetX = bossVulnerableX;
  }

  function enterBossRecovery(bikeX: number, bRng: SeededRNG, cb: EnemyStepCallbacks): void {
    boss.warningLanes.length = 0;
    bossSteamActive = false;
    counterLockTicks = 0;
    bossLockEmittedThisCycle = false;
    boss.counterLockTicks = 0;

    // Astra Pass-3 P1: No free recovery/vulnerable opening after taking a hit or shield break from Baron's attack!
    if (bossAttackHitPlayerInCycle) {
      boss.aiState = 'stagger';
      boss.stateAge = 0;
      boss.vulnerableTimer = 0;
      bossCurrentStaggerDur = BOSS_STAGGER_DEFAULT_DUR; // 0.45s fair reload into next cycle
      cb.onEvent({
        type: 'boss_telegraph',
        bossPhase: boss.phase,
        x: boss.x,
        y: 1.55,
        z: boss.z,
        label: 'DODGE TO EXPOSE!'
      });
      return;
    }

    boss.aiState = 'recovery';
    boss.stateAge = 0;
    // Pick counter lane dynamically at recovery start from current rider position + lastCounterLane using seeded bossRng!
    bossVulnerableX = COURSE_LANES[pickRepositionedVulnerableLane(bikeX, bRng)];
    boss.counterTargetX = bossVulnerableX;
    boss.counterKind = getBossCounterKind(boss.phase);
  }

  function stepBoss(
    ctx: EnemyCollisionContext,
    rng: SeededRNG,
    cb: EnemyStepCallbacks,
    inferredBikeVx: number
  ): void {
    const dt = ctx.dt;

    if (boss.defeated && boss.defeatAge > 0) {
      boss.defeatAge += dt;
      boss.z += ctx.bikeVz * 0.14 * dt;
      // Deflect defeated steam-cart cleanly toward the curb away from the rider so the camera never clips through the wreck!
      const sideSign =
        Math.abs(boss.x - ctx.bikeX) > 0.18
          ? Math.sign(boss.x - ctx.bikeX)
          : boss.x >= 0
            ? 1
            : -1;
      const wreckTargetX = sideSign * 3.15;
      boss.x += (wreckTargetX - boss.x) * (1 - Math.exp(-5.8 * dt));
      boss.hitFlash *= Math.exp(-dt / 0.07);
      boss.recoilPulse *= Math.exp(-dt / 0.14);
      boss.invulnTimer = Math.max(0, boss.invulnTimer - dt);
      return;
    }

    if (!boss.active) return;

    // Ensure dedicated boss RNG stream is deterministically derived on first live step
    const bRng = ensureBossRng(rng);

    // Track manual Boost edge (prevents auto-boost accessibility alone from counter-bashing Baron!)
    if (ctx.boostFreshEdge === true) {
      bossSawManualBoostEdge = true;
    }
    if (ctx.boostActive <= 0) {
      bossSawManualBoostEdge = false;
    }
    const manualBoostActive =
      ctx.boostFreshEdge !== undefined
        ? ctx.boostActive > 0 && bossSawManualBoostEdge
        : ctx.boostActive > 0;

    // Astra P0.2: Bounded Endless Mini-Boss timeout (26s or 340m) -> clean escape + cursor resync!
    if (
      bossIsEndless &&
      (ctx.elapsed - bossStartElapsed >= ENDLESS_BOSS_TIMEOUT_SEC ||
        ctx.bikeZ - bossStartZ >= ENDLESS_BOSS_TIMEOUT_DIST)
    ) {
      boss.active = false;
      boss.defeated = false;
      boss.aiState = 'recovery';
      boss.warningLanes.length = 0;
      bossSteamActive = false;
      bossIsEndless = false;
      counterLockTicks = 0;
      bossLockEmittedThisCycle = false;
      boss.counterLockTicks = 0;
      clearBossCheeseProjectiles();
      nextSpawnZ = ctx.bikeZ + 24.0;
      cb.onEvent({
        type: 'boss_overtime',
        bossPhase: boss.phase,
        x: boss.x,
        y: 1.6,
        z: boss.z,
        label: 'BARON ESCAPED!'
      });
      cb.onEndlessBossEnd?.(ctx.bikeZ, false);
      return;
    }

    // Astra P1: Endless Mini-Baron Rest-Area Protection!
    // Whenever Endless rider OR mini-Baron overlaps a 35m rest-area boundary (+/- 24m), immediately
    // suspend mini-Baron attacks, clear warning lanes & steam, clear all cheese projectiles, and hold safe cruise!
    if (
      bossIsEndless &&
      (overlapsEndlessRestArea(ctx.levelId, ctx.bikeZ, 24.0) ||
        overlapsEndlessRestArea(ctx.levelId, boss.z, 24.0))
    ) {
      boss.warningLanes.length = 0;
      bossSteamActive = false;
      boss.aiState = 'entrance';
      boss.stateAge = 0;
      boss.vulnerableTimer = 0;
      counterLockTicks = 0;
      bossLockEmittedThisCycle = false;
      boss.counterLockTicks = 0;
      clearBossCheeseProjectiles();
      boss.hitFlash = boss.hitFlash > 0.002 ? boss.hitFlash * Math.exp(-dt / 0.07) : 0;
      boss.recoilPulse = boss.recoilPulse > 0.002 ? boss.recoilPulse * Math.exp(-dt / 0.14) : 0;
      boss.invulnTimer = Math.max(0, boss.invulnTimer - dt);
      boss.wheelAngle += (ctx.bikeVz * dt) / 0.52;
      const safeTargetZ = ctx.bikeZ + 12.5;
      boss.z += ctx.bikeVz * dt;
      boss.z += (safeTargetZ - boss.z) * (1 - Math.exp(-6.0 * dt));
      const prevBx = boss.x;
      boss.x += (0 - boss.x) * (1 - Math.exp(-4.5 * dt));
      boss.vx = dt > 1e-5 ? (boss.x - prevBx) / dt : 0;
      return;
    }

    boss.hitFlash = boss.hitFlash > 0.002 ? boss.hitFlash * Math.exp(-dt / 0.07) : 0;
    boss.recoilPulse = boss.recoilPulse > 0.002 ? boss.recoilPulse * Math.exp(-dt / 0.14) : 0;
    boss.invulnTimer = Math.max(0, boss.invulnTimer - dt);
    boss.steamPulse = (boss.steamPulse + dt * (boss.aiState === 'vulnerable' ? 3.8 : 2.1)) % 1.0;
    boss.stateAge += dt;
    boss.wheelAngle += (ctx.bikeVz * dt) / 0.52;

    const speedRatio = clamp(ctx.bikeVz / 10.5, 0.72, 1.45);
    let desiredLead = 10.6 * lerp(0.92, 1.08, clamp((speedRatio - 0.75) / 0.65, 0, 1));
    let targetX = Math.sin(ctx.elapsed * 0.95) * 1.15;

    if (boss.aiState === 'entrance') {
      desiredLead = 11.4;
      targetX = 0;
      if (boss.stateAge >= bossCurrentEntranceDur) {
        startBossWarning(bRng, ctx.bikeX);
        cb.onEvent({
          type: 'boss_telegraph',
          bossPhase: boss.phase,
          x: boss.warningLanes[0] ?? boss.x,
          y: 1.2,
          z: boss.z,
          label: 'INCOMING!'
        });
      }
    } else if (boss.aiState === 'warning') {
      const warnDur = bossCurrentWarnDur;
      desiredLead = boss.attackKind === 'steam_sweep' ? 9.4 : 11.0;
      targetX = boss.warningLanes[0] ?? 0;
      boss.attackCooldown = Math.max(0, warnDur - boss.stateAge);
      if (boss.stateAge >= warnDur) {
        boss.aiState = 'attack';
        boss.stateAge = 0;
      }
    } else if (boss.aiState === 'attack') {
      desiredLead = 10.4;
      if (boss.attackKind === 'cheese') {
        targetX = boss.warningLanes[0] ?? 0;
        if (!bossAttackFiredInState) {
          bossAttackFiredInState = true;
          const spawnX = bossCurbSweepX ?? targetX;
          const wheel = spawnEnemy('cheese', spawnX, boss.z - 1.2, bRng, spawnX, false);
          if (wheel) {
            wheel.state = 'active';
            wheel.aiPhase = 'committed';
            wheel.telegraphProgress = 1;
            wheel.vz = -Math.max(4.5, ctx.bikeVz * 0.42);
          }
        }
        if (boss.stateAge >= 1.12 + bossCurrentAttackExtra) {
          enterBossRecovery(ctx.bikeX, bRng, cb);
        }
      } else if (boss.attackKind === 'stagger_cheese') {
        const x0 = boss.warningLanes[0] ?? -1.48;
        const x1 = boss.warningLanes[1] ?? 1.48;
        targetX = boss.stateAge < 0.42 ? x0 : x1;
        if (!bossAttackFiredInState) {
          bossAttackFiredInState = true;
          const spawn0 = bossCurbSweepX ?? x0;
          const w1 = spawnEnemy('cheese', spawn0, boss.z - 1.2, bRng, spawn0, false);
          if (w1) {
            w1.state = 'active';
            w1.aiPhase = 'committed';
            w1.telegraphProgress = 1;
            w1.vz = -Math.max(4.6, ctx.bikeVz * 0.44);
          }
        }
        if (!bossSecondWheelFired && boss.stateAge >= 0.44) {
          bossSecondWheelFired = true;
          const w2 = spawnEnemy('cheese', x1, boss.z - 1.2, bRng, x1, false);
          if (w2) {
            w2.state = 'active';
            w2.aiPhase = 'committed';
            w2.telegraphProgress = 1;
            w2.vz = -Math.max(4.6, ctx.bikeVz * 0.44);
          }
        }
        if (boss.stateAge >= 1.32 + bossCurrentAttackExtra) {
          enterBossRecovery(ctx.bikeX, bRng, cb);
        }
      } else if (boss.attackKind === 'swerve') {
        desiredLead = lerp(9.4, 4.6, Math.sin(clamp(boss.stateAge / 1.3, 0, 1) * Math.PI));
        targetX = lerp(boss.warningLanes[0] ?? -1.48, bossSwerveTargetX, clamp(boss.stateAge / 1.0, 0, 1));
        if (!bossAttackFiredInState && boss.stateAge >= 0.28) {
          bossAttackFiredInState = true;
          const spawn0 = bossCurbSweepX ?? boss.warningLanes[0] ?? 0;
          const w = spawnEnemy('cheese', spawn0, boss.z - 1.2, bRng, spawn0, false);
          if (w) {
            w.state = 'active';
            w.aiPhase = 'committed';
            w.telegraphProgress = 1;
            w.vz = -Math.max(4.5, ctx.bikeVz * 0.42);
          }
        }
        if (boss.stateAge >= 1.32 + bossCurrentAttackExtra) {
          enterBossRecovery(ctx.bikeX, bRng, cb);
        }
      } else if (boss.attackKind === 'steam_sweep') {
        // Astra P1.2: Synchronized Phase 3 Steam Sweep lead (8.0m), reach (<= 12.2m), and active duration (1.05s)!
        desiredLead = BOSS_STEAM_LEAD;
        const x0 = bossSteamHarmX0;
        const x1 = bossSteamHarmX1;
        targetX = x0;
        bossSteamActive = boss.stateAge <= BOSS_STEAM_ACTIVE_DUR;

        if (!bossAttackFiredInState && boss.stateAge >= 0.78) {
          bossAttackFiredInState = true;
          const wheelX = bossCurbSweepX ?? x0;
          const rw = spawnEnemy('cheese', wheelX, boss.z - 1.3, bRng, wheelX, true);
          if (rw) {
            rw.state = 'active';
            rw.aiPhase = 'committed';
            rw.telegraphProgress = 1;
            rw.launchSerial = boss.attackSerial;
            rw.vz = -Math.max(4.8, ctx.bikeVz * 0.44);
          }
        }

        // Warned lanes genuinely damage grounded riders; unmarked safe lane takes ZERO damage!
        if (bossSteamActive && ctx.invulnTimer <= 0 && ctx.jumpY < 0.72) {
          const dzSteam = boss.z - ctx.bikeZ;
          if (dzSteam > 0.8 && dzSteam <= BOSS_STEAM_REACH) {
            const tolA = Math.abs(x0) > 1.0 && Math.sign(ctx.bikeX) === Math.sign(x0) ? 0.94 : 0.66;
            const tolB = Math.abs(x1) > 1.0 && Math.sign(ctx.bikeX) === Math.sign(x1) ? 0.94 : 0.66;
            const inLaneA = Math.abs(ctx.bikeX - x0) < tolA;
            const inLaneB = Math.abs(ctx.bikeX - x1) < tolB;
            if (inLaneA || inLaneB) {
              bossAttackHitPlayerInCycle = true;
              enemyStompChain = 0;
              stompChainIdleTimer = 0;
              cb.onPlayerDamage(ctx.bikeX, 0.9, ctx.bikeZ + 1.0, 'STEAM BLAST!');
            }
          }
        }

        if (boss.stateAge >= BOSS_STEAM_ACTIVE_DUR) {
          enterBossRecovery(ctx.bikeX, bRng, cb);
        }
      } else {
        // Phase 3: 'mega_cheese'
        const x0 = boss.warningLanes[0] ?? -1.48;
        const x1 = boss.warningLanes[1] ?? 0;
        targetX = x0;
        if (!bossAttackFiredInState) {
          bossAttackFiredInState = true;
          const wheelX = bossCurbSweepX ?? x0;
          const rw = spawnEnemy('cheese', wheelX, boss.z - 1.3, bRng, wheelX, true);
          if (rw) {
            rw.state = 'active';
            rw.aiPhase = 'committed';
            rw.telegraphProgress = 1;
            rw.launchSerial = boss.attackSerial;
            rw.vz = -Math.max(4.8, ctx.bikeVz * 0.44);
          }
        }
        if (!bossSecondWheelFired && boss.stateAge >= 0.45) {
          bossSecondWheelFired = true;
          const w2 = spawnEnemy('cheese', x1, boss.z - 1.2, bRng, x1, false);
          if (w2) {
            w2.state = 'active';
            w2.aiPhase = 'committed';
            w2.telegraphProgress = 1;
            w2.vz = -Math.max(4.8, ctx.bikeVz * 0.44);
          }
        }
        if (boss.stateAge >= 1.35 + bossCurrentAttackExtra) {
          enterBossRecovery(ctx.bikeX, bRng, cb);
        }
      }
    } else if (boss.aiState === 'recovery') {
      desiredLead = 6.2;
      targetX = bossVulnerableX;
      boss.counterTargetX = bossVulnerableX;
      if (boss.stateAge >= bossCurrentRecoveryDur) {
        boss.aiState = 'vulnerable';
        boss.stateAge = 0;
        boss.vulnerableTimer = bossCurrentVulnDur;
        boss.counterTargetX = bossVulnerableX;
        cb.onEvent({
          type: 'boss_vulnerable',
          bossPhase: boss.phase,
          x: boss.x,
          y: 1.55,
          z: boss.z,
          label:
            boss.phase === 3
              ? 'BOILER EXPOSED! LOCK OR REFLECT!'
              : 'BOILER EXPOSED! HOLD LANE & STRIKE!'
        });
      }
    } else if (boss.aiState === 'vulnerable') {
      desiredLead = manualBoostActive ? 1.25 : 5.2;
      targetX = bossVulnerableX;
      boss.counterTargetX = bossVulnerableX;
      boss.vulnerableTimer = Math.max(0, boss.vulnerableTimer - dt);
      if (boss.vulnerableTimer <= 0) {
        startBossWarning(bRng, ctx.bikeX);
        cb.onEvent({
          type: 'boss_telegraph',
          bossPhase: boss.phase,
          x: boss.warningLanes[0] ?? boss.x,
          y: 1.2,
          z: boss.z,
          label: 'INCOMING!'
        });
      }
    } else if (boss.aiState === 'stagger') {
      desiredLead = 11.8;
      targetX = Math.sin(ctx.elapsed * 3.5) * 0.55;
      if (boss.stateAge >= bossCurrentStaggerDur) {
        startBossWarning(bRng, ctx.bikeX);
        cb.onEvent({
          type: 'boss_telegraph',
          bossPhase: boss.phase,
          x: boss.warningLanes[0] ?? boss.x,
          y: 1.2,
          z: boss.z,
          label: 'INCOMING!'
        });
      }
    }

    // Steady-Aim Boiler Lock: active throughout BOTH 'recovery' AND 'vulnerable'!
    if (boss.aiState === 'recovery' || boss.aiState === 'vulnerable') {
      boss.counterTargetX = bossVulnerableX;
      const riderVx = ctx.bikeVx !== undefined ? ctx.bikeVx : inferredBikeVx;
      const aligned =
        Math.abs(ctx.bikeX - bossVulnerableX) <= 0.52 &&
        Math.abs(riderVx) <= 2.15;
      if (aligned) {
        const prevTicks = counterLockTicks;
        counterLockTicks = Math.min(BOSS_LOCK_REQUIRED_TICKS, counterLockTicks + dt * 120);
        if (
          prevTicks < BOSS_LOCK_REQUIRED_TICKS &&
          counterLockTicks >= BOSS_LOCK_REQUIRED_TICKS &&
          !bossLockEmittedThisCycle
        ) {
          bossLockEmittedThisCycle = true;
          cb.onBossLock?.();
          cb.onEvent({
            type: 'boss_lock',
            bossPhase: boss.phase,
            x: bossVulnerableX,
            y: 1.45,
            z: boss.z,
            label: 'BOILER LOCKED!'
          });
        }
      } else {
        counterLockTicks = 0;
        bossLockEmittedThisCycle = false;
      }
    } else {
      counterLockTicks = 0;
      bossLockEmittedThisCycle = false;
    }
    boss.counterLockTicks = counterLockTicks;
    boss.counterLockRequired = BOSS_LOCK_REQUIRED_TICKS;
    boss.counterKind = getBossCounterKind(boss.phase);

    const maxLeadZ = ctx.goalDistance > 0 ? ctx.goalDistance - 4.0 : ctx.bikeZ + 22.0;
    const targetZ = Math.min(maxLeadZ, ctx.bikeZ + desiredLead);
    // Feedforward rider velocity so Baron holds exact desiredLead at both stock & maxed speeds!
    const zTrackRate = boss.aiState === 'vulnerable' && manualBoostActive ? 7.5 : 5.0;
    boss.z += ctx.bikeVz * dt;
    boss.z += (targetZ - boss.z) * (1 - Math.exp(-zTrackRate * dt));

    const prevBx = boss.x;
    const xTrackRate =
      boss.aiState === 'recovery' || boss.aiState === 'vulnerable' ? 6.8 : 4.2;
    boss.x += (clamp(targetX, -1.65, 1.65) - boss.x) * (1 - Math.exp(-xTrackRate * dt));
    boss.vx = dt > 1e-5 ? (boss.x - prevBx) / dt : 0;

    // Direct Manual Boost-Bash or Aerial Bash collision into Baron Bullfrog (strictly requires 18-tick boiler lock!)
    const bdx = Math.abs(boss.x - ctx.bikeX);
    const bdz = Math.abs(boss.z - ctx.bikeZ);
    if (bdz < 1.65 + BIKE_HALF_Z) {
      if (
        boss.aiState === 'vulnerable' &&
        (manualBoostActive || ctx.jumpY > 0.75) &&
        bdx <= 0.78 &&
        counterLockTicks >= BOSS_LOCK_REQUIRED_TICKS
      ) {
        damageBoss(cb, manualBoostActive ? 'TURBO BASH!' : 'AERIAL BASH!', ctx.bikeX, ctx.bikeZ, false);
      } else if (bdx < 1.08 + BIKE_HALF_X && ctx.invulnTimer <= 0 && boss.invulnTimer <= 0) {
        if (boss.aiState === 'warning' || boss.aiState === 'attack') {
          bossAttackHitPlayerInCycle = true;
        }
        enemyStompChain = 0;
        stompChainIdleTimer = 0;
        cb.onPlayerDamage(boss.x, 1.1, boss.z, 'STEAM-CART BONK!');
      }
    }
  }

  function step(
    ctx: EnemyCollisionContext,
    enabledEnemies: readonly EnemyKind[],
    distance: number,
    isEndless: boolean,
    course: CourseAuthority,
    rng: SeededRNG,
    cb: EnemyStepCallbacks
  ): void {
    const dt = ctx.dt;
    const inferredBikeVx = hasPrevBikeX && dt > 1e-5 ? (ctx.bikeX - prevBikeX) / dt : 0;
    prevBikeX = ctx.bikeX;
    hasPrevBikeX = true;

    lastStepBikeVz = ctx.bikeVz;
    if (ctx.bellTier !== undefined) lastStepBellTier = ctx.bellTier;
    if (ctx.isTouchInput !== undefined) lastStepTouchInput = ctx.isTouchInput;

    // Stomp Chain reset on landing, damage, or 1.4s idle
    if (ctx.jumpY <= 0.02 || ctx.invulnTimer > 1.55) {
      enemyStompChain = 0;
      stompChainIdleTimer = 0;
    } else if (enemyStompChain > 0) {
      stompChainIdleTimer += dt;
      if (stompChainIdleTimer >= 1.4) {
        enemyStompChain = 0;
        stompChainIdleTimer = 0;
      }
    }

    // Clear legacy Bell wave latch when bellWaveActive ends
    if (!ctx.bellWaveActive) {
      inLegacyBellWave = false;
    }

    // 1. Activate Baron Bullfrog at 465m (Stage 4) OR bounded mini-Baron every 2nd tour in Endless!
    if (
      ctx.hasBoss &&
      !bossSpawned &&
      !boss.defeated &&
      ctx.goalDistance > 0 &&
      ctx.bikeZ >= BOSS_START_Z
    ) {
      activateBoss(ctx.goalDistance, ctx.bikeZ, cb.onEvent, false, ctx.elapsed);
    } else if (
      isEndless &&
      !boss.active &&
      ctx.endlessTour >= 2 &&
      ctx.endlessTour % 2 === 0 &&
      ctx.endlessTour !== lastMiniBossTour &&
      distance >= (ctx.endlessTour - 1) * ENDLESS_TOUR_LENGTH + 200 &&
      !overlapsEndlessRestArea(ctx.levelId, ctx.bikeZ, 24.0)
    ) {
      lastMiniBossTour = ctx.endlessTour;
      boss.defeated = false;
      bossSpawned = false;
      activateBoss(0, ctx.bikeZ, cb.onEvent, true, ctx.elapsed);
    }

    // 2. Update Baron Bullfrog state machine
    stepBoss(ctx, rng, cb, inferredBikeVx);

    // 3. Regular procedural enemy spawning synchronized with shared CourseAuthority (full swept reservations!)
    const finishMargin = ctx.goalDistance > 0 ? ctx.goalDistance - 24.0 : Infinity;
    const maxAhead = Math.min(ctx.bikeZ + 78.0, finishMargin);
    if (!boss.active) {
      let guard = 0;
      while (nextSpawnZ < maxAhead && guard < 4) {
        const sec = course.getSection(ctx.levelId, nextSpawnZ);
        if (
          !sec.allowOrdinaryEnemies ||
          overlapsStage4BossRecovery(ctx.levelId, nextSpawnZ, 12.0) ||
          overlapsEndlessRestArea(ctx.levelId, nextSpawnZ, 12.0) ||
          !course.isSafeOrdinarySpawnZ(ctx.levelId, nextSpawnZ, ctx.goalDistance, boss.active)
        ) {
          nextSpawnZ += 16.0;
          guard++;
          continue;
        }

        const poolChoices = sec.enemyPool.length > 0 ? sec.enemyPool : enabledEnemies;
        if (poolChoices.length === 0) {
          nextSpawnZ += 16.0;
          guard++;
          continue;
        }

        const tourTighten = isEndless ? clamp((ctx.endlessTour - 1) * 1.2, 0, 4.5) : 0;
        const gap = Math.max(9.5, rng.range(sec.enemyGapMin, sec.enemyGapMax) - tourTighten);
        let kind = rng.pick(poolChoices);

        // Stage 2 Sunset Market: Guarantee at least 2 Scooter encounters before 100m
        // AND at least 2 Scooter encounters in the 220-340m overtaking corridor!
        if (ctx.levelId === 'sunset-market' && counts.scooter < MAX_SCOOTERS) {
          if (nextSpawnZ < 96.0 && s2EarlyScootersSpawned < 2) {
            kind = 'scooter';
          } else if (nextSpawnZ >= 220.0 && nextSpawnZ <= 336.0 && s2CorridorScootersSpawned < 2) {
            kind = 'scooter';
          }
        }

        // Astra P1: Project scooter encounter Z against rider speed so scooters NEVER enter Finale's 435-465m recovery straight OR Endless 35m rest areas!
        if (kind === 'scooter') {
          const scooterMaxVz = 4.1;
          const minClosing = Math.max(4.5, Math.min(ctx.bikeVz, 9.5) - scooterMaxVz);
          const tEncMax = Math.max(0, nextSpawnZ - ctx.bikeZ) / minClosing;
          const zEncMax = nextSpawnZ + scooterMaxVz * tEncMax;
          let forbiddenScooter = false;
          if (ctx.levelId === 'carnival-night' && (nextSpawnZ >= 355.0 || zEncMax >= 430.0)) {
            forbiddenScooter = true;
          } else if (ctx.levelId === 'endless') {
            const nextRestStart = (Math.floor(Math.max(0, nextSpawnZ) / ENDLESS_LEG_LENGTH) + 1) * ENDLESS_LEG_LENGTH;
            if (zEncMax >= nextRestStart - 4.0 || overlapsEndlessRestArea('endless', zEncMax, 3.0)) {
              forbiddenScooter = true;
            }
          }
          if (forbiddenScooter) {
            nonScooterScratch.length = 0;
            for (let pi = 0; pi < poolChoices.length; pi++) {
              if (poolChoices[pi] !== 'scooter') nonScooterScratch.push(poolChoices[pi]);
            }
            if (nonScooterScratch.length === 0) {
              nextSpawnZ += gap;
              guard++;
              continue;
            }
            kind = rng.pick(nonScooterScratch);
          }
        }

        const preferredLane = pickLane(lastLane, rng);
        const safeLane = course.findSafeEnemyLane(preferredLane, nextSpawnZ - 2.6, nextSpawnZ + 3.4, rng);

        if (safeLane === null && ctx.levelId === 'sunset-market' && nextSpawnZ < 96.0 && s2EarlyScootersSpawned < 2) {
          nextSpawnZ += 4.0;
          guard++;
          continue;
        }

        if (safeLane !== null) {
          lastLane = safeLane;
          const laneX = COURSE_LANES[safeLane];
          let spawned: EnemyItem | null = null;
          let reserveMask = 1 << safeLane;
          let reserveEndZ = nextSpawnZ + 3.4;

          if (kind === 'cat') {
            const edgeX =
              safeLane === 0 ? -1.88 : safeLane === 2 ? 1.88 : rng.chance(0.5) ? -1.88 : 1.88;
            const sweptMask =
              computeLaneMaskForSpan(edgeX, 0.44) | computeLaneMaskForSpan(laneX, 0.44);
            if (course.canReserveMask(sweptMask, nextSpawnZ - 2.6, nextSpawnZ + 3.4)) {
              spawned = spawnEnemy('cat', edgeX, nextSpawnZ, rng, laneX);
              reserveMask = sweptMask;
            } else {
              spawned = spawnEnemy('cat', laneX, nextSpawnZ, rng, laneX);
              reserveMask = 1 << safeLane;
            }
          } else if (kind === 'scooter') {
            // Reserve scooter's immediate spawn corridor cleanly; runtime anti-3-lane-wall guard protects downstream lanes!
            const candDest: 0 | 1 | 2 =
              safeLane === 0 ? 1 : safeLane === 2 ? 1 : rng.chance(0.5) ? 0 : 2;
            const sweptMask = (1 << safeLane) | (1 << candDest);
            const scooterSpanEnd = nextSpawnZ + 7.5;
            if (course.canReserveMask(sweptMask, nextSpawnZ - 2.6, scooterSpanEnd)) {
              spawned = spawnEnemy('scooter', laneX, nextSpawnZ, rng, COURSE_LANES[candDest]);
              reserveMask = sweptMask;
              reserveEndZ = scooterSpanEnd;
            } else if (course.canReserveMask(1 << safeLane, nextSpawnZ - 2.6, scooterSpanEnd)) {
              spawned = spawnEnemy('scooter', laneX, nextSpawnZ, rng, laneX);
              reserveMask = 1 << safeLane;
              reserveEndZ = scooterSpanEnd;
            } else {
              // Fallback: check remaining lanes so guaranteed Stage 2 scooters always find a clean open slot
              for (let alt = 0; alt < 3 && !spawned; alt++) {
                const al = alt as 0 | 1 | 2;
                if (course.canReserveMask(1 << al, nextSpawnZ - 2.6, nextSpawnZ + 4.5)) {
                  spawned = spawnEnemy('scooter', COURSE_LANES[al], nextSpawnZ, rng, COURSE_LANES[al]);
                  reserveMask = 1 << al;
                  reserveEndZ = nextSpawnZ + 4.5;
                }
              }
            }
            if (spawned && ctx.levelId === 'sunset-market') {
              if (nextSpawnZ < 100.0) s2EarlyScootersSpawned++;
              else if (nextSpawnZ >= 220.0 && nextSpawnZ <= 340.0) s2CorridorScootersSpawned++;
            }
          } else if (kind === 'cheese' && sec.id === 's2_diagonal_cheese') {
            const candDest: 0 | 1 | 2 =
              safeLane === 0 ? 1 : safeLane === 2 ? 1 : rng.chance(0.5) ? 0 : 2;
            const sweptMask = (1 << safeLane) | (1 << candDest);
            if (course.canReserveMask(sweptMask, nextSpawnZ - 2.6, nextSpawnZ + 3.4)) {
              spawned = spawnEnemy('cheese', laneX, nextSpawnZ, rng, COURSE_LANES[candDest]);
              reserveMask = sweptMask;
            } else {
              spawned = spawnEnemy('cheese', laneX, nextSpawnZ, rng, laneX);
              reserveMask = 1 << safeLane;
            }
          } else {
            spawned = spawnEnemy(kind, laneX, nextSpawnZ, rng, laneX);
            reserveMask = 1 << safeLane;
          }

          if (spawned) {
            course.reserveMask(reserveMask, nextSpawnZ - 2.6, reserveEndZ, 'enemy');
          }
        }

        nextSpawnZ += gap;
        guard++;
      }
    } else {
      nextSpawnZ = Math.max(nextSpawnZ, ctx.bikeZ + 24.0);
    }

    // 4. Update expanding Bell Wave collisions continuously while active
    if (ctx.bellWaveActive && ctx.bellWaveRadius > 0.1) {
      reusableBellOpts.serial = ctx.bellSerial;
      reusableBellOpts.bellTier = ctx.bellTier ?? lastStepBellTier;
      reusableBellOpts.isTouchInput = ctx.isTouchInput ?? lastStepTouchInput;
      reusableBellOpts.bikeVz = ctx.bikeVz;
      reusableBellOpts.bikeX = ctx.bikeX;
      reusableBellOpts.perfectBellCooldownRefund = ctx.perfectBellCooldownRefund ?? 0;
      reusableBellOpts.perfectBellBonusPulse = ctx.perfectBellBonusPulse ?? false;
      applyBellWave(ctx.bikeX, ctx.bikeZ, ctx.bellWaveRadius, ctx.bellStunDuration, cb, reusableBellOpts);
    }

    // 5. Simulate & collide all active enemies
    const cullZ = ctx.bikeZ - 12.0;
    const bellTierBonus = (ctx.bellTier ?? lastStepBellTier) * 0.02;
    const touchWindowBonus = (ctx.isTouchInput ?? lastStepTouchInput) ? 0.05 : 0;
    let maxDraftProgress = 0;

    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      // Astra P1: Hard protection — ZERO enemy projectiles or active enemies may EVER harm riders inside any Endless 35m rest-area stretch!
      if (
        isEndless &&
        e.state !== 'defeated' &&
        (overlapsEndlessRestArea(ctx.levelId, e.z, 3.0) ||
          (overlapsEndlessRestArea(ctx.levelId, ctx.bikeZ, 2.0) &&
            e.z >= ctx.bikeZ - 2.0 &&
            e.z <= ctx.bikeZ + 18.0))
      ) {
        recycleAt(i);
        continue;
      }

      e.stateAge += dt;
      e.animPhase += dt * (e.state === 'stunned' ? 3.2 : 6.4);

      if (e.state === 'defeated') {
        e.perfectWindow = 0;
        e.draftProgress = 0;
        e.x += e.vx * dt;
        e.z += e.vz * dt;
        e.y = Math.max(0, e.y + Math.sin(clamp(e.stateAge * 5.2, 0, Math.PI)) * 3.2 * dt);
        e.yaw += dt * 11.5;
        if (e.stateAge > 0.95 || e.z < cullZ) {
          recycleAt(i);
        }
        continue;
      }

      if (e.state === 'stunned') {
        e.perfectWindow = 0;
        e.draftProgress = 0;

        // Reflected Reinforced Boss Cheese Wheel homing back into Baron Bullfrog!
        if (e.kind === 'cheese' && e.reinforced && e.vz > 4.0 && boss.active && !boss.defeated) {
          e.x = lerp(e.x, boss.x, 1 - Math.exp(-5.0 * dt));
          e.z += e.vz * dt;
          if (boss.invulnTimer <= 0 && Math.abs(e.z - boss.z) < 2.2 && Math.abs(e.x - boss.x) < 1.8) {
            e.state = 'defeated';
            e.stateAge = 0;
            e.launched = false;
            e.vx = (e.x >= 0 ? 1 : -1) * 4.5;
            e.vz = 2.0;
            damageBoss(
              cb,
              'CHEESE REFLECT!',
              e.launchCounterX ?? ctx.bikeX,
              ctx.bikeZ,
              true,
              e.launchSerial
            );
            continue;
          }
          if (e.z > boss.z + 10.0) {
            recycleAt(i);
            continue;
          }
          continue;
        }

        // Perfect Bell / Cheese Deflection Bowling Projectile: knocks over first ordinary enemy ahead for +150 pts!
        if (e.launched && !e.reinforced) {
          e.z += e.vz * dt;
          e.x = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.14, GAME_LANE_HALF_WIDTH - 0.14);
          e.y = Math.max(0.14, e.y - 3.6 * dt);
          e.yaw += dt * 13.0;

          if (!bowlingConsumedIds.has(e.id)) {
            for (let j = 0; j < enemies.length; j++) {
              if (j === i) continue;
              const target = enemies[j];
              if (
                target.state === 'defeated' ||
                target.reinforced ||
                target.launched ||
                resolvedIds.has(target.id)
              ) {
                continue;
              }
              if (
                Math.abs(target.z - e.z) < e.radiusZ + target.radiusZ + 0.55 &&
                Math.abs(target.x - e.x) < e.radiusX + target.radiusX + 0.48
              ) {
                bowlingConsumedIds.add(e.id);
                resolvedIds.add(target.id);
                pendingHopClearIds.delete(target.id);
                target.state = 'defeated';
                target.stateAge = 0;
                target.hit = true;
                target.cleared = true;
                target.perfectWindow = 0;
                target.draftProgress = 0;
                target.vx = (target.x >= e.x ? 1 : -1) * 4.6;
                target.vz = Math.max(4.0, e.vz * 0.4);
                target.y = Math.max(target.y, 0.25);

                e.state = 'defeated';
                e.stateAge = 0;
                e.launched = false;
                e.vx = (e.x >= 0 ? 1 : -1) * 3.0;
                e.vz = 3.0;

                cb.onEnemyDefeated();
                cb.onSkillScore('bell', 150, 5, 'skill', true);
                cb.onBoostGain(0.06);
                cb.onEvent({
                  type: 'enemy_stun',
                  enemyKind: target.kind,
                  family: 'bell',
                  points: 150,
                  coins: 5,
                  x: target.x,
                  y: target.y + target.height * 0.85,
                  z: target.z,
                  label: 'BOWLING STRIKE! +150'
                });
                break;
              }
            }
          }

          if (e.stateAge > 1.35 || e.z > ctx.bikeZ + 48.0 || e.z < cullZ) {
            recycleAt(i);
          }
          continue;
        }

        // Standard forgiving stun motion
        e.x = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.12, GAME_LANE_HALF_WIDTH - 0.12);
        e.vx *= Math.exp(-3.8 * dt);
        if (e.kind === 'gull') {
          e.y = Math.min(4.6, e.y + 4.2 * dt);
        } else {
          e.y = Math.max(0, e.y - 4.2 * dt);
        }
        if (e.stateAge > ctx.bellStunDuration) {
          e.state = 'defeated';
          e.stateAge = 0.45;
        }
        if (e.z < cullZ) {
          recycleAt(i);
        }
        continue;
      }

      const dzToBike = e.z - ctx.bikeZ;
      const closingSpeed = Math.max(4.0, ctx.bikeVz - e.vz);
      const ttc = dzToBike / closingSpeed;

      // Update smooth shrinking Perfect Bell telegraph ring progress [0..1] (flashes white >= 0.82 inside window!)
      if (dzToBike > 0 && dzToBike <= 22.0) {
        const gullReady = e.kind !== 'gull' || e.state === 'active' || e.aiPhase === 'telegraph' || e.aiPhase === 'committed';
        if (!gullReady || ttc > 0.90) {
          e.perfectWindow = 0;
        } else {
          const perfMaxTtc =
            e.kind === 'gull'
              ? 0.42 + bellTierBonus + touchWindowBonus
              : e.kind === 'cheese'
                ? 0.36 + bellTierBonus + touchWindowBonus
                : 0.22 + bellTierBonus + touchWindowBonus;
          if (ttc > perfMaxTtc) {
            e.perfectWindow = lerp(0.02, 0.81, clamp((0.90 - ttc) / Math.max(0.05, 0.90 - perfMaxTtc), 0, 1));
          } else {
            e.perfectWindow = lerp(0.82, 1.0, clamp((perfMaxTtc - ttc) / Math.max(0.05, perfMaxTtc), 0, 1));
          }
        }
      } else {
        e.perfectWindow = 0;
      }

      // --- 5 DISTINCT ENEMIES WITH timeToContact TELEGRAPHS (0.75-1.1s) ---
      if (e.kind === 'cat') {
        if (e.state === 'telegraph') {
          if (e.aiPhase === 'approach' && ttc <= 1.45 && dzToBike > 0) {
            e.aiPhase = 'telegraph';
            cb.onEvent({
              type: 'enemy_telegraph',
              enemyKind: 'cat',
              x: e.x,
              y: 0.6,
              z: e.z
            });
          }
          if (e.aiPhase === 'telegraph') {
            e.telegraphProgress = clamp(e.telegraphProgress + dt / 0.80, 0, 1);
            if (e.telegraphProgress >= 1) {
              e.state = 'active';
              e.aiPhase = 'committed';
              e.stateAge = 0;
            }
          }
        } else {
          const diffX = e.targetX - e.x;
          const speedX = 2.65;
          if (Math.abs(diffX) > 0.08) {
            let nearCatMask = 0;
            for (let oi = 0; oi < ctx.obstacles.length; oi++) {
              const obs = ctx.obstacles[oi];
              if (obs.kind !== 'crate' && obs.kind !== 'barrel' && obs.kind !== 'sign' && obs.kind !== 'cart') continue;
              if (obs.z >= e.z - 4.5 && obs.z <= e.z + 4.5) {
                nearCatMask |= computeLaneMaskForSpan(obs.x, obs.radiusX);
              }
            }
            for (let ei = 0; ei < enemies.length; ei++) {
              if (ei === i) continue;
              const other = enemies[ei];
              if (other.state === 'defeated' || other.state === 'stunned') continue;
              if (other.kind === 'gull' && other.y > 1.8) continue;
              if (other.z >= e.z - 4.5 && other.z <= e.z + 4.5) {
                nearCatMask |= computeLaneMaskForSpan(other.x, other.radiusX);
              }
            }
            e.vx = Math.sign(diffX) * speedX;
            const nextCatX = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.18, GAME_LANE_HALF_WIDTH - 0.18);
            if (nearCatMask !== 0 && (nearCatMask | computeLaneMaskForSpan(nextCatX, e.radiusX)) === 0b111) {
              const holdX = COURSE_LANES[xToCourseLane(e.x)];
              e.x += (holdX - e.x) * (1 - Math.exp(-20.0 * dt));
              e.vx = 0;
            } else {
              e.x = nextCatX;
            }
            e.yaw = e.vx >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
          } else {
            e.vx = 0;
            e.aiPhase = 'recovery';
            e.yaw = 0;
          }
          if (!e.hit && !e.cleared && !resolvedIds.has(e.id) && ctx.bikeZ > e.z + 0.6 && ctx.bikeZ < e.z + 2.4) {
            const passedBehind =
              (e.vx > 0 && ctx.bikeX < e.x - 0.35) || (e.vx < 0 && ctx.bikeX > e.x + 0.35);
            if (passedBehind && Math.abs(ctx.bikeX - e.x) < 1.35 && Math.abs(ctx.bikeX) < 2.05) {
              resolvedIds.add(e.id);
              e.cleared = true;
              pendingHopClearIds.delete(e.id);
              cb.onSkillScore('precision', 190, 4, 'skill', true);
              cb.onBoostGain(0.09);
              cb.onEvent({
                type: 'near_miss',
                enemyKind: 'cat',
                family: 'precision',
                points: 190,
                x: ctx.bikeX,
                y: ctx.jumpY + 0.85,
                z: ctx.bikeZ,
                label: 'TAIL SLIP!'
              });
            }
          }
        }
      } else if (e.kind === 'gull') {
        if (e.state === 'telegraph') {
          if (e.aiPhase === 'approach') {
            e.targetX = clamp(lerp(e.targetX, ctx.bikeX, dt * 1.8), -1.65, 1.65);
            e.y = 3.85 + Math.sin(e.animPhase * 0.45) * 0.22;
            if (ttc <= 1.35 && dzToBike > 0) {
              e.aiPhase = 'telegraph';
              e.targetX = clamp(ctx.bikeX, -1.65, 1.65);
              cb.onEvent({
                type: 'enemy_telegraph',
                enemyKind: 'gull',
                x: e.targetX,
                y: 2.8,
                z: e.z
              });
            }
          } else {
            e.telegraphProgress = clamp(e.telegraphProgress + dt / 0.78, 0, 1);
            e.x = lerp(e.x, e.targetX, dt * 1.8);
            e.y = lerp(3.85, 2.55, e.telegraphProgress);
            if (e.telegraphProgress >= 1) {
              e.state = 'active';
              e.aiPhase = 'committed';
              e.stateAge = 0;
            }
          }
        } else {
          e.x = lerp(e.x, e.targetX, dt * 5.8);
          e.z += e.vz * dt;
          if (dzToBike > 0.8) {
            e.y = lerp(e.y, 0.46, dt * 5.8);
          } else {
            e.aiPhase = 'recovery';
            e.y = Math.min(4.0, e.y + dt * 4.8);
          }
        }
      } else if (e.kind === 'scooter') {
        e.z += e.vz * dt;
        // Astra P1: Never allow an active scooter to intrude into Finale's clean 435-465m Boss recovery straight OR Endless 35m rest areas!
        if (
          (ctx.levelId === 'carnival-night' && e.z >= 433.0 && e.z <= 468.0) ||
          overlapsEndlessRestArea(ctx.levelId, e.z, 1.5)
        ) {
          recycleAt(i);
          continue;
        }
        // Astra P1: Runtime anti-3-lane-wall guard separating immediate slice [-3.5, +3.5] from lookahead [+3.5, +12.0]
        // so distant obstacles never fuse with local enemies into false panic swerves, while NEVER allowing a 3-lane wall!
        let immediateMask = 0;
        let aheadMask = 0;
        for (let oi = 0; oi < ctx.obstacles.length; oi++) {
          const obs = ctx.obstacles[oi];
          if (obs.kind !== 'crate' && obs.kind !== 'barrel' && obs.kind !== 'sign' && obs.kind !== 'cart') continue;
          const dzObs = obs.z - e.z;
          if (dzObs >= -3.5 && dzObs <= 3.5) {
            immediateMask |= computeLaneMaskForSpan(obs.x, obs.radiusX);
          } else if (dzObs > 3.5 && dzObs <= 12.0) {
            aheadMask |= computeLaneMaskForSpan(obs.x, obs.radiusX);
          }
        }
        for (let ei = 0; ei < enemies.length; ei++) {
          if (ei === i) continue;
          const other = enemies[ei];
          if (other.state === 'defeated' || other.state === 'stunned') continue;
          if (other.kind === 'gull' && other.y > 4.5) continue;
          const dzOther = other.z - e.z;
          if (dzOther >= -3.5 && dzOther <= 3.5) {
            immediateMask |= computeLaneMaskForSpan(other.x, other.radiusX);
          } else if (dzOther > 3.5 && dzOther <= 12.0) {
            aheadMask |= computeLaneMaskForSpan(other.x, other.radiusX);
          }
        }

        const curScooterLane = xToCourseLane(e.x);
        const curScooterMask = computeLaneMaskForSpan(e.x, e.radiusX);
        const midScooterMask = computeLaneMaskForSpan((e.x + e.targetX) * 0.5, e.radiusX);
        const destScooterMask = 1 << xToCourseLane(e.targetX);
        const immPop =
          ((immediateMask & 1) !== 0 ? 1 : 0) +
          ((immediateMask & 2) !== 0 ? 1 : 0) +
          ((immediateMask & 4) !== 0 ? 1 : 0);
        const aheadPop =
          ((aheadMask & 1) !== 0 ? 1 : 0) +
          ((aheadMask & 2) !== 0 ? 1 : 0) +
          ((aheadMask & 4) !== 0 ? 1 : 0);

        if (immPop >= 2 && (immediateMask & (1 << curScooterLane)) === 0) {
          // Two OTHER lanes are blocked RIGHT HERE: shift into closest occupied lane so 3rd lane stays 100% open!
          let occupiedTarget = e.x;
          let bestDist = Infinity;
          for (let li = 0; li < 3; li++) {
            if ((immediateMask & (1 << li)) !== 0) {
              const d = Math.abs(COURSE_LANES[li] - e.x);
              if (d < bestDist) {
                bestDist = d;
                occupiedTarget = COURSE_LANES[li];
              }
            }
          }
          e.targetX = occupiedTarget;
          e.x = occupiedTarget;
          e.vx = 0;
          e.signalDir = 0;
        } else if (
          immediateMask !== 0 &&
          ((immediateMask | curScooterMask) === 0b111 ||
            (immediateMask | midScooterMask) === 0b111 ||
            (immediateMask | destScooterMask) === 0b111)
        ) {
          // Hold cleanly centered in a single safe lane so scooter NEVER straddles 2 lanes beside a local hazard!
          let holdLane: 0 | 1 | 2 = curScooterLane;
          if ((immediateMask | (1 << holdLane)) === 0b111) {
            for (let li = 0; li < 3; li++) {
              if ((immediateMask | (1 << li)) !== 0b111) {
                holdLane = li as 0 | 1 | 2;
                break;
              }
            }
          }
          const holdX = COURSE_LANES[holdLane];
          e.targetX = holdX;
          e.signalDir = 0;
          if ((immediateMask | curScooterMask) === 0b111) {
            e.x = holdX;
            e.vx = 0;
          } else {
            const holdErr = holdX - e.x;
            if (Math.abs(holdErr) > 0.04) {
              e.vx = Math.sign(holdErr) * Math.min(9.5, Math.abs(holdErr) / Math.max(0.016, dt));
              e.x = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.22, GAME_LANE_HALF_WIDTH - 0.22);
            } else {
              e.vx *= Math.exp(-8 * dt);
            }
          }
          e.yaw *= Math.exp(-8 * dt);
        } else if (aheadPop >= 2 && (aheadMask & (1 << curScooterLane)) === 0 && immediateMask === 0) {
          // Anticipatory shift BEFORE reaching a 2-lane upcoming pair (only when local slice is 100% clear!)
          let occupiedTarget = e.x;
          let bestDist = Infinity;
          for (let li = 0; li < 3; li++) {
            if ((aheadMask & (1 << li)) !== 0) {
              const d = Math.abs(COURSE_LANES[li] - e.x);
              if (d < bestDist) {
                bestDist = d;
                occupiedTarget = COURSE_LANES[li];
              }
            }
          }
          e.targetX = occupiedTarget;
          const shiftErr = occupiedTarget - e.x;
          if (Math.abs(shiftErr) > 0.05) {
            e.vx = Math.sign(shiftErr) * Math.min(9.5, Math.abs(shiftErr) / Math.max(0.016, dt));
            e.x = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.22, GAME_LANE_HALF_WIDTH - 0.22);
            e.signalDir = shiftErr > 0.15 ? 1 : shiftErr < -0.15 ? -1 : 0;
          }
        } else if (e.state === 'telegraph') {
          if (e.aiPhase === 'approach' && ttc <= 1.85 && dzToBike > 0) {
            e.aiPhase = 'telegraph';
            cb.onEvent({
              type: 'enemy_telegraph',
              enemyKind: 'scooter',
              x: e.x,
              y: 1.0,
              z: e.z
            });
          }
          if (e.aiPhase === 'telegraph') {
            e.telegraphProgress = clamp(e.telegraphProgress + dt / 0.90, 0, 1);
            if (e.telegraphProgress >= 1) {
              e.state = 'active';
              e.aiPhase = 'committed';
              e.stateAge = 0;
            }
          }
        } else {
          const diffX = e.targetX - e.x;
          if (Math.abs(diffX) > 0.06) {
            const mergeSpeed = 1.48 / 0.65;
            e.vx = Math.sign(diffX) * Math.min(mergeSpeed, Math.abs(diffX) / Math.max(0.016, dt));
            const nextScooterX = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.22, GAME_LANE_HALF_WIDTH - 0.22);
            if (immediateMask !== 0 && (immediateMask | computeLaneMaskForSpan(nextScooterX, e.radiusX)) === 0b111) {
              const holdX = COURSE_LANES[curScooterLane];
              e.x = holdX;
              e.targetX = holdX;
              e.signalDir = 0;
              e.vx = 0;
            } else {
              e.x = nextScooterX;
            }
            e.yaw = clamp(Math.atan2(e.vx, Math.max(1.2, e.vz)) * 0.55, -0.26, 0.26);
          } else {
            e.vx *= Math.exp(-8 * dt);
            e.signalDir = 0;
            e.yaw *= Math.exp(-8 * dt);
            e.aiPhase = 'recovery';
          }
        }

        // --- VESPA DRAFTING POCKET & SLINGSHOT (Opus #6 + Astra C) ---
        const dzScooter = e.z - ctx.bikeZ;
        const latScooter = Math.abs(ctx.bikeX - e.x);
        if (!e.hit && !e.cleared && !resolvedIds.has(e.id)) {
          const inPocket = latScooter < 0.58 && dzScooter >= 2.2 && dzScooter <= 7.5 && ctx.jumpY < 0.45;
          if (inPocket) {
            e.draftProgress = clamp((e.draftProgress ?? 0) + dt / 0.35, 0, 1);
            if (e.draftProgress >= 0.99) {
              draftGraceTimers.set(e.id, 0.65);
            }
          } else {
            const grace = draftGraceTimers.get(e.id) ?? 0;
            if (grace > 0 && dzScooter >= -2.5 && dzScooter <= 7.5) {
              draftGraceTimers.set(e.id, Math.max(0, grace - dt));
              e.draftProgress = Math.max(e.draftProgress ?? 0, 0.99);
            } else {
              draftGraceTimers.delete(e.id);
              e.draftProgress = Math.max(0, (e.draftProgress ?? 0) - dt / 0.85);
            }
          }

          if ((e.draftProgress ?? 0) > maxDraftProgress) {
            maxDraftProgress = e.draftProgress ?? 0;
          }

          const draftCharged = (e.draftProgress ?? 0) >= 0.99 || (draftGraceTimers.get(e.id) ?? 0) > 0;
          if (
            draftCharged &&
            latScooter >= 0.80 &&
            latScooter <= 1.85 &&
            dzScooter < 2.2 &&
            dzScooter > -2.5 &&
            Math.abs(ctx.bikeX) < 2.08
          ) {
            resolvedIds.add(e.id);
            e.cleared = true;
            e.draftProgress = 0;
            draftGraceTimers.delete(e.id);
            pendingHopClearIds.delete(e.id);
            cb.onSkillScore('precision', 350, 8, 'skill', true);
            cb.onBoostGain(0.16);
            cb.onMedalProgress('scooter_overtake');
            cb.onMasteryMarker?.('draft_slingshot');
            cb.onDraftSlingshot?.(350, 8, 0.16, ctx.bikeX, ctx.bikeZ);
            cb.onEvent({
              type: 'slingshot',
              enemyKind: 'scooter',
              family: 'precision',
              points: 350,
              coins: 8,
              x: ctx.bikeX,
              y: ctx.jumpY + 0.95,
              z: ctx.bikeZ,
              label: 'SLINGSHOT!'
            });
          } else if (ctx.bikeZ > e.z + 1.05 && ctx.bikeZ < e.z + 3.2) {
            if (latScooter >= 0.72 && latScooter <= 1.95 && Math.abs(ctx.bikeX) < 2.05) {
              resolvedIds.add(e.id);
              e.cleared = true;
              e.draftProgress = 0;
              draftGraceTimers.delete(e.id);
              pendingHopClearIds.delete(e.id);
              cb.onSkillScore('precision', 210, 4, 'skill', true);
              cb.onBoostGain(0.10);
              cb.onMedalProgress('scooter_overtake');
              cb.onEvent({
                type: 'near_miss',
                enemyKind: 'scooter',
                family: 'precision',
                points: 210,
                coins: 4,
                x: ctx.bikeX,
                y: ctx.jumpY + 0.9,
                z: ctx.bikeZ,
                label: 'CLEAN OVERTAKE!'
              });
            }
          }
        } else {
          e.draftProgress = 0;
        }
      } else if (e.kind === 'cheese') {
        if (
          (ctx.levelId === 'carnival-night' && !boss.active && e.z >= 433.0 && e.z <= 468.0) ||
          (!boss.active && overlapsEndlessRestArea(ctx.levelId, e.z, 1.5))
        ) {
          recycleAt(i);
          continue;
        }
        if (e.state === 'telegraph') {
          if (e.aiPhase === 'approach' && ttc <= 1.75 && dzToBike > 0) {
            e.aiPhase = 'telegraph';
            cb.onEvent({
              type: 'enemy_telegraph',
              enemyKind: 'cheese',
              x: e.x,
              y: 0.75,
              z: e.z
            });
          }
          if (e.aiPhase === 'telegraph') {
            e.z += e.vz * 0.18 * dt;
            e.telegraphProgress = clamp(e.telegraphProgress + dt / 0.60, 0, 1);
            if (e.telegraphProgress >= 1) {
              e.state = 'active';
              e.aiPhase = 'committed';
              e.stateAge = 0;
            }
          }
        } else {
          e.z += e.vz * dt;
          // Runtime anti-3-lane-wall guard for moving cheese wheels (prevents straddling 2 lanes beside a flank obstacle)
          let nearCheeseObsMask = 0;
          for (let oi = 0; oi < ctx.obstacles.length; oi++) {
            const obs = ctx.obstacles[oi];
            if (obs.kind !== 'crate' && obs.kind !== 'barrel' && obs.kind !== 'sign' && obs.kind !== 'cart') continue;
            if (obs.z >= e.z - 5.5 && obs.z <= e.z + 4.5) {
              nearCheeseObsMask |= computeLaneMaskForSpan(obs.x, obs.radiusX);
            }
          }
          const curCheeseLane = xToCourseLane(e.x);
          const midCheeseMask = computeLaneMaskForSpan((e.x + e.targetX) * 0.5, e.radiusX);
          const destCheeseMask = 1 << xToCourseLane(e.targetX);
          if (
            nearCheeseObsMask !== 0 &&
            ((nearCheeseObsMask | midCheeseMask) === 0b111 || (nearCheeseObsMask | destCheeseMask) === 0b111)
          ) {
            e.targetX = COURSE_LANES[curCheeseLane];
          }
          const diffX = e.targetX - e.x;
          if (Math.abs(diffX) > 0.06) {
            e.vx = clamp(diffX * 1.15, -1.65, 1.65);
            e.x = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.2, GAME_LANE_HALF_WIDTH - 0.2);
          } else {
            e.vx = 0;
          }
        }
      } else {
        // 'dog'
        if (
          (ctx.levelId === 'carnival-night' && !boss.active && e.z >= 433.0 && e.z <= 468.0) ||
          overlapsEndlessRestArea(ctx.levelId, e.z, 1.5)
        ) {
          recycleAt(i);
          continue;
        }
        const delayRem = dogDelayTimers.get(e.id) ?? 0;
        if (delayRem > 0) {
          const nextDelay = delayRem - dt;
          if (nextDelay <= 0) {
            dogDelayTimers.delete(e.id);
            e.vz = e.state === 'active' ? -2.65 : -1.8;
          } else {
            dogDelayTimers.set(e.id, nextDelay);
            e.vx = 0;
            e.vz = 0;
          }
        } else if (e.state === 'telegraph') {
          if (e.aiPhase === 'approach') {
            if (ttc <= 1.50 && dzToBike > 0) {
              e.aiPhase = 'telegraph';
              e.targetX = clamp(ctx.bikeX, -1.65, 1.65);
              cb.onEvent({
                type: 'enemy_telegraph',
                enemyKind: 'dog',
                x: e.x,
                y: 0.7,
                z: e.z
              });
            }
          } else {
            if (ttc > 0.78) {
              e.targetX = clamp(lerp(e.targetX, ctx.bikeX, dt * 3.0), -1.65, 1.65);
            }
            e.telegraphProgress = clamp(e.telegraphProgress + dt / 0.75, 0, 1);
            if (e.telegraphProgress >= 1 || ttc <= 0.72) {
              e.telegraphProgress = 1;
              e.state = 'active';
              e.aiPhase = 'committed';
              e.stateAge = 0;
              e.vz = -2.65;
            }
          }
        } else {
          e.z += e.vz * dt;
          // Runtime anti-3-lane-wall guard for charging dogs: never straddle 2 lanes or seal the 3rd open lane beside nearby obstacles/enemies!
          let nearDogObsMask = 0;
          for (let oi = 0; oi < ctx.obstacles.length; oi++) {
            const obs = ctx.obstacles[oi];
            if (obs.kind !== 'crate' && obs.kind !== 'barrel' && obs.kind !== 'sign' && obs.kind !== 'cart') continue;
            if (obs.z >= e.z - 6.5 && obs.z <= e.z + 4.5) {
              nearDogObsMask |= computeLaneMaskForSpan(obs.x, obs.radiusX);
            }
          }
          for (let ei = 0; ei < enemies.length; ei++) {
            if (ei === i) continue;
            const other = enemies[ei];
            if (other.state === 'defeated' || other.state === 'stunned') continue;
            if (other.kind === 'gull' && other.y > 1.8) continue;
            if (other.z >= e.z - 5.5 && other.z <= e.z + 4.5) {
              nearDogObsMask |= computeLaneMaskForSpan(other.x, other.radiusX);
            }
          }
          const curDogLane = xToCourseLane(e.x);
          const dogNearPop =
            ((nearDogObsMask & 1) !== 0 ? 1 : 0) +
            ((nearDogObsMask & 2) !== 0 ? 1 : 0) +
            ((nearDogObsMask & 4) !== 0 ? 1 : 0);
          let desiredDogX = e.targetX;
          if (dogNearPop >= 2 && (nearDogObsMask & (1 << curDogLane)) === 0) {
            // Shift into closest already-occupied lane so the 3rd lane remains open
            let bestDist = Infinity;
            for (let li = 0; li < 3; li++) {
              if ((nearDogObsMask & (1 << li)) !== 0) {
                const d = Math.abs(COURSE_LANES[li] - e.x);
                if (d < bestDist) {
                  bestDist = d;
                  desiredDogX = COURSE_LANES[li];
                }
              }
            }
            e.targetX = desiredDogX;
          } else if (nearDogObsMask !== 0) {
            const midDogMask = computeLaneMaskForSpan((e.x + desiredDogX) * 0.5, e.radiusX);
            const destDogMask = 1 << xToCourseLane(desiredDogX);
            if ((nearDogObsMask | midDogMask) === 0b111 || (nearDogObsMask | destDogMask) === 0b111) {
              desiredDogX = COURSE_LANES[curDogLane];
              e.targetX = desiredDogX;
            }
          }

          const diffX = desiredDogX - e.x;
          if (dzToBike > 1.2 && Math.abs(diffX) > 0.08) {
            const chargeVx = clamp(diffX * 2.6, -2.5, 2.5);
            e.vx += (chargeVx - e.vx) * (1 - Math.exp(-5.5 * dt));
            const nextDogX = clamp(e.x + e.vx * dt, -GAME_LANE_HALF_WIDTH + 0.22, GAME_LANE_HALF_WIDTH - 0.22);
            if (nearDogObsMask !== 0 && (nearDogObsMask | computeLaneMaskForSpan(nextDogX, e.radiusX)) === 0b111) {
              // Snap cleanly away from straddling midpoint toward current lane center!
              const holdX = COURSE_LANES[curDogLane];
              e.x += (holdX - e.x) * (1 - Math.exp(-18.0 * dt));
              e.vx = 0;
            } else {
              e.x = nextDogX;
            }
            e.yaw = Math.PI - clamp(e.vx * 0.14, -0.32, 0.32);
          } else {
            e.vx *= Math.exp(-4.0 * dt);
            e.aiPhase = 'recovery';
          }
          // Late committed sidestep evade (280 pts + mastery marker!)
          if (!e.hit && !e.cleared && !resolvedIds.has(e.id) && ctx.bikeZ > e.z + 0.55 && ctx.bikeZ < e.z + 2.4) {
            const latGap = Math.abs(e.x - ctx.bikeX);
            if (latGap >= 0.65 && latGap <= 1.55 && Math.abs(ctx.bikeX) < 2.05) {
              resolvedIds.add(e.id);
              e.cleared = true;
              pendingHopClearIds.delete(e.id);
              cb.onSkillScore('precision', 280, 6, 'skill', true);
              cb.onBoostGain(0.12);
              cb.onMedalProgress('rain_counter');
              cb.onMasteryMarker?.('dog_evade');
              cb.onEvent({
                type: 'near_miss',
                enemyKind: 'dog',
                family: 'precision',
                points: 280,
                coins: 6,
                x: ctx.bikeX,
                y: ctx.jumpY + 0.85,
                z: ctx.bikeZ,
                label: 'SIDESTEP!'
              });
            }
          }
        }
      }

      // --- SINGLE-RESOLUTION COLLISION CHECKS (Strictly single outcome per enemy ID!) ---
      if (!e.hit && !e.cleared && !resolvedIds.has(e.id)) {
        const dx = Math.abs(e.x - ctx.bikeX);
        const dz = Math.abs(e.z - ctx.bikeZ);
        const overlapX = dx < e.radiusX + BIKE_HALF_X;
        const overlapZ = dz < e.radiusZ + BIKE_HALF_Z;

        if (overlapX && overlapZ) {
          const riderBottomY = ctx.jumpY;
          const enemyTopY = e.y + e.height;
          const gullHighSafe = e.kind === 'gull' && e.y > riderBottomY + 1.42;
          const verticalOverlap = riderBottomY < enemyTopY + 0.55 && riderBottomY + 1.15 > e.y;

          if (gullHighSafe) {
            // Sailing cleanly under hovering gull
          } else if (
            ctx.jumpVy < -0.2 &&
            riderBottomY >= e.y + e.height * 0.55 &&
            riderBottomY <= enemyTopY + 0.52
          ) {
            // STRICT DESCENDING STOMP + STOMP CHAINS ([400, 550, 750] cap 3)!
            resolvedIds.add(e.id);
            pendingHopClearIds.delete(e.id);
            e.state = 'defeated';
            e.stateAge = 0;
            e.hit = true;
            e.cleared = true;
            e.perfectWindow = 0;
            e.draftProgress = 0;
            e.vx = (e.x >= ctx.bikeX ? 1 : -1) * 2.4;
            e.vz = -1.2;

            enemyStompChain = Math.min(3, enemyStompChain + 1);
            stompChainIdleTimer = 0;
            const chainPts = STOMP_CHAIN_POINTS[enemyStompChain - 1];
            const stompPts = e.reinforced ? Math.max(480, chainPts) : chainPts;
            const stompCoins = e.reinforced ? 10 : 8 + (enemyStompChain - 1) * 2;

            cb.onEnemyDefeated();
            cb.onSkillScore('enemy', stompPts, stompCoins, 'skill', true);
            cb.onStompBounce(7.1);
            cb.onBoostGain(0.16);
            cb.onHitStop(0.042);
            cb.onMedalProgress('rain_counter');
            cb.onStompChain?.(enemyStompChain, e.x, enemyTopY, e.z);
            cb.onEvent({
              type: 'enemy_stomp',
              enemyKind: e.kind,
              family: 'enemy',
              chain: enemyStompChain,
              points: stompPts,
              coins: stompCoins,
              x: e.x,
              y: enemyTopY,
              z: e.z,
              label:
                enemyStompChain > 1
                  ? `STOMP ×${enemyStompChain}!`
                  : e.reinforced
                    ? 'MEGA STOMP!'
                    : 'STOMP!'
            });
          } else if (ctx.boostActive > 0 && verticalOverlap && !e.reinforced) {
            resolvedIds.add(e.id);
            pendingHopClearIds.delete(e.id);
            const committedDogBash = e.kind === 'dog' && e.state === 'active';
            const bashPts = committedDogBash ? 360 : 180;
            const bashCoins = committedDogBash ? 8 : 6;
            e.state = 'defeated';
            e.stateAge = 0;
            e.hit = true;
            e.cleared = true;
            e.perfectWindow = 0;
            e.draftProgress = 0;
            e.vx = (e.x >= ctx.bikeX ? 1 : -1) * 4.8;
            e.vz = ctx.bikeVz + 5.0;
            e.y = Math.max(e.y, 0.25);
            cb.onEnemyDefeated();
            cb.onSkillScore('enemy', bashPts, bashCoins, 'skill', committedDogBash);
            if (committedDogBash) {
              cb.onBoostGain(0.08);
            }
            cb.onHitStop(0.045);
            cb.onMedalProgress('rain_counter');
            cb.onEvent({
              type: 'boost_bash',
              enemyKind: e.kind,
              family: 'enemy',
              points: bashPts,
              coins: bashCoins,
              x: e.x,
              y: e.y + 0.65,
              z: e.z,
              label: committedDogBash ? 'HOUND BASH!' : 'BOOST BASH!'
            });
          } else if (riderBottomY >= enemyTopY * 0.85) {
            // Defer clean_hop until bike passes e.z + e.radiusZ + 0.35 so ONE enemy NEVER fires both clean_hop & enemy_stomp!
            pendingHopClearIds.add(e.id);
          } else if (ctx.invulnTimer <= 0) {
            resolvedIds.add(e.id);
            pendingHopClearIds.delete(e.id);
            e.hit = true;
            e.cleared = true;
            e.perfectWindow = 0;
            e.draftProgress = 0;
            e.state = 'stunned';
            e.stateAge = 0;
            e.signalDir = 0;
            enemyStompChain = 0;
            stompChainIdleTimer = 0;
            if (boss.active && !boss.defeated && e.kind === 'cheese') {
              if (boss.aiState === 'warning' || boss.aiState === 'attack') {
                bossAttackHitPlayerInCycle = true;
              } else if (boss.aiState === 'recovery') {
                // Late-arriving boss cheese wheel (e.g. steam_sweep wheel) cancels free recovery into fair reload!
                bossAttackHitPlayerInCycle = true;
                boss.aiState = 'stagger';
                boss.stateAge = 0;
                boss.vulnerableTimer = 0;
                boss.warningLanes.length = 0;
                bossSteamActive = false;
                counterLockTicks = 0;
                bossLockEmittedThisCycle = false;
                boss.counterLockTicks = 0;
                bossCurrentStaggerDur = BOSS_STAGGER_DEFAULT_DUR;
                cb.onEvent({
                  type: 'boss_telegraph',
                  bossPhase: boss.phase,
                  x: boss.x,
                  y: 1.55,
                  z: boss.z,
                  label: 'DODGE TO EXPOSE!'
                });
              }
            }
            cb.onPlayerDamage(e.x, e.y + e.height * 0.5, e.z, e.reinforced ? 'MEGA GOUDA!' : 'BONK!');
          }
        } else if (
          pendingHopClearIds.has(e.id) &&
          ctx.bikeZ > e.z + e.radiusZ + 0.35
        ) {
          // Deferred single-resolution clean_hop after clearing enemy completely!
          resolvedIds.add(e.id);
          pendingHopClearIds.delete(e.id);
          e.cleared = true;
          cb.onSkillScore('precision', 130, 3, 'skill', false);
          cb.onBoostGain(0.06);
          cb.onMedalProgress('rain_counter');
          cb.onEvent({
            type: 'clean_hop',
            enemyKind: e.kind,
            family: 'precision',
            points: 130,
            coins: 3,
            x: ctx.bikeX,
            y: ctx.jumpY + 0.55,
            z: e.z,
            label: 'CLEAN HOP!'
          });
        }
      }

      if (e.z < cullZ || e.z > ctx.bikeZ + 120) {
        recycleAt(i);
      }
    }

    cb.onDraftProgress?.(maxDraftProgress);
  }

  return {
    enemies,
    boss,
    reset() {
      clearEnemies();
      resetBoss();
      nextSpawnZ = 38.0;
      lastLane = 1;
      lastMiniBossTour = 0;
      s2EarlyScootersSpawned = 0;
      s2CorridorScootersSpawned = 0;
      lastBellSerial = -1;
      syntheticBellSerial = 0;
      inLegacyBellWave = false;
      hasPrevBikeX = false;
      prevBikeX = 0;
    },
    clearAll() {
      clearEnemies();
      resetBoss();
      nextSpawnZ = 38.0;
      lastMiniBossTour = 0;
      s2EarlyScootersSpawned = 0;
      s2CorridorScootersSpawned = 0;
      lastBellSerial = -1;
      syntheticBellSerial = 0;
      inLegacyBellWave = false;
      hasPrevBikeX = false;
      prevBikeX = 0;
    },
    setSpawnCursor(z: number) {
      nextSpawnZ = z;
    },
    spawnEnemy,
    spawnTestEnemy,
    activateBoss,
    triggerBossOvertime,
    applyShieldBreakStun,
    applyBellWave,
    step
  };
}
