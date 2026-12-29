import {
  MAX_HEARTS,
  type BikePaintId,
  type BikeUpgradeKey,
  type LevelId,
  type TutorialFlags,
  type UpgradeLevels,
  type UpgradeState
} from './types.ts';
import { CAMPAIGN_LEVELS } from './levels.ts';

export const UPGRADE_SAVE_KEY = 'ribbit-ride-save-v2';
const LEGACY_HIGH_SCORE_KEY = 'ribbit-ride-highscore-v1';
export const MAX_UPGRADE_TIER = 3;
export const REPLAY_CLEAR_BONUS_RATIO = 0.35;

export const UPGRADE_KEYS: readonly BikeUpgradeKey[] = [
  'drivetrain',
  'suspension',
  'bell',
  'magnet',
  'armor'
];

export const PAINT_IDS: readonly BikePaintId[] = ['mint', 'crimson', 'royal', 'gold'];

export interface UpgradeDef {
  key: BikeUpgradeKey;
  name: string;
  statLabel: string;
  costs: readonly [number, number, number];
  descriptions: readonly [string, string, string, string];
  /** Concise per-upgrade transition labels (L0->L1, L1->L2, L2->L3) for Workshop cards. */
  tierDeltas: readonly [string, string, string];
  /** Concise maxed-tier summary for Workshop cards. */
  maxedSummary: string;
  /** Milestone perk summary per tier (L0..L3). */
  milestonePerks: readonly [string, string, string, string];
  icon: string;
}

// Rebalanced upgrade curve: total 5,630 coins across all 5 components (15 tiers)
export const UPGRADE_DEFS: Record<BikeUpgradeKey, UpgradeDef> = {
  drivetrain: {
    key: 'drivetrain',
    name: 'Turbo Drivetrain',
    statLabel: 'Speed & Boost',
    costs: [100, 300, 650],
    descriptions: [
      'Stock Parisian chainring (1.35s boost)',
      '+6% speed, 1.48s boost · +18 pace pts/m',
      '+12% speed, 1.62s boost · +30 pace pts/m · Bash -0.10s boost CD',
      '+18% speed, 1.75s Twin Boost · +48 pace pts/m · Pump +0.20s boost!'
    ],
    tierDeltas: [
      '+6% Spd · 1.48s Boost · +18 pts/m pace',
      '+12% Spd · 1.62s Boost · +30 pts/m · Bash -0.10s CD',
      '+18% Spd · 1.75s Twin · +48 pts/m · Pump +0.20s Boost'
    ],
    maxedSummary: '+18% Spd · 1.75s Twin · Bash CD & Pump Boost',
    milestonePerks: [
      'Stock chainring',
      '+18 pace pts/m',
      '+30 pace pts/m · Bash -0.10s boost recovery',
      '+48 pace pts/m · Bash -0.10s · Pump +0.20s boost'
    ],
    icon: '⚙'
  },
  suspension: {
    key: 'suspension',
    name: 'Spring Suspension',
    statLabel: 'Hop & Double-Hop',
    costs: [90, 270, 600],
    descriptions: [
      'Classic rigid fork (110ms Perfect Pump)',
      '+20% hop height · 125ms Perfect Pump window',
      '+42% hop height · 140ms Pump +20% surge',
      '+64% hop · Double-Hop · +1 Air Trick chain!'
    ],
    tierDeltas: [
      '+20% Hop · 125ms Perfect Pump',
      '+42% Hop · 140ms Pump +20% Surge',
      '+64% Hop · 2× Hop · +1 Air Chain'
    ],
    maxedSummary: '+64% Hop · 2× Hop · 140ms +20% Pump · +1 Air Chain',
    milestonePerks: [
      '110ms Perfect Pump',
      '125ms Perfect Pump',
      '140ms Pump · +20% pump surge',
      '140ms +20% Pump · Double-Hop · +1 Air Chain'
    ],
    icon: '↕'
  },
  bell: {
    key: 'bell',
    name: 'Concert Brass Bell',
    statLabel: 'Sonic Wave & Stun',
    costs: [100, 280, 620],
    descriptions: [
      '7.5m brass chime (1.60s cooldown)',
      '9.5m sonic ring (1.42s CD) · Perfect Bell -20% CD',
      '12.0m twin-dome wave (1.24s CD) · Perfect Bell -35% CD',
      '14.5m shockwave (1.05s CD) · Perfect -35% CD + Bonus Pulse!'
    ],
    tierDeltas: [
      '9.5m · 1.42s CD · Perfect Bell -20% CD',
      '12.0m · 1.24s CD · Perfect Bell -35% CD',
      '14.5m · 1.05s CD · Perfect Bonus Pulse'
    ],
    maxedSummary: '14.5m · 1.05s CD · Perfect -35% CD + Bonus Pulse',
    milestonePerks: [
      '7.5m brass chime',
      'Perfect Bell refunds 20% CD',
      'Perfect Bell refunds 35% CD',
      'Perfect Bell -35% CD + Bonus Shock Pulse'
    ],
    icon: '🔔'
  },
  magnet: {
    key: 'magnet',
    name: 'Basket Magnet',
    statLabel: 'Fruit & Coin Pull',
    costs: [120, 350, 750],
    descriptions: [
      'Standard basket reach',
      '1.35m gentle fruit & coin pull',
      '2.10m café magnet · Apple streak +5% boost charge',
      '2.85m pull · +15% coins · Fruit arc +10% boost charge!'
    ],
    tierDeltas: [
      '1.35m Pull · Wide fruit sweep',
      '2.10m Pull · Apple Streak +5% Boost',
      '2.85m Pull · +15% Coins · Fruit Arc +10% Boost'
    ],
    maxedSummary: '2.85m Pull · +15% Coins · +5% Streak / +10% Arc Boost',
    milestonePerks: [
      'Standard basket reach',
      '1.35m fruit & coin pull',
      'Apple streak +5% boost charge',
      '+15% coins · Streak +5% · Fruit arc +10% boost'
    ],
    icon: '🧲'
  },
  armor: {
    key: 'armor',
    name: 'Tour Bumper & Shield',
    statLabel: 'Hearts & Bubble Shield',
    costs: [150, 400, 850],
    descriptions: [
      '3 hearts, no shield',
      '4 hearts + gilded tour bumper',
      '4 hearts · 16s Shield · Perfects -0.50s CD · 4m Break Stun',
      '5 hearts · 11s Shield · Perfects -0.75s CD · 4m Break Stun!'
    ],
    tierDeltas: [
      '3♥ → 4♥ Gilded Bumper',
      '4♥ + 16s Shield · Perfect -0.5s · 4m Stun',
      '5♥ + 11s Shield · Perfect -0.75s · 4m Stun'
    ],
    maxedSummary: '5♥ · 11s Shield · Perfect -0.75s · 4m Break Stun',
    milestonePerks: [
      '3 hearts',
      '4 hearts + gilded bumper',
      '16s Shield · Perfect -0.50s · 4m Break Stun',
      '5♥ · 11s Shield · Perfect -0.75s · 4m Break Stun'
    ],
    icon: '🛡'
  }
};

/** Alias for UPGRADE_DEFS so Workshop UI and gameplay systems share one source of truth. */
export const UPGRADE_SPECS = UPGRADE_DEFS;

export interface PaintDef {
  id: BikePaintId;
  name: string;
  cost: number;
  color: string;
  swatch: string;
  accent: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
}

export const PAINT_DEFS: Record<BikePaintId, PaintDef> = {
  mint: {
    id: 'mint',
    name: 'Classic Mint',
    cost: 0,
    color: '#3BB6A6',
    swatch: '#3BB6A6',
    accent: '#E6F8F5',
    metalness: 0.28,
    roughness: 0.28,
    clearcoat: 0.72
  },
  crimson: {
    id: 'crimson',
    name: 'Café Crimson',
    cost: 160,
    color: '#C62E3D',
    swatch: '#C62E3D',
    accent: '#FFD9C2',
    metalness: 0.36,
    roughness: 0.24,
    clearcoat: 0.86
  },
  royal: {
    id: 'royal',
    name: 'Parisian Royal',
    cost: 280,
    color: '#2458C4',
    swatch: '#2458C4',
    accent: '#CFE2FF',
    metalness: 0.48,
    roughness: 0.22,
    clearcoat: 0.88
  },
  gold: {
    id: 'gold',
    name: 'Tour de Gold',
    cost: 500,
    color: '#F2C94C',
    swatch: '#F2C94C',
    accent: '#FFF6CC',
    metalness: 0.85,
    roughness: 0.24,
    clearcoat: 0.68
  }
};

export interface BikeModifiers {
  speedMultiplier: number;
  boostSpeedBonus: number;
  boostDuration: number;
  boostDurationBonus: number;
  jumpMultiplier: number;
  doubleHopEnabled: boolean;
  bellRadius: number;
  bellCooldown: number;
  bellStunDuration: number;
  magnetRadius: number;
  coinBonusMultiplier: number;
  maxHearts: number;
  shieldEnabled: boolean;
  shieldCooldown: number;
  // Cumulative Workshop Milestone Perks
  /** Perfect Pump pre-touchdown timing window in seconds (0.11 base, 0.125 Susp L1, 0.14 Susp L2/L3). */
  pumpWindowSec: number;
  /** Perfect Pump surge multiplier (1.0 base, 1.2 Susp L2/L3). */
  pumpSurgeBonus: number;
  /** Bonus airborne trick chain allowance (0 base, 1 Susp L3). */
  extraAirChain: number;
  /** Bonus drivetrain pace score per meter ([0, 18, 30, 48][drivetrainTier]). */
  drivetrainPacePerMeter: number;
  /** Post-boost recovery refund per boost bash in seconds (0 L0/L1, 0.10 L2/L3). */
  bashRecoveryRefundSec: number;
  /** Active boost duration extension on Perfect Pump in seconds (0 L0-L2, 0.20 L3). */
  boostPumpExtendSec: number;
  /** Cooldown fraction refunded on Perfect Bell (0 L0, 0.20 L1, 0.35 L2/L3). */
  perfectBellCooldownRefund: number;
  /** True at Bell L3: Perfect Bell emits a secondary shockwave bonus pulse. */
  perfectBellBonusPulse: boolean;
  /** Bonus boost charge granted on apple streak completion (0 L0/L1, 0.05 L2/L3). */
  appleStreakCharge: number;
  /** Bonus boost charge granted on full fruit arc sweeps (0 L0-L2, 0.10 L3). */
  fruitArcCharge: number;
  /** Shield recharge credit per Perfect action in seconds (0 L0/L1, 0.50 L2, 0.75 L3). */
  shieldPerfectCreditSec: number;
  /** Radial enemy stun burst when Bubble Shield absorbs a hit (0 L0/L1, 4.0m L2/L3). */
  shieldBreakStunRadius: number;
}

// Launch velocity multipliers chosen so jump peak height (v^2 / 2g) matches
// honest +20% / +42% / +64% height gains advertised in the Garage!
const SUSPENSION_VY_SCALE: readonly [number, number, number, number] = [
  1.0,
  Math.sqrt(1.2), // ~1.0954 -> +20% height
  Math.sqrt(1.42), // ~1.1916 -> +42% height
  Math.sqrt(1.64) // ~1.2806 -> +64% height
];

const BOOST_DURATION_BY_TIER: readonly [number, number, number, number] = [1.35, 1.48, 1.62, 1.75];
const BELL_COOLDOWN_BY_TIER: readonly [number, number, number, number] = [1.60, 1.42, 1.24, 1.05];
const PUMP_WINDOW_BY_TIER: readonly [number, number, number, number] = [0.11, 0.125, 0.14, 0.14];
const DRIVETRAIN_PACE_BY_TIER: readonly [number, number, number, number] = [0, 18, 30, 48];
const PERFECT_BELL_REFUND_BY_TIER: readonly [number, number, number, number] = [0, 0.20, 0.35, 0.35];
const SHIELD_PERFECT_CREDIT_BY_TIER: readonly [number, number, number, number] = [0, 0, 0.50, 0.75];

/**
 * Pure modifier computation from upgrade tiers (0..3).
 * Armor schedule: L0 -> 3 hearts / no shield; L1 -> 4 hearts / no shield;
 * L2 -> 4 hearts / 16s skill-recharging shield; L3 -> 5 hearts / 11s skill-recharging shield.
 */
export function computeBikeModifiers(levels: UpgradeLevels): BikeModifiers {
  const drive = clampTier(levels.drivetrain);
  const susp = clampTier(levels.suspension);
  const bell = clampTier(levels.bell);
  const mag = clampTier(levels.magnet);
  const arm = clampTier(levels.armor);

  const boostDuration = BOOST_DURATION_BY_TIER[drive];

  return {
    speedMultiplier: 1.0 + drive * 0.06,
    boostSpeedBonus: 4.4 + drive * 0.65,
    boostDuration,
    boostDurationBonus: boostDuration - BOOST_DURATION_BY_TIER[0],
    jumpMultiplier: SUSPENSION_VY_SCALE[susp],
    doubleHopEnabled: susp >= 3,
    bellRadius: bell === 0 ? 7.5 : bell === 1 ? 9.5 : bell === 2 ? 12.0 : 14.5,
    bellCooldown: BELL_COOLDOWN_BY_TIER[bell],
    bellStunDuration: 2.0 + bell * 0.45,
    magnetRadius: mag === 0 ? 0 : mag === 1 ? 1.35 : mag === 2 ? 2.1 : 2.85,
    coinBonusMultiplier: mag >= 3 ? 1.15 : 1.0,
    maxHearts: arm >= 3 ? 5 : arm >= 1 ? 4 : MAX_HEARTS,
    shieldEnabled: arm >= 2,
    shieldCooldown: arm >= 3 ? 11.0 : arm >= 2 ? 16.0 : 0,
    pumpWindowSec: PUMP_WINDOW_BY_TIER[susp],
    pumpSurgeBonus: susp >= 2 ? 1.2 : 1.0,
    extraAirChain: susp >= 3 ? 1 : 0,
    drivetrainPacePerMeter: DRIVETRAIN_PACE_BY_TIER[drive],
    bashRecoveryRefundSec: drive >= 2 ? 0.10 : 0,
    boostPumpExtendSec: drive >= 3 ? 0.20 : 0,
    perfectBellCooldownRefund: PERFECT_BELL_REFUND_BY_TIER[bell],
    perfectBellBonusPulse: bell >= 3,
    appleStreakCharge: mag >= 2 ? 0.05 : 0,
    fruitArcCharge: mag >= 3 ? 0.10 : 0,
    shieldPerfectCreditSec: SHIELD_PERFECT_CREDIT_BY_TIER[arm],
    shieldBreakStunRadius: arm >= 2 ? 4.0 : 0
  };
}

/** Alias for computeBikeModifiers. */
export const getBikeModifiers = computeBikeModifiers;

function clampTier(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0;
  return n < 0 ? 0 : n > MAX_UPGRADE_TIER ? MAX_UPGRADE_TIER : n;
}

function isPaintId(v: unknown): v is BikePaintId {
  return v === 'mint' || v === 'crimson' || v === 'royal' || v === 'gold';
}

function isLevelId(v: unknown): v is LevelId {
  return (
    v === 'bakery-morning' ||
    v === 'sunset-market' ||
    v === 'rainy-twilight' ||
    v === 'carnival-night' ||
    v === 'endless'
  );
}

export function createDefaultUpgradeState(): UpgradeState {
  return {
    coins: 0,
    levels: {
      drivetrain: 0,
      suspension: 0,
      bell: 0,
      magnet: 0,
      armor: 0
    },
    paint: 'mint',
    ownedPaints: ['mint'],
    unlockedLevelIndex: 0,
    levelStars: {},
    levelBestScores: {},
    globalBestScore: 0,
    endlessBestDistance: 0,
    endlessBestTour: 0,
    levelMedals: {},
    firstClearAwarded: {},
    tutorialFlags: {},
    levelSplits: {},
    endlessCompletedTours: 0
  };
}

function readLegacyHighScore(): number {
  try {
    const raw = globalThis.localStorage?.getItem(LEGACY_HIGH_SCORE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function getUpgradeCost(key: BikeUpgradeKey, currentTier: number): number | null {
  const tier = clampTier(currentTier);
  if (tier >= MAX_UPGRADE_TIER) return null;
  return UPGRADE_DEFS[key].costs[tier];
}

export function computeClearBonus(
  state: UpgradeState,
  levelId: LevelId,
  baseClearBonus: number
): number {
  if (baseClearBonus <= 0 || levelId === 'endless') return 0;
  if (state.firstClearAwarded[levelId]) {
    return Math.round(baseClearBonus * REPLAY_CLEAR_BONUS_RATIO);
  }
  return Math.round(baseClearBonus);
}

function sanitizeNonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

const MAX_SAVED_SPLITS = 256;

function sanitizeSplitArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const limit = Math.min(raw.length, MAX_SAVED_SPLITS);
  const out: number[] = [];
  for (let i = 0; i < limit; i++) {
    const val = raw[i];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out.push(Math.floor(val));
    } else {
      break;
    }
  }
  return out;
}

export function loadUpgradeState(): UpgradeState {
  const fallback = createDefaultUpgradeState();

  try {
    const raw = globalThis.localStorage?.getItem(UPGRADE_SAVE_KEY);
    // Migrate legacy high-score key ONLY when v2 save does not exist yet.
    // Store it in globalBestScore — NEVER overwrite levelBestScores['bakery-morning']!
    if (!raw) {
      const legacyBest = readLegacyHighScore();
      if (legacyBest > 0) {
        fallback.globalBestScore = legacyBest;
      }
      return fallback;
    }

    const parsed = JSON.parse(raw) as Partial<UpgradeState> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const coins = sanitizeNonNegInt(parsed.coins);

    const rawLevels = (
      parsed.levels && typeof parsed.levels === 'object' ? parsed.levels : {}
    ) as Partial<UpgradeLevels>;
    const levels: UpgradeLevels = {
      drivetrain: clampTier(rawLevels.drivetrain),
      suspension: clampTier(rawLevels.suspension),
      bell: clampTier(rawLevels.bell),
      magnet: clampTier(rawLevels.magnet),
      armor: clampTier(rawLevels.armor)
    };

    const ownedSet = new Set<BikePaintId>(['mint']);
    if (Array.isArray(parsed.ownedPaints)) {
      for (let i = 0; i < parsed.ownedPaints.length; i++) {
        const p = parsed.ownedPaints[i];
        if (isPaintId(p)) ownedSet.add(p);
      }
    }
    const ownedPaints = Array.from(ownedSet);
    const paint: BikePaintId =
      isPaintId(parsed.paint) && ownedSet.has(parsed.paint) ? parsed.paint : 'mint';

    const maxIdx = CAMPAIGN_LEVELS.length - 1;
    const rawUnlock =
      typeof parsed.unlockedLevelIndex === 'number' && Number.isFinite(parsed.unlockedLevelIndex)
        ? Math.floor(parsed.unlockedLevelIndex)
        : 0;
    const unlockedLevelIndex = Math.max(0, Math.min(maxIdx, rawUnlock));

    const levelStars: Partial<Record<LevelId, number>> = {};
    if (parsed.levelStars && typeof parsed.levelStars === 'object') {
      for (const [k, v] of Object.entries(parsed.levelStars)) {
        if (isLevelId(k) && typeof v === 'number' && Number.isFinite(v)) {
          levelStars[k] = Math.max(0, Math.min(3, Math.floor(v)));
        }
      }
    }

    const levelBestScores: Partial<Record<LevelId, number>> = {};
    let maxLevelScore = 0;
    if (parsed.levelBestScores && typeof parsed.levelBestScores === 'object') {
      for (const [k, v] of Object.entries(parsed.levelBestScores)) {
        if (isLevelId(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
          const clean = Math.floor(v);
          levelBestScores[k] = clean;
          if (clean > maxLevelScore) maxLevelScore = clean;
        }
      }
    }

    const globalBestScore = Math.max(sanitizeNonNegInt(parsed.globalBestScore), maxLevelScore);
    const endlessBestDistance = sanitizeNonNegInt(parsed.endlessBestDistance);
    const endlessBestTour = sanitizeNonNegInt(parsed.endlessBestTour);
    const endlessCompletedTours =
      typeof parsed.endlessCompletedTours === 'number' &&
      Number.isFinite(parsed.endlessCompletedTours) &&
      parsed.endlessCompletedTours >= 0
        ? Math.floor(parsed.endlessCompletedTours)
        : Math.max(0, endlessBestTour - 1);

    const levelSplits: Partial<Record<LevelId, number[]>> = {};
    if (parsed.levelSplits && typeof parsed.levelSplits === 'object') {
      for (const [k, v] of Object.entries(parsed.levelSplits)) {
        if (isLevelId(k)) {
          const cleanSplits = sanitizeSplitArray(v);
          if (cleanSplits.length > 0) {
            levelSplits[k] = cleanSplits;
          }
        }
      }
    }

    const levelMedals: Partial<Record<LevelId, boolean>> = {};
    if (parsed.levelMedals && typeof parsed.levelMedals === 'object') {
      for (const [k, v] of Object.entries(parsed.levelMedals)) {
        if (isLevelId(k) && v === true) {
          levelMedals[k] = true;
        }
      }
    }

    const firstClearAwarded: Partial<Record<LevelId, boolean>> = {};
    if (parsed.firstClearAwarded && typeof parsed.firstClearAwarded === 'object') {
      for (const [k, v] of Object.entries(parsed.firstClearAwarded)) {
        if (isLevelId(k) && v === true) {
          firstClearAwarded[k] = true;
        }
      }
    } else {
      // Backfill firstClearAwarded cleanly from prior saves that already earned stars
      for (const [k, stars] of Object.entries(levelStars)) {
        if (isLevelId(k) && k !== 'endless' && typeof stars === 'number' && stars > 0) {
          firstClearAwarded[k] = true;
        }
      }
    }

    const tutorialFlags: TutorialFlags = {};
    if (parsed.tutorialFlags && typeof parsed.tutorialFlags === 'object') {
      const tf = parsed.tutorialFlags as Record<string, unknown>;
      if (typeof tf.steer === 'number' && Number.isFinite(tf.steer)) {
        tutorialFlags.steer = Math.max(0, Math.floor(tf.steer));
      }
      if (typeof tf.jump === 'number' && Number.isFinite(tf.jump)) {
        tutorialFlags.jump = Math.max(0, Math.floor(tf.jump));
      }
      if (typeof tf.bell === 'number' && Number.isFinite(tf.bell)) {
        tutorialFlags.bell = Math.max(0, Math.floor(tf.bell));
      }
      if (typeof tf.boost === 'number' && Number.isFinite(tf.boost)) {
        tutorialFlags.boost = Math.max(0, Math.floor(tf.boost));
      }
      if (typeof tf.trick === 'number' && Number.isFinite(tf.trick)) {
        tutorialFlags.trick = Math.max(0, Math.floor(tf.trick));
      }
    }

    return {
      coins,
      levels,
      paint,
      ownedPaints,
      unlockedLevelIndex,
      levelStars,
      levelBestScores,
      globalBestScore,
      endlessBestDistance,
      endlessBestTour,
      levelMedals,
      firstClearAwarded,
      tutorialFlags,
      levelSplits,
      endlessCompletedTours
    };
  } catch {
    return fallback;
  }
}

export function saveUpgradeState(state: UpgradeState): void {
  // Recompute globalBestScore monotonically without mutating any per-level score
  let best = sanitizeNonNegInt(state.globalBestScore);
  for (const val of Object.values(state.levelBestScores)) {
    if (typeof val === 'number' && Number.isFinite(val) && val > best) {
      best = Math.floor(val);
    }
  }
  state.globalBestScore = best;
  state.endlessCompletedTours = sanitizeNonNegInt(state.endlessCompletedTours);
  if (!state.levelSplits || typeof state.levelSplits !== 'object') {
    state.levelSplits = {};
  }

  try {
    globalThis.localStorage?.setItem(UPGRADE_SAVE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export function buyUpgrade(state: UpgradeState, key: BikeUpgradeKey): boolean {
  const cur = clampTier(state.levels[key]);
  const cost = getUpgradeCost(key, cur);
  if (cost === null || state.coins < cost) return false;
  state.coins -= cost;
  state.levels[key] = cur + 1;
  saveUpgradeState(state);
  return true;
}

export function buyOrSelectPaint(state: UpgradeState, id: BikePaintId): boolean {
  if (state.ownedPaints.includes(id)) {
    state.paint = id;
    saveUpgradeState(state);
    return true;
  }
  const def = PAINT_DEFS[id];
  if (state.coins < def.cost) return false;
  state.coins -= def.cost;
  state.ownedPaints.push(id);
  state.paint = id;
  saveUpgradeState(state);
  return true;
}

export interface RecordLevelExtras {
  medalEarned?: boolean;
  distance?: number;
  endlessTour?: number;
  endlessCompletedTours?: number;
  splits?: readonly number[];
}

export function recordLevelResult(
  state: UpgradeState,
  levelId: LevelId,
  score: number,
  stars: number,
  completed: boolean,
  coinsToAdd = 0,
  extras?: RecordLevelExtras
): void {
  const cleanScore = Math.max(0, Math.floor(score));
  const prevBest = state.levelBestScores[levelId] ?? 0;
  if (cleanScore > prevBest) {
    state.levelBestScores[levelId] = cleanScore;
  }
  if (cleanScore > state.globalBestScore) {
    state.globalBestScore = cleanScore;
  }

  if (extras?.splits && extras.splits.length > 0) {
    const cleanSplits = sanitizeSplitArray(extras.splits);
    if (cleanSplits.length > 0) {
      if (!state.levelSplits) state.levelSplits = {};
      const existing = state.levelSplits[levelId];
      if (cleanScore > prevBest || !existing || existing.length === 0) {
        state.levelSplits[levelId] = cleanSplits;
      }
    }
  }

  if (coinsToAdd > 0 && Number.isFinite(coinsToAdd)) {
    state.coins += Math.floor(coinsToAdd);
  }

  const cleanStars = Math.max(0, Math.min(3, Math.floor(stars)));
  if (completed && cleanStars > (state.levelStars[levelId] ?? 0)) {
    state.levelStars[levelId] = cleanStars;
  }

  if (extras?.medalEarned) {
    state.levelMedals[levelId] = true;
  }

  if (levelId === 'endless') {
    const dist = sanitizeNonNegInt(extras?.distance);
    if (dist > state.endlessBestDistance) {
      state.endlessBestDistance = dist;
    }
    const tour = sanitizeNonNegInt(extras?.endlessTour);
    if (tour > state.endlessBestTour) {
      state.endlessBestTour = tour;
    }
    if (extras?.endlessCompletedTours !== undefined) {
      const completedTours = sanitizeNonNegInt(extras.endlessCompletedTours);
      if (completedTours > (state.endlessCompletedTours ?? 0)) {
        state.endlessCompletedTours = completedTours;
      }
    }
  } else if (completed) {
    state.firstClearAwarded[levelId] = true;
    const campaignIdx = CAMPAIGN_LEVELS.findIndex((l) => l.id === levelId);
    if (campaignIdx >= 0) {
      const nextUnlock = Math.min(CAMPAIGN_LEVELS.length - 1, campaignIdx + 1);
      if (nextUnlock > state.unlockedLevelIndex) {
        state.unlockedLevelIndex = nextUnlock;
      }
    }
  }

  saveUpgradeState(state);
}

export function grantCoins(state: UpgradeState, amount: number): void {
  if (!Number.isFinite(amount)) return;
  state.coins = Math.max(0, Math.floor(state.coins + amount));
  saveUpgradeState(state);
}

export function unlockAllLevels(state: UpgradeState): void {
  state.unlockedLevelIndex = CAMPAIGN_LEVELS.length - 1;
  saveUpgradeState(state);
}

export function canAffordAnyUpgrade(state: UpgradeState): boolean {
  for (let i = 0; i < UPGRADE_KEYS.length; i++) {
    const key = UPGRADE_KEYS[i];
    const cost = getUpgradeCost(key, state.levels[key]);
    if (cost !== null && state.coins >= cost) return true;
  }
  for (let i = 0; i < PAINT_IDS.length; i++) {
    const id = PAINT_IDS[i];
    if (!state.ownedPaints.includes(id) && state.coins >= PAINT_DEFS[id].cost) return true;
  }
  return false;
}
