import { clamp, lerp, smootherstep, type SeededRNG } from '../rng.ts';
import {
  GAME_LANE_HALF_WIDTH,
  type CollectibleKind,
  type EnemyKind,
  type LevelId,
  type ObstacleKind
} from './types.ts';

export const COURSE_LANES: readonly [number, number, number] = [-1.48, 0.0, 1.48];
export const BOSS_RECOVERY_START_Z = 435.0;
export const BOSS_START_Z = 465.0;
export const BOSS_END_Z = 695.0;
export const ENDLESS_LEG_LENGTH = 350.0;
export const ENDLESS_REST_LENGTH = 35.0;
export const ENDLESS_TOUR_LENGTH = 1400.0;

const BIKE_HALF_X = 0.30;

export type CourseSectionId =
  | 's1_intro_apples'
  | 's1_crate_hops'
  | 's1_bakery_deck'
  | 's1_crossing_carts'
  | 's1_victory_sprint'
  | 's2_scooter_intro'
  | 's2_split_towpath'
  | 's2_diagonal_cheese'
  | 's2_drawbridge_quay'
  | 's2_canal_dash'
  | 's3_puddle_slalom'
  | 's3_covered_arcade'
  | 's3_boulevard_hounds'
  | 's3_squall_crossings'
  | 's3_lantern_exit'
  | 's4_festive_procession'
  | 's4_trick_platforms'
  | 's4_mastery_gauntlet'
  | 's4_boss_recovery'
  | 's4_baron_pursuit'
  | 's4_victory_sprint'
  | 'endless_rest';

export interface CourseSection {
  id: CourseSectionId;
  zStart: number;
  zEnd: number;
  label: string;
  allowTallJumps: boolean;
  allowOrdinaryObstacles: boolean;
  allowOrdinaryEnemies: boolean;
  enemyPool: readonly EnemyKind[];
  enemyGapMin: number;
  enemyGapMax: number;
  curbHazardChance: number;
}

export interface ObstacleSpawnExtras {
  y?: number;
  radiusZ?: number;
  patrolAmp?: number;
  patrolSpeed?: number;
  patrolPhase?: number;
  routeId?: number;
}

export interface CollectibleSpawnExtras {
  lineId?: number;
  lineIndex?: number;
  lineLength?: number;
}

export interface CourseSpawner {
  spawnObstacle(
    kind: ObstacleKind,
    x: number,
    z: number,
    yaw?: number,
    extras?: ObstacleSpawnExtras
  ): void;
  spawnCollectible(
    kind: CollectibleKind,
    x: number,
    y: number,
    z: number,
    extras?: CollectibleSpawnExtras
  ): void;
  spawnPigeonFlock(x: number, z: number): void;
}

export type ReservationTag = 'obstacle' | 'enemy' | 'curb' | 'cart';

interface LaneReservation {
  laneMask: number;
  zMin: number;
  zMax: number;
  tag: ReservationTag;
}

export function xToCourseLane(x: number): 0 | 1 | 2 {
  if (x < -0.74) return 0;
  if (x > 0.74) return 2;
  return 1;
}

/**
 * Compute bitmask of road lane centers [-1.48, 0, +1.48] obstructed by a hazard
 * centered at `x` with half-width `radiusX` (including bike half-width + safety margin).
 */
export function computeLaneMaskForSpan(x: number, radiusX: number): number {
  const reach = radiusX + BIKE_HALF_X + 0.14;
  let mask = 0;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(x - COURSE_LANES[i]) < reach) {
      mask |= 1 << i;
    }
  }
  return mask === 0 ? 1 << xToCourseLane(x) : mask;
}

/** True if `[z - halfZ, z + halfZ]` overlaps Stage 4's clean 435-465m recovery straight. */
export function overlapsStage4BossRecovery(levelId: LevelId, z: number, halfZ = 1.5): boolean {
  if (levelId !== 'carnival-night') return false;
  return z + halfZ >= BOSS_RECOVERY_START_Z - 1.5 && z - halfZ <= BOSS_START_Z + 1.5;
}

/** True if `[z - halfZ, z + halfZ]` overlaps any Endless 35m district rest-area boundary (mod 350, leg >= 1). */
export function overlapsEndlessRestArea(levelId: LevelId, z: number, halfZ = 2.0): boolean {
  if (levelId !== 'endless') return false;
  const zLo = z - halfZ;
  const zHi = z + halfZ;
  if (zHi < ENDLESS_LEG_LENGTH - 2.0) return false;
  const legStart = Math.max(1, Math.floor(Math.max(0, zLo) / ENDLESS_LEG_LENGTH));
  const legEnd = Math.floor(Math.max(0, zHi) / ENDLESS_LEG_LENGTH) + 1;
  for (let leg = legStart; leg <= legEnd; leg++) {
    const restStart = leg * ENDLESS_LEG_LENGTH - 2.0;
    const restEnd = leg * ENDLESS_LEG_LENGTH + ENDLESS_REST_LENGTH + 2.0;
    if (zHi >= restStart && zLo <= restEnd) {
      return true;
    }
  }
  return false;
}

const STAGE_1_SECTIONS: readonly CourseSection[] = [
  {
    id: 's1_intro_apples',
    zStart: 0,
    zEnd: 60,
    label: 'Morning Croissant Stretch',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat'],
    enemyGapMin: 24,
    enemyGapMax: 30,
    curbHazardChance: 0.42
  },
  {
    id: 's1_crate_hops',
    zStart: 60,
    zEnd: 145,
    label: 'Bakery Crate Hops',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat', 'gull'],
    enemyGapMin: 18,
    enemyGapMax: 24,
    curbHazardChance: 0.52
  },
  {
    id: 's1_bakery_deck',
    zStart: 145,
    zEnd: 245,
    label: 'Elevated Loading Deck',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat', 'gull'],
    enemyGapMin: 17,
    enemyGapMax: 23,
    curbHazardChance: 0.52
  },
  {
    id: 's1_crossing_carts',
    zStart: 245,
    zEnd: 330,
    label: 'Bread-Cart Crossings',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat', 'gull'],
    enemyGapMin: 16,
    enemyGapMax: 22,
    curbHazardChance: 0.55
  },
  {
    id: 's1_victory_sprint',
    zStart: 330,
    zEnd: 400,
    label: 'Bakery Arch Sprint',
    allowTallJumps: true,
    allowOrdinaryObstacles: false,
    allowOrdinaryEnemies: false,
    enemyPool: [],
    enemyGapMin: 99,
    enemyGapMax: 99,
    curbHazardChance: 0
  }
];

const STAGE_2_SECTIONS: readonly CourseSection[] = [
  {
    id: 's2_scooter_intro',
    zStart: 0,
    zEnd: 100,
    label: 'Canal Scooter Signals',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['scooter', 'scooter', 'cat'],
    enemyGapMin: 15,
    enemyGapMax: 19,
    curbHazardChance: 0.48
  },
  {
    id: 's2_split_towpath',
    zStart: 100,
    zEnd: 220,
    label: 'Market Carts & Raised Towpath',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['scooter', 'gull', 'cat'],
    enemyGapMin: 16,
    enemyGapMax: 22,
    curbHazardChance: 0.52
  },
  {
    id: 's2_diagonal_cheese',
    zStart: 220,
    zEnd: 340,
    label: 'Runaway Gouda Alley',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cheese', 'scooter', 'gull'],
    enemyGapMin: 14,
    enemyGapMax: 20,
    curbHazardChance: 0.56
  },
  {
    id: 's2_drawbridge_quay',
    zStart: 340,
    zEnd: 440,
    label: 'Drawbridge & Quayside Split',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cheese', 'scooter', 'gull', 'cat'],
    enemyGapMin: 14,
    enemyGapMax: 19,
    curbHazardChance: 0.55
  },
  {
    id: 's2_canal_dash',
    zStart: 440,
    zEnd: 520,
    label: 'Sunset Canal Dash',
    allowTallJumps: true,
    allowOrdinaryObstacles: false,
    allowOrdinaryEnemies: false,
    enemyPool: [],
    enemyGapMin: 99,
    enemyGapMax: 99,
    curbHazardChance: 0
  }
];

const STAGE_3_SECTIONS: readonly CourseSection[] = [
  {
    id: 's3_puddle_slalom',
    zStart: 0,
    zEnd: 130,
    label: 'Wet Cobble Slalom',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['scooter', 'gull'],
    enemyGapMin: 17,
    enemyGapMax: 23,
    curbHazardChance: 0.5
  },
  {
    id: 's3_covered_arcade',
    zStart: 130,
    zEnd: 260,
    label: 'Low-Clearance Covered Arcade',
    allowTallJumps: false,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['scooter', 'cheese', 'dog'],
    enemyGapMin: 18,
    enemyGapMax: 24,
    curbHazardChance: 0.55
  },
  {
    id: 's3_boulevard_hounds',
    zStart: 260,
    zEnd: 390,
    label: 'Rainy Hound Boulevard',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['dog', 'cheese', 'gull'],
    enemyGapMin: 17,
    enemyGapMax: 22,
    curbHazardChance: 0.52
  },
  {
    id: 's3_squall_crossings',
    zStart: 390,
    zEnd: 525,
    label: 'Squall Cart Crossings',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['dog', 'scooter', 'cheese', 'gull'],
    enemyGapMin: 17,
    enemyGapMax: 22,
    curbHazardChance: 0.52
  },
  {
    id: 's3_lantern_exit',
    zStart: 525,
    zEnd: 640,
    label: 'Lantern Slalom & Bridge Exit',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['gull', 'cheese'],
    enemyGapMin: 18,
    enemyGapMax: 24,
    curbHazardChance: 0.4
  }
];

const STAGE_4_SECTIONS: readonly CourseSection[] = [
  {
    id: 's4_festive_procession',
    zStart: 0,
    zEnd: 140,
    label: 'Starlight Hoop Procession',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat', 'scooter', 'gull'],
    enemyGapMin: 15,
    enemyGapMax: 21,
    curbHazardChance: 0.55
  },
  {
    id: 's4_trick_platforms',
    zStart: 140,
    zEnd: 300,
    label: 'Carnival Trick Platforms',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['scooter', 'cheese', 'gull', 'cat'],
    enemyGapMin: 14,
    enemyGapMax: 19,
    curbHazardChance: 0.58
  },
  {
    id: 's4_mastery_gauntlet',
    zStart: 300,
    zEnd: BOSS_RECOVERY_START_Z,
    label: 'Grand Tour Mastery Gauntlet',
    allowTallJumps: true,
    allowOrdinaryObstacles: true,
    allowOrdinaryEnemies: true,
    enemyPool: ['cat', 'gull', 'scooter', 'cheese', 'dog'],
    enemyGapMin: 14,
    enemyGapMax: 18,
    curbHazardChance: 0.6
  },
  {
    id: 's4_boss_recovery',
    zStart: BOSS_RECOVERY_START_Z,
    zEnd: BOSS_START_Z,
    label: 'Baron Approach Straight',
    allowTallJumps: true,
    allowOrdinaryObstacles: false,
    allowOrdinaryEnemies: false,
    enemyPool: [],
    enemyGapMin: 99,
    enemyGapMax: 99,
    curbHazardChance: 0
  },
  {
    id: 's4_baron_pursuit',
    zStart: BOSS_START_Z,
    zEnd: BOSS_END_Z,
    label: 'Baron Bullfrog Express',
    allowTallJumps: true,
    allowOrdinaryObstacles: false,
    allowOrdinaryEnemies: false,
    enemyPool: [],
    enemyGapMin: 99,
    enemyGapMax: 99,
    curbHazardChance: 0
  },
  {
    id: 's4_victory_sprint',
    zStart: BOSS_END_Z,
    zEnd: 1200,
    label: 'Grand Tour Archway',
    allowTallJumps: true,
    allowOrdinaryObstacles: false,
    allowOrdinaryEnemies: false,
    enemyPool: [],
    enemyGapMin: 99,
    enemyGapMax: 99,
    curbHazardChance: 0
  }
];

const ENDLESS_REST_SECTION: CourseSection = {
  id: 'endless_rest',
  zStart: 0,
  zEnd: ENDLESS_REST_LENGTH,
  label: 'District Rest & Route Choice',
  allowTallJumps: true,
  allowOrdinaryObstacles: false,
  allowOrdinaryEnemies: false,
  enemyPool: [],
  enemyGapMin: 99,
  enemyGapMax: 99,
  curbHazardChance: 0
};

export function getCourseSection(levelId: LevelId, z: number): CourseSection {
  if (levelId === 'bakery-morning') {
    for (let i = 0; i < STAGE_1_SECTIONS.length; i++) {
      if (z < STAGE_1_SECTIONS[i].zEnd) return STAGE_1_SECTIONS[i];
    }
    return STAGE_1_SECTIONS[STAGE_1_SECTIONS.length - 1];
  }
  if (levelId === 'sunset-market') {
    for (let i = 0; i < STAGE_2_SECTIONS.length; i++) {
      if (z < STAGE_2_SECTIONS[i].zEnd) return STAGE_2_SECTIONS[i];
    }
    return STAGE_2_SECTIONS[STAGE_2_SECTIONS.length - 1];
  }
  if (levelId === 'rainy-twilight') {
    for (let i = 0; i < STAGE_3_SECTIONS.length; i++) {
      if (z < STAGE_3_SECTIONS[i].zEnd) return STAGE_3_SECTIONS[i];
    }
    return STAGE_3_SECTIONS[STAGE_3_SECTIONS.length - 1];
  }
  if (levelId === 'carnival-night') {
    for (let i = 0; i < STAGE_4_SECTIONS.length; i++) {
      if (z < STAGE_4_SECTIONS[i].zEnd) return STAGE_4_SECTIONS[i];
    }
    return STAGE_4_SECTIONS[STAGE_4_SECTIONS.length - 1];
  }

  // Endless Grand Tour: cycles through the 4 authored district libraries every 350m
  // with a 35m rest/choice stretch at the start of every new district after the first!
  const legIndex = Math.floor(Math.max(0, z) / ENDLESS_LEG_LENGTH);
  const legLocalZ = Math.max(0, z) - legIndex * ENDLESS_LEG_LENGTH;
  if (legIndex > 0 && legLocalZ < ENDLESS_REST_LENGTH) {
    return ENDLESS_REST_SECTION;
  }

  const districtIdx = legIndex % 4;
  const activeFrac =
    legIndex > 0
      ? (legLocalZ - ENDLESS_REST_LENGTH) / (ENDLESS_LEG_LENGTH - ENDLESS_REST_LENGTH)
      : legLocalZ / ENDLESS_LEG_LENGTH;

  if (districtIdx === 0) {
    return activeFrac < 0.35
      ? STAGE_1_SECTIONS[1]
      : activeFrac < 0.7
        ? STAGE_1_SECTIONS[2]
        : STAGE_1_SECTIONS[3];
  }
  if (districtIdx === 1) {
    return activeFrac < 0.35
      ? STAGE_2_SECTIONS[1]
      : activeFrac < 0.7
        ? STAGE_2_SECTIONS[2]
        : STAGE_2_SECTIONS[3];
  }
  if (districtIdx === 2) {
    return activeFrac < 0.3
      ? STAGE_3_SECTIONS[0]
      : activeFrac < 0.62
        ? STAGE_3_SECTIONS[1]
        : activeFrac < 0.84
          ? STAGE_3_SECTIONS[2]
          : STAGE_3_SECTIONS[3];
  }
  return activeFrac < 0.45
    ? STAGE_4_SECTIONS[0]
    : activeFrac < 0.78
      ? STAGE_4_SECTIONS[1]
      : STAGE_4_SECTIONS[2];
}

export interface CourseAuthority {
  reset(startWaveZ?: number): void;
  setWaveCursor(z: number): void;
  prune(minZ: number): void;
  getSection(levelId: LevelId, z: number): CourseSection;
  isSafeOrdinarySpawnZ(levelId: LevelId, z: number, goalDistance: number, bossActive: boolean): boolean;
  canReserveLane(lane: 0 | 1 | 2, zMin: number, zMax: number): boolean;
  reserveLane(lane: 0 | 1 | 2, zMin: number, zMax: number, tag: ReservationTag): boolean;
  canReserveMask(laneMask: number, zMin: number, zMax: number): boolean;
  reserveMask(laneMask: number, zMin: number, zMax: number, tag: ReservationTag): boolean;
  findSafeEnemyLane(
    preferredLane: 0 | 1 | 2,
    zMin: number,
    zMax: number,
    rng: SeededRNG
  ): (0 | 1 | 2) | null;
  ensureCourseAhead(
    bikeZ: number,
    levelId: LevelId,
    goalDistance: number,
    bossActive: boolean,
    endlessTour: number,
    rng: SeededRNG,
    spawner: CourseSpawner
  ): void;
}

export function createCourseAuthority(): CourseAuthority {
  const reservations: LaneReservation[] = [];
  const reservationPool: LaneReservation[] = [];

  let nextWaveZ = 20.0;
  let lastOpenLane: 0 | 1 | 2 = 1;
  let waveCount = 0;
  let curbParity = 0;
  let nextRouteId = 1;
  let nextLineId = 1;
  let recoverySpawnedForStage4 = false;
  let bossAssistSpawnedAt = -999;
  let sprintSpawnedForZ = -999;
  let lastEndlessRestLeg = -1;

  function clearReservations(): void {
    while (reservations.length > 0) {
      reservationPool.push(reservations.pop()!);
    }
  }

  function prune(minZ: number): void {
    for (let i = reservations.length - 1; i >= 0; i--) {
      if (reservations[i].zMax < minZ) {
        const item = reservations[i];
        const last = reservations.pop()!;
        if (i < reservations.length) reservations[i] = last;
        reservationPool.push(item);
      }
    }
  }

  function hasConflictingReservation(laneMask: number, zMin: number, zMax: number): boolean {
    for (let i = 0; i < reservations.length; i++) {
      const r = reservations[i];
      if ((r.laneMask & laneMask) !== 0 && r.zMin <= zMax && r.zMax >= zMin) {
        return true;
      }
    }
    return false;
  }

  function canReserveMask(laneMask: number, zMin: number, zMax: number): boolean {
    if (laneMask === 0 || laneMask === 0b111) return false;
    // 1. Prevent overlapping hazards in the same lane(s)
    if (hasConflictingReservation(laneMask, zMin, zMax)) return false;

    // 2. Guarantee at least ONE lane center [-1.48, 0, +1.48] remains completely clear across [zMin - 2.6, zMax + 2.6]
    const padMin = zMin - 2.6;
    const padMax = zMax + 2.6;
    let blockedMask = laneMask;
    for (let i = 0; i < reservations.length; i++) {
      const r = reservations[i];
      if (r.zMin <= padMax && r.zMax >= padMin) {
        // Never allow another solid alongside a moving cart sweep!
        if (r.tag === 'cart') return false;
        blockedMask |= r.laneMask;
      }
    }
    return blockedMask !== 0b111;
  }

  function reserveMask(laneMask: number, zMin: number, zMax: number, tag: ReservationTag): boolean {
    if (tag === 'cart') {
      // Moving carts sweep laterally across road: require a completely clear longitudinal buffer!
      const padMin = zMin - 3.0;
      const padMax = zMax + 3.0;
      for (let i = 0; i < reservations.length; i++) {
        const r = reservations[i];
        if (r.zMin <= padMax && r.zMax >= padMin) return false;
      }
      const slot = reservationPool.pop() ?? { laneMask: 0b010, zMin, zMax, tag };
      slot.laneMask = laneMask;
      slot.zMin = zMin;
      slot.zMax = zMax;
      slot.tag = tag;
      reservations.push(slot);
      return true;
    }

    if (!canReserveMask(laneMask, zMin, zMax)) return false;
    const slot = reservationPool.pop() ?? { laneMask, zMin, zMax, tag };
    slot.laneMask = laneMask;
    slot.zMin = zMin;
    slot.zMax = zMax;
    slot.tag = tag;
    reservations.push(slot);
    return true;
  }

  function canReserveLane(lane: 0 | 1 | 2, zMin: number, zMax: number): boolean {
    return canReserveMask(1 << lane, zMin, zMax);
  }

  function reserveLane(lane: 0 | 1 | 2, zMin: number, zMax: number, tag: ReservationTag): boolean {
    return reserveMask(1 << lane, zMin, zMax, tag);
  }

  function findSafeEnemyLane(
    preferredLane: 0 | 1 | 2,
    zMin: number,
    zMax: number,
    rng: SeededRNG
  ): (0 | 1 | 2) | null {
    if (canReserveLane(preferredLane, zMin, zMax)) return preferredLane;
    const altA: 0 | 1 | 2 = preferredLane === 0 ? 1 : preferredLane === 2 ? 1 : rng.chance(0.5) ? 0 : 2;
    const altB: 0 | 1 | 2 = (3 - preferredLane - altA) as 0 | 1 | 2;
    if (canReserveLane(altA, zMin, zMax)) return altA;
    if (canReserveLane(altB, zMin, zMax)) return altB;
    return null;
  }

  function isSafeOrdinarySpawnZ(
    levelId: LevelId,
    z: number,
    goalDistance: number,
    bossActive: boolean
  ): boolean {
    if (bossActive) return false;
    if (goalDistance > 0 && z >= goalDistance - 18.0) return false;
    if (levelId === 'carnival-night' && z >= BOSS_RECOVERY_START_Z - 14.0 && z <= BOSS_END_Z + 8.0) {
      return false;
    }
    if (overlapsEndlessRestArea(levelId, z, 2.0)) {
      return false;
    }
    const sec = getCourseSection(levelId, z);
    return sec.allowOrdinaryObstacles;
  }

  function pickReachableLane(prev: 0 | 1 | 2, rng: SeededRNG): 0 | 1 | 2 {
    if (prev === 0) return rng.chance(0.55) ? 1 : 0;
    if (prev === 2) return rng.chance(0.55) ? 1 : 2;
    const r = rng.next();
    return r < 0.38 ? 0 : r < 0.76 ? 2 : 1;
  }

  function pickOtherLane(open: 0 | 1 | 2, rng: SeededRNG): 0 | 1 | 2 {
    if (open === 1) return rng.chance(0.5) ? 0 : 2;
    return rng.chance(0.55) ? 1 : open === 0 ? 2 : 0;
  }

  function spawnAppleArc(
    spawner: CourseSpawner,
    startX: number,
    endX: number,
    startZ: number,
    count: number,
    spacingZ: number,
    arcHeight = 0,
    linked = false
  ): void {
    const lineId = linked ? nextLineId++ : undefined;
    for (let i = 0; i < count; i++) {
      const u = count > 1 ? i / (count - 1) : 0.5;
      const axPos = lerp(startX, endX, smootherstep(0, 1, u));
      const ayPos = 0.68 + Math.sin(u * Math.PI) * arcHeight;
      if (lineId !== undefined) {
        spawner.spawnCollectible('apple', axPos, ayPos, startZ + i * spacingZ, {
          lineId,
          lineIndex: i,
          lineLength: count
        });
      } else {
        spawner.spawnCollectible('apple', axPos, ayPos, startZ + i * spacingZ);
      }
    }
  }

  function spawnLinkedPogoAppleLine(
    spawner: CourseSpawner,
    laneX: number,
    zPoints: readonly number[],
    yPoints: readonly number[]
  ): void {
    const lineId = nextLineId++;
    const len = zPoints.length;
    for (let i = 0; i < len; i++) {
      spawner.spawnCollectible('apple', laneX, yPoints[i], zPoints[i], {
        lineId,
        lineIndex: i,
        lineLength: len
      });
    }
  }

  function isSolidZAllowed(levelId: LevelId, goalDistance: number, z: number, halfSpanZ: number): boolean {
    if (overlapsStage4BossRecovery(levelId, z, halfSpanZ + 1.0)) return false;
    if (overlapsEndlessRestArea(levelId, z, halfSpanZ + 1.5)) return false;
    if (goalDistance > 0 && z + halfSpanZ >= goalDistance - 16.0) return false;
    return true;
  }

  function spawnGuaranteedObstacle(
    levelId: LevelId,
    goalDistance: number,
    kind: ObstacleKind,
    x: number,
    z: number,
    halfSpanZ: number,
    yaw: number,
    spawner: CourseSpawner,
    extras?: ObstacleSpawnExtras
  ): boolean {
    if (!isSolidZAllowed(levelId, goalDistance, z, halfSpanZ)) return false;
    const radiusX =
      kind === 'puddle' ? 1.02 : kind === 'cart' ? 0.52 : kind === 'crate' ? 0.46 : 0.42;
    const mask = computeLaneMaskForSpan(x, radiusX);
    if (!reserveMask(mask, z - halfSpanZ, z + halfSpanZ, 'obstacle')) return false;
    spawner.spawnObstacle(kind, x, z, yaw, extras);
    return true;
  }

  function spawnSafeCart(
    levelId: LevelId,
    goalDistance: number,
    x: number,
    z: number,
    yaw: number,
    spawner: CourseSpawner,
    extras: ObstacleSpawnExtras
  ): boolean {
    if (!isSolidZAllowed(levelId, goalDistance, z, 2.2)) return false;
    // Reserve full patrol span footprint cleanly in the shared table so no 3-lane wall forms around a cart!
    const amp = extras.patrolAmp ?? 1.5;
    let cartMask = 0;
    for (let i = 0; i < 3; i++) {
      const lx = COURSE_LANES[i];
      if (lx >= x - amp - 0.85 && lx <= x + amp + 0.85) {
        cartMask |= 1 << i;
      }
    }
    if (!reserveMask(cartMask || 0b010, z - 2.2, z + 2.2, 'cart')) return false;
    spawner.spawnObstacle('cart', x, z, yaw, extras);
    return true;
  }

  function maybeSpawnCurbHazard(
    levelId: LevelId,
    goalDistance: number,
    section: CourseSection,
    wz: number,
    openLane: 0 | 1 | 2,
    rng: SeededRNG,
    spawner: CourseSpawner
  ): void {
    if (section.curbHazardChance <= 0 || !rng.chance(section.curbHazardChance)) return;
    // Route ALL curb hazards through the shared reservation grid with exact full collision width!
    curbParity++;
    const sideA: 0 | 2 = curbParity % 2 === 0 ? 0 : 2;
    const sideB: 0 | 2 = sideA === 0 ? 2 : 0;
    const chosenSide: 0 | 2 = sideA !== openLane ? sideA : sideB;
    const curbX = clamp(chosenSide === 0 ? -2.08 : 2.08, -GAME_LANE_HALF_WIDTH + 0.18, GAME_LANE_HALF_WIDTH - 0.18);
    const curbZ = wz + rng.range(3.5, 8.5);
    const kind: ObstacleKind = rng.pick(['sign', 'barrel', 'crate']);

    if (isSolidZAllowed(levelId, goalDistance, curbZ, 1.5)) {
      const curbMask = computeLaneMaskForSpan(curbX, kind === 'crate' ? 0.46 : 0.42);
      if (reserveMask(curbMask, curbZ - 1.5, curbZ + 1.5, 'curb')) {
        spawner.spawnObstacle(kind, curbX, curbZ, rng.range(-0.14, 0.14));
      }
    }

    // Optional alternating opposite-curb sign ~6.8m later (strictly reserved!) so neither curb is a free lane
    if (openLane === 1 && rng.chance(0.55)) {
      const oppX = chosenSide === 0 ? 2.08 : -2.08;
      const oppZ = curbZ + 6.8;
      if (isSolidZAllowed(levelId, goalDistance, oppZ, 1.5)) {
        const oppMask = computeLaneMaskForSpan(oppX, 0.42);
        if (reserveMask(oppMask, oppZ - 1.5, oppZ + 1.5, 'curb')) {
          spawner.spawnObstacle('sign', oppX, oppZ, rng.range(-0.12, 0.12));
        }
      }
    }
  }

  function spawnNextSectionWave(
    levelId: LevelId,
    goalDistance: number,
    bossActive: boolean,
    endlessTour: number,
    rng: SeededRNG,
    spawner: CourseSpawner
  ): void {
    const wz = nextWaveZ;
    const section = getCourseSection(levelId, wz);
    const tourTighten = levelId === 'endless' ? clamp((endlessTour - 1) * 0.14, 0, 0.42) : 0;
    const solidKinds: readonly ObstacleKind[] = ['crate', 'barrel', 'sign'];

    // --- Stage 4 Recovery Straight (435..465m): guaranteed clean breather + pickup, ZERO hazards ---
    if (section.id === 's4_boss_recovery') {
      if (!recoverySpawnedForStage4) {
        recoverySpawnedForStage4 = true;
        spawnAppleArc(spawner, 0, 0, BOSS_RECOVERY_START_Z + 4.0, 4, 3.0, 0);
        spawner.spawnCollectible('croissant', 0, 0.78, BOSS_RECOVERY_START_Z + 16.5);
        spawner.spawnObstacle('boost_pad', 0, BOSS_RECOVERY_START_Z + 22.0);
      }
      nextWaveZ = BOSS_START_Z + 24.0;
      return;
    }

    // --- Stage 4 Baron Bullfrog Pursuit (465..695m) or Endless Mini-Boss: boss owns road ---
    if (section.id === 's4_baron_pursuit' || bossActive) {
      if (
        wz - bossAssistSpawnedAt >= 48.0 &&
        wz < (goalDistance > 0 ? goalDistance - 24.0 : wz + 100)
      ) {
        bossAssistSpawnedAt = wz;
        const lane = pickReachableLane(lastOpenLane, rng);
        const lx = COURSE_LANES[lane] * 0.9;
        spawnAppleArc(spawner, lx, lx, wz + 2.0, 3, 2.6, 0);
        if (levelId === 'carnival-night' && wz >= 565 && wz <= 635) {
          const sideLane: 0 | 1 | 2 = lane === 1 ? 0 : 1;
          spawner.spawnCollectible('croissant', COURSE_LANES[sideLane] * 0.9, 0.78, wz + 14.0);
          spawner.spawnObstacle('ramp', COURSE_LANES[sideLane] * 0.9, wz + 22.0);
        }
        lastOpenLane = lane;
      }
      nextWaveZ = wz + 36.0;
      return;
    }

    // --- Victory / Finish Sprint Sections ---
    if (
      section.id === 's1_victory_sprint' ||
      section.id === 's2_canal_dash' ||
      section.id === 's4_victory_sprint'
    ) {
      if (sprintSpawnedForZ < wz - 50) {
        sprintSpawnedForZ = wz;
        spawner.spawnObstacle('boost_pad', 0, wz + 4.0);
        spawnAppleArc(spawner, 0, 0, wz + 8.0, 5, 2.6, 0);
        spawner.spawnCollectible('croissant', 0, 0.85, wz + 21.0);
      }
      nextWaveZ = wz + 40.0;
      return;
    }

    // --- Endless 35m District Rest / Route-Choice Stretch (100% hazard-free & enemy-free!) ---
    if (section.id === 'endless_rest') {
      const leg = Math.floor(wz / ENDLESS_LEG_LENGTH);
      if (leg !== lastEndlessRestLeg) {
        lastEndlessRestLeg = leg;
        const gateZ = leg * ENDLESS_LEG_LENGTH + 16.0;
        // Subtle 3-lane choice signpost apples (zero hazards, zero center healing exploit)
        spawner.spawnCollectible('apple', COURSE_LANES[2], 0.76, gateZ);
        spawner.spawnCollectible('apple', COURSE_LANES[1], 0.76, gateZ);
        spawner.spawnCollectible('apple', COURSE_LANES[0], 0.76, gateZ);
      }
      nextWaveZ = leg * ENDLESS_LEG_LENGTH + ENDLESS_REST_LENGTH + 6.0;
      return;
    }

    // Stop ordinary Endless waves cleanly BEFORE the next 35m rest-area boundary so ZERO hazards leak in!
    if (levelId === 'endless') {
      const nextLeg = Math.floor(Math.max(0, wz) / ENDLESS_LEG_LENGTH) + 1;
      const nextRestStart = nextLeg * ENDLESS_LEG_LENGTH;
      if (wz >= nextRestStart - 22.0 && wz < nextRestStart) {
        nextWaveZ = nextRestStart;
        return;
      }
    }

    // Stop ordinary waves before finish arch margin
    if (goalDistance > 0 && wz >= goalDistance - 20.0) {
      nextWaveZ = goalDistance + 20.0;
      return;
    }

    // Stop Stage 4 gauntlet cleanly before 435m recovery straight so nothing leaks in!
    if (levelId === 'carnival-night' && wz >= BOSS_RECOVERY_START_Z - 18.0 && wz < BOSS_RECOVERY_START_Z) {
      nextWaveZ = BOSS_RECOVERY_START_Z;
      return;
    }

    // ===================== STAGE 1 AUTHORED SECTIONS =====================
    if (section.id === 's1_intro_apples') {
      if (waveCount === 0) {
        spawnAppleArc(spawner, 0, COURSE_LANES[2] * 0.85, wz, 4, 2.5, 0, true);
        spawner.spawnPigeonFlock(COURSE_LANES[0] * 0.88, wz + 6.0);
        spawnGuaranteedObstacle(levelId, goalDistance, 'crate', 0, wz + 11.5, 1.4, 0.06, spawner);
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 4.0, 2, rng, spawner);
        lastOpenLane = 2;
        nextWaveZ = wz + 19.5;
      } else {
        const nextLane = pickReachableLane(lastOpenLane, rng);
        const blockLane: 0 | 1 | 2 = nextLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
        spawnAppleArc(
          spawner,
          COURSE_LANES[lastOpenLane] * 0.85,
          COURSE_LANES[nextLane] * 0.85,
          wz,
          4,
          2.4,
          0,
          true
        );
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'crate',
          COURSE_LANES[blockLane],
          wz + 9.5,
          1.4,
          rng.range(-0.12, 0.12),
          spawner
        );
        spawner.spawnPigeonFlock(COURSE_LANES[nextLane] * 0.8, wz + 13.0);
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 2.0, nextLane, rng, spawner);
        lastOpenLane = nextLane;
        nextWaveZ = wz + 18.5;
      }
      waveCount++;
      return;
    }

    if (section.id === 's1_crate_hops') {
      const openLane = pickReachableLane(lastOpenLane, rng);
      const hopLane: 0 | 1 | 2 = openLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
      const hx = COURSE_LANES[hopLane];

      if (waveCount % 2 === 0) {
        // Single crate hop with linked golden apple line + spring-to-hoop on open lane
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'crate',
          hx,
          wz + 6.0,
          1.4,
          rng.range(-0.1, 0.1),
          spawner
        );
        spawnLinkedPogoAppleLine(
          spawner,
          hx,
          [wz + 3.6, wz + 6.0, wz + 8.4],
          [0.85, 1.38, 0.85]
        );
        const springLane = openLane;
        spawner.spawnObstacle('spring', COURSE_LANES[springLane] * 0.88, wz + 11.5);
        spawner.spawnObstacle('ring', COURSE_LANES[springLane] * 0.88, wz + 15.8, 0, { y: 2.08 });
        spawner.spawnCollectible('croissant', COURSE_LANES[springLane] * 0.88, 2.08, wz + 15.8);
        const guardLane: 0 | 1 | 2 = springLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'barrel',
          COURSE_LANES[guardLane],
          wz + 15.0,
          1.4,
          0.1,
          spawner
        );
      } else {
        // Paired Pogo Stepping Stones (Opus #2 + P1-a): 2-crate/barrel pogo row spaced 6.6m apart (reachable at Stock & Maxed!) + linked apple line
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'crate',
          hx,
          wz + 5.2,
          1.4,
          rng.range(-0.08, 0.08),
          spawner
        );
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'barrel',
          hx,
          wz + 11.8,
          1.4,
          rng.range(-0.08, 0.08),
          spawner
        );
        spawnLinkedPogoAppleLine(
          spawner,
          hx,
          [wz + 5.2, wz + 8.5, wz + 11.8, wz + 14.6],
          [1.34, 1.56, 1.38, 0.88]
        );
        spawnAppleArc(spawner, COURSE_LANES[openLane], COURSE_LANES[openLane], wz + 9.2, 3, 2.5, 0.35);
      }
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 4.0, openLane, rng, spawner);
      lastOpenLane = openLane;
      nextWaveZ = wz + lerp(22.0, 19.5, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's1_bakery_deck') {
      // Alternate clearly marked High Route (ramp -> extended Sky Bridge/High Line -> hoop)
      // vs Low Route (precision crate/barrel pogo row w/ linked apple line -> pigeon flush -> spring)
      const deckLane: 0 | 1 | 2 = waveCount % 2 === 0 ? 2 : 0;
      const safeLane: 0 | 1 | 2 = deckLane === 2 ? 0 : 2;
      const dx = COURSE_LANES[deckLane] * 0.88;
      const sx = COURSE_LANES[safeLane] * 0.88;
      const routeId = nextRouteId++;

      // High Route: Ramp + Extended Sky Bridge (+2.2m radiusZ -> 8.2m) + exit hoop
      spawner.spawnObstacle('ramp', dx, wz + 2.8, 0, { routeId });
      spawner.spawnObstacle('bridge', dx, wz + 13.8, 0, { radiusZ: 8.2, routeId });
      spawnLinkedPogoAppleLine(
        spawner,
        dx,
        [wz + 9.2, wz + 12.2, wz + 18.2],
        [1.78, 1.78, 1.78]
      );
      spawner.spawnCollectible('croissant', dx, 1.88, wz + 15.2);
      spawner.spawnObstacle('ring', dx, wz + 23.6, 0, { y: 2.02 });

      // Low Route (center lane): paired pogo stepping stones (6.8m spacing, reachable at Stock & Maxed!) + linked apple arc!
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'crate',
        0,
        wz + 6.8,
        1.4,
        rng.range(-0.1, 0.1),
        spawner
      );
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'barrel',
        0,
        wz + 13.6,
        1.4,
        0.08,
        spawner
      );
      spawnLinkedPogoAppleLine(
        spawner,
        0,
        [wz + 6.8, wz + 10.2, wz + 13.6],
        [1.36, 1.56, 1.38]
      );

      // Safe open corridor -> pigeon flush -> spring exit
      spawnAppleArc(spawner, sx, sx, wz + 8.0, 3, 2.8, 0);
      spawner.spawnPigeonFlock(sx * 0.9, wz + 17.2);
      spawner.spawnObstacle('spring', sx, wz + 21.8);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 6.0, safeLane, rng, spawner);

      lastOpenLane = safeLane;
      nextWaveZ = wz + lerp(29.5, 26.0, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's1_crossing_carts') {
      const startLane = lastOpenLane;
      const endLane = pickReachableLane(startLane, rng);
      spawnSafeCart(levelId, goalDistance, 0, wz + 5.5, Math.PI * 0.5, spawner, {
        patrolAmp: 1.52,
        patrolSpeed: 1.78 + tourTighten * 0.5,
        patrolPhase: rng.range(0, Math.PI * 2)
      });
      if (rng.chance(0.55)) {
        spawner.spawnObstacle('spring', COURSE_LANES[startLane] * 0.86, wz + 1.8);
        spawner.spawnObstacle('ring', COURSE_LANES[startLane] * 0.86, wz + 6.2, 0, { y: 2.06 });
      }
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        rng.pick(solidKinds),
        0,
        wz + 14.5,
        1.5,
        rng.range(-0.16, 0.16),
        spawner
      );
      spawnAppleArc(spawner, COURSE_LANES[startLane], COURSE_LANES[endLane], wz + 2.0, 4, 2.7, 0.2, true);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 10.5, endLane, rng, spawner);
      lastOpenLane = endLane;
      nextWaveZ = wz + lerp(21.0, 18.0, tourTighten);
      waveCount++;
      return;
    }

    // ===================== STAGE 2 AUTHORED SECTIONS =====================
    if (section.id === 's2_scooter_intro') {
      const openLane = pickReachableLane(lastOpenLane, rng);
      const blockLane = pickOtherLane(openLane, rng);
      if (waveCount % 2 === 1) {
        // Paired pogo / boost-bash stepping stones in same reserved lane (6.8m spacing), keeping 2 lanes clean for Vespa overtakes!
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'crate',
          COURSE_LANES[blockLane],
          wz + 6.6,
          1.4,
          rng.range(-0.12, 0.12),
          spawner
        );
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'barrel',
          COURSE_LANES[blockLane],
          wz + 13.4,
          1.4,
          0.08,
          spawner
        );
      } else {
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          rng.pick(solidKinds),
          COURSE_LANES[blockLane],
          wz + 7.0,
          1.4,
          rng.range(-0.18, 0.18),
          spawner
        );
        if (blockLane !== 1) {
          spawnGuaranteedObstacle(levelId, goalDistance, 'crate', 0, wz + 14.2, 1.4, 0.08, spawner);
        }
      }
      spawnAppleArc(spawner, COURSE_LANES[lastOpenLane], COURSE_LANES[openLane], wz + 2.0, 4, 2.7, 0);
      spawner.spawnPigeonFlock(COURSE_LANES[openLane] * 0.85, wz + 12.5);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 5.0, openLane, rng, spawner);
      lastOpenLane = openLane;
      nextWaveZ = wz + lerp(19.5, 16.5, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's2_split_towpath') {
      const towLane: 0 | 2 = waveCount % 2 === 0 ? 2 : 0;
      const marketLane: 0 | 2 = towLane === 2 ? 0 : 2;
      const tx = COURSE_LANES[towLane] * 0.9;
      const routeId = nextRouteId++;

      spawner.spawnObstacle('ramp', tx, wz + 2.5, 0, { routeId });
      spawner.spawnObstacle('bridge', tx, wz + 13.9, 0, { radiusZ: 7.8, routeId });
      spawner.spawnCollectible('apple', tx, 1.78, wz + 9.0);
      spawner.spawnCollectible('croissant', tx, 1.9, wz + 13.9);
      spawner.spawnCollectible('apple', tx, 1.78, wz + 18.8);
      spawner.spawnObstacle('ring', tx, wz + 23.3, 0, { y: 2.06 });

      spawnSafeCart(levelId, goalDistance, COURSE_LANES[marketLane] * 0.5, wz + 9.5, Math.PI * 0.5, spawner, {
        patrolAmp: 1.15,
        patrolSpeed: 1.95,
        patrolPhase: rng.range(0, Math.PI * 2)
      });
      spawnGuaranteedObstacle(levelId, goalDistance, 'barrel', 0, wz + 17.0, 1.4, 0.14, spawner);
      spawnAppleArc(
        spawner,
        COURSE_LANES[marketLane] * 0.9,
        COURSE_LANES[marketLane] * 0.9,
        wz + 12.0,
        3,
        2.8,
        0
      );
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 15.0, marketLane, rng, spawner);

      lastOpenLane = marketLane;
      nextWaveZ = wz + lerp(29.0, 25.0, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's2_diagonal_cheese') {
      const openLane = pickReachableLane(lastOpenLane, rng);
      const b1 = pickOtherLane(openLane, rng);
      const b2: 0 | 1 | 2 = (3 - openLane - b1) as 0 | 1 | 2;

      if (waveCount % 2 === 0) {
        // Paired Overtaking Corridor + Boost-Bash / Pogo 3-stone line in ONE reserved lane (6.8m apart, reachable at Stock & Maxed!),
        // leaving 2 wide lanes clean for Vespa drafting & SLINGSHOT overtakes!
        const bashLane: 0 | 1 | 2 = openLane === 1 ? (rng.chance(0.5) ? 0 : 2) : b1;
        const bx = COURSE_LANES[bashLane];
        spawnGuaranteedObstacle(levelId, goalDistance, 'crate', bx, wz + 4.8, 1.4, 0.06, spawner);
        spawnGuaranteedObstacle(levelId, goalDistance, 'barrel', bx, wz + 11.6, 1.4, -0.08, spawner);
        spawnGuaranteedObstacle(levelId, goalDistance, 'crate', bx, wz + 18.4, 1.4, 0.08, spawner);
        spawnAppleArc(spawner, COURSE_LANES[openLane], COURSE_LANES[openLane], wz + 3.0, 5, 3.0, 0);
        spawner.spawnObstacle('boost_pad', COURSE_LANES[openLane], wz + 18.0);
        lastOpenLane = openLane;
        nextWaveZ = wz + lerp(24.5, 21.5, tourTighten);
      } else {
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          rng.pick(solidKinds),
          COURSE_LANES[b1],
          wz + 6.5,
          1.4,
          rng.range(-0.2, 0.2),
          spawner
        );
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          rng.pick(solidKinds),
          COURSE_LANES[b2],
          wz + 13.0,
          1.4,
          rng.range(-0.2, 0.2),
          spawner
        );
        spawnAppleArc(spawner, COURSE_LANES[lastOpenLane], COURSE_LANES[openLane], wz + 2.0, 5, 2.5, 0.15);
        if (rng.chance(0.5)) {
          spawner.spawnObstacle('boost_pad', COURSE_LANES[openLane], wz + 15.5);
        }
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 4.0, openLane, rng, spawner);
        lastOpenLane = openLane;
        nextWaveZ = wz + lerp(19.0, 16.0, tourTighten);
      }
      waveCount++;
      return;
    }

    if (section.id === 's2_drawbridge_quay') {
      const rampLane: 0 | 1 | 2 = waveCount % 2 === 0 ? 1 : 2;
      const quayLane: 0 | 1 | 2 = rampLane === 1 ? 0 : 1;
      const rx = COURSE_LANES[rampLane] * 0.88;
      spawner.spawnObstacle('boost_pad', rx, wz + 1.6);
      spawner.spawnObstacle('ramp', rx, wz + 6.6);
      spawner.spawnObstacle('ring', rx, wz + 12.6, 0, { y: 2.22 });
      spawner.spawnCollectible('croissant', rx, 2.22, wz + 12.6);
      spawnGuaranteedObstacle(levelId, goalDistance, 'barrel', rx, wz + 12.4, 1.5, 0.12, spawner);
      spawnGuaranteedObstacle(levelId, goalDistance, 'puddle', rx, wz + 15.6, 1.5, 0.08, spawner);
      spawnAppleArc(spawner, COURSE_LANES[quayLane], COURSE_LANES[quayLane], wz + 7.5, 4, 2.8, 0);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 4.0, quayLane, rng, spawner);
      lastOpenLane = quayLane;
      nextWaveZ = wz + lerp(23.5, 20.0, tourTighten);
      waveCount++;
      return;
    }

    // ===================== STAGE 3 AUTHORED SECTIONS (WET TRACTION 0.85) =====================
    if (section.id === 's3_puddle_slalom') {
      const laneA = pickReachableLane(lastOpenLane, rng);
      const laneB: 0 | 1 | 2 = laneA === 0 ? 2 : laneA === 2 ? 0 : rng.chance(0.5) ? 0 : 2;
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'puddle',
        COURSE_LANES[laneB] * 0.88,
        wz + 5.0,
        1.8,
        rng.range(-0.18, 0.18),
        spawner
      );
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'crate',
        0,
        wz + 10.5,
        1.4,
        rng.range(-0.12, 0.12),
        spawner
      );
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'puddle',
        COURSE_LANES[laneA] * 0.88,
        wz + 15.5,
        1.8,
        rng.range(-0.18, 0.18),
        spawner
      );
      spawnAppleArc(spawner, COURSE_LANES[laneA], COURSE_LANES[laneB], wz + 2.0, 6, 2.6, 0);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 7.0, laneB, rng, spawner);
      lastOpenLane = laneB;
      nextWaveZ = wz + lerp(21.5, 18.0, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's3_covered_arcade') {
      const openLane = pickReachableLane(lastOpenLane, rng);
      const b1: 0 | 1 | 2 = openLane === 1 ? (rng.chance(0.5) ? 0 : 2) : 1;
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        rng.pick(['sign', 'barrel']),
        COURSE_LANES[b1],
        wz + 5.8,
        1.5,
        rng.range(-0.14, 0.14),
        spawner
      );
      spawnAppleArc(spawner, COURSE_LANES[lastOpenLane], COURSE_LANES[openLane], wz + 1.8, 4, 2.5, 0);

      const nextOpen = pickReachableLane(openLane, rng);
      const puddleLane = pickOtherLane(nextOpen, rng);
      spawnGuaranteedObstacle(
        levelId,
        goalDistance,
        'puddle',
        COURSE_LANES[puddleLane] * 0.86,
        wz + 13.0,
        1.6,
        0.1,
        spawner
      );
      if (waveCount % 3 === 0) {
        spawner.spawnCollectible('croissant', COURSE_LANES[nextOpen], 0.78, wz + 14.5);
      } else if (rng.chance(0.45)) {
        spawner.spawnObstacle('boost_pad', COURSE_LANES[nextOpen], wz + 13.2);
      }
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 8.5, nextOpen, rng, spawner);
      lastOpenLane = nextOpen;
      nextWaveZ = wz + lerp(20.5, 17.5, tourTighten);
      waveCount++;
      return;
    }

    if (
      section.id === 's3_boulevard_hounds' ||
      section.id === 's3_squall_crossings' ||
      section.id === 's3_lantern_exit'
    ) {
      const openLane = pickReachableLane(lastOpenLane, rng);
      if (
        section.id === 's3_lantern_exit' &&
        waveCount % 2 === 0 &&
        (goalDistance === 0 || wz + 24.5 < goalDistance - 2.0)
      ) {
        // Opus #7 + Astra A1: Stage 3 extended Sky Bridge (radiusZ 5.8 -> 8.0, center wz + 14.4, exit hoop + spacing wz + 29)
        const bx = COURSE_LANES[openLane] * 0.88;
        const routeId = nextRouteId++;
        spawner.spawnObstacle('ramp', bx, wz + 2.5, 0, { routeId });
        spawner.spawnObstacle('bridge', bx, wz + 14.4, 0, { radiusZ: 8.0, routeId });
        spawner.spawnCollectible('apple', bx, 1.80, wz + 10.0);
        spawner.spawnCollectible('croissant', bx, 1.88, wz + 14.4);
        spawner.spawnCollectible('apple', bx, 1.80, wz + 18.8);
        spawner.spawnObstacle('ring', bx, wz + 24.4, 0, { y: 2.08 });
        const puddleLane: 0 | 1 | 2 = openLane === 1 ? pickOtherLane(openLane, rng) : 1;
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'puddle',
          COURSE_LANES[puddleLane] * 0.86,
          wz + 14.0,
          1.8,
          0.1,
          spawner
        );
        lastOpenLane = openLane;
        nextWaveZ = wz + 29.0;
      } else if (section.id === 's3_squall_crossings' && rng.chance(0.5)) {
        spawnSafeCart(levelId, goalDistance, 0, wz + 7.0, Math.PI * 0.5, spawner, {
          patrolAmp: 1.55,
          patrolSpeed: 2.0 + tourTighten * 0.45,
          patrolPhase: rng.range(0, Math.PI * 2)
        });
        const pLane = pickOtherLane(openLane, rng);
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'puddle',
          COURSE_LANES[pLane] * 0.85,
          wz + 14.5,
          1.7,
          0.12,
          spawner
        );
        spawnAppleArc(spawner, COURSE_LANES[lastOpenLane], COURSE_LANES[openLane], wz + 2.2, 5, 2.7, 0.12);
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 12.0, openLane, rng, spawner);
        lastOpenLane = openLane;
        nextWaveZ = wz + lerp(21.5, 18.0, tourTighten);
      } else {
        const bLane = pickOtherLane(openLane, rng);
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          rng.pick(solidKinds),
          COURSE_LANES[bLane],
          wz + 6.5,
          1.5,
          rng.range(-0.16, 0.16),
          spawner
        );
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          'puddle',
          COURSE_LANES[openLane] * 0.84,
          wz + 13.0,
          1.7,
          0.1,
          spawner
        );
        spawner.spawnCollectible('apple', COURSE_LANES[openLane], 1.15, wz + 13.0);
        if (waveCount % 4 === 1) {
          spawner.spawnCollectible('croissant', COURSE_LANES[openLane], 0.80, wz + 17.5);
        }
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 5.0, openLane, rng, spawner);
        lastOpenLane = openLane;
        nextWaveZ = wz + lerp(21.5, 18.0, tourTighten);
      }
      waveCount++;
      return;
    }

    // ===================== STAGE 4 AUTHORED SECTIONS =====================
    if (section.id === 's4_festive_procession') {
      const hLane = pickReachableLane(lastOpenLane, rng);
      const hx = COURSE_LANES[hLane] * 0.86;
      spawner.spawnObstacle('boost_pad', hx, wz + 1.8);
      if (waveCount % 2 === 0) {
        spawner.spawnObstacle('ramp', hx, wz + 6.8);
        spawner.spawnObstacle('ring', hx, wz + 12.6, 0, { y: 2.24 });
        spawner.spawnCollectible('croissant', hx, 2.24, wz + 12.6);
        spawnGuaranteedObstacle(levelId, goalDistance, 'crate', hx, wz + 12.0, 1.5, 0.1, spawner);
      } else {
        spawner.spawnObstacle('spring', hx, wz + 6.5);
        spawner.spawnObstacle('ring', hx, wz + 10.8, 0, { y: 2.12 });
        spawner.spawnCollectible('apple', hx, 2.12, wz + 10.8);
        spawnGuaranteedObstacle(levelId, goalDistance, 'barrel', 0, wz + 11.4, 1.5, 0.12, spawner);
      }
      const altLane = pickOtherLane(hLane, rng);
      spawnAppleArc(spawner, COURSE_LANES[altLane], COURSE_LANES[altLane], wz + 5.0, 3, 2.6, 0);
      maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 5.0, altLane, rng, spawner);
      lastOpenLane = hLane;
      nextWaveZ = wz + lerp(20.5, 17.5, tourTighten);
      waveCount++;
      return;
    }

    if (section.id === 's4_trick_platforms') {
      const deckLane = pickReachableLane(lastOpenLane, rng);
      const dx = COURSE_LANES[deckLane] * 0.88;
      const sideLane = pickOtherLane(deckLane, rng);
      if (waveCount % 2 === 0) {
        // Opus #7 + Astra A1: Stage 4 Sky Bridge extended by +3.0m (radiusZ 6.2 -> 9.2, center wz + 15.6) + paired routeId
        const routeId = nextRouteId++;
        spawner.spawnObstacle('ramp', dx, wz + 2.6, 0, { routeId });
        spawner.spawnObstacle('bridge', dx, wz + 15.6, 0, { radiusZ: 9.2, routeId });
        spawner.spawnCollectible('apple', dx, 1.82, wz + 10.4);
        spawner.spawnCollectible('croissant', dx, 1.92, wz + 15.6);
        spawner.spawnCollectible('apple', dx, 1.82, wz + 20.8);
        spawner.spawnObstacle('ring', dx, wz + 26.6, 0, { y: 2.12 });
        const groundLane: 0 | 1 | 2 = deckLane === 1 ? pickOtherLane(sideLane, rng) : 1;
        spawnGuaranteedObstacle(
          levelId,
          goalDistance,
          rng.pick(solidKinds),
          COURSE_LANES[groundLane],
          wz + 12.6,
          1.5,
          0.14,
          spawner
        );
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 6.0, sideLane, rng, spawner);
        lastOpenLane = sideLane;
        nextWaveZ = wz + lerp(31.0, 27.0, tourTighten);
      } else {
        // Paired Pogo Stepping Stones & Carnival Aerial Chain encounter in 140-300m (7.2m spacing, sideLane 100% open!)
        const pogoX = COURSE_LANES[deckLane];
        spawner.spawnObstacle('spring', pogoX * 0.88, wz + 2.2);
        spawner.spawnObstacle('ring', pogoX * 0.88, wz + 6.4, 0, { y: 2.15 });
        spawnGuaranteedObstacle(levelId, goalDistance, 'crate', pogoX, wz + 6.6, 1.4, 0.08, spawner);
        spawnGuaranteedObstacle(levelId, goalDistance, 'barrel', pogoX, wz + 13.8, 1.4, -0.10, spawner);
        spawner.spawnCollectible('apple', pogoX, 1.50, wz + 10.2);
        spawner.spawnObstacle('ring', pogoX * 0.88, wz + 18.6, 0, { y: 2.08 });
        spawnAppleArc(spawner, COURSE_LANES[sideLane], COURSE_LANES[sideLane], wz + 7.5, 4, 2.8, 0.2);
        maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 4.0, sideLane, rng, spawner);
        lastOpenLane = sideLane;
        nextWaveZ = wz + lerp(22.5, 19.5, tourTighten);
      }
      waveCount++;
      return;
    }

    // s4_mastery_gauntlet (300-435m) — strictly bounded before 435m recovery straight!
    const openLane = pickReachableLane(lastOpenLane, rng);
    const b1: 0 | 1 | 2 = openLane === 0 ? 1 : openLane === 2 ? 1 : 0;
    const b2: 0 | 1 | 2 = (3 - openLane - b1) as 0 | 1 | 2;
    spawnGuaranteedObstacle(
      levelId,
      goalDistance,
      rng.pick(solidKinds),
      COURSE_LANES[b1],
      wz + 5.8,
      1.5,
      rng.range(-0.2, 0.2),
      spawner
    );
    spawnGuaranteedObstacle(
      levelId,
      goalDistance,
      rng.pick(solidKinds),
      COURSE_LANES[b2],
      wz + 6.2,
      1.5,
      rng.range(-0.2, 0.2),
      spawner
    );
    if (rng.chance(0.5) && wz + 10.0 < BOSS_RECOVERY_START_Z - 6.0) {
      spawner.spawnObstacle('ramp', COURSE_LANES[b1], wz + 1.8);
      spawner.spawnObstacle('ring', COURSE_LANES[b1], wz + 7.2, 0, { y: 2.18 });
      spawner.spawnCollectible('croissant', COURSE_LANES[b1], 2.18, wz + 7.2);
    }
    spawnAppleArc(spawner, COURSE_LANES[lastOpenLane], COURSE_LANES[openLane], wz + 1.8, 4, 2.5, 0);
    if (levelId !== 'endless' && waveCount % 3 === 1) {
      spawner.spawnCollectible('croissant', COURSE_LANES[openLane], 0.80, wz + 10.5);
    }
    if (rng.chance(0.32)) {
      spawnSafeCart(levelId, goalDistance, 0, wz + 14.0, Math.PI * 0.5, spawner, {
        patrolAmp: 1.48,
        patrolSpeed: 1.85 + tourTighten * 0.35,
        patrolPhase: rng.range(0, Math.PI * 2)
      });
    } else {
      spawnGuaranteedObstacle(levelId, goalDistance, 'crate', 0, wz + 13.5, 1.4, 0.08, spawner);
    }
    maybeSpawnCurbHazard(levelId, goalDistance, section, wz + 9.5, openLane, rng, spawner);
    lastOpenLane = openLane;
    nextWaveZ = wz + lerp(20.5, 17.0, tourTighten);
    waveCount++;
  }

  return {
    reset(startWaveZ = 20.0) {
      clearReservations();
      nextWaveZ = startWaveZ;
      lastOpenLane = 1;
      waveCount = 0;
      curbParity = 0;
      nextRouteId = 1;
      nextLineId = 1;
      recoverySpawnedForStage4 = false;
      bossAssistSpawnedAt = -999;
      sprintSpawnedForZ = -999;
      lastEndlessRestLeg = -1;
    },
    setWaveCursor(z: number) {
      nextWaveZ = z;
      bossAssistSpawnedAt = z - 60;
      if (z >= BOSS_START_Z) recoverySpawnedForStage4 = true;
    },
    prune,
    getSection: getCourseSection,
    isSafeOrdinarySpawnZ,
    canReserveLane,
    reserveLane,
    canReserveMask,
    reserveMask,
    findSafeEnemyLane,
    ensureCourseAhead(bikeZ, levelId, goalDistance, bossActive, endlessTour, rng, spawner) {
      const horizonZ = bikeZ + 96.0;
      let guard = 0;
      while (nextWaveZ < horizonZ && guard < 12) {
        if (goalDistance > 0 && nextWaveZ >= goalDistance - 16.0 && !bossActive) {
          break;
        }
        spawnNextSectionWave(levelId, goalDistance, bossActive, endlessTour, rng, spawner);
        guard++;
      }
    }
  };
}
