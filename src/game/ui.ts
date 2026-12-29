import { CAMPAIGN_LEVELS, ENDLESS_LEVEL } from './levels.ts';
import {
  PAINT_DEFS,
  PAINT_IDS,
  UPGRADE_DEFS,
  UPGRADE_KEYS,
  canAffordAnyUpgrade,
  getUpgradeCost
} from './upgrades.ts';
import {
  BOOST_MIN_CHARGE,
  COMBO_DURATION,
  SKILL_FAMILIES,
  type BikePaintId,
  type BikeUpgradeKey,
  type BossAIState,
  type EnemyKind,
  type GameCameraMode,
  type GameEvent,
  type GamePhase,
  type GameSnapshot,
  type LevelConfig,
  type LevelId,
  type SkillFamily,
  type TrickKind
} from './types.ts';

export interface GameUICallbacks {
  onPlay: () => void;
  onPlayEndless: () => void;
  onOpenLevels: () => void;
  onOpenGarage: () => void;
  onSelectLevel: (id: LevelId) => void;
  onNextLevel: () => void;
  onBuyUpgrade: (key: BikeUpgradeKey) => boolean;
  onSelectPaint: (id: BikePaintId) => boolean;
  onGarageFocus: (part: BikeUpgradeKey | 'frame' | null) => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onRetryFromBoss: () => void;
  onSkipStageIntro: () => void;
  onReturnToTitle: () => void;
  onWatchCinema: () => void;
  onPlayGameFromCinema: () => void;
  onToggleMute: () => boolean;
  onCycleCamera: () => void;
  onTouchJump: () => void;
  onTouchBell: () => void;
  onTouchBoost: () => void;
  onTouchWave: () => void;
}

export interface TouchInputState {
  steerLeft: boolean;
  steerRight: boolean;
  /** Most recently pressed touch steer direction (-1 left, +1 right, 0 none). */
  lastSteerDir: -1 | 0 | 1;
  /** Analog swipe/drag steering axis in [-1, +1]: -1 left (+X), +1 right (-X). */
  dragSteerAxis: number;
  boostHeld: boolean;
  jumpHeld: boolean;
  waveHeld: boolean;
  /** Monotonic counter incremented on every touch interaction so main.ts tracks isTouchInput accurately. */
  touchSeq: number;
}

export interface GameUIController {
  setAppMode(mode: 'game' | 'cinema'): void;
  setMuted(muted: boolean): void;
  clearToasts(): void;
  updateRiderAnchor(sx: number, sy: number): void;
  update(snapshot: GameSnapshot, dt: number): void;
  getTouchInput(): TouchInputState;
  dispose(): void;
}

type MinorToastTone = 'gold' | 'green' | 'amber' | 'rose' | 'sky' | 'crimson';
type HeroToastTone = 'plum' | 'crimson' | 'gold' | 'emerald';
type RiderTickerTone = 'gold' | 'emerald' | 'sky' | 'amber' | 'crimson';

interface RiderTickerSlot {
  el: HTMLDivElement;
  key: string;
  baseLabel: string;
  totalPoints: number;
  count: number;
  chain: number;
  combo: number;
  age: number;
  duration: number;
  active: boolean;
  tone: RiderTickerTone;
}

interface MinorToastSlot {
  el: HTMLDivElement;
  baseKey: string;
  baseLabel: string;
  count: number;
  age: number;
  duration: number;
  active: boolean;
  tone: MinorToastTone;
}

interface HeroToastState {
  active: boolean;
  age: number;
  duration: number;
}

const MAX_RENDERED_HEARTS = 5;
const MINOR_LANE_COUNT = 2;
const RIDER_TICKER_COUNT = 2;
const BOSS_SEGMENTS = 3;
const OVERDRIVE_PIP_COUNT = 3;

const CAMERA_LABELS: Record<GameCameraMode, string> = {
  chase: 'Chase Cam (C)',
  hero: 'Hero Cam (C)',
  wheel: 'Wheel Cam (C)'
};

const ENEMY_LABELS: Record<EnemyKind, string> = {
  cat: 'Cat',
  gull: 'Gull',
  scooter: 'Vespa',
  cheese: 'Gouda',
  dog: 'Hound'
};

const TRICK_LABELS: Record<TrickKind, string> = {
  none: '',
  ribbit: 'AIR RIBBIT',
  tailwhip: 'TAIL WHIP',
  flip: 'SOMERSAULT'
};

const UPGRADE_BAR_STEPS: Record<BikeUpgradeKey, readonly [number, number, number, number]> = {
  drivetrain: [0.25, 0.50, 0.75, 1.0],
  suspension: [0.25, 0.50, 0.75, 1.0],
  bell: [0.25, 0.50, 0.75, 1.0],
  magnet: [0.10, 0.42, 0.70, 1.0],
  armor: [0.25, 0.50, 0.75, 1.0]
};

const FLOW_FAMILY_LABELS: Record<SkillFamily, string> = {
  precision: 'Precision',
  bell: 'Bell',
  enemy: 'Enemy',
  route: 'Route',
  carve: 'Carve'
};

const FLOW_FAMILY_SVGS: Record<SkillFamily, string> = {
  precision: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/><path d="M8 1.4v2.1M8 12.5v2.1M1.4 8h2.1M12.5 8h2.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  bell: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M12.1 10.6V7.1a4.1 4.1 0 1 0-8.2 0v3.5L2.6 12h10.8l-1.3-1.4z" fill="currentColor" fill-opacity="0.24" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/><path d="M6.6 13.7a1.5 1.5 0 0 0 2.8 0" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg>`,
  enemy: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6l1.7 4.2 4.5.4-3.4 2.9 1.1 4.4L8 11.2l-3.9 2.3 1.1-4.4-3.4-2.9 4.5-.4L8 1.6z" fill="currentColor" fill-opacity="0.26" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>`,
  route: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 12.2C3.8 7 6.2 4.5 8 4.5s4.2 2.5 5.8 7.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M5.6 7.3L8 4.5l2.4 2.8" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/><line x1="2" y1="12.6" x2="14" y2="12.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>`,
  carve: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 13.4c0-2.7 7.6-2.4 7.6-5.4s-7.6-2.5-7.6-5.4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><circle cx="4.2" cy="2.6" r="1.4" fill="currentColor"/><circle cx="4.2" cy="13.4" r="1.4" fill="currentColor"/></svg>`
};

const OVERDRIVE_DIAMOND_SVG = `<svg viewBox="0 0 12 12" aria-hidden="true"><polygon points="6,1 11,6 6,11 1,6"/></svg>`;
const MASTERY_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.2l2.1 4.3 4.7.7-3.4 3.3.8 4.7L10 13l-4.2 2.2.8-4.7-3.4-3.3 4.7-.7L10 2.2z" fill="currentColor" fill-opacity="0.24" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4l3.3 3.4L13.2 4.5"/></svg>`;

// Crisp built-in inline SVG icons (zero external assets, zero emoji font issues)
const HEART_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.6c-.4 0-.8-.15-1.1-.43C6.15 15.86 3 12.92 3 9.15 3 6.26 5.22 4 8.05 4c1.6 0 3.12.76 3.95 1.98C12.83 4.76 14.35 4 15.95 4 18.78 4 21 6.26 21 9.15c0 3.77-3.15 6.71-7.9 11.02-.3.28-.7.43-1.1.43z"/></svg>`;
const STAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4l2.92 5.91 6.53.95-4.73 4.61 1.12 6.51L12 17.3l-5.84 3.08 1.12-6.51-4.73-4.61 6.53-.95L12 2.4z"/></svg>`;
const COIN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#f7b92c" stroke="#9e5a04" stroke-width="1.8"/><circle cx="12" cy="12" r="6.3" fill="none" stroke="#fff2b5" stroke-width="1.4" opacity="0.9"/><path d="M12 8.2v7.6M9.8 10.6c0-1 1-1.6 2.2-1.6s2.2.55 2.2 1.45-1.1 1.35-2.2 1.55-2.2.6-2.2 1.55 1 1.45 2.2 1.45 2.2-.6 2.2-1.5" fill="none" stroke="#854902" stroke-width="1.7" stroke-linecap="round"/></svg>`;
const SHIELD_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l7.5 3v5.7c0 4.8-3.1 8.8-7.5 10.1-4.4-1.3-7.5-5.3-7.5-10.1V5.6l7.5-3z" fill="currentColor" opacity="0.22"/><path d="M12 2.6l7.5 3v5.7c0 4.8-3.1 8.8-7.5 10.1-4.4-1.3-7.5-5.3-7.5-10.1V5.6l7.5-3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
const FLAG_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5v17" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M6 4.5h11.5l-2.4 4.2 2.4 4.3H6z" fill="currentColor"/></svg>`;
const LOCK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2.2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const WRENCH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L4 17l3 3 4.9-4.9a4.5 4.5 0 0 0 5.8-5.8l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6z"/></svg>`;
const MAP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4L3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4z"/><path d="M9 4v13M15 6.5v13"/></svg>`;
const INFINITY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.2 8.2c2.1 0 3.3 1.7 3.3 3.8s-1.2 3.8-3.3 3.8c-2.8 0-4.4-2.3-6.2-3.8-1.8-1.5-3.4-3.8-6.2-3.8C3.7 8.2 2.5 9.9 2.5 12s1.2 3.8 3.3 3.8c2.8 0 4.4-2.3 6.2-3.8 1.8-1.5 3.4-3.8 6.2-3.8z"/></svg>`;
const BACK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>`;
const CROWN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.5l1.6-9.2 4.6 4.1L12 5.5l2.8 6.9 4.6-4.1L21 17.5H3z" fill="currentColor" stroke="#531308" stroke-width="1.3" stroke-linejoin="round"/><rect x="3.5" y="18.2" width="17" height="2.4" rx="1.1" fill="currentColor"/></svg>`;
const MEDAL_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="14" r="5.6" fill="currentColor" fill-opacity="0.22"/><path d="M9 3h6l-1.5 5.4h-3L9 3z"/><path d="M12 11.4l.8 1.6 1.8.25-1.3 1.25.3 1.8L12 15.4l-1.6.9.3-1.8-1.3-1.25 1.8-.25.8-1.6z" fill="currentColor" stroke="none"/></svg>`;
const SOUND_ON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.5a9.2 9.2 0 0 1 0 13"/></svg>`;
const SOUND_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
const CAMERA_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.3-1.8a1.5 1.5 0 0 1 1.2-.6h2a1.5 1.5 0 0 1 1.2.6L15.5 6h2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8z"/><circle cx="12" cy="12.5" r="3.2"/></svg>`;
const PAUSE_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.4" height="14" rx="1.6"/><rect x="13.6" y="5" width="4.4" height="14" rx="1.6"/></svg>`;
const PLAY_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.5 5.4c0-1.15 1.25-1.86 2.24-1.27l10.2 6.1c.96.57.96 1.97 0 2.54l-10.2 6.1c-.99.59-2.24-.12-2.24-1.27V5.4z"/></svg>`;
const FILM_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4"/></svg>`;
const BOLT_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2.5L4.8 13.4c-.5.63-.05 1.6.76 1.6H11l-1.1 6.5c-.16.92 1.03 1.44 1.62.7l8.7-10.9c.5-.63.05-1.6-.76-1.6H14l1.1-6.5c.16-.92-1.03-1.44-1.6-.7z"/></svg>`;
const TROPHY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4.5a1.5 1.5 0 0 0-1.5 1.5v1A3.5 3.5 0 0 0 6.5 12H7"/><path d="M17 6h2.5A1.5 1.5 0 0 1 21 7.5v1a3.5 3.5 0 0 1-3.5 3.5H17"/><path d="M12 14v4"/><path d="M8.5 20h7"/></svg>`;
const BELL_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 16v-5a6 6 0 1 0-12 0v5l-2 2h16l-2-2z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`;
const ARROW_LEFT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`;
const ARROW_RIGHT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;
const HOP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V6"/><path d="M6.5 11.5L12 6l5.5 5.5"/></svg>`;
const DOUBLE_HOP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12.5L12 6.5l6 6"/><path d="M6 18.5L12 12.5l6 6"/></svg>`;
const TRICK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.2 5.4L20 10.5l-5.8 2.1L12 18l-2.2-5.4L4 10.5l5.8-2.1L12 3z"/><path d="M18.5 16.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1z" fill="currentColor" stroke="none"/></svg>`;
const SPRING_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5h12M6 19h12M8 8l8 2-8 2.5 8 2-8 2"/></svg>`;
const MAGNET_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v6a6 6 0 0 0 12 0V5"/><path d="M6 9h4M14 9h4"/></svg>`;
const GEAR_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.4"/><path d="M12 2.8v2.4M12 18.8v2.4M4.8 6l1.7 1.7M17.5 16.3l1.7 1.7M2.8 12h2.4M18.8 12h2.4M4.8 18l1.7-1.7M17.5 7.7l1.7-1.7"/></svg>`;
const CRACK_SVG = `<svg class="rr-boiler-crack" viewBox="0 0 60 16" preserveAspectRatio="none" aria-hidden="true"><path d="M14 0l6 6-4 4 8 6M39 0l-5 7 5 3-3 6" fill="none" stroke="#22090d" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 0l6 6-4 4 8 6" fill="none" stroke="#ff9f6b" stroke-width="0.9" opacity="0.65"/></svg>`;

const UPGRADE_ICONS: Record<BikeUpgradeKey, string> = {
  drivetrain: GEAR_SVG,
  suspension: SPRING_SVG,
  bell: BELL_SVG,
  magnet: MAGNET_SVG,
  armor: SHIELD_SVG
};

/** Hand-crafted inline-SVG Parisian Grand Tour emblem & geometric vector-path wordmark (zero OS font drift, NO opaque box!) */
const RIBBIT_VECTOR_PATH =
  'M8 66 H27 C36 66 41 71 41 80 C41 87 37 92 31 94 L42 118 H30 L20.5 96 H18.5 V118 H8 Z ' +
  'M18.5 75 V87 H26 C29.2 87 30.8 84.8 30.8 81 C30.8 77.2 29.2 75 26 75 Z ' +
  'M48 66 H59 V118 H48 Z ' +
  'M67 66 H87 C95 66 99.5 70.5 99.5 78.5 C99.5 84 96.8 88 92.5 89.8 C97.8 91.6 101 96 101 103 C101 112 95.8 118 87 118 H67 Z ' +
  'M77.5 74.5 V85.5 H85.5 C88.4 85.5 89.8 83.6 89.8 80 C89.8 76.4 88.4 74.5 85.5 74.5 Z ' +
  'M77.5 94.5 V109.5 H86 C89.4 109.5 91 107 91 102 C91 97 89.4 94.5 86 94.5 Z ' +
  'M108 66 H128 C136 66 140.5 70.5 140.5 78.5 C140.5 84 137.8 88 133.5 89.8 C138.8 91.6 142 96 142 103 C142 112 136.8 118 128 118 H108 Z ' +
  'M118.5 74.5 V85.5 H126.5 C129.4 85.5 130.8 83.6 130.8 80 C130.8 76.4 129.4 74.5 126.5 74.5 Z ' +
  'M118.5 94.5 V109.5 H127 C130.4 109.5 132 107 132 102 C132 97 130.4 94.5 127 94.5 Z ' +
  'M150 66 H161 V118 H150 Z ' +
  'M167 66 H201 V76 H189.5 V118 H178.5 V76 H167 Z';

const RIDE_VECTOR_PATH =
  'M221 66 H240 C249 66 254 71 254 80 C254 87 250 92 244 94 L255 118 H243 L233.5 96 H231.5 V118 H221 Z ' +
  'M231.5 75 V87 H239 C242.2 87 243.8 84.8 243.8 81 C243.8 77.2 242.2 75 239 75 Z ' +
  'M262 66 H273 V118 H262 Z ' +
  'M281 66 H299 C311 66 317 75 317 92 C317 109 311 118 299 118 H281 Z ' +
  'M291.5 75.5 V108.5 H298.5 C304.2 108.5 306.5 103 306.5 92 C306.5 81 304.2 75.5 298.5 75.5 Z ' +
  'M325 66 H355 V75.5 H335.5 V87 H351.5 V96 H335.5 V108.5 H355.5 V118 H325 Z';

const TITLE_EMBLEM_SVG = `
<svg class="rr-emblem-svg" viewBox="0 0 370 142" role="img" aria-label="Ribbit Ride — Parisian Grand Tour">
  <defs>
    <linearGradient id="rr-g-ribbit" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#fffef7"/>
      <stop offset="56%" stop-color="#ffefbf"/>
      <stop offset="100%" stop-color="#f2b844"/>
    </linearGradient>
    <linearGradient id="rr-g-ride" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#a8f5b0"/>
      <stop offset="54%" stop-color="#3eb858"/>
      <stop offset="100%" stop-color="#1e7432"/>
    </linearGradient>
    <linearGradient id="rr-g-ribbon" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#3a1c3f"/>
      <stop offset="50%" stop-color="#25112a"/>
      <stop offset="100%" stop-color="#3a1c3f"/>
    </linearGradient>
    <filter id="rr-plum-shadow" x="-8%" y="-12%" width="118%" height="140%">
      <feDropShadow dx="0" dy="4" stdDeviation="3.2" flood-color="#210d26" flood-opacity="0.72"/>
    </filter>
  </defs>

  <!-- Vintage cycling wheel crest & laurel sprigs (left-aligned with wordmark) -->
  <g filter="url(#rr-plum-shadow)">
    <path d="M74 33 C100 18, 128 16, 152 20" fill="none" stroke="#ffd978" stroke-width="2" stroke-linecap="round"/>
    <path d="M290 33 C264 18, 236 16, 212 20" fill="none" stroke="#ffd978" stroke-width="2" stroke-linecap="round"/>
    <path d="M104 23 l-7 -5 l10 0 z M124 18 l-6 -6 l9 1 z M142 17 l-4 -6 l8 2 z" fill="#ffe69e"/>
    <path d="M260 23 l7 -5 l-10 0 z M240 18 l6 -6 l-9 1 z M222 17 l4 -6 l-8 2 z" fill="#ffe69e"/>

    <!-- Spoked Grand Tour bicycle wheel medallion -->
    <circle cx="182" cy="22" r="16" fill="#25112a" stroke="#ffd56f" stroke-width="2.4"/>
    <circle cx="182" cy="22" r="11.4" fill="none" stroke="#fff3c8" stroke-width="1" opacity="0.78"/>
    <g stroke="#ffe08b" stroke-width="1.05" opacity="0.88">
      <line x1="182" y1="10.2" x2="182" y2="33.8"/>
      <line x1="170.2" y1="22" x2="193.8" y2="22"/>
      <line x1="173.7" y1="13.7" x2="190.3" y2="30.3"/>
      <line x1="190.3" y1="13.7" x2="173.7" y2="30.3"/>
    </g>
    <circle cx="182" cy="22" r="3.2" fill="#47be5e" stroke="#fff9df" stroke-width="1.2"/>

    <!-- Curved dark-plum eyebrow ribbon -->
    <path d="M68 41 Q182 32 296 41 L288 57 Q182 48 76 57 Z" fill="url(#rr-g-ribbon)" stroke="#f7c85c" stroke-width="1.3"/>
    <text x="182" y="45.2" text-anchor="middle" dominant-baseline="central" fill="#ffeec2" font-family="'Avenir Next','Trebuchet MS',system-ui,sans-serif" font-size="10.2" font-weight="800" letter-spacing="2.8">PARISIAN GRAND TOUR</text>
  </g>

  <!-- Pure geometric inline-SVG vector-path RIBBIT RIDE lettering (zero OS system-font drift!) -->
  <g filter="url(#rr-plum-shadow)">
    <g transform="translate(0 4)">
      <path d="${RIBBIT_VECTOR_PATH} ${RIDE_VECTOR_PATH}" fill="#260f2b" fill-rule="evenodd" stroke="#260f2b" stroke-width="8.5" stroke-linejoin="round"/>
    </g>
    <path d="${RIBBIT_VECTOR_PATH}" fill="url(#rr-g-ribbit)" fill-rule="evenodd" stroke="#260f2b" stroke-width="4.2" stroke-linejoin="round" paint-order="stroke fill"/>
    <path d="${RIDE_VECTOR_PATH}" fill="url(#rr-g-ride)" fill-rule="evenodd" stroke="#260f2b" stroke-width="4.2" stroke-linejoin="round" paint-order="stroke fill"/>
  </g>

  <!-- Ornamental Parisian cycling rule flush with wordmark edges -->
  <g filter="url(#rr-plum-shadow)">
    <line x1="8" y1="131" x2="152" y2="131" stroke="#ffe194" stroke-width="1.8" stroke-linecap="round" opacity="0.92"/>
    <line x1="212" y1="131" x2="355" y2="131" stroke="#ffe194" stroke-width="1.8" stroke-linecap="round" opacity="0.92"/>
    <polygon points="182,124 189,131 182,138 175,131" fill="#ffd463" stroke="#260f2b" stroke-width="1.4"/>
    <polygon points="164,127 168,131 164,135 160,131" fill="#fff6d6"/>
    <polygon points="200,127 204,131 200,135 196,131" fill="#fff6d6"/>
  </g>
</svg>`;

/** Hand-crafted inline-SVG illustrated stage postcard art (distinct silhouettes per district) */
function buildPostcardArtSvg(id: LevelId): string {
  switch (id) {
    case 'bakery-morning':
      return `
      <svg class="rr-postcard-art" viewBox="0 0 360 92" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="pc-s1-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#5d94d4"/>
            <stop offset="58%" stop-color="#f2b87a"/>
            <stop offset="100%" stop-color="#ffe5aa"/>
          </linearGradient>
        </defs>
        <rect width="360" height="92" fill="url(#pc-s1-sky)"/>
        <circle cx="242" cy="34" r="24" fill="#fff5cc" opacity="0.34"/>
        <circle cx="242" cy="34" r="14" fill="#fff8de" opacity="0.88"/>
        <!-- Distant Parisian tower & Mansard roofs -->
        <path d="M236 66 L241 18 L244 18 L249 66 Z M238 46 L247 46 M239 34 L246 34" fill="#a26d59" opacity="0.58"/>
        <path d="M0 92 V42 L48 34 L84 44 V92 Z M282 92 V38 L322 30 L360 40 V92 Z" fill="#6b3e2e"/>
        <path d="M84 92 V50 L138 44 L176 54 V92 Z M196 92 V54 L236 48 L282 52 V92 Z" fill="#8d553f" opacity="0.78"/>
        <!-- Scalloped Bakery Awnings -->
        <path d="M8 62 H112 L106 74 H14 Z" fill="#c93b37"/>
        <path d="M24 62 H38 L35 74 H22 Z M52 62 H66 L64 74 H50 Z M80 62 H94 L92 74 H78 Z" fill="#fff6e0"/>
        <path d="M262 60 H354 L350 72 H266 Z" fill="#3a8c57"/>
        <path d="M278 60 H292 L290 72 H276 Z M306 60 H320 L318 72 H304 Z M334 60 H348 L346 72 H332 Z" fill="#fff6e0"/>
        <!-- Overhead morning bunting -->
        <path d="M40 38 Q180 56 320 36" fill="none" stroke="#fff3d2" stroke-width="1.3" opacity="0.9"/>
        <path d="M114 45 l6 8 l6 -7 z M156 49 l6 8 l6 -8 z M200 49 l6 8 l6 -8 z M244 44 l6 8 l6 -7 z" fill="#ffe18c"/>
        <!-- Cobblestone boulevard vanishing center -->
        <polygon points="116,92 164,68 198,68 250,92" fill="#4b3228" opacity="0.88"/>
        <path d="M180 70 L180 92" stroke="#ffe7b5" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.55"/>
      </svg>`;

    case 'sunset-market':
      return `
      <svg class="rr-postcard-art" viewBox="0 0 360 92" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="pc-s2-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#3f265c"/>
            <stop offset="52%" stop-color="#cf5d4d"/>
            <stop offset="100%" stop-color="#ffb257"/>
          </linearGradient>
        </defs>
        <rect width="360" height="92" fill="url(#pc-s2-sky)"/>
        <circle cx="182" cy="52" r="22" fill="#ffd878" opacity="0.4"/>
        <circle cx="182" cy="52" r="13" fill="#ffefb0"/>
        <!-- Canal water & shimmer -->
        <rect x="0" y="64" width="360" height="28" fill="#512e54"/>
        <line x1="158" y1="72" x2="206" y2="72" stroke="#ffd27d" stroke-width="2" opacity="0.72"/>
        <line x1="166" y1="78" x2="198" y2="78" stroke="#ffaa5c" stroke-width="1.6" opacity="0.58"/>
        <line x1="172" y1="84" x2="192" y2="84" stroke="#ffd27d" stroke-width="1.4" opacity="0.5"/>
        <!-- Stone Canal Bridge arches -->
        <path d="M0 68 H360 V92 H332 A26 20 0 0 0 280 92 H214 A34 22 0 0 0 146 92 H80 A26 20 0 0 0 28 92 H0 Z" fill="#3a1f36"/>
        <rect x="0" y="62" width="360" height="5" fill="#5c2d45"/>
        <!-- Sailboat on canal -->
        <path d="M116 62 L128 34 L132 62 Z" fill="#fff4d4" opacity="0.92"/>
        <path d="M134 62 L134 40 L144 62 Z" fill="#ffd08c" opacity="0.88"/>
        <path d="M112 62 H147 L142 66 H117 Z" fill="#2c162b"/>
        <!-- Zig-zag Market Pennants -->
        <path d="M12 24 Q180 46 348 22" fill="none" stroke="#ffdf9b" stroke-width="1.4"/>
        <polygon points="48,29 60,31 54,41" fill="#ffbc42"/>
        <polygon points="94,34 106,35 100,45" fill="#eb564b"/>
        <polygon points="142,36 154,36 148,46" fill="#ffbc42"/>
        <polygon points="198,36 210,36 204,46" fill="#eb564b"/>
        <polygon points="248,33 260,32 254,43" fill="#ffbc42"/>
        <polygon points="296,28 308,26 302,38" fill="#eb564b"/>
      </svg>`;

    case 'rainy-twilight':
      return `
      <svg class="rr-postcard-art" viewBox="0 0 360 92" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="pc-s3-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#172442"/>
            <stop offset="60%" stop-color="#2e4675"/>
            <stop offset="100%" stop-color="#4e6894"/>
          </linearGradient>
        </defs>
        <rect width="360" height="92" fill="url(#pc-s3-sky)"/>
        <!-- Silhouette rooftops -->
        <path d="M0 64 V32 L46 28 L72 40 V64 Z M284 64 V36 L326 26 L360 34 V64 Z" fill="#18223a"/>
        <!-- Wet cobble ground -->
        <rect x="0" y="64" width="360" height="28" fill="#1b2640"/>
        <!-- Glowing Parisian Streetlamps & Reflections -->
        <circle cx="96" cy="30" r="17" fill="#ffd273" opacity="0.26"/>
        <circle cx="96" cy="30" r="6" fill="#ffefad"/>
        <path d="M96 34 V66 M91 66 H101" stroke="#0f172b" stroke-width="2.4"/>
        <ellipse cx="96" cy="78" rx="6" ry="12" fill="#ffc95e" opacity="0.44"/>
        <line x1="90" y1="74" x2="102" y2="74" stroke="#ffe599" stroke-width="1.2" opacity="0.65"/>

        <circle cx="264" cy="30" r="17" fill="#ffd273" opacity="0.26"/>
        <circle cx="264" cy="30" r="6" fill="#ffefad"/>
        <path d="M264 34 V66 M259 66 H269" stroke="#0f172b" stroke-width="2.4"/>
        <ellipse cx="264" cy="78" rx="6" ry="12" fill="#ffc95e" opacity="0.44"/>
        <line x1="258" y1="74" x2="270" y2="74" stroke="#ffe599" stroke-width="1.2" opacity="0.65"/>

        <!-- Café Umbrellas -->
        <path d="M138 62 A18 13 0 0 1 174 62 Z" fill="#cf4545"/>
        <line x1="156" y1="62" x2="156" y2="70" stroke="#11182c" stroke-width="1.8"/>
        <path d="M188 64 A16 11 0 0 1 220 64 Z" fill="#3298b8"/>
        <line x1="204" y1="64" x2="204" y2="71" stroke="#11182c" stroke-width="1.8"/>

        <!-- Slender diagonal rain streaks -->
        <g stroke="#cfe2ff" stroke-width="1" opacity="0.48" stroke-linecap="round">
          <line x1="42" y1="10" x2="34" y2="28"/><line x1="78" y1="6" x2="70" y2="24"/>
          <line x1="132" y1="12" x2="124" y2="30"/><line x1="176" y1="8" x2="168" y2="26"/>
          <line x1="224" y1="14" x2="216" y2="32"/><line x1="296" y1="10" x2="288" y2="28"/>
          <line x1="334" y1="18" x2="326" y2="36"/><line x1="156" y1="36" x2="148" y2="52"/>
        </g>
      </svg>`;

    case 'carnival-night':
      return `
      <svg class="rr-postcard-art" viewBox="0 0 360 92" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="pc-s4-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0d132b"/>
            <stop offset="56%" stop-color="#222b57"/>
            <stop offset="100%" stop-color="#48294b"/>
          </linearGradient>
        </defs>
        <rect width="360" height="92" fill="url(#pc-s4-sky)"/>
        <!-- Crisp pinprick stars -->
        <g fill="#fff7da" opacity="0.9">
          <circle cx="34" cy="18" r="1.2"/><circle cx="74" cy="12" r="1"/><circle cx="118" cy="22" r="1.4"/>
          <circle cx="244" cy="14" r="1.2"/><circle cx="298" cy="19" r="1.4"/><circle cx="336" cy="12" r="1"/>
        </g>
        <!-- Illuminated Parisian Ferris Wheel -->
        <g transform="translate(180 48)">
          <circle cx="0" cy="0" r="30" fill="none" stroke="#ffd875" stroke-width="1.8" opacity="0.88"/>
          <circle cx="0" cy="0" r="22" fill="none" stroke="#ff9663" stroke-width="1" opacity="0.65"/>
          <g stroke="#ffe29c" stroke-width="0.9" opacity="0.65">
            <line x1="-30" y1="0" x2="30" y2="0"/><line x1="0" y1="-30" x2="0" y2="30"/>
            <line x1="-21" y1="-21" x2="21" y2="21"/><line x1="21" y1="-21" x2="-21" y2="21"/>
          </g>
          <path d="M-16 42 L0 0 L16 42" fill="none" stroke="#312042" stroke-width="3"/>
          <circle cx="0" cy="-30" r="2.6" fill="#ffdf73"/><circle cx="30" cy="0" r="2.6" fill="#ff7d6b"/>
          <circle cx="-30" cy="0" r="2.6" fill="#7be3f5"/><circle cx="21" cy="-21" r="2.4" fill="#ffdf73"/>
          <circle cx="-21" cy="-21" r="2.4" fill="#ff7d6b"/>
        </g>
        <!-- Festoon lights -->
        <path d="M0 24 Q90 42 180 28 Q270 42 360 22" fill="none" stroke="#ffe09e" stroke-width="1.2" opacity="0.72"/>
        <g fill="#ffe89c">
          <circle cx="46" cy="33" r="2.6"/><circle cx="90" cy="36" r="2.6"/><circle cx="136" cy="33" r="2.6"/>
          <circle cx="226" cy="33" r="2.6"/><circle cx="272" cy="35" r="2.6"/><circle cx="316" cy="30" r="2.6"/>
        </g>
        <!-- Baron Bullfrog Steam-Cart Silhouette -->
        <g transform="translate(268 54)">
          <rect x="0" y="10" width="44" height="16" rx="4" fill="#5e1622" stroke="#f5b841" stroke-width="1.2"/>
          <rect x="10" y="-2" width="14" height="12" rx="2" fill="#23121c"/>
          <rect x="6" y="8" width="22" height="3" rx="1.5" fill="#23121c"/>
          <rect x="34" y="0" width="6" height="12" fill="#47282b"/>
          <circle cx="38" cy="-6" r="5" fill="#fff2d6" opacity="0.34"/>
          <circle cx="44" cy="-13" r="6.5" fill="#fff2d6" opacity="0.22"/>
          <circle cx="10" cy="28" r="6" fill="#2b171b" stroke="#f5b841" stroke-width="1.4"/>
          <circle cx="34" cy="28" r="6" fill="#2b171b" stroke="#f5b841" stroke-width="1.4"/>
        </g>
        <rect x="0" y="80" width="360" height="12" fill="#191124"/>
      </svg>`;

    case 'endless':
    default:
      return `
      <svg class="rr-postcard-art" viewBox="0 0 360 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="pc-end-sky" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#f5b864"/>
            <stop offset="33%" stop-color="#d6604d"/>
            <stop offset="68%" stop-color="#3a598f"/>
            <stop offset="100%" stop-color="#1c2348"/>
          </linearGradient>
        </defs>
        <rect width="360" height="72" fill="url(#pc-end-sky)"/>
        <!-- Subtle golden infinity Grand Tour loop -->
        <path d="M126 36 C126 20, 154 20, 180 36 C206 52, 234 52, 234 36 C234 20, 206 20, 180 36 C154 52, 126 52, 126 36 Z" fill="none" stroke="#fff3c4" stroke-width="4" opacity="0.88"/>
        <path d="M126 36 C126 20, 154 20, 180 36 C206 52, 234 52, 234 36 C234 20, 206 20, 180 36 C154 52, 126 52, 126 36 Z" fill="none" stroke="#f5ab28" stroke-width="1.4" stroke-dasharray="6 4"/>
        <circle cx="48" cy="24" r="9" fill="#fff6d4" opacity="0.72"/>
        <circle cx="318" cy="20" r="1.4" fill="#fff6d4"/><circle cx="298" cy="28" r="1.2" fill="#fff6d4"/><circle cx="334" cy="30" r="1.4" fill="#fff6d4"/>
        <path d="M0 72 V54 L36 48 L66 56 V72 Z M294 72 V52 L326 44 L360 52 V72 Z" fill="#211424" opacity="0.58"/>
      </svg>`;
  }
}

const UI_CSS = `
.rr-root {
  --rr-cream: rgba(255, 248, 234, 0.94);
  --rr-cream-glass: rgba(255, 247, 231, 0.88);
  --rr-cream-solid: #fff7e6;
  --rr-plum: rgba(34, 16, 40, 0.9);
  --rr-plum-solid: #231029;
  --rr-espresso: #2a1a12;
  --rr-mocha: #5c3f28;
  --rr-muted: #7a5c42;
  --rr-border: rgba(124, 83, 44, 0.26);
  --rr-border-strong: rgba(124, 83, 44, 0.4);
  --rr-leaf: #3ca04b;
  --rr-leaf-deep: #247233;
  --rr-leaf-edge: #174c21;
  --rr-gold: #f5ab28;
  --rr-gold-deep: #c96a08;
  --rr-gold-glow: rgba(247, 179, 54, 0.54);
  --rr-crimson: #df4238;
  --rr-burgundy: #731824;
  --rr-aqua: #249eb4;
  --rr-font-display: 'Avenir Next', 'Trebuchet MS', 'Hiragino Maru Gothic ProN', ui-rounded, 'SF Pro Rounded', system-ui, -apple-system, sans-serif;
  --rr-font-body: 'Avenir Next', system-ui, -apple-system, 'Segoe UI', sans-serif;

  position: fixed;
  inset: 0;
  z-index: 15;
  overflow: hidden;
  pointer-events: none;
  font-family: var(--rr-font-body);
  color: var(--rr-espresso);
  -webkit-font-smoothing: antialiased;
}

.rr-root *,
.rr-root *::before,
.rr-root *::after {
  box-sizing: border-box;
}

.rr-root button {
  font-family: var(--rr-font-display);
  pointer-events: auto;
  cursor: pointer;
  border: none;
  outline: none;
  touch-action: manipulation;
}

.rr-root button:disabled {
  cursor: default;
}

.rr-root button:focus-visible {
  box-shadow: 0 0 0 3px #fff7e6, 0 0 0 6px var(--rr-gold-deep);
}

.rr-hidden {
  display: none !important;
}

/* --- Edge feedback overlays (zero muddy full-screen gold wash!) --- */
.rr-flash {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(ellipse at center, rgba(224, 66, 56, 0) 52%, rgba(208, 44, 34, 0.52) 100%);
  transition: opacity 70ms linear;
}

.rr-boost-vignette {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(ellipse at center, rgba(16, 20, 38, 0) 68%, rgba(16, 20, 38, 0.24) 100%);
  transition: opacity 180ms ease-out;
}

/* --- Shared Coin Pill & Affordability Dot --- */
.rr-coin-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 5px 12px 5px 8px;
  border-radius: 999px;
  background: linear-gradient(180deg, #fff5cd 0%, #fde193 100%);
  border: 1.5px solid rgba(196, 114, 10, 0.42);
  color: #633202;
  font-family: var(--rr-font-display);
  font-size: 14px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 4px 14px rgba(34, 16, 40, 0.24);
}

.rr-coin-pill svg {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.rr-coin-pill.is-bump {
  animation: rr-pill-bump 220ms ease-out;
}

.rr-dot-host {
  position: relative;
}

.rr-upgrade-dot {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #fff5a8 0%, #f5ab28 55%, #d96b08 100%);
  border: 2px solid #fff8ea;
  box-shadow: 0 0 10px rgba(245, 171, 40, 0.9), 0 2px 4px rgba(34, 16, 40, 0.35);
  animation: rr-dot-pulse 1.5s ease-in-out infinite;
  pointer-events: none;
}

@keyframes rr-dot-pulse {
  0%, 100% { transform: scale(1); box-shadow: 0 0 8px rgba(245, 171, 40, 0.78); }
  50% { transform: scale(1.2); box-shadow: 0 0 15px rgba(245, 171, 40, 1); }
}

/* --- Shared Buttons --- */
.rr-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 48px;
  padding: 12px 20px;
  border-radius: 16px;
  font-size: 16px;
  font-weight: 900;
  letter-spacing: 0.05em;
  color: #fffdf5;
  background: linear-gradient(180deg, #52bc58 0%, #2d8b3e 56%, #226f31 100%);
  border: 1.5px solid rgba(255, 236, 178, 0.56);
  box-shadow:
    0 5px 0 var(--rr-leaf-edge),
    0 12px 24px rgba(18, 48, 24, 0.4),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.45);
  transition: transform 110ms ease, filter 130ms ease, box-shadow 110ms ease;
}

.rr-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}

.rr-btn-primary:active:not(:disabled) {
  transform: translateY(3px);
  box-shadow: 0 2px 0 var(--rr-leaf-edge), 0 4px 10px rgba(18, 48, 24, 0.3);
}

.rr-btn-primary svg {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.rr-btn-boss-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 46px;
  padding: 11px 18px;
  border-radius: 15px;
  font-size: 15px;
  font-weight: 900;
  letter-spacing: 0.05em;
  color: #fff8e8;
  background: linear-gradient(180deg, #c93b34 0%, #8e1e26 60%, #6c141c 100%);
  border: 1.5px solid rgba(255, 212, 114, 0.72);
  box-shadow: 0 4px 0 #4a0c12, 0 10px 22px rgba(96, 16, 24, 0.38), inset 0 1.5px 0 rgba(255, 228, 170, 0.4);
  transition: transform 110ms ease, filter 130ms ease;
}

.rr-btn-boss-retry:hover:not(:disabled) {
  filter: brightness(1.08);
  transform: translateY(-1px);
}

.rr-btn-boss-retry:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow: 0 2px 0 #4a0c12;
}

.rr-btn-boss-retry svg {
  width: 18px;
  height: 18px;
  color: #ffd56b;
}

.rr-btn-gold {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  min-height: 44px;
  padding: 10px 14px;
  border-radius: 14px;
  font-size: 13.5px;
  font-weight: 800;
  color: #4f2500;
  background: linear-gradient(180deg, #ffea9c 0%, #f5b63b 100%);
  border: 1.5px solid rgba(196, 113, 8, 0.48);
  box-shadow: 0 3px 0 #b36606, 0 6px 14px rgba(34, 16, 40, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.76);
  transition: transform 110ms ease, filter 120ms ease;
}

.rr-btn-gold:hover:not(:disabled) {
  filter: brightness(1.05);
  transform: translateY(-1px);
}

.rr-btn-gold:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow: 0 1px 0 #b36606;
}

.rr-btn-gold svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.rr-btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  min-height: 44px;
  padding: 10px 13px;
  border-radius: 14px;
  font-size: 13.5px;
  font-weight: 800;
  color: var(--rr-espresso);
  background: rgba(252, 243, 224, 0.92);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 3px 0 rgba(112, 74, 38, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.88);
  transition: transform 110ms ease, background 130ms ease;
}

.rr-btn-secondary:hover:not(:disabled) {
  background: #fff9eb;
  transform: translateY(-1px);
}

.rr-btn-secondary:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow: 0 1px 0 rgba(112, 74, 38, 0.16);
}

.rr-btn-secondary svg {
  width: 16px;
  height: 16px;
  color: var(--rr-mocha);
  flex-shrink: 0;
}

.rr-btn-row-2 {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.rr-btn-compact {
  min-height: 42px;
  padding: 8px 11px;
  font-size: 13px;
  border-radius: 13px;
}

/* --- TITLE SCREEN (Bespoke inline-SVG wordmark, ZERO opaque cream card!) --- */
.rr-title {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: max(18px, env(safe-area-inset-top)) clamp(18px, 3.6vw, 44px) max(58px, calc(46px + env(safe-area-inset-bottom)));
  pointer-events: none;
  background: radial-gradient(
    ellipse 58% 68% at 22% 44%,
    rgba(28, 13, 34, 0.26) 0%,
    rgba(28, 13, 34, 0.06) 56%,
    rgba(28, 13, 34, 0) 100%
  );
}

.rr-title-topbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  width: 100%;
  pointer-events: none;
}

.rr-title-topbar > * {
  pointer-events: auto;
}

.rr-title-main {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
  width: min(378px, calc(100vw - 36px));
  margin: auto 0;
  pointer-events: none;
}

.rr-title-emblem-wrap {
  width: min(370px, 100%);
  margin-left: -6px;
  pointer-events: none;
}

.rr-emblem-svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.rr-best-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--rr-plum);
  border: 1.5px solid rgba(247, 200, 92, 0.56);
  color: #fff2ce;
  font-family: var(--rr-font-display);
  font-size: 12.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 6px 18px rgba(24, 10, 28, 0.36);
}

.rr-best-badge svg {
  width: 14px;
  height: 14px;
  color: #ffd564;
}

.rr-title-actions {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(354px, 100%);
}

.rr-title-play-btn {
  min-height: 54px;
  font-size: 17px;
  border-radius: 999px;
}

.rr-title-play-meta {
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.08em;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
}

.rr-title-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.rr-title-pill-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 1 1 auto;
  min-height: 44px;
  padding: 8px 14px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: #fff8ea;
  background: rgba(34, 16, 40, 0.8);
  border: 1.5px solid rgba(255, 224, 158, 0.36);
  box-shadow: 0 6px 16px rgba(20, 9, 24, 0.34), inset 0 1px 0 rgba(255, 248, 228, 0.16);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: transform 110ms ease, background 130ms ease, border-color 130ms ease;
}

.rr-title-pill-btn:hover {
  background: rgba(48, 22, 56, 0.92);
  border-color: rgba(255, 214, 114, 0.72);
  transform: translateY(-1px);
}

.rr-title-pill-btn:active {
  transform: translateY(1px);
}

.rr-title-pill-btn svg {
  width: 15px;
  height: 15px;
  color: #ffd778;
  flex-shrink: 0;
}

.rr-title-pill-btn.is-workshop {
  background: linear-gradient(180deg, rgba(84, 42, 16, 0.86) 0%, rgba(44, 20, 34, 0.88) 100%);
  border-color: rgba(247, 196, 84, 0.62);
}

.rr-keybar {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 10px;
  white-space: nowrap;
  padding: 7px 16px;
  border-radius: 999px;
  background: rgba(33, 17, 38, 0.82);
  border: 1px solid rgba(255, 224, 166, 0.28);
  color: #faf0de;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 24px rgba(18, 8, 22, 0.38);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  pointer-events: none;
}

.rr-keybar kbd {
  display: inline-block;
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 800;
  padding: 2px 6px;
  margin-right: 4px;
  border-radius: 6px;
  color: var(--rr-plum-solid);
  background: linear-gradient(180deg, #fff9ec 0%, #f1dfc0 100%);
  box-shadow: 0 1.5px 0 rgba(35, 16, 41, 0.45);
}

.rr-keybar-sep {
  opacity: 0.42;
}

/* --- GRAND TOUR STAGE SELECT (Illustrated SVG Postcards + Route Trail) --- */
.rr-levels-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
  background: rgba(24, 12, 28, 0.46);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  pointer-events: auto;
}

.rr-levels-shell {
  width: min(948px, calc(100vw - 24px));
  max-height: calc(100vh - 20px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border-strong);
  border-radius: 24px;
  padding: 12px 18px;
  box-shadow: 0 24px 56px rgba(20, 10, 24, 0.44), inset 0 2px 0 rgba(255, 255, 255, 0.94);
  overflow-y: auto;
}

.rr-levels-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rr-levels-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.rr-levels-title {
  font-family: var(--rr-font-display);
  font-size: 21px;
  font-weight: 900;
  line-height: 1.05;
  color: var(--rr-espresso);
}

.rr-levels-sub {
  font-size: 12px;
  font-weight: 600;
  color: var(--rr-mocha);
}

.rr-levels-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rr-back-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 38px;
  padding: 6px 13px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 800;
  color: var(--rr-espresso);
  background: rgba(240, 224, 196, 0.92);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 2px 0 rgba(124, 83, 44, 0.2);
}

.rr-back-pill:hover { background: #faeed7; }
.rr-back-pill svg { width: 15px; height: 15px; }

.rr-tour-route-rail {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 14px;
  border-radius: 999px;
  background: rgba(35, 16, 41, 0.08);
  border: 1px dashed rgba(124, 83, 44, 0.34);
  font-family: var(--rr-font-display);
  font-size: 11.5px;
  font-weight: 800;
  color: var(--rr-mocha);
}

.rr-tour-stop {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.rr-tour-stop-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--rr-gold);
  border: 1.5px solid var(--rr-espresso);
}

.rr-levels-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 9px;
}

.rr-postcard {
  position: relative;
  display: flex;
  flex-direction: column;
  text-align: left;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border-radius: 18px;
  background: #fffaf0;
  border: 1.5px solid var(--rr-border-strong);
  box-shadow: 0 8px 20px rgba(34, 18, 22, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.94);
  transition: transform 120ms ease, box-shadow 140ms ease, border-color 140ms ease;
}

.rr-postcard:hover:not(:disabled) {
  transform: translateY(-2px);
  border-color: rgba(217, 119, 12, 0.62);
  box-shadow: 0 12px 26px rgba(34, 18, 22, 0.22);
}

.rr-postcard.is-selected {
  border-color: var(--rr-leaf-deep);
  box-shadow: 0 0 0 2px rgba(60, 160, 75, 0.3), 0 10px 24px rgba(36, 114, 51, 0.2);
}

.rr-postcard.is-locked {
  opacity: 0.78;
}

.rr-postcard.is-locked .rr-postcard-art {
  filter: saturate(0.45) brightness(0.84);
}

.rr-postcard-banner {
  position: relative;
  height: 58px;
  width: 100%;
  overflow: hidden;
  background: #231029;
}

.rr-postcard-art {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.rr-postcard-overlay-bar {
  position: relative;
  z-index: 1;
  height: 100%;
  padding: 6px 10px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  color: #fffdf5;
  text-shadow: 0 1px 4px rgba(18, 8, 22, 0.72);
}

.rr-postcard-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(28, 12, 34, 0.68);
  border: 1px solid rgba(255, 240, 198, 0.42);
}

.rr-postcard-badge svg { width: 13px; height: 13px; }

.rr-postcard-dist {
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(28, 12, 34, 0.56);
  font-variant-numeric: tabular-nums;
}

.rr-postcard-body {
  padding: 7px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rr-postcard-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.rr-postcard-name {
  font-family: var(--rr-font-display);
  font-size: 14.5px;
  font-weight: 900;
  color: var(--rr-espresso);
  line-height: 1.15;
}

.rr-postcard-sub {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--rr-mocha);
  margin-top: 1px;
}

.rr-stars-row {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rr-star {
  width: 18px;
  height: 18px;
  color: rgba(140, 107, 77, 0.3);
}

.rr-star svg {
  width: 100%;
  height: 100%;
  fill: currentColor;
  stroke: rgba(124, 83, 44, 0.45);
  stroke-width: 1.2;
}

.rr-star.is-earned {
  color: #f7b824;
  filter: drop-shadow(0 1px 2px rgba(184, 108, 8, 0.42));
}

.rr-star.is-earned svg { stroke: #a85e04; }

.rr-postcard-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.rr-star-targets {
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 800;
  color: var(--rr-mocha);
  font-variant-numeric: tabular-nums;
}

.rr-medal-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 11.5px;
  font-weight: 800;
  color: var(--rr-mocha);
  background: rgba(124, 83, 44, 0.1);
  border: 1px solid rgba(124, 83, 44, 0.24);
}

.rr-medal-chip svg { width: 13px; height: 13px; flex-shrink: 0; }

.rr-medal-chip.is-earned {
  color: #5b2e00;
  background: linear-gradient(180deg, #fff1b8 0%, #f7c148 100%);
  border-color: rgba(184, 108, 8, 0.56);
}

.rr-enemy-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.rr-enemy-chip {
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(232, 214, 182, 0.72);
  color: var(--rr-mocha);
  border: 1px solid rgba(124, 83, 44, 0.2);
}

.rr-enemy-chip.is-boss {
  background: linear-gradient(180deg, #ffdad2 0%, #f19c8e 100%);
  color: #5c120d;
  border-color: rgba(145, 29, 23, 0.36);
}

.rr-postcard-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.rr-postcard-best {
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--rr-muted);
}

.rr-postcard-cta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.03em;
  color: #fffdf5;
  background: linear-gradient(180deg, #4db451 0%, #267635 100%);
}

.rr-postcard-cta svg { width: 12px; height: 12px; flex-shrink: 0; }

.rr-postcard.is-locked .rr-postcard-cta {
  background: rgba(102, 74, 56, 0.2);
  color: var(--rr-espresso);
  border: 1px solid rgba(102, 74, 56, 0.28);
}

.rr-endless-card {
  grid-column: 1 / -1;
}

.rr-endless-card .rr-postcard-banner {
  height: 42px;
}

.rr-endless-card .rr-postcard-body {
  padding: 6px 12px 7px;
  gap: 3px;
}

/* --- LIVE 3D BIKE WORKSHOP / GARAGE (Left frosted panel <= 35% desktop) --- */
.rr-garage-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: clamp(12px, 1.8vw, 20px);
  pointer-events: none;
  background: linear-gradient(
    90deg,
    rgba(24, 12, 28, 0.3) 0%,
    rgba(24, 12, 28, 0.08) 32%,
    rgba(24, 12, 28, 0) 48%
  );
}

.rr-garage-panel {
  pointer-events: auto;
  width: min(414px, 34.8vw);
  max-height: calc(100vh - 24px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--rr-cream-glass);
  border: 1.5px solid var(--rr-border-strong);
  border-radius: 24px;
  padding: 13px 14px 12px;
  box-shadow: 0 20px 46px rgba(22, 10, 26, 0.34), inset 0 2px 0 rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  overflow-y: auto;
}

.rr-garage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rr-garage-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--rr-font-display);
  font-size: 20px;
  font-weight: 900;
  color: var(--rr-espresso);
}

.rr-garage-title svg { width: 20px; height: 20px; color: var(--rr-gold-deep); }

.rr-garage-section-lbl {
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--rr-muted);
  margin-bottom: 5px;
}

.rr-hint-coarse { display: none; }

@media (pointer: coarse) {
  .rr-hint-fine { display: none; }
  .rr-hint-coarse { display: inline; }
}

.rr-upgrade-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rr-upgrade-row {
  display: grid;
  grid-template-columns: 34px 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 14px;
  background: rgba(255, 251, 242, 0.88);
  border: 1.5px solid rgba(124, 83, 44, 0.2);
  transition: border-color 120ms ease, background 120ms ease, transform 110ms ease;
  cursor: pointer;
}

.rr-upgrade-row:hover,
.rr-upgrade-row.is-focused {
  background: #fffdf5;
  border-color: rgba(201, 106, 8, 0.56);
}

.rr-upgrade-ico {
  width: 34px;
  height: 34px;
  border-radius: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(180deg, #f8ead0 0%, #ebd1a4 100%);
  color: var(--rr-mocha);
  border: 1px solid rgba(124, 83, 44, 0.2);
}

.rr-upgrade-ico svg { width: 18px; height: 18px; }

.rr-upgrade-meta { min-width: 0; }

.rr-upgrade-top {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.rr-upgrade-name {
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 900;
  color: var(--rr-espresso);
}

.rr-upgrade-tier {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.04em;
  color: var(--rr-mocha);
  background: rgba(124, 83, 44, 0.14);
  border: 1px solid rgba(124, 83, 44, 0.24);
}

.rr-upgrade-tier.is-max {
  color: #5b2e00;
  background: linear-gradient(180deg, #fff1b8 0%, #f5b63b 100%);
  border-color: rgba(184, 108, 8, 0.52);
}

.rr-rec-pill {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 9.5px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #195924;
  background: rgba(60, 160, 75, 0.16);
  border: 1px solid rgba(36, 114, 51, 0.36);
}

.rr-stat-bar-track {
  position: relative;
  width: 100%;
  height: 6px;
  margin-top: 4px;
  border-radius: 999px;
  background: rgba(124, 83, 44, 0.16);
  overflow: hidden;
}

.rr-stat-bar-after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, #f5b63b 0%, #ffdf73 100%);
  opacity: 0.85;
  transition: width 180ms ease;
}

.rr-stat-bar-before {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, #2b8a3e 0%, #48b85b 100%);
  transition: width 180ms ease;
}

.rr-upgrade-desc {
  margin-top: 3px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.24;
  color: var(--rr-espresso);
  white-space: normal;
  overflow: visible;
}

.rr-upgrade-perk {
  margin-top: 2px;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.22;
  color: var(--rr-leaf-deep);
  white-space: normal;
  overflow: visible;
}

.rr-buy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 70px;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 10px;
  font-size: 12px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: #fffdf5;
  background: linear-gradient(180deg, #4fb553 0%, #277836 100%);
  box-shadow: 0 2px 0 #1b5626;
  transition: transform 90ms ease, filter 110ms ease;
}

.rr-buy-btn:hover:not(:disabled) { filter: brightness(1.07); }
.rr-buy-btn:active:not(:disabled) { transform: translateY(1px); box-shadow: 0 1px 0 #1b5626; }
.rr-buy-btn svg { width: 14px; height: 14px; }

.rr-buy-btn.is-cant-afford {
  background: rgba(145, 120, 96, 0.24);
  color: var(--rr-mocha);
  box-shadow: none;
}

/* Flat, low-contrast outlined MAXED badge (zero shadow, obviously non-purchasable!) */
.rr-buy-btn.is-max {
  background: transparent;
  color: var(--rr-muted);
  border: 1.5px solid rgba(122, 92, 66, 0.36);
  box-shadow: none;
  letter-spacing: 0.06em;
  font-size: 11px;
  cursor: default;
}

.rr-paint-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.rr-paint-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-height: 56px;
  padding: 5px 4px;
  border-radius: 12px;
  background: rgba(255, 251, 242, 0.88);
  border: 1.5px solid rgba(124, 83, 44, 0.22);
  color: var(--rr-espresso);
  transition: transform 100ms ease, border-color 120ms ease;
}

.rr-paint-btn:hover:not(:disabled) { transform: translateY(-1px); border-color: rgba(201, 106, 8, 0.56); }
.rr-paint-btn.is-equipped { border-color: var(--rr-leaf-deep); background: #edf9ee; box-shadow: 0 0 0 2px rgba(60, 160, 75, 0.22); }
.rr-paint-btn.is-cant-afford { opacity: 0.62; }

.rr-swatch {
  position: relative;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.92);
  box-shadow: 0 2px 6px rgba(34, 20, 9, 0.28), inset 0 3px 5px rgba(255, 255, 255, 0.44);
}

.rr-paint-name { font-size: 11px; font-weight: 800; color: var(--rr-espresso); }

.rr-paint-tag {
  font-size: 10.5px;
  font-weight: 800;
  color: var(--rr-muted);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}

.rr-paint-tag svg { width: 11px; height: 11px; }
.rr-paint-btn.is-equipped .rr-paint-tag { color: var(--rr-leaf-deep); }

.rr-garage-foot {
  display: grid;
  grid-template-columns: 0.72fr 1.28fr;
  gap: 8px;
  margin-top: 2px;
}

/* --- STAGE INTRO CINEMATIC BANNER (2.2s skippable, non-blocking!) --- */
.rr-stage-intro {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 18;
  transition: opacity 260ms ease;
}

.rr-letterbox-bar {
  position: fixed;
  left: 0;
  right: 0;
  height: 6vh;
  background: rgba(22, 10, 26, 0.9);
  pointer-events: none;
}

.rr-letterbox-top { top: 0; }
.rr-letterbox-bottom { bottom: 0; }

.rr-intro-banner {
  position: fixed;
  top: 19%;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  max-width: min(640px, calc(100vw - 32px));
  padding: 14px 28px 13px;
  border-radius: 20px;
  background: linear-gradient(180deg, rgba(35, 16, 41, 0.9) 0%, rgba(24, 11, 29, 0.88) 100%);
  border: 1.5px solid rgba(247, 200, 92, 0.68);
  box-shadow: 0 18px 42px rgba(14, 6, 18, 0.54);
  pointer-events: auto;
  cursor: pointer;
}

.rr-intro-kicker {
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: #ffd875;
}

.rr-intro-title {
  font-family: var(--rr-font-display);
  font-size: clamp(24px, 3.6vw, 38px);
  font-weight: 900;
  letter-spacing: 0.04em;
  line-height: 1.06;
  color: #fffaf0;
  text-transform: uppercase;
  text-shadow: 0 3px 0 rgba(18, 7, 22, 0.72);
}

.rr-intro-rule {
  width: 148px;
  height: 3px;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent 0%, #f7be42 30%, #fff0b3 50%, #f7be42 70%, transparent 100%);
}

.rr-intro-medal {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: #f8e9cb;
}

.rr-intro-medal svg { width: 15px; height: 15px; color: #ffd564; flex-shrink: 0; }

.rr-intro-skip {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(255, 238, 200, 0.68);
  margin-top: 2px;
}

/* --- IN-GAME HUD --- */
.rr-hud {
  position: fixed;
  inset: 0;
  pointer-events: none;
}

.rr-hud-top {
  position: fixed;
  top: max(12px, env(safe-area-inset-top));
  left: max(14px, env(safe-area-inset-left));
  right: max(14px, env(safe-area-inset-right));
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  grid-template-areas:
    "left center right"
    "rest rest rest";
  align-items: start;
  gap: 8px 10px;
  transition: opacity 220ms ease;
}

.rr-hud-top.is-intro-active {
  opacity: 0;
  pointer-events: none;
}

.rr-hud-left {
  grid-area: left;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  justify-self: start;
}

.rr-hud-center {
  grid-area: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  justify-self: center;
}

.rr-hud-right {
  grid-area: right;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  justify-content: flex-end;
  justify-self: end;
}

.rr-hud-meters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  justify-content: flex-end;
}

.rr-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 5px 16px rgba(34, 18, 20, 0.18), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.rr-hearts { display: inline-flex; align-items: center; gap: 3px; padding: 5px 10px; }

.rr-heart {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 220ms cubic-bezier(0.22, 1.4, 0.36, 1), opacity 200ms ease;
}

.rr-heart svg {
  width: 19px;
  height: 19px;
  fill: var(--rr-crimson);
  stroke: #941e18;
  stroke-width: 1.1;
}

.rr-heart.is-empty { opacity: 0.3; transform: scale(0.84); }
.rr-heart.is-empty svg { fill: rgba(140, 107, 77, 0.35); stroke: var(--rr-mocha); }
.rr-heart.is-lost { animation: rr-heart-loss 420ms ease-out; }
.rr-heart.is-healed { animation: rr-heart-heal 440ms ease-out; }

@keyframes rr-heart-loss {
  0% { transform: scale(1.32); }
  35% { transform: scale(0.68) rotate(-14deg); }
  70% { transform: scale(0.95) rotate(6deg); }
  100% { transform: scale(0.84); }
}

@keyframes rr-heart-heal {
  0% { transform: scale(0.65); }
  55% { transform: scale(1.36); }
  100% { transform: scale(1); }
}

.rr-shield-pill {
  padding: 4px 10px 4px 7px;
  color: #0b697c;
  background: linear-gradient(180deg, #e5fbff 0%, #c1eff7 100%);
  border-color: rgba(36, 158, 180, 0.56);
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.rr-shield-pill svg { width: 17px; height: 17px; }
.rr-shield-pill.is-recharging { background: var(--rr-cream); color: var(--rr-muted); border-color: var(--rr-border); }
.rr-shield-pill.is-ready { box-shadow: 0 0 14px rgba(36, 158, 180, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.9); }

.rr-score-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.rr-score-pill { padding: 5px 13px; }
.rr-score-pill.is-bump { animation: rr-pill-bump 210ms ease-out; }

/* Live 60m Pace Split Delta (transient pill anchored cleanly beneath Score!) */
.rr-split-delta {
  position: absolute;
  top: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  padding: 2px 9px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 11.5px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  pointer-events: none;
  z-index: 6;
  box-shadow: 0 4px 12px rgba(24, 12, 26, 0.28);
  transition: opacity 220ms ease;
}

.rr-split-delta.is-ahead {
  background: linear-gradient(180deg, #dcfae4 0%, #7ee39b 100%);
  color: #0e4720;
  border: 1.5px solid rgba(25, 118, 52, 0.52);
}

.rr-split-delta.is-behind {
  background: linear-gradient(180deg, #ffe2db 0%, #f59b84 100%);
  color: #6b1a0c;
  border: 1.5px solid rgba(186, 56, 36, 0.5);
}

@keyframes rr-pill-bump {
  0% { transform: scale(1); }
  45% { transform: scale(1.09); }
  100% { transform: scale(1); }
}

.rr-stat-label {
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--rr-muted);
}

.rr-score-label-mobile { display: none; }

.rr-score-val {
  font-family: var(--rr-font-display);
  font-size: 18px;
  font-weight: 900;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

/* Combo + Flow Pips / Glowing FLOW x6..x8 Badge */
.rr-combo-pill {
  padding: 4px 11px 4px 6px;
  background: linear-gradient(180deg, #fff0ba 0%, #ffd56b 100%);
  border-color: rgba(201, 106, 8, 0.48);
  color: #633002;
}

.rr-combo-pill.is-hot {
  background: linear-gradient(180deg, #ffd76a 0%, #f59423 100%);
  color: #421b00;
}

.rr-combo-pill.is-flow {
  background: linear-gradient(135deg, #21102a 0%, #245c36 58%, #d98d18 100%);
  border-color: #ffe385;
  color: #fff9e0;
  box-shadow: 0 0 18px rgba(247, 184, 48, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.4);
}

.rr-combo-pill.is-overdrive {
  background: linear-gradient(135deg, #3c1438 0%, #a84214 52%, #f5b828 100%);
  border-color: #fff4a8;
  color: #fffdf0;
  box-shadow: 0 0 24px rgba(255, 198, 54, 0.92), 0 0 10px rgba(255, 118, 42, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.56);
  animation: rr-od-glow 1.05s ease-in-out infinite;
}

@keyframes rr-od-glow {
  0%, 100% { box-shadow: 0 0 18px rgba(255, 198, 54, 0.78), 0 0 8px rgba(255, 118, 42, 0.5); }
  50% { box-shadow: 0 0 28px rgba(255, 224, 98, 1), 0 0 14px rgba(255, 138, 42, 0.85); }
}

.rr-combo-pill.is-pop { animation: rr-combo-pop 260ms cubic-bezier(0.2, 1.5, 0.4, 1); }

@keyframes rr-combo-pop {
  0% { transform: scale(0.84); }
  55% { transform: scale(1.14); }
  100% { transform: scale(1); }
}

.rr-combo-ring-wrap { position: relative; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.rr-combo-ring { width: 24px; height: 24px; transform: rotate(-90deg); }
.rr-combo-ring-bg { fill: none; stroke: rgba(107, 53, 2, 0.2); stroke-width: 3; }
.rr-combo-ring-fg { fill: none; stroke: #b54d04; stroke-width: 3; stroke-linecap: round; }
.rr-combo-pill.is-flow .rr-combo-ring-bg,
.rr-combo-pill.is-overdrive .rr-combo-ring-bg { stroke: rgba(255, 240, 190, 0.25); }
.rr-combo-pill.is-flow .rr-combo-ring-fg,
.rr-combo-pill.is-overdrive .rr-combo-ring-fg { stroke: #ffe17a; }

.rr-combo-col { display: flex; flex-direction: column; gap: 3px; line-height: 1; }
.rr-combo-head { display: inline-flex; align-items: center; gap: 6px; }
.rr-combo-text { font-family: var(--rr-font-display); font-size: 14px; font-weight: 900; font-variant-numeric: tabular-nums; white-space: nowrap; }

/* 5 Named Flow Family Inline-SVG Micro-Icons */
.rr-flow-pips {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.rr-flow-fam {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(102, 56, 12, 0.42);
  background: rgba(102, 56, 12, 0.11);
  transition: background 140ms ease, color 140ms ease, transform 140ms ease;
}

.rr-flow-fam svg {
  width: 11px;
  height: 11px;
  display: block;
}

.rr-flow-fam.is-lit {
  color: #fffef5;
  background: linear-gradient(180deg, #3eb858 0%, #1f7b35 100%);
  box-shadow: 0 0 6px rgba(46, 168, 74, 0.65);
  transform: scale(1.06);
}

.rr-combo-pill.is-flow .rr-flow-fam,
.rr-combo-pill.is-overdrive .rr-flow-fam {
  color: rgba(255, 244, 212, 0.42);
  background: rgba(255, 244, 212, 0.12);
}

.rr-combo-pill.is-flow .rr-flow-fam.is-lit,
.rr-combo-pill.is-overdrive .rr-flow-fam.is-lit {
  color: #361900;
  background: linear-gradient(180deg, #fff3b0 0%, #f5b832 100%);
  box-shadow: 0 0 8px rgba(255, 214, 78, 0.85);
}

.rr-flow-bar-track {
  display: block;
  width: 78px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 240, 196, 0.28);
  overflow: hidden;
}

.rr-flow-bar-fill {
  display: block;
  height: 100%;
  width: 100%;
  background: linear-gradient(90deg, #7df596 0%, #ffe06b 100%);
}

.rr-combo-pill.is-overdrive .rr-flow-bar-fill {
  background: linear-gradient(90deg, #fff5a8 0%, #ffbe3b 55%, #ff6b35 100%);
}

/* 3 Crisp Overdrive Diamond Pips beside Flow meter */
.rr-overdrive-pips {
  display: inline-flex;
  align-items: center;
  gap: 2.5px;
  padding-left: 5px;
  margin-left: 2px;
  border-left: 1px solid rgba(107, 53, 2, 0.24);
}

.rr-combo-pill.is-flow .rr-overdrive-pips,
.rr-combo-pill.is-overdrive .rr-overdrive-pips {
  border-left-color: rgba(255, 240, 190, 0.34);
}

.rr-od-diamond {
  width: 10px;
  height: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(102, 56, 12, 0.28);
  transition: transform 150ms ease, color 150ms ease, filter 150ms ease;
}

.rr-od-diamond svg {
  width: 10px;
  height: 10px;
  fill: currentColor;
  stroke: rgba(102, 56, 12, 0.42);
  stroke-width: 1.2;
}

.rr-combo-pill.is-flow .rr-od-diamond,
.rr-combo-pill.is-overdrive .rr-od-diamond {
  color: rgba(255, 244, 212, 0.26);
}

.rr-combo-pill.is-flow .rr-od-diamond svg,
.rr-combo-pill.is-overdrive .rr-od-diamond svg {
  stroke: rgba(255, 232, 166, 0.56);
}

.rr-od-diamond.is-lit {
  color: #ffe46b;
  transform: scale(1.12);
  filter: drop-shadow(0 0 4px rgba(255, 212, 62, 0.9));
}

.rr-od-diamond.is-lit svg {
  stroke: #fffaf0;
}

.rr-od-diamond.is-active {
  color: #fff7b8;
  transform: scale(1.22);
  filter: drop-shadow(0 0 7px rgba(255, 224, 90, 1));
}

/* Airborne pending trick popup chip (upper-left below HUD, bright gold in Perfect Landing window!) */
.rr-trick-chip {
  position: fixed;
  top: max(62px, calc(env(safe-area-inset-top) + 54px));
  left: max(14px, env(safe-area-inset-left));
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 14px;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(35, 16, 41, 0.92) 0%, rgba(56, 22, 62, 0.92) 100%);
  border: 1.5px solid #ffd564;
  color: #fff6dc;
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.05em;
  box-shadow: 0 8px 22px rgba(24, 10, 28, 0.36);
  pointer-events: none;
  transition: background 90ms ease, border-color 90ms ease, box-shadow 90ms ease, transform 90ms ease;
}

.rr-trick-chip svg { width: 15px; height: 15px; color: #ffe178; flex-shrink: 0; }
.rr-trick-pts { color: #8af09a; font-variant-numeric: tabular-nums; }

.rr-trick-cue {
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  background: rgba(255, 224, 128, 0.22);
  color: #ffe89e;
  border: 1px solid rgba(255, 224, 128, 0.5);
}

.rr-trick-chip.is-style-hold {
  border-color: #ffe68c;
  box-shadow: 0 0 18px rgba(255, 210, 74, 0.48), 0 8px 22px rgba(24, 10, 28, 0.36);
}

.rr-trick-chip.is-perfect-window {
  background: linear-gradient(180deg, #fff8bf 0%, #f7be2e 100%);
  border-color: #fffef0;
  color: #3d1c00;
  box-shadow: 0 0 24px rgba(255, 214, 62, 0.95), 0 6px 18px rgba(34, 16, 40, 0.36);
  transform: scale(1.06);
}

.rr-trick-chip.is-perfect-window svg { color: #8a4400; }
.rr-trick-chip.is-perfect-window .rr-trick-pts { color: #155c24; }
.rr-trick-chip.is-perfect-window .rr-trick-cue {
  background: #3d1c00;
  color: #fff4b8;
  border-color: #3d1c00;
}

/* Center HUD row (Stage Progress + Mastery Badge + Endless Contract) */
.rr-center-row {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
}

/* Compact Mastery Badge beside stage progress pill (turns gold at 2/2!) */
.rr-mastery-pill {
  padding: 5px 10px;
  gap: 5px;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: var(--rr-mocha);
  white-space: nowrap;
}

.rr-mastery-pill svg {
  width: 14px;
  height: 14px;
  color: var(--rr-gold-deep);
  flex-shrink: 0;
}

.rr-mastery-pill.is-complete {
  background: linear-gradient(180deg, #fff3bc 0%, #f5b63b 100%);
  border-color: rgba(184, 108, 8, 0.66);
  color: #4a2300;
  box-shadow: 0 0 16px rgba(245, 171, 40, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.85);
}

.rr-mastery-pill.is-complete svg {
  color: #9e4f00;
}

/* Endless District Contract Pill */
.rr-contract-pill {
  min-height: 30px;
  padding: 4px 11px;
  gap: 6px;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 800;
  color: var(--rr-espresso);
  background: rgba(255, 248, 234, 0.92);
  border-color: rgba(124, 83, 44, 0.34);
  white-space: nowrap;
}

.rr-contract-prog {
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: var(--rr-gold-deep);
}

.rr-contract-check {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #166e2c;
  flex-shrink: 0;
}

.rr-contract-check svg { width: 14px; height: 14px; }

.rr-contract-pill.is-done {
  background: linear-gradient(180deg, #defbe3 0%, #9ce8ab 100%);
  border-color: rgba(30, 128, 52, 0.55);
  color: #10451c;
}

.rr-contract-pill.is-done .rr-contract-prog {
  color: #10451c;
}

/* Endless 3-Lane Rest-Area Choice Signpost (in-flow grid row below contract pill — zero overlap!) */
.rr-rest-signpost {
  grid-area: rest;
  justify-self: center;
  margin-top: 2px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 16px;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(38, 18, 44, 0.94) 0%, rgba(24, 11, 30, 0.94) 100%);
  border: 1.5px solid rgba(247, 200, 92, 0.78);
  color: #fff8e6;
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.03em;
  box-shadow: 0 10px 28px rgba(18, 8, 22, 0.45);
  pointer-events: none;
  white-space: nowrap;
  z-index: 19;
}

/* Rider-Anchored Score Ticker (floating beside rider's projected screen coordinates!) */
.rr-rider-ticker-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 21;
}

.rr-rider-ticker {
  position: fixed;
  top: 0;
  left: 0;
  opacity: 0;
  white-space: nowrap;
  padding: 5px 12px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 13.5px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  background: linear-gradient(180deg, rgba(38, 17, 45, 0.94) 0%, rgba(24, 10, 30, 0.92) 100%);
  border: 1.5px solid #ffd86b;
  color: #fff8e4;
  text-shadow: 0 1px 2px rgba(14, 6, 18, 0.75);
  box-shadow: 0 6px 18px rgba(18, 8, 22, 0.42);
  pointer-events: none;
  will-change: transform, opacity;
}

.rr-rider-ticker[data-tone="gold"] {
  border-color: #ffe06b;
  color: #fff6cc;
}

.rr-rider-ticker[data-tone="emerald"] {
  background: linear-gradient(180deg, rgba(18, 62, 34, 0.94) 0%, rgba(12, 42, 26, 0.92) 100%);
  border-color: #8df5a8;
  color: #e9ffef;
}

.rr-rider-ticker[data-tone="sky"] {
  background: linear-gradient(180deg, rgba(16, 56, 82, 0.94) 0%, rgba(12, 36, 56, 0.92) 100%);
  border-color: #8ee5ff;
  color: #e8faff;
}

.rr-rider-ticker[data-tone="amber"] {
  background: linear-gradient(180deg, rgba(78, 34, 12, 0.94) 0%, rgba(48, 20, 10, 0.92) 100%);
  border-color: #ffbd59;
  color: #fff2d6;
}

.rr-rider-ticker[data-tone="crimson"] {
  background: linear-gradient(180deg, rgba(96, 18, 26, 0.95) 0%, rgba(52, 10, 18, 0.94) 100%);
  border-color: #ff9c7d;
  color: #fff2ec;
}

/* Progress bar */
.rr-progress-pill {
  min-width: 214px;
  max-width: 280px;
  padding: 6px 13px;
  gap: 8px;
}

.rr-progress-track {
  display: block;
  position: relative;
  flex: 1;
  height: 9px;
  border-radius: 999px;
  background: rgba(102, 71, 46, 0.2);
  overflow: hidden;
}

.rr-progress-fill {
  display: block;
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, #3da04b 0%, #f5ab28 100%);
}

.rr-progress-flag { width: 16px; height: 16px; color: var(--rr-crimson); flex-shrink: 0; }
.rr-progress-text { font-family: var(--rr-font-display); font-size: 12px; font-weight: 900; font-variant-numeric: tabular-nums; color: var(--rr-mocha); white-space: nowrap; }

/* 3-Segment Cracked Boiler Boss Bar */
.rr-boss-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 296px;
  padding: 8px 14px 8px;
  border-radius: 18px;
  background: linear-gradient(180deg, rgba(66, 15, 25, 0.95) 0%, rgba(35, 10, 20, 0.95) 100%);
  border: 2px solid rgba(245, 190, 72, 0.88);
  box-shadow: 0 0 22px rgba(212, 74, 48, 0.42), 0 10px 24px rgba(18, 6, 10, 0.44);
}

.rr-boss-bar.is-vulnerable {
  border-color: #7bf2a5;
  box-shadow: 0 0 26px rgba(96, 232, 152, 0.52), 0 10px 24px rgba(18, 6, 10, 0.44);
}

.rr-boss-bar.is-overtime {
  border-color: #ff6b4a;
  box-shadow: 0 0 26px rgba(255, 86, 54, 0.62), 0 10px 24px rgba(18, 6, 10, 0.44);
}

.rr-boss-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #ffeab0;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.rr-boss-title { display: inline-flex; align-items: center; gap: 5px; }
.rr-boss-title svg { width: 16px; height: 16px; color: #ffd45e; }

.rr-boss-phase {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(255, 214, 118, 0.18);
  border: 1px solid rgba(255, 214, 118, 0.46);
  color: #ffdf8e;
}

.rr-boss-segments {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.rr-boiler-seg {
  position: relative;
  height: 15px;
  border-radius: 5px;
  background: linear-gradient(180deg, #ff7a48 0%, #d8362a 54%, #941b1c 100%);
  border: 1.5px solid #f4c35b;
  box-shadow: inset 0 2px 0 rgba(255, 236, 178, 0.46), 0 0 8px rgba(244, 146, 52, 0.35);
  overflow: hidden;
  transition: background 180ms ease, border-color 180ms ease, opacity 180ms ease;
}

.rr-boiler-seg::before,
.rr-boiler-seg::after {
  content: '';
  position: absolute;
  top: 50%;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(255, 232, 166, 0.72);
  transform: translateY(-50%);
}
.rr-boiler-seg::before { left: 4px; }
.rr-boiler-seg::after { right: 4px; }

.rr-boiler-crack {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  pointer-events: none;
}

.rr-boiler-seg.is-cracked {
  background: linear-gradient(180deg, #3b2429 0%, #241318 100%);
  border-color: rgba(182, 126, 98, 0.42);
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.65);
}

.rr-boiler-seg.is-cracked .rr-boiler-crack {
  opacity: 1;
}

.rr-boss-status {
  align-self: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: #ffeec7;
  background: rgba(255, 232, 180, 0.14);
}

.rr-boss-status.is-vulnerable {
  background: linear-gradient(180deg, #9af7b6 0%, #37b864 100%);
  color: #0b3319;
  box-shadow: 0 0 12px rgba(96, 232, 152, 0.55);
}

.rr-boss-status.is-overtime {
  background: linear-gradient(180deg, #ff9966 0%, #e03a2f 100%);
  color: #fffaf0;
}

/* Bell Cooldown Ring Pill */
.rr-bell-pill {
  position: relative;
  width: 38px;
  height: 38px;
  padding: 0;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  color: #7d4a08;
  box-shadow: 0 5px 14px rgba(34, 18, 20, 0.16), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
}

.rr-bell-pill.is-cooling { color: var(--rr-muted); opacity: 0.85; }
.rr-bell-pill.is-ring { transform: scale(1.08); background: #fff0b8; }

.rr-bell-ring-svg {
  position: absolute;
  inset: -1px;
  width: calc(100% + 2px);
  height: calc(100% + 2px);
  transform: rotate(-90deg);
  pointer-events: none;
}

.rr-bell-ring-bg { fill: none; stroke: rgba(124, 83, 44, 0.18); stroke-width: 2.5; }
.rr-bell-ring-fg { fill: none; stroke: #d9820c; stroke-width: 2.5; stroke-linecap: round; }
.rr-bell-ico { width: 16px; height: 16px; position: relative; z-index: 1; }

.rr-dhop-pill {
  padding: 4px 10px;
  gap: 4px;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  color: #165922;
  background: linear-gradient(180deg, #e5fbd4 0%, #a9e696 100%);
  border-color: rgba(45, 134, 58, 0.5);
}

.rr-dhop-pill svg { width: 15px; height: 15px; }

/* Honest Boost Meter Pill (drains hot amber-crimson while active, 50% threshold notch!) */
.rr-boost-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 5px 16px rgba(34, 18, 20, 0.18), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  color: var(--rr-espresso);
  transition: transform 120ms ease, box-shadow 180ms ease;
}

.rr-boost-btn.is-ready {
  border-color: rgba(230, 138, 14, 0.88);
  box-shadow: 0 0 0 2px rgba(245, 171, 40, 0.34), 0 6px 20px var(--rr-gold-glow);
  animation: rr-boost-glow 1.3s ease-in-out infinite;
}

.rr-boost-btn.is-active {
  background: linear-gradient(180deg, #ffe7c2 0%, #ffba6b 100%);
  border-color: #d94c1a;
  box-shadow: 0 0 22px rgba(235, 96, 36, 0.62);
}

.rr-boost-btn.is-recovering { opacity: 0.72; }

@keyframes rr-boost-glow {
  0%, 100% { box-shadow: 0 0 0 2px rgba(245, 171, 40, 0.28), 0 6px 18px rgba(245, 171, 40, 0.36); }
  50% { box-shadow: 0 0 0 3px rgba(245, 171, 40, 0.56), 0 6px 24px rgba(245, 171, 40, 0.68); }
}

.rr-boost-icon { width: 15px; height: 15px; color: var(--rr-gold-deep); flex-shrink: 0; }
.rr-boost-btn.is-active .rr-boost-icon { color: #b82414; }
.rr-boost-track { display: block; position: relative; width: 68px; height: 9px; border-radius: 999px; background: rgba(102, 71, 46, 0.2); overflow: hidden; }
.rr-boost-fill { display: block; height: 100%; width: 0%; border-radius: 999px; background: linear-gradient(90deg, #4db454 0%, #f5ab28 65%, #ffdf6e 100%); }
.rr-boost-btn.is-active .rr-boost-fill { background: linear-gradient(90deg, #d92626 0%, #f26c1d 55%, #ffd24d 100%); box-shadow: 0 0 10px rgba(242, 92, 29, 0.7); }
.rr-boost-notch { position: absolute; top: 0; bottom: 0; left: 50%; width: 1.5px; background: rgba(44, 29, 17, 0.45); }

.rr-speed-pill { padding: 5px 10px; gap: 4px; }
.rr-speed-val { font-family: var(--rr-font-display); font-size: 14px; font-weight: 900; font-variant-numeric: tabular-nums; color: var(--rr-espresso); }
.rr-speed-unit { font-size: 11px; font-weight: 700; color: var(--rr-muted); }

.rr-icon-group { display: inline-flex; align-items: center; gap: 5px; }
.rr-icon-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  color: var(--rr-espresso);
  box-shadow: 0 5px 14px rgba(34, 18, 20, 0.16), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: transform 100ms ease, background 120ms ease;
}

.rr-icon-btn:hover { background: #fffcf4; transform: translateY(-1px); }
.rr-icon-btn:active { transform: translateY(1px) scale(0.95); }
.rr-icon-btn.is-muted { color: var(--rr-muted); }
.rr-icon-btn svg { width: 17px; height: 17px; }

/* --- STRUCTURED TOAST LANES (ZERO center vanishing-point collision!) --- */
/* 1) Hero Banner Lane (top ~20%, dark plum pill w/ cream text for Boss/Flow/Medal/Stage) */
.rr-hero-toast {
  position: fixed;
  top: 20%;
  left: 50%;
  transform: translate(-50%, 0) scale(0.92);
  opacity: 0;
  white-space: nowrap;
  padding: 8px 20px;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(42, 18, 48, 0.94) 0%, rgba(26, 11, 32, 0.94) 100%);
  border: 1.5px solid rgba(247, 200, 92, 0.82);
  color: #fff7e4;
  font-family: var(--rr-font-display);
  font-size: 15px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  box-shadow: 0 10px 28px rgba(16, 6, 20, 0.44);
  pointer-events: none;
  will-change: transform, opacity;
}

.rr-hero-toast[data-tone="crimson"] {
  background: linear-gradient(180deg, rgba(96, 18, 28, 0.95) 0%, rgba(46, 10, 20, 0.95) 100%);
  border-color: #ff9c78;
}

.rr-hero-toast[data-tone="emerald"] {
  background: linear-gradient(180deg, rgba(24, 72, 42, 0.95) 0%, rgba(16, 42, 32, 0.95) 100%);
  border-color: #9af7b6;
}

.rr-hero-toast[data-tone="gold"] {
  background: linear-gradient(180deg, rgba(56, 28, 12, 0.95) 0%, rgba(34, 16, 28, 0.95) 100%);
  border-color: #ffe078;
}

/* 2) Two Calm Right-Edge Minor Lanes (44px spacing, merged repeats, never over center!) */
.rr-minor-toasts {
  position: fixed;
  top: max(70px, calc(env(safe-area-inset-top) + 60px));
  right: max(14px, env(safe-area-inset-right));
  width: 248px;
  height: 110px;
  pointer-events: none;
  overflow: visible;
}

.rr-minor-toast {
  position: absolute;
  right: 0;
  top: 0;
  opacity: 0;
  white-space: nowrap;
  padding: 7px 14px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.03em;
  border: 1.5px solid rgba(255, 255, 255, 0.72);
  box-shadow: 0 6px 18px rgba(24, 12, 26, 0.24);
  pointer-events: none;
  will-change: transform, opacity;
}

.rr-minor-toast[data-tone="gold"] { background: linear-gradient(180deg, #fff2b6 0%, #f7b733 100%); color: #4f2600; }
.rr-minor-toast[data-tone="green"] { background: linear-gradient(180deg, #dcf8c8 0%, #68c65c 100%); color: #15401a; }
.rr-minor-toast[data-tone="amber"] { background: linear-gradient(180deg, #ffe5b4 0%, #f39c38 100%); color: #4c2100; }
.rr-minor-toast[data-tone="rose"] { background: linear-gradient(180deg, #ffe2cf 0%, #f59467 100%); color: #571908; }
.rr-minor-toast[data-tone="sky"] { background: linear-gradient(180deg, #e1f5ff 0%, #7bc7eb 100%); color: #123c54; }
.rr-minor-toast[data-tone="crimson"] { background: linear-gradient(180deg, #ffd4cf 0%, #e5594c 100%); color: #4b0c07; }

/* Stage 1 Non-Blocking Contextual Onboarding Prompt (tucked bottom-left on desktop so bike tyre contact stays 100% clear!) */
.rr-onboarding {
  position: fixed;
  left: max(22px, env(safe-area-inset-left));
  bottom: max(18px, calc(env(safe-area-inset-bottom) + 14px));
  transform: none;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 8px 16px;
  border-radius: 999px;
  background: rgba(34, 16, 40, 0.88);
  border: 1.5px solid rgba(247, 200, 92, 0.62);
  color: #fff8ea;
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 800;
  box-shadow: 0 10px 26px rgba(18, 8, 22, 0.4);
  pointer-events: none;
  white-space: nowrap;
}

.rr-onboarding kbd {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 7px;
  background: linear-gradient(180deg, #fff9ec 0%, #f2dfb8 100%);
  color: var(--rr-plum-solid);
  font-size: 12px;
  font-weight: 900;
  box-shadow: 0 2px 0 rgba(20, 9, 24, 0.45);
}

/* --- MODALS: PAUSE & GAME OVER --- */
.rr-modal-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(24, 12, 28, 0.44);
  backdrop-filter: blur(5px);
  -webkit-backdrop-filter: blur(5px);
  pointer-events: auto;
}

/* RIGHT-DOCKED VICTORY OVERLAY (NO full-screen backdrop blur! Celebrating frog stays crisp on left!) */
.rr-victory-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: max(16px, env(safe-area-inset-top)) max(22px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) 16px;
  background: linear-gradient(
    90deg,
    rgba(24, 12, 28, 0) 0%,
    rgba(24, 12, 28, 0) 52%,
    rgba(24, 12, 28, 0.28) 100%
  );
  pointer-events: none;
}

.rr-victory-card {
  pointer-events: auto;
  width: min(420px, calc(100vw - 28px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border-strong);
  border-radius: 26px;
  padding: 20px 20px 18px;
  text-align: center;
  box-shadow: 0 24px 54px rgba(20, 10, 24, 0.4), inset 0 2px 0 rgba(255, 255, 255, 0.95);
}

.rr-card {
  width: min(376px, calc(100vw - 28px));
  max-height: calc(100vh - 24px);
  overflow-y: auto;
  background: var(--rr-cream-solid);
  border: 1.5px solid var(--rr-border-strong);
  border-radius: 26px;
  padding: 22px 22px 20px;
  text-align: center;
  box-shadow: 0 24px 54px rgba(20, 10, 24, 0.4), inset 0 2px 0 rgba(255, 255, 255, 0.95);
}

.rr-card-wide {
  width: min(444px, calc(100vw - 28px));
}

.rr-card-title {
  font-family: var(--rr-font-display);
  font-size: 25px;
  font-weight: 900;
  letter-spacing: -0.01em;
  color: var(--rr-espresso);
}

.rr-card-sub {
  margin-top: 3px;
  font-size: 13px;
  font-weight: 600;
  color: var(--rr-mocha);
}

.rr-stack {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 16px;
}

.rr-newbest-ribbon {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  padding: 4px 13px;
  border-radius: 999px;
  background: linear-gradient(180deg, #ffdf6d 0%, #f09719 100%);
  color: #4d2200;
  font-family: var(--rr-font-display);
  font-size: 11.5px;
  font-weight: 900;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  box-shadow: 0 4px 14px rgba(240, 151, 25, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.72);
}

.rr-newbest-ribbon svg { width: 13px; height: 13px; }

.rr-victory-stars {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin: 8px 0 4px;
}

.rr-vstar {
  width: 40px;
  height: 40px;
  color: rgba(140, 107, 77, 0.25);
  transform: scale(0.92);
}

.rr-vstar svg {
  width: 100%;
  height: 100%;
  fill: currentColor;
  stroke: rgba(124, 83, 44, 0.42);
  stroke-width: 1.2;
}

.rr-vstar.is-earned {
  color: #f7b824;
  filter: drop-shadow(0 4px 10px rgba(235, 148, 16, 0.55));
  animation: rr-star-pop 460ms cubic-bezier(0.2, 1.6, 0.36, 1) forwards;
}

.rr-vstar.is-earned svg { stroke: #a15a02; }
.rr-vstar:nth-child(2).is-earned { animation-delay: 140ms; transform: scale(1.1); }
.rr-vstar:nth-child(3).is-earned { animation-delay: 280ms; }

@keyframes rr-star-pop {
  0% { opacity: 0.2; transform: scale(0.45) rotate(-18deg); }
  65% { opacity: 1; transform: scale(1.16) rotate(6deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}

/* Victory Star Progress Bar w/ 2★ & 3★ Tick Marks */
.rr-star-prog-wrap {
  margin: 6px 0 8px;
  text-align: left;
}

.rr-star-prog-track {
  position: relative;
  width: 100%;
  height: 10px;
  border-radius: 999px;
  background: rgba(124, 83, 44, 0.18);
  overflow: visible;
}

.rr-star-prog-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, #3da04b 0%, #f5ab28 70%, #ffdf6e 100%);
  transition: width 260ms ease;
}

.rr-star-tick {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  background: var(--rr-espresso);
  border-radius: 2px;
}

.rr-star-tick-lbl {
  position: absolute;
  top: 14px;
  transform: translateX(-50%);
  font-family: var(--rr-font-display);
  font-size: 10.5px;
  font-weight: 900;
  color: var(--rr-mocha);
  white-space: nowrap;
}

.rr-star-tick[data-ui="vic-tick-3"],
.rr-star-tick[data-ui="go-tick-3"] {
  transform: translateX(-2px);
}

.rr-star-tick[data-ui="vic-tick-3"] .rr-star-tick-lbl,
.rr-star-tick[data-ui="go-tick-3"] .rr-star-tick-lbl {
  transform: translateX(-100%);
}

.rr-vic-badges {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.rr-vic-badges .rr-vic-medal-row {
  margin-top: 0;
}

.rr-star-target-line {
  margin-top: 22px;
  text-align: center;
  font-family: var(--rr-font-display);
  font-size: 12.5px;
  font-weight: 900;
  color: var(--rr-espresso);
}

.rr-star-target-line.is-perfect {
  color: var(--rr-leaf-deep);
}

.rr-vic-medal-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 6px;
  padding: 5px 12px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 800;
  color: var(--rr-mocha);
  background: rgba(124, 83, 44, 0.1);
  border: 1px solid rgba(124, 83, 44, 0.24);
}

.rr-vic-medal-row svg { width: 15px; height: 15px; flex-shrink: 0; }

.rr-vic-medal-row.is-earned {
  color: #5b2e00;
  background: linear-gradient(180deg, #fff1b8 0%, #f7c148 100%);
  border-color: rgba(184, 108, 8, 0.56);
}

.rr-final-score-box {
  margin-top: 8px;
  padding: 10px 14px;
  border-radius: 16px;
  background: linear-gradient(180deg, #fff3d6 0%, #fae6ba 100%);
  border: 1px solid rgba(217, 119, 12, 0.26);
}

.rr-final-score-val {
  font-family: var(--rr-font-display);
  font-size: 34px;
  font-weight: 900;
  line-height: 1.04;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-final-best-line {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 700;
  color: var(--rr-mocha);
  font-variant-numeric: tabular-nums;
}

.rr-ledger-box {
  margin-top: 9px;
  padding: 8px 11px;
  border-radius: 13px;
  background: rgba(242, 228, 202, 0.72);
  border: 1px solid rgba(124, 83, 44, 0.2);
  font-family: var(--rr-font-display);
  font-size: 12.5px;
  font-weight: 800;
  color: var(--rr-espresso);
  font-variant-numeric: tabular-nums;
}

.rr-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin-top: 9px;
}

.rr-summary-grid-3 {
  grid-template-columns: repeat(3, 1fr);
}

.rr-summary-tile {
  padding: 8px 9px;
  border-radius: 13px;
  background: rgba(242, 228, 202, 0.65);
  border: 1px solid rgba(124, 83, 44, 0.16);
}

.rr-summary-num {
  font-family: var(--rr-font-display);
  font-size: 18px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-summary-lbl {
  margin-top: 1px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--rr-muted);
}

.rr-gameover-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

/* --- CINEMA MODE MINI-BAR --- */
.rr-cinema-bar {
  position: fixed;
  left: max(18px, env(safe-area-inset-left));
  bottom: max(18px, env(safe-area-inset-bottom));
  pointer-events: auto;
}

.rr-cinema-play-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 18px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 800;
  color: var(--rr-espresso);
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 8px 22px rgba(22, 12, 24, 0.28), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.rr-cinema-play-btn:hover { background: #fffdf5; transform: translateY(-1px); }
.rr-cinema-play-btn svg { width: 15px; height: 15px; color: var(--rr-leaf-deep); }

/* --- MOBILE / TOUCH CONTROLS (>= 44px touch targets + Trick/Wave button!) --- */
.rr-touch {
  display: none;
  position: fixed;
  left: max(10px, env(safe-area-inset-left));
  right: max(10px, env(safe-area-inset-right));
  bottom: max(12px, env(safe-area-inset-bottom));
  justify-content: space-between;
  align-items: flex-end;
  pointer-events: none;
}

.rr-touch-steer,
.rr-touch-actions {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
}

.rr-touch-pad {
  min-width: 52px;
  min-height: 52px;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  background: rgba(255, 248, 234, 0.84);
  border: 1.5px solid rgba(124, 83, 44, 0.36);
  color: var(--rr-espresso);
  box-shadow: 0 6px 18px rgba(24, 12, 26, 0.28), inset 0 1.5px 0 rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  transition: transform 80ms ease, background 100ms ease;
}

.rr-touch-pad.is-pressed,
.rr-touch-pad:active { transform: scale(0.92); background: rgba(255, 242, 206, 0.96); }
.rr-touch-pad svg { width: 21px; height: 21px; }

.rr-touch-mini {
  min-width: 46px;
  min-height: 46px;
  width: 46px;
  height: 46px;
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.rr-touch-mini svg { width: 17px; height: 17px; }

.rr-touch-trick {
  background: linear-gradient(180deg, rgba(64, 28, 76, 0.92) 0%, rgba(36, 15, 44, 0.94) 100%);
  border-color: rgba(255, 214, 114, 0.72);
  color: #fff6de;
}
.rr-touch-trick svg { color: #ffe07d; }
.rr-touch-pad.rr-touch-trick.is-pressed,
.rr-touch-pad.rr-touch-trick:active {
  background: linear-gradient(180deg, #4f1e61 0%, #260d32 100%);
  border-color: #ffe388;
  color: #fff8e4;
  box-shadow: 0 0 16px rgba(255, 214, 114, 0.52), inset 0 1.5px 0 rgba(255, 245, 210, 0.34);
}
.rr-touch-pad.rr-touch-trick.is-pressed svg,
.rr-touch-pad.rr-touch-trick:active svg { color: #ffe488; }
.rr-touch-pad.rr-touch-trick.is-perfect-window,
.rr-touch-pad.rr-touch-trick.is-perfect-window.is-pressed,
.rr-touch-pad.rr-touch-trick.is-perfect-window:active {
  background: linear-gradient(180deg, #fff6b8 0%, #f5b828 100%);
  border-color: #fffef0;
  color: #3d1c00;
  box-shadow: 0 0 22px rgba(255, 214, 62, 0.95);
}
.rr-touch-pad.rr-touch-trick.is-perfect-window svg { color: #7d3d00; }

.rr-touch-boost.is-ready {
  background: linear-gradient(180deg, rgba(255, 241, 184, 0.95) 0%, rgba(246, 179, 46, 0.94) 100%);
  border-color: rgba(202, 108, 8, 0.78);
  color: #4f2300;
  box-shadow: 0 0 18px rgba(245, 171, 40, 0.62);
}

.rr-touch-hop {
  min-width: 58px;
  min-height: 58px;
  width: 58px;
  height: 58px;
  background: linear-gradient(180deg, rgba(84, 187, 88, 0.94) 0%, rgba(38, 130, 54, 0.94) 100%);
  border: 1.5px solid rgba(255, 245, 208, 0.72);
  color: #fffdf4;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.rr-touch-hop svg { width: 20px; height: 20px; }
.rr-touch-pad.rr-touch-hop.is-pressed,
.rr-touch-pad.rr-touch-hop:active {
  background: linear-gradient(180deg, #3c9d46 0%, #1d692a 100%);
  border-color: #fff8d6;
  color: #fffdf4;
}
.rr-touch-bell.is-ring { transform: scale(1.08); background: #fff0b3; }

@media (max-width: 820px), (pointer: coarse) {
  .rr-touch { display: flex; }
}

/* --- RESPONSIVE MOBILE (390x844 tuned, >= 44px touch targets, zero overflow!) --- */
@media (max-width: 820px) {
  .rr-title {
    padding: max(12px, env(safe-area-inset-top)) 14px max(16px, env(safe-area-inset-bottom));
    background: linear-gradient(
      180deg,
      rgba(24, 12, 28, 0.34) 0%,
      rgba(24, 12, 28, 0) 32%,
      rgba(24, 12, 28, 0) 64%,
      rgba(24, 12, 28, 0.44) 100%
    );
  }

  .rr-title-topbar {
    justify-content: space-between;
  }

  .rr-title-main {
    flex: 1;
    min-height: 0;
    width: 100%;
    margin: 0;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .rr-title-emblem-wrap {
    width: min(334px, 94%);
    margin-left: 0;
    margin-top: 2px;
  }

  .rr-title-actions {
    width: min(362px, 100%);
    gap: 8px;
  }

  .rr-title-pills {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 7px;
  }

  .rr-keybar { display: none; }

  /* Stage Select mobile compact layout */
  .rr-levels-overlay { padding: 10px; }
  .rr-levels-shell {
    width: 100%;
    max-height: calc(100vh - 20px);
    padding: 12px;
    gap: 8px;
    border-radius: 20px;
  }
  .rr-levels-title { font-size: 18px; }
  .rr-levels-sub, .rr-tour-route-rail { display: none; }
  .rr-levels-grid { grid-template-columns: 1fr; gap: 8px; }
  .rr-postcard-banner { height: 52px; }
  .rr-endless-card .rr-postcard-banner { height: 42px; }
  .rr-postcard-body { padding: 7px 10px 8px; gap: 4px; }
  .rr-postcard-name { font-size: 14px; }
  .rr-postcard-sub { display: none; }

  /* Garage mobile ergonomic bottom sheet (keeps upper 48% clear for 3D bike!) */
  .rr-garage-overlay {
    align-items: flex-end;
    justify-content: center;
    padding: 8px 8px max(8px, env(safe-area-inset-bottom));
    background: linear-gradient(180deg, rgba(24, 12, 28, 0) 0%, rgba(24, 12, 28, 0.24) 52%, rgba(24, 12, 28, 0.45) 100%);
  }
  .rr-garage-panel {
    width: 100%;
    max-height: 55vh;
    padding: 8px 10px;
    gap: 5px;
    border-radius: 20px;
  }
  .rr-garage-title { font-size: 16px; }
  .rr-garage-section-lbl { font-size: 10px; margin-bottom: 3px; }
  .rr-upgrade-list { gap: 4px; }
  .rr-upgrade-row { grid-template-columns: 28px 1fr auto; gap: 6px; padding: 3px 6px; border-radius: 10px; }
  .rr-upgrade-ico { width: 28px; height: 28px; border-radius: 8px; }
  .rr-upgrade-ico svg { width: 15px; height: 15px; }
  .rr-upgrade-name { font-size: 12px; }
  .rr-stat-bar-track { height: 5px; margin-top: 2px; }
  .rr-upgrade-desc { font-size: 10.5px; margin-top: 2px; line-height: 1.2; }
  .rr-upgrade-perk { font-size: 9.5px; margin-top: 1px; line-height: 1.18; }
  .rr-buy-btn { min-width: 62px; min-height: 44px; padding: 5px 8px; font-size: 12px; }
  .rr-paint-btn { min-height: 44px; padding: 3px 2px; gap: 1px; }
  .rr-swatch { width: 17px; height: 17px; }
  .rr-paint-name { font-size: 10px; }
  .rr-paint-tag { font-size: 9.5px; }
  .rr-garage-foot .rr-btn-primary,
  .rr-garage-foot .rr-btn-secondary { min-height: 44px; padding: 8px 12px; font-size: 13.5px; }

  /* Victory mobile bottom dock (keeps waving frog visible above!) */
  .rr-victory-overlay {
    align-items: flex-end;
    justify-content: center;
    padding: 10px 10px max(10px, env(safe-area-inset-bottom));
    background: linear-gradient(180deg, rgba(24, 12, 28, 0) 0%, rgba(24, 12, 28, 0) 38%, rgba(24, 12, 28, 0.36) 100%);
  }
  .rr-victory-card {
    width: 100%;
    max-height: 62vh;
    padding: 14px 14px 13px;
    border-radius: 22px;
  }

  /* Playing HUD mobile compact grid — EVERY interactive button >= 44px, zero overlap! */
  .rr-hud-top {
    top: max(8px, env(safe-area-inset-top));
    left: max(6px, env(safe-area-inset-left));
    right: max(6px, env(safe-area-inset-right));
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "left icons"
      "center meters"
      "rest rest";
    align-items: center;
    gap: 6px;
  }
  .rr-hud-left { grid-area: left; gap: 4px; flex-wrap: wrap; }
  .rr-hud-right { display: contents; }
  .rr-icon-group { grid-area: icons; justify-self: end; gap: 4px; }
  .rr-hud-center { grid-area: center; justify-self: start; width: 100%; flex-direction: column; align-items: flex-start; gap: 5px; }
  .rr-hud-meters { grid-area: meters; justify-self: end; gap: 4px; flex-wrap: nowrap; }
  .rr-pill { min-height: 34px; padding: 4px 8px; gap: 4px; }
  .rr-hearts { padding: 4px 6px; gap: 2px; }
  .rr-heart { width: 14px; height: 14px; }
  .rr-heart svg { width: 14px; height: 14px; }
  .rr-score-label-desktop { display: none; }
  .rr-score-label-mobile { display: inline; font-size: 10px; }
  .rr-score-val { font-size: 14px; }
  .rr-speed-pill, .rr-bell-pill { display: none; }
  .rr-boost-btn { min-height: 44px; min-width: 64px; padding: 4px 8px; }
  .rr-boost-track { width: 34px; height: 8px; }
  .rr-icon-btn { width: 44px; height: 44px; }
  .rr-icon-btn svg { width: 18px; height: 18px; }
  .rr-progress-pill { min-width: 118px; max-width: 180px; width: auto; padding: 4px 8px; }
  .rr-mastery-pill { padding: 3px 7px; font-size: 11px; gap: 3px; }
  .rr-mastery-pill svg { width: 12px; height: 12px; }
  .rr-contract-pill { padding: 3px 8px; font-size: 11px; gap: 4px; max-width: 100%; white-space: normal; }
  .rr-rest-signpost { margin-top: 2px; font-size: 11.5px; padding: 6px 12px; max-width: calc(100vw - 16px); }
  .rr-flow-fam { width: 13px; height: 13px; }
  .rr-flow-fam svg { width: 9.5px; height: 9.5px; }
  .rr-od-diamond, .rr-od-diamond svg { width: 8.5px; height: 8.5px; }
  .rr-rider-ticker { font-size: 12px; padding: 4px 10px; }
  .rr-split-delta { font-size: 10.5px; padding: 1.5px 7px; }
  .rr-boss-bar { min-width: 214px; width: 100%; padding: 5px 9px; }
  .rr-coin-pill { min-height: 34px; padding: 4px 7px 4px 5px; font-size: 12px; }
  .rr-coin-pill svg { width: 14px; height: 14px; }
  .rr-shield-pill { padding: 3px 6px 3px 5px; font-size: 10.5px; }
  .rr-minor-toasts { top: max(112px, calc(env(safe-area-inset-top) + 104px)); right: 8px; width: 204px; }
  .rr-minor-toast { font-size: 12px; padding: 5px 11px; }
  .rr-hero-toast { top: 24%; font-size: 13px; padding: 7px 14px; }
  .rr-trick-chip { top: max(112px, calc(env(safe-area-inset-top) + 104px)); left: 8px; font-size: 12px; padding: 5px 11px; }
  .rr-onboarding { left: 50%; transform: translateX(-50%); bottom: max(84px, calc(env(safe-area-inset-bottom) + 78px)); font-size: 12px; padding: 7px 13px; }
  .rr-summary-grid-3 { grid-template-columns: repeat(2, 1fr); }
}

@media (prefers-reduced-motion: reduce) {
  .rr-heart.is-lost,
  .rr-heart.is-healed,
  .rr-score-pill.is-bump,
  .rr-coin-pill.is-bump,
  .rr-combo-pill.is-pop,
  .rr-boost-btn.is-ready,
  .rr-combo-pill.is-overdrive,
  .rr-upgrade-dot,
  .rr-vstar.is-earned {
    animation: none !important;
  }
  .rr-stage-intro,
  .rr-btn-primary,
  .rr-postcard,
  .rr-upgrade-row {
    transition: none !important;
  }
}
`;

function formatInt(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

function formatCompactScore(n: number): string {
  if (n >= 1000) {
    const k = n / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return formatInt(n);
}

function blurTarget(e: Event): void {
  const el = e.currentTarget as HTMLElement | null;
  el?.blur();
}

function buildStarsHtml(earned: number, cls: string): string {
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += `<span class="${cls}${i < earned ? ' is-earned' : ''}">${STAR_SVG}</span>`;
  }
  return out;
}

function buildLevelCardHtml(level: LevelConfig): string {
  const isEndless = level.id === 'endless';
  const enemyBadges = isEndless
    ? `<span class="rr-enemy-chip">All 4 Districts</span><span class="rr-enemy-chip">All Enemies</span>`
    : level.enabledEnemies
        .map((k) => `<span class="rr-enemy-chip">${ENEMY_LABELS[k]}</span>`)
        .join('') +
      (level.hasBoss ? `<span class="rr-enemy-chip is-boss">BOSS</span>` : '');

  const starTargetsText = isEndless
    ? ''
    : `★★ ${formatCompactScore(level.starThresholds[1])} · ★★★ ${formatCompactScore(level.starThresholds[2])}`;

  return `
    <button
      type="button"
      class="rr-postcard${isEndless ? ' rr-endless-card' : ''}"
      data-ui="level-card-${level.id}"
      data-level-id="${level.id}"
    >
      <div class="rr-postcard-banner">
        ${buildPostcardArtSvg(level.id)}
        <div class="rr-postcard-overlay-bar">
          <span class="rr-postcard-badge">${isEndless ? INFINITY_SVG : ''}${level.badge}</span>
          <span class="rr-postcard-dist">${isEndless ? 'Endless Loop' : `${level.goalDistance} m`}</span>
        </div>
      </div>
      <div class="rr-postcard-body">
        <div class="rr-postcard-head">
          <div>
            <div class="rr-postcard-name">${level.name}</div>
            <div class="rr-postcard-sub">${level.subtitle}</div>
          </div>
          ${isEndless ? '' : `<div class="rr-stars-row" data-level-stars="${level.id}">${buildStarsHtml(0, 'rr-star')}</div>`}
        </div>
        <div class="rr-postcard-meta-row">
          ${isEndless ? `<span class="rr-star-targets" data-level-endless-meta="${level.id}">Best Dist: — · Best Tour: —</span>` : `<span class="rr-star-targets">${starTargetsText}</span>`}
          <span class="rr-medal-chip" data-level-medal="${level.id}" title="${level.medalDesc}">${MEDAL_SVG}<span>${level.medalTitle}</span></span>
        </div>
        <div class="rr-enemy-badges">${enemyBadges}</div>
        <div class="rr-postcard-foot">
          <span class="rr-postcard-best" data-level-best="${level.id}">Best: —</span>
          <span class="rr-postcard-cta" data-level-cta="${level.id}">${PLAY_SVG}<span>Ride</span></span>
        </div>
      </div>
    </button>
  `;
}

function buildUpgradeRowHtml(key: BikeUpgradeKey): string {
  const def = UPGRADE_DEFS[key];
  const bars = UPGRADE_BAR_STEPS[key];
  return `
    <div class="rr-upgrade-row" data-upgrade-row="${key}">
      <div class="rr-upgrade-ico">${UPGRADE_ICONS[key]}</div>
      <div class="rr-upgrade-meta">
        <div class="rr-upgrade-top">
          <span class="rr-upgrade-name">${def.name}</span>
          <span class="rr-upgrade-tier" data-upgrade-tier="${key}">L0/3</span>
          <span class="rr-rec-pill rr-hidden" data-upgrade-rec="${key}">Recommended</span>
        </div>
        <div class="rr-stat-bar-track" aria-hidden="true">
          <div class="rr-stat-bar-after" data-upgrade-after="${key}" style="width:${Math.round(bars[1] * 100)}%"></div>
          <div class="rr-stat-bar-before" data-upgrade-before="${key}" style="width:${Math.round(bars[0] * 100)}%"></div>
        </div>
        <div class="rr-upgrade-desc" data-upgrade-desc="${key}">L1: ${def.tierDeltas[0]}</div>
        <div class="rr-upgrade-perk" data-upgrade-perk="${key}">Base: ${def.milestonePerks[0]}</div>
      </div>
      <button type="button" class="rr-buy-btn" data-ui="upgrade-buy-${key}" data-upgrade-buy="${key}">
        ${COIN_SVG}<span>${def.costs[0]}</span>
      </button>
    </div>
  `;
}

function buildPaintSwatchHtml(id: BikePaintId): string {
  const def = PAINT_DEFS[id];
  const shortName = id === 'mint' ? 'Mint' : id === 'crimson' ? 'Crimson' : id === 'royal' ? 'Royal' : 'Gold';
  return `
    <button type="button" class="rr-paint-btn" data-ui="paint-${id}" data-paint-id="${id}">
      <span class="rr-swatch" style="background:radial-gradient(circle at 32% 28%, ${def.accent} 0%, ${def.swatch} 52%, ${def.color} 100%)"></span>
      <span class="rr-paint-name">${shortName}</span>
      <span class="rr-paint-tag" data-paint-tag="${id}">${def.cost === 0 ? 'Free' : `${def.cost}`}</span>
    </button>
  `;
}

export function createGameUI(callbacks: GameUICallbacks): GameUIController {
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-ribbit-ui', '1');
  styleEl.textContent = UI_CSS;
  document.head.appendChild(styleEl);

  const root = document.createElement('div');
  root.className = 'rr-root';
  root.setAttribute('data-ui', 'root');

  const ringRadius = 9.5;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const bellRingRadius = 17.5;
  const bellRingCirc = 2 * Math.PI * bellRingRadius;

  let heartHtml = '';
  for (let i = 0; i < MAX_RENDERED_HEARTS; i++) {
    heartHtml += `<span class="rr-heart${i >= 3 ? ' rr-hidden' : ''}" data-heart="${i}">${HEART_SVG}</span>`;
  }

  let boilerSegHtml = '';
  for (let i = 0; i < BOSS_SEGMENTS; i++) {
    boilerSegHtml += `<div class="rr-boiler-seg" data-boiler-seg="${i}">${CRACK_SVG}</div>`;
  }

  const flowFamiliesHtml = SKILL_FAMILIES.map(
    (fam) =>
      `<span class="rr-flow-fam" data-flow-family="${fam}" title="${FLOW_FAMILY_LABELS[fam]}" aria-label="${FLOW_FAMILY_LABELS[fam]}">${FLOW_FAMILY_SVGS[fam]}</span>`
  ).join('');

  let overdrivePipsHtml = '';
  for (let i = 0; i < OVERDRIVE_PIP_COUNT; i++) {
    overdrivePipsHtml += `<span class="rr-od-diamond" data-od-pip="${i}">${OVERDRIVE_DIAMOND_SVG}</span>`;
  }

  const levelCardsHtml =
    CAMPAIGN_LEVELS.map(buildLevelCardHtml).join('') + buildLevelCardHtml(ENDLESS_LEVEL);
  const upgradeRowsHtml = UPGRADE_KEYS.map(buildUpgradeRowHtml).join('');
  const paintSwatchesHtml = PAINT_IDS.map(buildPaintSwatchHtml).join('');

  root.innerHTML = `
    <div class="rr-flash" data-ui="hit-flash"></div>
    <div class="rr-boost-vignette" data-ui="boost-vignette"></div>

    <!-- TITLE SCREEN (Inline-SVG Grand Tour Emblem — ZERO opaque cream card!) -->
    <section class="rr-title" data-ui="title-overlay" aria-label="Ribbit Ride Title">
      <div class="rr-title-topbar">
        <div class="rr-best-badge rr-hidden" data-ui="title-best">
          ${TROPHY_SVG}
          <span>BEST <strong data-ui="title-best-val">0</strong></span>
        </div>
        <div class="rr-coin-pill" data-ui="title-coins">
          ${COIN_SVG}<span data-ui="title-coins-val">0</span>
        </div>
      </div>

      <div class="rr-title-main">
        <div class="rr-title-emblem-wrap" data-ui="title-emblem">${TITLE_EMBLEM_SVG}</div>
        <div class="rr-title-actions">
          <button type="button" class="rr-btn-primary rr-title-play-btn" data-ui="btn-play">
            ${PLAY_SVG}
            <span>PLAY CAMPAIGN</span>
            <span class="rr-title-play-meta" data-ui="title-stage-pill">S1</span>
          </button>
          <div class="rr-title-pills">
            <button type="button" class="rr-title-pill-btn" data-ui="btn-levels">
              ${MAP_SVG}<span>STAGES</span>
            </button>
            <button type="button" class="rr-title-pill-btn is-workshop rr-dot-host" data-ui="btn-garage">
              ${WRENCH_SVG}<span>WORKSHOP</span>
              <span class="rr-upgrade-dot rr-hidden" data-ui="title-garage-dot" aria-label="Upgrade available"></span>
            </button>
            <button type="button" class="rr-title-pill-btn" data-ui="btn-endless">
              ${INFINITY_SVG}<span>ENDLESS</span>
            </button>
            <button type="button" class="rr-title-pill-btn" data-ui="btn-watch-cinema">
              ${FILM_SVG}<span>CINEMA</span>
            </button>
          </div>
        </div>
      </div>

      <div class="rr-keybar" data-ui="title-keybar" aria-hidden="true">
        <span><kbd>←</kbd><kbd>→</kbd>Steer &amp; Carve</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>Space</kbd>Hop</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>B</kbd>Bell</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>Shift</kbd>Boost</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>F</kbd>Trick / Hold</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>R</kbd>Restart</span>
      </div>
    </section>

    <!-- GRAND TOUR STAGE SELECT -->
    <section class="rr-levels-overlay rr-hidden" data-ui="levels-overlay" role="dialog" aria-modal="true" aria-label="Grand Tour Stage Select">
      <div class="rr-levels-shell">
        <div class="rr-levels-header">
          <div class="rr-levels-header-left">
            <button type="button" class="rr-back-pill" data-ui="btn-levels-back">${BACK_SVG}<span>Back</span></button>
            <div>
              <h2 class="rr-levels-title">Grand Tour Stages</h2>
              <p class="rr-levels-sub">Illustrated Parisian districts, Stage Medals &amp; Baron Bullfrog's Finale</p>
            </div>
          </div>
          <div class="rr-levels-header-right">
            <div class="rr-coin-pill" data-ui="levels-coins">
              ${COIN_SVG}<span data-ui="levels-coins-val">0</span>
            </div>
            <button type="button" class="rr-btn-gold rr-btn-compact rr-dot-host" data-ui="btn-levels-garage" style="width:auto">
              ${WRENCH_SVG}<span>Workshop</span>
              <span class="rr-upgrade-dot rr-hidden" data-ui="levels-garage-dot"></span>
            </button>
          </div>
        </div>

        <div class="rr-tour-route-rail" aria-hidden="true">
          <span class="rr-tour-stop"><span class="rr-tour-stop-dot"></span>S1 Bakery</span>
          <span>———▸</span>
          <span class="rr-tour-stop"><span class="rr-tour-stop-dot"></span>S2 Canal Market</span>
          <span>———▸</span>
          <span class="rr-tour-stop"><span class="rr-tour-stop-dot"></span>S3 Rainy Twilight</span>
          <span>———▸</span>
          <span class="rr-tour-stop"><span class="rr-tour-stop-dot"></span>S4 Carnival Boss</span>
        </div>

        <div class="rr-levels-grid">${levelCardsHtml}</div>
      </div>
    </section>

    <!-- LIVE 3D BIKE WORKSHOP / GARAGE -->
    <section class="rr-garage-overlay rr-hidden" data-ui="garage-overlay" role="dialog" aria-modal="false" aria-label="Bike Workshop">
      <div class="rr-garage-panel" data-ui="garage-panel">
        <div class="rr-garage-head">
          <div class="rr-garage-title">${WRENCH_SVG}<span>Bike Workshop</span></div>
          <div class="rr-coin-pill" data-ui="garage-coins">
            ${COIN_SVG}<span data-ui="garage-coins-val">0</span>
          </div>
        </div>

        <div>
          <div class="rr-garage-section-lbl">Performance Parts (<span class="rr-hint-fine">Hover to inspect</span><span class="rr-hint-coarse">Tap to inspect</span>)</div>
          <div class="rr-upgrade-list" data-ui="garage-upgrade-list">${upgradeRowsHtml}</div>
        </div>

        <div>
          <div class="rr-garage-section-lbl">Frame Paint</div>
          <div class="rr-paint-grid" data-ui="garage-paint-grid">${paintSwatchesHtml}</div>
        </div>

        <div class="rr-garage-foot">
          <button type="button" class="rr-btn-secondary" data-ui="btn-garage-back">${BACK_SVG}<span>BACK</span></button>
          <button type="button" class="rr-btn-primary" data-ui="btn-garage-ride">${PLAY_SVG}<span>RIDE!</span></button>
        </div>
      </div>
    </section>

    <!-- IN-GAME HUD -->
    <div class="rr-hud rr-hidden" data-ui="hud">
      <!-- 2.2s Skippable Cinematic Stage Intro Banner -->
      <div class="rr-stage-intro rr-hidden" data-ui="stage-intro">
        <div class="rr-letterbox-bar rr-letterbox-top"></div>
        <div class="rr-letterbox-bar rr-letterbox-bottom"></div>
        <div class="rr-intro-banner" data-ui="stage-intro-banner" role="button" tabindex="0" aria-label="Skip stage intro">
          <div class="rr-intro-kicker" data-ui="stage-intro-kicker">STAGE 1</div>
          <div class="rr-intro-title" data-ui="stage-intro-title">SUNLIT BAKERY BOULEVARD</div>
          <div class="rr-intro-rule"></div>
          <div class="rr-intro-medal">${MEDAL_SVG}<span data-ui="stage-intro-medal">Medal: Land 4 aerial tricks</span></div>
          <div class="rr-intro-skip">Controls Live · Click to Skip</div>
        </div>
      </div>

      <div class="rr-hud-top" data-ui="hud-top">
        <div class="rr-hud-left">
          <div class="rr-pill rr-hearts" data-ui="hud-hearts" aria-label="Hearts">${heartHtml}</div>
          <div class="rr-pill rr-shield-pill rr-hidden" data-ui="hud-shield">
            ${SHIELD_SVG}<span data-ui="hud-shield-val">READY</span>
          </div>
          <div class="rr-score-wrap">
            <div class="rr-pill rr-score-pill" data-ui="hud-score-pill">
              <span class="rr-stat-label rr-score-label-desktop">Score</span>
              <span class="rr-stat-label rr-score-label-mobile">PTS</span>
              <span class="rr-score-val" data-ui="hud-score">0</span>
            </div>
            <div class="rr-split-delta rr-hidden" data-ui="hud-split-delta">+0</div>
          </div>
          <div class="rr-pill rr-combo-pill rr-hidden" data-ui="hud-combo">
            <span class="rr-combo-ring-wrap">
              <svg class="rr-combo-ring" viewBox="0 0 24 24" aria-hidden="true">
                <circle class="rr-combo-ring-bg" cx="12" cy="12" r="${ringRadius}" />
                <circle
                  class="rr-combo-ring-fg"
                  data-ui="hud-combo-ring"
                  cx="12"
                  cy="12"
                  r="${ringRadius}"
                  stroke-dasharray="${ringCircumference.toFixed(2)}"
                  stroke-dashoffset="0"
                />
              </svg>
            </span>
            <div class="rr-combo-col">
              <div class="rr-combo-head">
                <span class="rr-combo-text" data-ui="hud-combo-val">×2</span>
                <span class="rr-overdrive-pips" data-ui="hud-overdrive-pips" title="Overdrive Pips" aria-label="Overdrive Pips">${overdrivePipsHtml}</span>
              </div>
              <span class="rr-flow-pips" data-ui="hud-flow-pips" aria-label="Flow skill families">${flowFamiliesHtml}</span>
              <span class="rr-flow-bar-track rr-hidden" data-ui="hud-flow-bar-wrap">
                <span class="rr-flow-bar-fill" data-ui="hud-flow-bar"></span>
              </span>
            </div>
          </div>
        </div>

        <div class="rr-hud-center">
          <div class="rr-center-row" data-ui="hud-center-row">
            <div class="rr-pill rr-progress-pill" data-ui="hud-progress">
              <span class="rr-progress-text" data-ui="hud-distance">0 m</span>
              <span class="rr-progress-track" data-ui="hud-progress-track">
                <span class="rr-progress-fill" data-ui="hud-progress-fill"></span>
              </span>
              <span class="rr-progress-flag" data-ui="hud-progress-flag">${FLAG_SVG}</span>
            </div>
            <div class="rr-pill rr-mastery-pill rr-hidden" data-ui="hud-mastery" title="District Mastery">
              ${MASTERY_SVG}<span data-ui="hud-mastery-val">Mastery 0/2</span>
            </div>
          </div>

          <!-- Endless District Contract Pill -->
          <div class="rr-pill rr-contract-pill rr-hidden" data-ui="hud-endless-contract">
            <span class="rr-contract-check rr-hidden" data-ui="hud-contract-check">${CHECK_SVG}</span>
            <span data-ui="hud-contract-text">Contract</span>
            <span class="rr-contract-prog" data-ui="hud-contract-prog">0/2</span>
          </div>

          <!-- 3-Segment Cracked Boiler Boss Bar -->
          <div class="rr-boss-bar rr-hidden" data-ui="hud-boss-bar" aria-label="Baron Bullfrog Boss Boiler">
            <div class="rr-boss-head">
              <span class="rr-boss-title">${CROWN_SVG}<span>BARON BULLFROG</span></span>
              <span class="rr-boss-phase" data-ui="hud-boss-phase">PHASE 1</span>
            </div>
            <div class="rr-boss-segments" data-ui="hud-boss-segments">${boilerSegHtml}</div>
            <div class="rr-boss-status" data-ui="hud-boss-status">STAY CLOSE — WAIT FOR VALVE</div>
          </div>
        </div>

        <div class="rr-hud-right">
          <div class="rr-hud-meters">
            <div class="rr-coin-pill" data-ui="hud-coins">
              ${COIN_SVG}<span data-ui="hud-coins-val">+0</span>
            </div>
            <div class="rr-pill rr-dhop-pill rr-hidden" data-ui="hud-double-hop" title="Double-Hop Ready">
              ${DOUBLE_HOP_SVG}<span>2×</span>
            </div>
            <button type="button" class="rr-bell-pill" data-ui="hud-bell-pill" title="Sonic Bell (B)" aria-label="Sonic Bell">
              <svg class="rr-bell-ring-svg" viewBox="0 0 40 40" aria-hidden="true">
                <circle class="rr-bell-ring-bg" cx="20" cy="20" r="${bellRingRadius}"/>
                <circle
                  class="rr-bell-ring-fg"
                  data-ui="hud-bell-ring"
                  cx="20"
                  cy="20"
                  r="${bellRingRadius}"
                  stroke-dasharray="${bellRingCirc.toFixed(2)}"
                  stroke-dashoffset="0"
                />
              </svg>
              <span class="rr-bell-ico">${BELL_SVG}</span>
            </button>
            <button
              type="button"
              class="rr-boost-btn"
              data-ui="hud-boost"
              title="Turbo Boost (Shift)"
              aria-label="Turbo Boost"
            >
              <span class="rr-boost-icon">${BOLT_SVG}</span>
              <span class="rr-boost-track">
                <span class="rr-boost-fill" data-ui="hud-boost-fill"></span>
                <span class="rr-boost-notch"></span>
              </span>
            </button>
            <div class="rr-pill rr-speed-pill" data-ui="hud-speed-pill">
              <span class="rr-speed-val" data-ui="hud-speed">21</span>
              <span class="rr-speed-unit">km/h</span>
            </div>
          </div>
          <div class="rr-icon-group">
            <button type="button" class="rr-icon-btn" data-ui="btn-mute" title="Toggle Sound (M)" aria-label="Toggle Sound">
              ${SOUND_ON_SVG}
            </button>
            <button type="button" class="rr-icon-btn" data-ui="btn-camera" title="Chase Cam (C)" aria-label="Cycle Camera">
              ${CAMERA_SVG}
            </button>
            <button type="button" class="rr-icon-btn" data-ui="btn-pause" title="Pause (P / Esc)" aria-label="Pause Game">
              ${PAUSE_SVG}
            </button>
          </div>
        </div>

        <!-- Endless 3-Lane Rest-Area Signpost (CSS grid row cleanly below contract pill — zero overlap!) -->
        <div class="rr-rest-signpost rr-hidden" data-ui="hud-rest-choice" aria-live="polite">
          ← ♥ Heal · ↑ ⚡ Boost · → 1.25× Skill
        </div>
      </div>

      <!-- Airborne Trick Chip -->
      <div class="rr-trick-chip rr-hidden" data-ui="hud-trick-chip">
        ${TRICK_SVG}
        <span data-ui="hud-trick-kind">AIR RIBBIT</span>
        <span class="rr-trick-pts" data-ui="hud-trick-pts">+100</span>
        <span class="rr-trick-cue rr-hidden" data-ui="hud-trick-cue">STYLE HOLD</span>
      </div>

      <!-- Rider-Anchored Score Ticker Layer -->
      <div class="rr-rider-ticker-layer" data-ui="hud-rider-tickers" aria-live="polite"></div>

      <!-- Structured Toast Lanes: 1 Hero Banner + 2 Calm Right-Edge Minor Lanes -->
      <div class="rr-hero-toast" data-ui="hud-hero-toast" aria-live="polite"></div>
      <div class="rr-minor-toasts" data-ui="hud-minor-toasts" aria-live="polite"></div>

      <!-- Stage 1 Contextual Onboarding Prompt -->
      <div class="rr-onboarding rr-hidden" data-ui="hud-onboarding">
        <kbd data-ui="hud-onboard-key">Space</kbd>
        <span data-ui="hud-onboard-text">Tap to Bunny-Hop</span>
      </div>

      <!-- Mobile Touch Controls (>= 44px targets + visible Trick button!) -->
      <div class="rr-touch" data-ui="touch-controls">
        <div class="rr-touch-steer">
          <button type="button" class="rr-touch-pad" data-ui="touch-left" data-ui-control="1" aria-label="Steer Left">
            ${ARROW_LEFT_SVG}
          </button>
          <button type="button" class="rr-touch-pad" data-ui="touch-right" data-ui-control="1" aria-label="Steer Right">
            ${ARROW_RIGHT_SVG}
          </button>
        </div>
        <div class="rr-touch-actions">
          <button type="button" class="rr-touch-pad rr-touch-mini rr-touch-trick" data-ui="touch-trick" data-ui-control="1" aria-label="Trick or Wave">
            ${TRICK_SVG}<span>Trick</span>
          </button>
          <button type="button" class="rr-touch-pad rr-touch-mini rr-touch-bell" data-ui="touch-bell" data-ui-control="1" aria-label="Ring Bell">
            ${BELL_SVG}<span>Bell</span>
          </button>
          <button type="button" class="rr-touch-pad rr-touch-mini rr-touch-boost" data-ui="touch-boost" data-ui-control="1" aria-label="Turbo Boost">
            ${BOLT_SVG}<span>Boost</span>
          </button>
          <button type="button" class="rr-touch-pad rr-touch-hop" data-ui="touch-hop" data-ui-control="1" aria-label="Bunny Hop">
            ${HOP_SVG}<span>Hop</span>
          </button>
        </div>
      </div>
    </div>

    <!-- PAUSE OVERLAY -->
    <section class="rr-modal-backdrop rr-hidden" data-ui="pause-overlay" role="dialog" aria-modal="true" aria-label="Game Paused">
      <div class="rr-card">
        <h2 class="rr-card-title">Paused</h2>
        <p class="rr-card-sub">Catch your breath on the cobblestones</p>
        <div class="rr-stack">
          <button type="button" class="rr-btn-primary" data-ui="btn-resume">${PLAY_SVG}<span>Resume</span></button>
          <button type="button" class="rr-btn-secondary" data-ui="btn-pause-restart">Restart Stage (R)</button>
          <div class="rr-btn-row-2">
            <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-pause-levels">${MAP_SVG}<span>Stages</span></button>
            <button type="button" class="rr-btn-gold rr-btn-compact" data-ui="btn-pause-garage">${WRENCH_SVG}<span>Workshop</span></button>
          </div>
          <div class="rr-btn-row-2">
            <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-pause-mute">Sound: On</button>
            <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-pause-cinema">${FILM_SVG}<span>Cinema</span></button>
          </div>
        </div>
      </div>
    </section>

    <!-- RIGHT-DOCKED VICTORY OVERLAY (NO full-screen backdrop blur!) -->
    <section class="rr-victory-overlay rr-hidden" data-ui="victory-overlay" role="dialog" aria-modal="false" aria-label="Stage Victory">
      <div class="rr-victory-card">
        <div class="rr-newbest-ribbon rr-hidden" data-ui="vic-newbest">${TROPHY_SVG}<span>New Best!</span></div>
        <h2 class="rr-card-title" data-ui="vic-title">Stage Complete!</h2>
        <p class="rr-card-sub" data-ui="vic-sub">Grand Tour Finish Archway Reached</p>

        <div class="rr-victory-stars" data-ui="vic-stars">${buildStarsHtml(0, 'rr-vstar')}</div>

        <div class="rr-star-prog-wrap" data-ui="vic-star-progress">
          <div class="rr-star-prog-track">
            <div class="rr-star-prog-fill" data-ui="vic-star-fill"></div>
            <div class="rr-star-tick" data-ui="vic-tick-2" style="left:55%"><span class="rr-star-tick-lbl">★★</span></div>
            <div class="rr-star-tick" data-ui="vic-tick-3" style="left:100%"><span class="rr-star-tick-lbl">★★★</span></div>
          </div>
          <div class="rr-star-target-line" data-ui="vic-star-target">0 more for ★★</div>
        </div>

        <div class="rr-vic-badges">
          <div class="rr-vic-medal-row" data-ui="vic-medal">
            ${MEDAL_SVG}<span data-ui="vic-medal-text">Morning Maestro</span>
          </div>
          <div class="rr-vic-medal-row rr-hidden" data-ui="vic-mastery">
            ${MASTERY_SVG}<span data-ui="vic-mastery-text">Mastery 0/2</span>
          </div>
        </div>

        <div class="rr-final-score-box">
          <div class="rr-stat-label">Final Score</div>
          <div class="rr-final-score-val" data-ui="vic-score">0</div>
          <div class="rr-final-best-line" data-ui="vic-best">Best: 0</div>
        </div>

        <div class="rr-ledger-box" data-ui="vic-ledger">Collected 0 + Clear Bonus 0 = +0</div>

        <div class="rr-summary-grid">
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="vic-enemies">0</div>
            <div class="rr-summary-lbl" data-ui="vic-enemies-lbl">Enemies</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="vic-total-coins">0</div>
            <div class="rr-summary-lbl">Coin Bank</div>
          </div>
        </div>

        <div class="rr-gameover-actions">
          <button type="button" class="rr-btn-primary" data-ui="btn-next-level">
            ${PLAY_SVG}<span data-ui="btn-next-label">NEXT STAGE</span>
          </button>
          <div class="rr-btn-row-2">
            <button type="button" class="rr-btn-gold rr-btn-compact rr-dot-host" data-ui="btn-garage-from-victory">
              ${WRENCH_SVG}<span>WORKSHOP</span>
              <span class="rr-upgrade-dot rr-hidden" data-ui="vic-garage-dot"></span>
            </button>
            <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-victory-replay">REPLAY</button>
          </div>
          <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-victory-levels">Stages</button>
        </div>
      </div>
    </section>

    <!-- GAME OVER CARD (with RETRY BOSS when checkpoint reached!) -->
    <section class="rr-modal-backdrop rr-hidden" data-ui="gameover-overlay" role="dialog" aria-modal="true" aria-label="Run Summary">
      <div class="rr-card rr-card-wide">
        <div class="rr-newbest-ribbon rr-hidden" data-ui="go-newbest">${TROPHY_SVG}<span>New Best!</span></div>
        <h2 class="rr-card-title" data-ui="go-title">Run Complete</h2>
        <p class="rr-card-sub" data-ui="go-sub">Tune up your bike and ride again</p>

        <div class="rr-final-score-box">
          <div class="rr-stat-label">Final Score</div>
          <div class="rr-final-score-val" data-ui="go-score">0</div>
          <div class="rr-final-best-line" data-ui="go-best">Best: 0</div>
        </div>

        <div class="rr-star-prog-wrap rr-hidden" data-ui="go-star-progress">
          <div class="rr-star-prog-track">
            <div class="rr-star-prog-fill" data-ui="go-star-fill"></div>
            <div class="rr-star-tick" data-ui="go-tick-2" style="left:55%"><span class="rr-star-tick-lbl">★★</span></div>
            <div class="rr-star-tick" data-ui="go-tick-3" style="left:100%"><span class="rr-star-tick-lbl">★★★</span></div>
          </div>
          <div class="rr-star-target-line" data-ui="go-star-target">0 more for ★★</div>
        </div>

        <div class="rr-ledger-box rr-hidden" data-ui="go-ledger">New Coins +0 new (0 already banked)</div>

        <div class="rr-summary-grid rr-summary-grid-3">
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-distance">0 m</div>
            <div class="rr-summary-lbl">Distance</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-coins">+0</div>
            <div class="rr-summary-lbl" data-ui="go-coins-lbl">Coins Earned</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-enemies">0</div>
            <div class="rr-summary-lbl" data-ui="go-enemies-lbl">Enemies</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-apples">0</div>
            <div class="rr-summary-lbl">Apples</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-pigeons">0</div>
            <div class="rr-summary-lbl">Pigeons</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-combo">×1</div>
            <div class="rr-summary-lbl">Max Combo</div>
          </div>
        </div>

        <div class="rr-gameover-actions">
          <button type="button" class="rr-btn-boss-retry rr-hidden" data-ui="btn-retry-boss">
            ${CROWN_SVG}<span>RETRY BOSS</span>
          </button>
          <button type="button" class="rr-btn-primary" data-ui="btn-ride-again">${PLAY_SVG}<span>RIDE AGAIN</span></button>
          <div class="rr-btn-row-2">
            <button type="button" class="rr-btn-gold rr-btn-compact rr-dot-host" data-ui="btn-garage-from-go">
              ${WRENCH_SVG}<span>WORKSHOP</span>
              <span class="rr-upgrade-dot rr-hidden" data-ui="go-garage-dot"></span>
            </button>
            <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-go-levels">${MAP_SVG}<span>STAGES</span></button>
          </div>
          <button type="button" class="rr-btn-secondary rr-btn-compact" data-ui="btn-title">Title</button>
        </div>
      </div>
    </section>

    <!-- CINEMA MODE MINI-BAR -->
    <div class="rr-cinema-bar rr-hidden" data-ui="cinema-bar">
      <button type="button" class="rr-cinema-play-btn" data-ui="btn-play-from-cinema">
        ${PLAY_SVG}<span>Play Game</span>
      </button>
    </div>
  `;

  document.body.appendChild(root);

  // Cache DOM refs once (zero per-frame querySelector!)
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(`[data-ui="${sel}"]`) as T;

  const flashEl = q<HTMLDivElement>('hit-flash');
  const boostVigEl = q<HTMLDivElement>('boost-vignette');

  // Title refs
  const titleOverlay = q<HTMLElement>('title-overlay');
  const titleCoinsVal = q<HTMLElement>('title-coins-val');
  const titleBestBadge = q<HTMLDivElement>('title-best');
  const titleBestVal = q<HTMLElement>('title-best-val');
  const titleStagePill = q<HTMLElement>('title-stage-pill');
  const titleGarageDot = q<HTMLElement>('title-garage-dot');
  const playBtn = q<HTMLButtonElement>('btn-play');
  const levelsBtn = q<HTMLButtonElement>('btn-levels');
  const garageBtn = q<HTMLButtonElement>('btn-garage');
  const endlessBtn = q<HTMLButtonElement>('btn-endless');
  const watchCinemaBtn = q<HTMLButtonElement>('btn-watch-cinema');

  // Stage Select refs
  const levelsOverlay = q<HTMLElement>('levels-overlay');
  const levelsBackBtn = q<HTMLButtonElement>('btn-levels-back');
  const levelsGarageBtn = q<HTMLButtonElement>('btn-levels-garage');
  const levelsCoinsVal = q<HTMLElement>('levels-coins-val');
  const levelsGarageDot = q<HTMLElement>('levels-garage-dot');
  const allLevelList: readonly LevelConfig[] = [...CAMPAIGN_LEVELS, ENDLESS_LEVEL];
  const levelCardRefs = allLevelList.map((lvl) => ({
    level: lvl,
    btn: root.querySelector(`[data-level-id="${lvl.id}"]`) as HTMLButtonElement,
    starsEl: root.querySelector(`[data-level-stars="${lvl.id}"]`) as HTMLElement | null,
    endlessMetaEl: root.querySelector(`[data-level-endless-meta="${lvl.id}"]`) as HTMLElement | null,
    medalEl: root.querySelector(`[data-level-medal="${lvl.id}"]`) as HTMLElement,
    bestEl: root.querySelector(`[data-level-best="${lvl.id}"]`) as HTMLElement,
    ctaEl: root.querySelector(`[data-level-cta="${lvl.id}"]`) as HTMLElement,
    lastStars: -1,
    lastBest: -1,
    lastMedal: false,
    lastEndlessKey: '',
    lastLocked: false,
    lastSelected: false
  }));

  // Garage refs
  const garageOverlay = q<HTMLElement>('garage-overlay');
  const garagePanelEl = q<HTMLDivElement>('garage-panel');
  const garageCoinsVal = q<HTMLElement>('garage-coins-val');
  const garageBackBtn = q<HTMLButtonElement>('btn-garage-back');
  const garageRideBtn = q<HTMLButtonElement>('btn-garage-ride');
  const upgradeRefs = UPGRADE_KEYS.map((key) => ({
    key,
    rowEl: root.querySelector(`[data-upgrade-row="${key}"]`) as HTMLDivElement,
    tierEl: root.querySelector(`[data-upgrade-tier="${key}"]`) as HTMLElement,
    recEl: root.querySelector(`[data-upgrade-rec="${key}"]`) as HTMLElement,
    beforeEl: root.querySelector(`[data-upgrade-before="${key}"]`) as HTMLDivElement,
    afterEl: root.querySelector(`[data-upgrade-after="${key}"]`) as HTMLDivElement,
    descEl: root.querySelector(`[data-upgrade-desc="${key}"]`) as HTMLElement,
    perkEl: root.querySelector(`[data-upgrade-perk="${key}"]`) as HTMLElement,
    buyBtn: root.querySelector(`[data-upgrade-buy="${key}"]`) as HTMLButtonElement,
    lastTier: -1,
    lastCanAfford: false,
    lastRec: false
  }));
  const paintRefs = PAINT_IDS.map((id) => ({
    id,
    btn: root.querySelector(`[data-paint-id="${id}"]`) as HTMLButtonElement,
    tagEl: root.querySelector(`[data-paint-tag="${id}"]`) as HTMLElement,
    lastState: ''
  }));

  // HUD refs
  const hudEl = q<HTMLDivElement>('hud');
  const hudTopEl = q<HTMLDivElement>('hud-top');
  const stageIntroEl = q<HTMLDivElement>('stage-intro');
  const stageIntroBannerEl = q<HTMLDivElement>('stage-intro-banner');
  const stageIntroKickerEl = q<HTMLDivElement>('stage-intro-kicker');
  const stageIntroTitleEl = q<HTMLDivElement>('stage-intro-title');
  const stageIntroMedalEl = q<HTMLElement>('stage-intro-medal');

  const heartEls = Array.from(root.querySelectorAll<HTMLSpanElement>('[data-heart]'));
  const shieldPillEl = q<HTMLDivElement>('hud-shield');
  const shieldValEl = q<HTMLElement>('hud-shield-val');
  const scorePillEl = q<HTMLDivElement>('hud-score-pill');
  const scoreValEl = q<HTMLSpanElement>('hud-score');
  const splitDeltaEl = q<HTMLDivElement>('hud-split-delta');
  const comboPillEl = q<HTMLDivElement>('hud-combo');
  const comboRingEl = root.querySelector('[data-ui="hud-combo-ring"]') as SVGCircleElement;
  const comboValEl = q<HTMLSpanElement>('hud-combo-val');
  const flowPipsWrapEl = q<HTMLElement>('hud-flow-pips');
  const flowFamilyEls = SKILL_FAMILIES.map((fam) => ({
    family: fam,
    el: flowPipsWrapEl.querySelector(`[data-flow-family="${fam}"]`) as HTMLElement
  }));
  const overdrivePipEls = Array.from(root.querySelectorAll<HTMLElement>('[data-od-pip]'));
  const flowBarWrapEl = q<HTMLElement>('hud-flow-bar-wrap');
  const flowBarFillEl = q<HTMLElement>('hud-flow-bar');

  const trickChipEl = q<HTMLDivElement>('hud-trick-chip');
  const trickKindEl = q<HTMLElement>('hud-trick-kind');
  const trickPtsEl = q<HTMLElement>('hud-trick-pts');
  const trickCueEl = q<HTMLElement>('hud-trick-cue');

  const centerRowEl = q<HTMLDivElement>('hud-center-row');
  const progressPillEl = q<HTMLDivElement>('hud-progress');
  const progressTrackEl = q<HTMLElement>('hud-progress-track');
  const progressFillEl = q<HTMLElement>('hud-progress-fill');
  const progressFlagEl = q<HTMLElement>('hud-progress-flag');
  const distValEl = q<HTMLSpanElement>('hud-distance');
  const masteryPillEl = q<HTMLDivElement>('hud-mastery');
  const masteryValEl = q<HTMLElement>('hud-mastery-val');

  const contractPillEl = q<HTMLDivElement>('hud-endless-contract');
  const contractCheckEl = q<HTMLElement>('hud-contract-check');
  const contractTextEl = q<HTMLElement>('hud-contract-text');
  const contractProgEl = q<HTMLElement>('hud-contract-prog');
  const restSignpostEl = q<HTMLDivElement>('hud-rest-choice');
  const riderTickersWrap = q<HTMLDivElement>('hud-rider-tickers');

  const bossBarEl = q<HTMLDivElement>('hud-boss-bar');
  const bossPhaseEl = q<HTMLElement>('hud-boss-phase');
  const bossStatusEl = q<HTMLDivElement>('hud-boss-status');
  const boilerSegEls = Array.from(root.querySelectorAll<HTMLDivElement>('[data-boiler-seg]'));

  const hudCoinsPillEl = q<HTMLDivElement>('hud-coins');
  const hudCoinsValEl = q<HTMLElement>('hud-coins-val');
  const doubleHopPillEl = q<HTMLDivElement>('hud-double-hop');
  const bellPillEl = q<HTMLButtonElement>('hud-bell-pill');
  const bellRingEl = root.querySelector('[data-ui="hud-bell-ring"]') as SVGCircleElement;
  const boostBtnEl = q<HTMLButtonElement>('hud-boost');
  const boostFillEl = q<HTMLSpanElement>('hud-boost-fill');
  const speedValEl = q<HTMLSpanElement>('hud-speed');
  const muteBtnEl = q<HTMLButtonElement>('btn-mute');
  const cameraBtnEl = q<HTMLButtonElement>('btn-camera');
  const pauseBtnEl = q<HTMLButtonElement>('btn-pause');

  const heroToastEl = q<HTMLDivElement>('hud-hero-toast');
  const minorToastsWrap = q<HTMLDivElement>('hud-minor-toasts');
  const onboardingEl = q<HTMLDivElement>('hud-onboarding');
  const onboardKeyEl = q<HTMLElement>('hud-onboard-key');
  const onboardTextEl = q<HTMLElement>('hud-onboard-text');

  const touchLeftBtn = q<HTMLButtonElement>('touch-left');
  const touchRightBtn = q<HTMLButtonElement>('touch-right');
  const touchTrickBtn = q<HTMLButtonElement>('touch-trick');
  const touchBellBtn = q<HTMLButtonElement>('touch-bell');
  const touchBoostBtn = q<HTMLButtonElement>('touch-boost');
  const touchHopBtn = q<HTMLButtonElement>('touch-hop');

  // Pause refs
  const pauseOverlay = q<HTMLElement>('pause-overlay');
  const resumeBtn = q<HTMLButtonElement>('btn-resume');
  const pauseRestartBtn = q<HTMLButtonElement>('btn-pause-restart');
  const pauseLevelsBtn = q<HTMLButtonElement>('btn-pause-levels');
  const pauseGarageBtn = q<HTMLButtonElement>('btn-pause-garage');
  const pauseMuteBtn = q<HTMLButtonElement>('btn-pause-mute');
  const pauseCinemaBtn = q<HTMLButtonElement>('btn-pause-cinema');

  // Victory refs
  const victoryOverlay = q<HTMLElement>('victory-overlay');
  const vicNewBestEl = q<HTMLDivElement>('vic-newbest');
  const vicTitleEl = q<HTMLElement>('vic-title');
  const vicSubEl = q<HTMLElement>('vic-sub');
  const vicStarsEl = q<HTMLElement>('vic-stars');
  const vicStarProgEl = q<HTMLDivElement>('vic-star-progress');
  const vicStarFillEl = q<HTMLDivElement>('vic-star-fill');
  const vicTick2El = q<HTMLDivElement>('vic-tick-2');
  const vicStarTargetEl = q<HTMLDivElement>('vic-star-target');
  const vicMedalRowEl = q<HTMLDivElement>('vic-medal');
  const vicMedalTextEl = q<HTMLElement>('vic-medal-text');
  const vicMasteryRowEl = q<HTMLDivElement>('vic-mastery');
  const vicMasteryTextEl = q<HTMLElement>('vic-mastery-text');
  const vicScoreEl = q<HTMLElement>('vic-score');
  const vicBestEl = q<HTMLElement>('vic-best');
  const vicLedgerEl = q<HTMLDivElement>('vic-ledger');
  const vicEnemiesEl = q<HTMLElement>('vic-enemies');
  const vicEnemiesLblEl = q<HTMLElement>('vic-enemies-lbl');
  const vicTotalCoinsEl = q<HTMLElement>('vic-total-coins');
  const nextLevelBtn = q<HTMLButtonElement>('btn-next-level');
  const nextLevelLabel = q<HTMLElement>('btn-next-label');
  const garageFromVictoryBtn = q<HTMLButtonElement>('btn-garage-from-victory');
  const vicGarageDot = q<HTMLElement>('vic-garage-dot');
  const victoryReplayBtn = q<HTMLButtonElement>('btn-victory-replay');
  const victoryLevelsBtn = q<HTMLButtonElement>('btn-victory-levels');

  // Game Over refs
  const gameOverOverlay = q<HTMLElement>('gameover-overlay');
  const goNewBestEl = q<HTMLDivElement>('go-newbest');
  const goTitleEl = q<HTMLElement>('go-title');
  const goSubEl = q<HTMLElement>('go-sub');
  const goScoreEl = q<HTMLDivElement>('go-score');
  const goBestEl = q<HTMLDivElement>('go-best');
  const goStarProgEl = q<HTMLDivElement>('go-star-progress');
  const goStarFillEl = q<HTMLDivElement>('go-star-fill');
  const goTick2El = q<HTMLDivElement>('go-tick-2');
  const goStarTargetEl = q<HTMLDivElement>('go-star-target');
  const goDistEl = q<HTMLDivElement>('go-distance');
  const goLedgerEl = q<HTMLDivElement>('go-ledger');
  const goCoinsEl = q<HTMLDivElement>('go-coins');
  const goCoinsLblEl = q<HTMLDivElement>('go-coins-lbl');
  const goEnemiesEl = q<HTMLDivElement>('go-enemies');
  const goEnemiesLblEl = q<HTMLElement>('go-enemies-lbl');
  const goApplesEl = q<HTMLDivElement>('go-apples');
  const goPigeonsEl = q<HTMLDivElement>('go-pigeons');
  const goComboEl = q<HTMLDivElement>('go-combo');
  const retryBossBtn = q<HTMLButtonElement>('btn-retry-boss');
  const rideAgainBtn = q<HTMLButtonElement>('btn-ride-again');
  const garageFromGoBtn = q<HTMLButtonElement>('btn-garage-from-go');
  const goGarageDot = q<HTMLElement>('go-garage-dot');
  const goLevelsBtn = q<HTMLButtonElement>('btn-go-levels');
  const backTitleBtn = q<HTMLButtonElement>('btn-title');

  // Cinema bar refs
  const cinemaBar = q<HTMLDivElement>('cinema-bar');
  const playFromCinemaBtn = q<HTMLButtonElement>('btn-play-from-cinema');

  // Structured Toast System: 1 Hero Banner Lane + 2 Right-Edge Minor Lanes (44px spacing, merged repeats!)
  const heroToast: HeroToastState = { active: false, age: 0, duration: 1.5 };
  const minorSlots: MinorToastSlot[] = [];
  for (let i = 0; i < MINOR_LANE_COUNT; i++) {
    const el = document.createElement('div');
    el.className = 'rr-minor-toast';
    minorToastsWrap.appendChild(el);
    minorSlots.push({
      el,
      baseKey: '',
      baseLabel: '',
      count: 0,
      age: 0,
      duration: 1.1,
      active: false,
      tone: 'gold'
    });
  }

  function showHeroToast(text: string, tone: HeroToastTone, duration = 1.65): void {
    heroToastEl.textContent = text;
    heroToastEl.setAttribute('data-tone', tone);
    heroToast.active = true;
    heroToast.age = 0;
    heroToast.duration = duration;
    heroToastEl.style.opacity = '1';
    heroToastEl.style.transform = 'translate(-50%, 0px) scale(1)';
  }

  function spawnMinorToast(baseKey: string, label: string, tone: MinorToastTone, duration = 1.15): void {
    // Merge repeat of same minor category while active -> e.g. "Clean Hop ×3"
    for (let i = 0; i < MINOR_LANE_COUNT; i++) {
      const s = minorSlots[i];
      if (s.active && s.baseKey === baseKey) {
        s.count++;
        s.age = 0;
        s.duration = Math.max(s.duration, duration);
        s.tone = tone;
        s.el.setAttribute('data-tone', tone);
        s.el.textContent = `${s.baseLabel} ×${s.count}`;
        return;
      }
    }
    // Find an inactive lane or evict the oldest active lane
    let target = minorSlots[0];
    for (let i = 0; i < MINOR_LANE_COUNT; i++) {
      if (!minorSlots[i].active) {
        target = minorSlots[i];
        break;
      }
      if (minorSlots[i].age > target.age) {
        target = minorSlots[i];
      }
    }
    target.active = true;
    target.baseKey = baseKey;
    target.baseLabel = label;
    target.count = 1;
    target.age = 0;
    target.duration = duration;
    target.tone = tone;
    target.el.setAttribute('data-tone', tone);
    target.el.textContent = label;
  }

  // Event ID deduplication set (guaranteed single consumption per monotonic ev.id!)
  const consumedEventIds = new Set<number>();
  let lastNoIdEventKey = '';

  // Rider-Anchored Score Ticker Pool (floating beside rider's projected screen position, 0.65s fade!)
  let riderAnchorSx = 0.5;
  let riderAnchorSy = 0.64;
  const riderTickerSlots: RiderTickerSlot[] = [];
  for (let i = 0; i < RIDER_TICKER_COUNT; i++) {
    const el = document.createElement('div');
    el.className = 'rr-rider-ticker';
    el.setAttribute('data-ui', `hud-rider-ticker-${i}`);
    riderTickersWrap.appendChild(el);
    riderTickerSlots.push({
      el,
      key: '',
      baseLabel: '',
      totalPoints: 0,
      count: 0,
      chain: 0,
      combo: 0,
      age: 0,
      duration: 0.65,
      active: false,
      tone: 'gold'
    });
  }

  function formatRiderTickerText(slot: RiderTickerSlot): string {
    const ptsPart = slot.totalPoints > 0 ? `+${formatInt(slot.totalPoints)} ` : '';
    let labelPart = slot.baseLabel;
    if (slot.chain > 1 && !labelPart.includes('×')) {
      labelPart = labelPart.endsWith('!')
        ? `${labelPart.slice(0, -1)} ×${slot.chain}!`
        : `${labelPart} ×${slot.chain}!`;
    } else if (slot.count > 1 && slot.chain <= 1) {
      labelPart = `${labelPart} ×${slot.count}`;
    }
    const comboPart =
      slot.key === 'razor' && slot.combo > 1 && !labelPart.includes(`×${slot.combo}`)
        ? ` ×${slot.combo}`
        : '';
    return `${ptsPart}${labelPart}${comboPart}`;
  }

  function spawnRiderTicker(
    key: string,
    label: string,
    tone: RiderTickerTone,
    points = 0,
    opts?: { chain?: number; combo?: number; duration?: number }
  ): void {
    const cleanPts = typeof points === 'number' && Number.isFinite(points) && points > 0 ? Math.round(points) : 0;
    const chain = typeof opts?.chain === 'number' && opts.chain > 1 ? Math.round(opts.chain) : 0;
    const combo = typeof opts?.combo === 'number' && opts.combo > 1 ? Math.round(opts.combo) : 0;
    const dur = opts?.duration ?? 0.65;

    // Merge rapid repeats cleanly while still active!
    for (let i = 0; i < RIDER_TICKER_COUNT; i++) {
      const s = riderTickerSlots[i];
      if (s.active && s.key === key) {
        s.count++;
        s.totalPoints += cleanPts;
        if (chain > s.chain) s.chain = chain;
        if (combo > s.combo) s.combo = combo;
        if (label) s.baseLabel = label;
        s.age = 0;
        s.duration = dur;
        s.tone = tone;
        s.el.setAttribute('data-tone', tone);
        s.el.textContent = formatRiderTickerText(s);
        return;
      }
    }

    // Pick free slot or replace oldest active slot
    let target = riderTickerSlots[0];
    for (let i = 0; i < RIDER_TICKER_COUNT; i++) {
      if (!riderTickerSlots[i].active) {
        target = riderTickerSlots[i];
        break;
      }
      if (riderTickerSlots[i].age > target.age) {
        target = riderTickerSlots[i];
      }
    }

    target.active = true;
    target.key = key;
    target.baseLabel = label;
    target.totalPoints = cleanPts;
    target.count = 1;
    target.chain = chain;
    target.combo = combo;
    target.age = 0;
    target.duration = dur;
    target.tone = tone;
    target.el.setAttribute('data-tone', tone);
    target.el.textContent = formatRiderTickerText(target);
  }

  function updateRiderAnchor(sx: number, sy: number): void {
    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      riderAnchorSx = Math.max(0.05, Math.min(0.95, sx));
      riderAnchorSy = Math.max(0.12, Math.min(0.92, sy));
    }
  }

  function clearToasts(): void {
    heroToast.active = false;
    heroToast.age = 0;
    heroToastEl.textContent = '';
    heroToastEl.style.opacity = '0';
    for (const slot of minorSlots) {
      slot.active = false;
      slot.baseKey = '';
      slot.baseLabel = '';
      slot.count = 0;
      slot.age = 0;
      slot.el.textContent = '';
      slot.el.style.opacity = '0';
    }
    for (const slot of riderTickerSlots) {
      slot.active = false;
      slot.key = '';
      slot.baseLabel = '';
      slot.totalPoints = 0;
      slot.count = 0;
      slot.chain = 0;
      slot.combo = 0;
      slot.age = 0;
      slot.el.textContent = '';
      slot.el.style.opacity = '0';
    }
    consumedEventIds.clear();
    lastNoIdEventKey = '';
    splitDeltaTimer = 0;
    lastSplitDelta = null;
    lastSplitBucket = 0;
    splitDeltaEl.classList.add('rr-hidden');
    splitDeltaEl.style.opacity = '0';
  }

  // Cached render state (reset explicitly on every fresh run/restart!)
  let appMode: 'game' | 'cinema' = 'game';
  let lastPhase: GamePhase | null = null;
  let lastCameraMode: GameCameraMode | null = null;
  let lastHearts = -1;
  let lastMaxHearts = -1;
  let lastCombo = 1;
  let lastFlowActive = false;
  let lastOverdriveActive = false;
  let lastOverdrivePips = -1;
  let lastFlowFamilyKey = '';
  let lastMasteryKey = '';
  let lastContractKey = '';
  let lastRestChoiceKey = '';
  let lastSplitDelta: number | null = null;
  let lastSplitBucket = 0;
  let splitDeltaTimer = 0;
  let lastPerfectWindow = false;
  let lastStyleHold = false;
  let lastScoreTarget = 0;
  let displayedScore = 0;
  let lastRenderedScoreText = '';
  let lastRenderedDistText = '';
  let lastRenderedSpeedText = '';
  let lastRenderedTitleBest = -1;
  let lastRenderedCoinsBank = -1;
  let lastRenderedRunCoins = -1;
  let lastBoostPct = -1;
  let lastBoostReady = false;
  let lastBoostActive = false;
  let lastBoostRecovering = false;
  let lastShieldText = '';
  let lastBossHp = -1;
  let lastBossActive = false;
  let lastBossPhase = -1;
  let lastBossStatusKey = '';
  let lastProgressPct = -1;
  let lastStageLabel = '';
  let lastAffordDot = false;
  let lastSnapshotElapsed = -1;
  let lastSnapshotLevelId: LevelId | null = null;
  let lastIntroVisible = false;
  let lastIntroLevelId: LevelId | null = null;
  let lastTrickVisible = false;
  let lastTrickText = '';
  let lastOnboardKey = '';
  let scoreBumpTimer = 0;
  let coinBumpTimer = 0;
  let comboPopTimer = 0;
  let garageVisitCount = 0;
  let garageBoughtThisVisit = false;
  let activeGarageFocus: BikeUpgradeKey | 'frame' | null = null;

  function resetRunHudCaches(): void {
    lastHearts = -1;
    lastMaxHearts = -1;
    lastBossActive = false;
    lastBossHp = -1;
    lastBossPhase = -1;
    lastBossStatusKey = '';
    lastRenderedRunCoins = -1;
    lastRenderedScoreText = '';
    lastRenderedDistText = '';
    lastRenderedSpeedText = '';
    lastProgressPct = -1;
    lastBoostPct = -1;
    lastBoostReady = false;
    lastBoostActive = false;
    lastBoostRecovering = false;
    lastShieldText = '';
    lastFlowActive = false;
    lastOverdriveActive = false;
    lastOverdrivePips = -1;
    lastFlowFamilyKey = '';
    lastMasteryKey = '';
    lastContractKey = '';
    lastRestChoiceKey = '';
    lastSplitDelta = null;
    lastSplitBucket = 0;
    splitDeltaTimer = 0;
    lastPerfectWindow = false;
    lastStyleHold = false;
    lastTrickVisible = false;
    lastTrickText = '';
    lastOnboardKey = '';
    lastIntroVisible = false;
    onboardingEl.classList.add('rr-hidden');
    bossBarEl.classList.add('rr-hidden');
    bossBarEl.classList.remove('is-vulnerable', 'is-overtime');
    for (let i = 0; i < boilerSegEls.length; i++) {
      boilerSegEls[i].classList.remove('is-cracked');
    }
    centerRowEl.classList.remove('rr-hidden');
    masteryPillEl.classList.add('rr-hidden');
    masteryPillEl.classList.remove('is-complete');
    comboPillEl.classList.add('rr-hidden');
    comboPillEl.classList.remove('is-hot', 'is-flow', 'is-overdrive');
    doubleHopPillEl.classList.add('rr-hidden');
    trickChipEl.classList.add('rr-hidden');
    trickChipEl.classList.remove('is-perfect-window', 'is-style-hold');
    touchTrickBtn.classList.remove('is-perfect-window');
    splitDeltaEl.classList.add('rr-hidden');
    splitDeltaEl.style.opacity = '0';
    contractPillEl.classList.add('rr-hidden');
    restSignpostEl.classList.add('rr-hidden');
    stageIntroEl.classList.add('rr-hidden');
    hudTopEl.classList.remove('is-intro-active');
  }

  const touchState: TouchInputState = {
    steerLeft: false,
    steerRight: false,
    lastSteerDir: 0,
    dragSteerAxis: 0,
    boostHeld: false,
    jumpHeld: false,
    waveHeld: false,
    touchSeq: 0
  };

  let leftPointerId: number | null = null;
  let rightPointerId: number | null = null;
  let hopPointerId: number | null = null;
  let trickPointerId: number | null = null;
  let boostPointerId: number | null = null;
  let swipePointerId: number | null = null;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeStartTime = 0;
  let swipeJumped = false;

  const cleanups: Array<() => void> = [];
  function on<K extends keyof HTMLElementEventMap>(
    el: EventTarget,
    type: K | string,
    handler: EventListener,
    options?: AddEventListenerOptions
  ): void {
    el.addEventListener(type, handler, options);
    cleanups.push(() => el.removeEventListener(type, handler, options));
  }

  function setLocalGarageFocus(part: BikeUpgradeKey | 'frame' | null): void {
    if (activeGarageFocus === part) return;
    activeGarageFocus = part;
    for (const ref of upgradeRefs) {
      ref.rowEl.classList.toggle('is-focused', part === ref.key);
    }
    callbacks.onGarageFocus(part);
  }

  // Wire buttons
  on(playBtn, 'click', (e) => { blurTarget(e); callbacks.onPlay(); });
  on(levelsBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenLevels(); });
  on(garageBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenGarage(); });
  on(endlessBtn, 'click', (e) => { blurTarget(e); callbacks.onPlayEndless(); });
  on(watchCinemaBtn, 'click', (e) => { blurTarget(e); callbacks.onWatchCinema(); });

  on(levelsBackBtn, 'click', (e) => { blurTarget(e); callbacks.onReturnToTitle(); });
  on(levelsGarageBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenGarage(); });
  for (const ref of levelCardRefs) {
    on(ref.btn, 'click', (e) => {
      blurTarget(e);
      if (ref.btn.disabled) return;
      callbacks.onSelectLevel(ref.level.id);
    });
  }

  // Garage part focus & purchase handlers
  on(garageBackBtn, 'click', (e) => {
    blurTarget(e);
    setLocalGarageFocus(null);
    callbacks.onReturnToTitle();
  });
  on(garageRideBtn, 'click', (e) => {
    blurTarget(e);
    setLocalGarageFocus(null);
    callbacks.onPlay();
  });
  on(garagePanelEl, 'mouseleave', () => {
    setLocalGarageFocus(null);
  });
  for (const ref of upgradeRefs) {
    on(ref.rowEl, 'mouseenter', () => setLocalGarageFocus(ref.key));
    on(ref.rowEl, 'click', () => setLocalGarageFocus(ref.key));
    on(ref.buyBtn, 'focus', () => setLocalGarageFocus(ref.key));
    on(ref.buyBtn, 'click', (e) => {
      e.stopPropagation();
      blurTarget(e);
      setLocalGarageFocus(ref.key);
      if (ref.buyBtn.disabled) return;
      if (callbacks.onBuyUpgrade(ref.key)) {
        garageBoughtThisVisit = true;
      }
    });
  }
  for (const ref of paintRefs) {
    on(ref.btn, 'mouseenter', () => setLocalGarageFocus('frame'));
    on(ref.btn, 'focus', () => setLocalGarageFocus('frame'));
    on(ref.btn, 'click', (e) => {
      blurTarget(e);
      setLocalGarageFocus('frame');
      if (ref.btn.disabled) return;
      callbacks.onSelectPaint(ref.id);
    });
  }

  // Stage intro click/Enter skip
  on(stageIntroBannerEl, 'click', (e) => {
    blurTarget(e);
    callbacks.onSkipStageIntro();
  });
  on(stageIntroBannerEl, 'keydown', (ev) => {
    const e = ev as KeyboardEvent;
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      callbacks.onSkipStageIntro();
    }
  });

  // HUD action buttons
  on(muteBtnEl, 'click', (e) => { blurTarget(e); setMuted(callbacks.onToggleMute()); });
  on(cameraBtnEl, 'click', (e) => { blurTarget(e); callbacks.onCycleCamera(); });
  on(pauseBtnEl, 'click', (e) => { blurTarget(e); callbacks.onPause(); });
  on(bellPillEl, 'click', (e) => { blurTarget(e); callbacks.onTouchBell(); });
  on(boostBtnEl, 'click', (e) => { blurTarget(e); callbacks.onTouchBoost(); });

  // Pause overlay
  on(resumeBtn, 'click', (e) => { blurTarget(e); callbacks.onResume(); });
  on(pauseRestartBtn, 'click', (e) => { blurTarget(e); callbacks.onRestart(); });
  on(pauseLevelsBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenLevels(); });
  on(pauseGarageBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenGarage(); });
  on(pauseMuteBtn, 'click', (e) => { blurTarget(e); setMuted(callbacks.onToggleMute()); });
  on(pauseCinemaBtn, 'click', (e) => { blurTarget(e); callbacks.onWatchCinema(); });

  // Victory overlay
  on(nextLevelBtn, 'click', (e) => { blurTarget(e); callbacks.onNextLevel(); });
  on(garageFromVictoryBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenGarage(); });
  on(victoryReplayBtn, 'click', (e) => { blurTarget(e); callbacks.onRestart(); });
  on(victoryLevelsBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenLevels(); });

  // Game Over overlay
  on(retryBossBtn, 'click', (e) => { blurTarget(e); callbacks.onRetryFromBoss(); });
  on(rideAgainBtn, 'click', (e) => { blurTarget(e); callbacks.onRestart(); });
  on(garageFromGoBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenGarage(); });
  on(goLevelsBtn, 'click', (e) => { blurTarget(e); callbacks.onOpenLevels(); });
  on(backTitleBtn, 'click', (e) => { blurTarget(e); callbacks.onReturnToTitle(); });

  // Cinema play button
  on(playFromCinemaBtn, 'click', (e) => { blurTarget(e); callbacks.onPlayGameFromCinema(); });

  // Multi-touch controls (full hold-release parity for Trick/Wave, Jump, Boost & SOCD steering!)
  on(touchLeftBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    leftPointerId = e.pointerId;
    touchState.steerLeft = true;
    touchState.lastSteerDir = -1;
    touchState.touchSeq++;
    touchLeftBtn.classList.add('is-pressed');
    try { touchLeftBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  const releaseLeft = (ev: Event) => {
    const e = ev as PointerEvent;
    if (leftPointerId !== null && e.pointerId !== leftPointerId) return;
    leftPointerId = null;
    touchState.steerLeft = false;
    touchState.lastSteerDir = touchState.steerRight ? 1 : 0;
    touchLeftBtn.classList.remove('is-pressed');
  };
  on(touchLeftBtn, 'pointerup', releaseLeft);
  on(touchLeftBtn, 'pointercancel', releaseLeft);

  on(touchRightBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    rightPointerId = e.pointerId;
    touchState.steerRight = true;
    touchState.lastSteerDir = 1;
    touchState.touchSeq++;
    touchRightBtn.classList.add('is-pressed');
    try { touchRightBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  const releaseRight = (ev: Event) => {
    const e = ev as PointerEvent;
    if (rightPointerId !== null && e.pointerId !== rightPointerId) return;
    rightPointerId = null;
    touchState.steerRight = false;
    touchState.lastSteerDir = touchState.steerLeft ? -1 : 0;
    touchRightBtn.classList.remove('is-pressed');
  };
  on(touchRightBtn, 'pointerup', releaseRight);
  on(touchRightBtn, 'pointercancel', releaseRight);

  on(touchHopBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    hopPointerId = e.pointerId;
    touchState.jumpHeld = true;
    touchState.touchSeq++;
    touchHopBtn.classList.add('is-pressed');
    callbacks.onTouchJump();
    try { touchHopBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  const releaseHop = (ev: Event) => {
    const e = ev as PointerEvent;
    if (hopPointerId !== null && e.pointerId !== hopPointerId) return;
    hopPointerId = null;
    touchState.jumpHeld = false;
    touchHopBtn.classList.remove('is-pressed');
  };
  on(touchHopBtn, 'pointerup', releaseHop);
  on(touchHopBtn, 'pointercancel', releaseHop);

  on(touchBellBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    touchState.touchSeq++;
    touchBellBtn.classList.add('is-pressed');
    callbacks.onTouchBell();
  });
  const releaseBell = () => touchBellBtn.classList.remove('is-pressed');
  on(touchBellBtn, 'pointerup', releaseBell);
  on(touchBellBtn, 'pointercancel', releaseBell);

  on(touchTrickBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    trickPointerId = e.pointerId;
    touchState.waveHeld = true;
    touchState.touchSeq++;
    touchTrickBtn.classList.add('is-pressed');
    callbacks.onTouchWave();
    try { touchTrickBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  const releaseTrick = (ev: Event) => {
    const e = ev as PointerEvent;
    if (trickPointerId !== null && e.pointerId !== trickPointerId) return;
    trickPointerId = null;
    touchState.waveHeld = false;
    touchTrickBtn.classList.remove('is-pressed');
  };
  on(touchTrickBtn, 'pointerup', releaseTrick);
  on(touchTrickBtn, 'pointercancel', releaseTrick);

  on(touchBoostBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    boostPointerId = e.pointerId;
    touchState.boostHeld = true;
    touchState.touchSeq++;
    touchBoostBtn.classList.add('is-pressed');
    callbacks.onTouchBoost();
    try { touchBoostBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  const releaseBoost = (ev: Event) => {
    const e = ev as PointerEvent;
    if (boostPointerId !== null && e.pointerId !== boostPointerId) return;
    boostPointerId = null;
    touchState.boostHeld = false;
    touchBoostBtn.classList.remove('is-pressed');
  };
  on(touchBoostBtn, 'pointerup', releaseBoost);
  on(touchBoostBtn, 'pointercancel', releaseBoost);

  // Canvas swipe/drag steering + flick-up bunny hop
  on(window, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    if (appMode !== 'game' || lastPhase !== 'playing') return;
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [data-ui-control], .rr-intro-banner')) return;
    if (swipePointerId !== null) return;
    swipePointerId = e.pointerId;
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
    swipeStartTime = performance.now();
    swipeJumped = false;
    touchState.dragSteerAxis = 0;
    touchState.touchSeq++;
  });

  on(window, 'pointermove', (ev) => {
    const e = ev as PointerEvent;
    if (swipePointerId === null || e.pointerId !== swipePointerId) return;
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    const rawAxis = Math.max(-1, Math.min(1, dx / 78));
    touchState.dragSteerAxis = Math.abs(rawAxis) < 0.08 ? 0 : rawAxis;
    if (!swipeJumped && dy < -48 && Math.abs(dy) > Math.abs(dx) * 1.15) {
      swipeJumped = true;
      callbacks.onTouchJump();
    }
  });

  const endSwipe = (ev: Event) => {
    const e = ev as PointerEvent;
    if (swipePointerId === null || e.pointerId !== swipePointerId) return;
    const dtMs = performance.now() - swipeStartTime;
    const dx = Math.abs(e.clientX - swipeStartX);
    const dy = Math.abs(e.clientY - swipeStartY);
    if (dtMs < 180 && dx < 12 && dy < 12 && e.clientY < window.innerHeight * 0.65) {
      callbacks.onTouchWave();
    }
    swipePointerId = null;
    touchState.dragSteerAxis = 0;
  };
  on(window, 'pointerup', endSwipe);
  on(window, 'pointercancel', endSwipe);

  function resetTouchState(): void {
    leftPointerId = null;
    rightPointerId = null;
    hopPointerId = null;
    trickPointerId = null;
    boostPointerId = null;
    swipePointerId = null;
    touchState.steerLeft = false;
    touchState.steerRight = false;
    touchState.lastSteerDir = 0;
    touchState.dragSteerAxis = 0;
    touchState.boostHeld = false;
    touchState.jumpHeld = false;
    touchState.waveHeld = false;
    touchLeftBtn.classList.remove('is-pressed');
    touchRightBtn.classList.remove('is-pressed');
    touchHopBtn.classList.remove('is-pressed');
    touchBellBtn.classList.remove('is-pressed');
    touchTrickBtn.classList.remove('is-pressed', 'is-perfect-window');
    touchBoostBtn.classList.remove('is-pressed');
  }

  function syncVisibility(): void {
    if (appMode === 'cinema') {
      titleOverlay.classList.add('rr-hidden');
      levelsOverlay.classList.add('rr-hidden');
      garageOverlay.classList.add('rr-hidden');
      hudEl.classList.add('rr-hidden');
      pauseOverlay.classList.add('rr-hidden');
      victoryOverlay.classList.add('rr-hidden');
      gameOverOverlay.classList.add('rr-hidden');
      cinemaBar.classList.remove('rr-hidden');
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      resetTouchState();
      return;
    }

    cinemaBar.classList.add('rr-hidden');
    const phase = lastPhase ?? 'title';
    titleOverlay.classList.toggle('rr-hidden', phase !== 'title');
    levelsOverlay.classList.toggle('rr-hidden', phase !== 'levels');
    garageOverlay.classList.toggle('rr-hidden', phase !== 'garage');
    hudEl.classList.toggle('rr-hidden', phase !== 'playing' && phase !== 'paused');
    pauseOverlay.classList.toggle('rr-hidden', phase !== 'paused');
    victoryOverlay.classList.toggle('rr-hidden', phase !== 'victory');
    gameOverOverlay.classList.toggle('rr-hidden', phase !== 'gameover');

    if (phase !== 'playing') {
      resetTouchState();
    }
  }

  function setAppMode(mode: 'game' | 'cinema'): void {
    if (appMode === mode) return;
    appMode = mode;
    if (mode === 'cinema') clearToasts();
    syncVisibility();
  }

  function setMuted(muted: boolean): void {
    muteBtnEl.innerHTML = muted ? SOUND_OFF_SVG : SOUND_ON_SVG;
    muteBtnEl.classList.toggle('is-muted', muted);
    muteBtnEl.title = muted ? 'Unmute Sound (M)' : 'Mute Sound (M)';
    pauseMuteBtn.textContent = muted ? 'Sound: Off' : 'Sound: On';
  }

  function syncCoinBank(coins: number, affordable: boolean): void {
    const clean = Math.max(0, Math.round(coins));
    if (clean !== lastRenderedCoinsBank) {
      lastRenderedCoinsBank = clean;
      const text = formatInt(clean);
      titleCoinsVal.textContent = text;
      levelsCoinsVal.textContent = text;
      garageCoinsVal.textContent = text;
    }
    if (affordable !== lastAffordDot) {
      lastAffordDot = affordable;
      titleGarageDot.classList.toggle('rr-hidden', !affordable);
      levelsGarageDot.classList.toggle('rr-hidden', !affordable);
      goGarageDot.classList.toggle('rr-hidden', !affordable);
      vicGarageDot.classList.toggle('rr-hidden', !affordable);
    }
  }

  function syncLevelCards(snapshot: GameSnapshot): void {
    const { upgrades, level } = snapshot;
    for (let i = 0; i < levelCardRefs.length; i++) {
      const ref = levelCardRefs[i];
      const id = ref.level.id;
      const isEndless = id === 'endless';
      const locked = !isEndless && ref.level.index > upgrades.unlockedLevelIndex;
      const selected = level.id === id;
      const stars = upgrades.levelStars[id] ?? 0;
      const best = upgrades.levelBestScores[id] ?? 0;
      const medalEarned = upgrades.levelMedals[id] === true;

      if (!isEndless && ref.starsEl && stars !== ref.lastStars) {
        ref.lastStars = stars;
        ref.starsEl.innerHTML = buildStarsHtml(stars, 'rr-star');
      }
      if (isEndless && ref.endlessMetaEl) {
        const distTxt = upgrades.endlessBestDistance > 0 ? `${formatInt(upgrades.endlessBestDistance)} m` : '—';
        const tourTxt = upgrades.endlessBestTour > 0 ? `Tour ${upgrades.endlessBestTour}` : '—';
        const key = `${distTxt}|${tourTxt}`;
        if (key !== ref.lastEndlessKey) {
          ref.lastEndlessKey = key;
          ref.endlessMetaEl.textContent = `Best Dist: ${distTxt} · Best Tour: ${tourTxt}`;
        }
      }
      if (medalEarned !== ref.lastMedal) {
        ref.lastMedal = medalEarned;
        ref.medalEl.classList.toggle('is-earned', medalEarned);
      }
      if (best !== ref.lastBest) {
        ref.lastBest = best;
        ref.bestEl.textContent = best > 0 ? `Best: ${formatInt(best)}` : 'Best: —';
      }
      if (locked !== ref.lastLocked || selected !== ref.lastSelected) {
        ref.lastLocked = locked;
        ref.lastSelected = selected;
        ref.btn.disabled = locked;
        ref.btn.classList.toggle('is-locked', locked);
        ref.btn.classList.toggle('is-selected', selected && !locked);
        if (locked) {
          ref.ctaEl.innerHTML = `${LOCK_SVG}<span>Clear Stage ${ref.level.index} to unlock</span>`;
        } else {
          ref.ctaEl.innerHTML = `${PLAY_SVG}<span>${isEndless ? 'Endless' : 'Ride'}</span>`;
        }
      }
    }
  }

  function pickRecommendedUpgrade(snapshot: GameSnapshot): BikeUpgradeKey | null {
    const { upgrades } = snapshot;
    const totalLevels = UPGRADE_KEYS.reduce((acc, k) => acc + upgrades.levels[k], 0);
    // Show subtle first-visit recommendation on ONE affordable upgrade until player buys or upgrades
    if (garageBoughtThisVisit && totalLevels > 0) return null;
    if (garageVisitCount > 1 && totalLevels > 0) return null;

    const preferredOrder: readonly BikeUpgradeKey[] = ['suspension', 'drivetrain', 'bell', 'armor', 'magnet'];
    for (const key of preferredOrder) {
      const cost = getUpgradeCost(key, upgrades.levels[key]);
      if (cost !== null && upgrades.coins >= cost) {
        return key;
      }
    }
    return null;
  }

  function syncGarage(snapshot: GameSnapshot): void {
    const { upgrades } = snapshot;
    const recKey = pickRecommendedUpgrade(snapshot);

    for (let i = 0; i < upgradeRefs.length; i++) {
      const ref = upgradeRefs[i];
      const tier = upgrades.levels[ref.key];
      const cost = getUpgradeCost(ref.key, tier);
      const canAfford = cost !== null && upgrades.coins >= cost;
      const isRec = recKey === ref.key;

      if (tier !== ref.lastTier || canAfford !== ref.lastCanAfford || isRec !== ref.lastRec) {
        ref.lastTier = tier;
        ref.lastCanAfford = canAfford;
        ref.lastRec = isRec;

        const def = UPGRADE_DEFS[ref.key];
        const bars = UPGRADE_BAR_STEPS[ref.key];
        const clampedTier = Math.max(0, Math.min(3, tier));
        const beforePct = Math.round(bars[clampedTier] * 100);
        const afterPct = Math.round(bars[Math.min(3, clampedTier + 1)] * 100);
        ref.beforeEl.style.width = `${beforePct}%`;
        ref.afterEl.style.width = `${afterPct}%`;
        ref.tierEl.textContent = clampedTier >= 3 ? 'MAX' : `L${clampedTier}/3`;
        ref.tierEl.classList.toggle('is-max', clampedTier >= 3);
        ref.descEl.textContent = clampedTier < 3 ? `L${clampedTier + 1}: ${def.tierDeltas[clampedTier]}` : def.maxedSummary;

        // Truthful active milestone perk derived directly from UPGRADE_DEFS
        let perkCopy = '';
        if (clampedTier === 0) {
          perkCopy = `Base: ${def.milestonePerks[0]}`;
        } else if (clampedTier < 3) {
          perkCopy = `Active L${clampedTier}: ${def.milestonePerks[clampedTier]}`;
        } else if (ref.key === 'drivetrain') {
          perkCopy = `Active L3: ${def.milestonePerks[3]}`;
        }
        ref.perkEl.textContent = perkCopy;
        ref.perkEl.classList.toggle('rr-hidden', perkCopy.length === 0);
        ref.recEl.classList.toggle('rr-hidden', !isRec);

        if (cost === null) {
          ref.buyBtn.disabled = true;
          ref.buyBtn.classList.remove('is-cant-afford');
          ref.buyBtn.classList.add('is-max');
          ref.buyBtn.innerHTML = `<span>MAXED</span>`;
        } else {
          ref.buyBtn.disabled = !canAfford;
          ref.buyBtn.classList.remove('is-max');
          ref.buyBtn.classList.toggle('is-cant-afford', !canAfford);
          ref.buyBtn.innerHTML = `${COIN_SVG}<span>${cost}</span>`;
        }
      }
    }

    for (let i = 0; i < paintRefs.length; i++) {
      const ref = paintRefs[i];
      const def = PAINT_DEFS[ref.id];
      const owned = upgrades.ownedPaints.includes(ref.id);
      const equipped = upgrades.paint === ref.id;
      const canAfford = upgrades.coins >= def.cost;
      const stateKey = equipped ? 'eq' : owned ? 'own' : canAfford ? 'buy' : 'no';
      if (stateKey !== ref.lastState) {
        ref.lastState = stateKey;
        ref.btn.classList.toggle('is-equipped', equipped);
        ref.btn.classList.toggle('is-cant-afford', !owned && !canAfford);
        ref.btn.disabled = !owned && !canAfford;
        if (equipped) {
          ref.tagEl.textContent = 'Equipped';
        } else if (owned) {
          ref.tagEl.textContent = 'Equip';
        } else {
          ref.tagEl.innerHTML = `${COIN_SVG}${def.cost}`;
        }
      }
    }
  }

  function handleEventCallout(ev: GameEvent, liveCombo: number): void {
    const comboForEvent = ev.combo ?? liveCombo;
    switch (ev.type) {
      // Hero Banner Lane (top ~20%, dark plum pill — major moments only!)
      case 'boss_spawn':
        showHeroToast(ev.label ?? 'BARON BULLFROG APPROACHES!', 'crimson', 1.8);
        break;
      case 'boss_phase':
        showHeroToast(ev.label ?? `BARON PHASE ${ev.bossPhase ?? 2}!`, 'crimson', 1.55);
        break;
      case 'boss_vulnerable':
        showHeroToast(ev.label ?? 'BOILER EXPOSED — STRIKE NOW!', 'emerald', 1.4);
        break;
      case 'boss_overtime':
        showHeroToast(ev.label ?? 'OVERTIME CIRCUIT — STOP THE BARON!', 'crimson', 1.85);
        break;
      case 'boss_defeat':
        showHeroToast(ev.label ?? 'BARON BULLFROG DEFEATED!', 'gold', 1.9);
        break;
      case 'flow_enter':
        showHeroToast(ev.label ?? 'GRAND TOUR FLOW!', 'emerald', 1.55);
        break;
      case 'overdrive_enter':
        showHeroToast(ev.label ?? 'FLOW OVERDRIVE!', 'gold', 1.55);
        spawnRiderTicker('overdrive', 'OVERDRIVE!', 'gold', ev.points ?? 0);
        break;
      case 'overdrive_exit':
        break;
      case 'contract_complete':
        showHeroToast(ev.label ?? 'CONTRACT COMPLETE!', 'emerald', 1.55);
        spawnRiderTicker('contract', 'CONTRACT!', 'emerald', ev.points ?? 500);
        break;
      case 'medal_earned':
        showHeroToast(ev.label ?? 'STAGE MEDAL EARNED!', 'gold', 1.8);
        break;
      case 'level_complete':
        showHeroToast(ev.label ?? 'ARRIVÉE — FINISH!', 'gold', 1.6);
        break;

      // Rider-Anchored Score Ticker (high-impact skill payoffs right beside the rider!)
      case 'near_miss':
        if (ev.isRazor) {
          spawnRiderTicker('razor', 'RAZOR!', 'gold', ev.points ?? 0, { combo: comboForEvent });
        } else {
          spawnMinorToast('near_miss', 'Close Call', 'amber', 1.05);
        }
        break;
      case 'perfect_bell':
        spawnRiderTicker('perfect_bell', 'PERFECT BELL!', 'gold', ev.points ?? 0, { combo: comboForEvent });
        break;
      case 'pogo_bounce':
        spawnRiderTicker('pogo', 'POGO!', 'emerald', ev.points ?? 0, { chain: ev.chain, combo: comboForEvent });
        break;
      case 'perfect_landing':
        spawnRiderTicker('perfect_landing', 'PERFECT LANDING!', 'gold', ev.points ?? 0, { combo: comboForEvent });
        break;
      case 'perfect_pump':
        spawnRiderTicker('perfect_pump', 'PERFECT PUMP!', 'emerald', ev.points ?? 0);
        break;
      case 'slingshot':
        spawnRiderTicker('slingshot', 'SLINGSHOT!', 'sky', ev.points ?? 0, { combo: comboForEvent });
        break;
      case 'hydroplane_skim':
        spawnRiderTicker('skim', 'SKIM!', 'sky', ev.points ?? 0, { combo: comboForEvent });
        break;
      case 'high_line':
        spawnRiderTicker('high_line', 'HIGH LINE!', 'gold', ev.points ?? 0, { combo: comboForEvent });
        break;
      case 'boss_lock':
        spawnRiderTicker('boss_lock', 'BOILER LOCKED!', 'emerald', ev.points ?? 0);
        break;
      case 'carve_snap':
        spawnRiderTicker(
          'carve_snap',
          ev.tier && ev.tier >= 2 ? `CARVE T${ev.tier}!` : 'CARVE SNAP!',
          'gold',
          ev.points ?? 0
        );
        break;
      case 'trick_land':
        spawnRiderTicker(
          `trick_${ev.trickKind ?? 'air'}`,
          `${TRICK_LABELS[ev.trickKind ?? 'ribbit'] || 'TRICK'}!`,
          'gold',
          ev.points ?? 0
        );
        break;
      case 'firework_chain':
        spawnRiderTicker('firework', 'FIREWORK!', 'gold', ev.points ?? 0, { chain: ev.chain });
        break;
      case 'croissant_line':
        spawnRiderTicker('croissant_line', 'GOLDEN LINE!', 'gold', ev.points ?? 0);
        break;
      case 'ring_through':
        spawnRiderTicker('ring_through', 'SKY HOOP!', 'gold', ev.points ?? 0);
        break;
      case 'bridge_ride':
        spawnRiderTicker('bridge_ride', 'SKY BRIDGE!', 'amber', ev.points ?? 0);
        break;
      case 'enemy_stomp':
        spawnRiderTicker('enemy_stomp', 'STOMP!', 'emerald', ev.points ?? 0, { chain: ev.chain });
        break;
      case 'boost_bash':
        spawnRiderTicker('boost_bash', 'BASH!', 'amber', ev.points ?? 0, { chain: ev.chain });
        break;
      case 'boss_hit':
        spawnRiderTicker('boss_hit', 'BOILER HIT!', 'crimson', ev.points ?? 0);
        break;

      // Calm Right-Edge Minor Lanes (uncluttered secondary/minor cues!)
      case 'clean_hop':
        spawnMinorToast('clean_hop', 'Clean Hop', 'green', 1.05);
        break;
      case 'trick_fail':
        spawnMinorToast('trick_fail', ev.label ?? 'Sloppy Landing!', 'rose', 1.05);
        break;
      case 'boss_telegraph':
        if (ev.label === 'CHANGE LANE!') {
          spawnMinorToast('boss_reposition', 'CHANGE LANE!', 'amber', 1.15);
        }
        break;
      case 'rest_choice':
        spawnMinorToast('rest_choice', ev.label ?? 'Rest Bonus!', 'green', 1.25);
        break;
      case 'pigeon_flush':
        spawnMinorToast('pigeon_flush', 'Pigeon Flush', 'gold', 1.05);
        break;
      case 'wave':
        spawnMinorToast('wave', 'Ribbit!', 'green', 0.9);
        break;
      case 'boost':
        spawnMinorToast('boost', 'Turbo Boost!', 'gold', 1.05);
        break;
      case 'croissant':
        if (ev.healed) {
          spawnMinorToast('croissant_heal', 'Croissant +♥', 'rose', 1.2);
        } else {
          spawnMinorToast('croissant', 'Croissant!', 'gold', 1.05);
        }
        break;
      case 'puddle_splash':
        spawnMinorToast('puddle_splash', 'Splash!', 'sky', 0.9);
        break;
      case 'ramp_launch':
        spawnMinorToast('ramp_launch', 'Big Air!', 'gold', 1.05);
        break;
      case 'spring_bounce':
        spawnMinorToast('spring_bounce', 'Boing!', 'green', 1.0);
        break;
      case 'speed_pad':
        spawnMinorToast('speed_pad', 'Speed Medallion', 'amber', 1.0);
        break;
      case 'enemy_stun':
        spawnMinorToast('enemy_stun', 'Bell Stun', 'gold', 1.0);
        break;
      case 'shield_break':
        spawnMinorToast('shield_break', 'Shield Saved!', 'sky', 1.2);
        break;
      case 'double_hop':
        spawnMinorToast('double_hop', 'Double Hop!', 'green', 0.95);
        break;
      case 'upgrade_buy':
        spawnMinorToast('upgrade_buy', 'Upgraded!', 'green', 1.0);
        break;
      case 'hit':
        spawnMinorToast('hit', 'Ouch!', 'crimson', 1.0);
        break;
      case 'coin_pickup':
        coinBumpTimer = 0.22;
        hudCoinsPillEl.classList.remove('is-bump');
        void hudCoinsPillEl.offsetWidth;
        hudCoinsPillEl.classList.add('is-bump');
        break;
      case 'apple':
        scoreBumpTimer = 0.22;
        scorePillEl.classList.remove('is-bump');
        void scorePillEl.offsetWidth;
        scorePillEl.classList.add('is-bump');
        break;
      default:
        break;
    }
  }

  function getBossStatusInfo(
    aiState: BossAIState,
    overtime: boolean,
    locked = false
  ): { text: string; cls: string } {
    if (overtime) {
      return { text: 'OVERTIME CIRCUIT!', cls: 'is-overtime' };
    }
    switch (aiState) {
      case 'vulnerable':
        return {
          text: locked ? 'BOILER LOCKED — STRIKE NOW!' : 'ALIGN BOILER — BELL / BOOST!',
          cls: 'is-vulnerable'
        };
      case 'warning':
        return { text: 'INCOMING ATTACK — WATCH LANES!', cls: '' };
      case 'attack':
        return { text: 'DODGE THE BARRAGE!', cls: '' };
      case 'entrance':
        return { text: 'STEAM-CART EXPRESS INCOMING!', cls: '' };
      case 'stagger':
        return { text: 'BOILER CRACKED!', cls: 'is-vulnerable' };
      case 'recovery':
        return {
          text: locked ? 'LOCKED ON — WAIT FOR VALVE!' : 'TRACK TARGET LANE TO LOCK!',
          cls: locked ? 'is-vulnerable' : ''
        };
      default:
        return { text: 'STAY CLOSE — WAIT FOR VALVE', cls: '' };
    }
  }

  function populateVictoryCard(snapshot: GameSnapshot): void {
    const { stats, level } = snapshot;
    const isFinalCampaignStage = level.id === 'carnival-night';
    vicNewBestEl.classList.toggle('rr-hidden', !stats.isNewBest);
    vicTitleEl.textContent = isFinalCampaignStage ? 'Grand Tour Champion!' : 'Stage Complete!';
    vicSubEl.textContent = `${level.name} Cleared`;
    vicStarsEl.innerHTML = buildStarsHtml(stats.starsEarned, 'rr-vstar');

    // Clear Next-Star Target Progress Bar w/ 2★ & 3★ tick marks
    const isEndless = level.id === 'endless';
    const masteryTarget = stats.masteryTarget ?? 2;
    const masteryCount = stats.masteryCount ?? 0;
    vicStarProgEl.classList.toggle('rr-hidden', isEndless);
    if (!isEndless) {
      const t2 = Math.max(1, level.starThresholds[1]);
      const t3 = Math.max(t2 + 1, level.starThresholds[2]);
      const fillPct = Math.max(0, Math.min(100, (stats.score / t3) * 100));
      const tick2Pct = Math.max(10, Math.min(90, (t2 / t3) * 100));
      vicStarFillEl.style.width = `${fillPct.toFixed(1)}%`;
      vicTick2El.style.left = `${tick2Pct.toFixed(1)}%`;
      if (stats.starsEarned >= 3) {
        vicStarTargetEl.textContent = 'PERFECT 3★!';
        vicStarTargetEl.classList.add('is-perfect');
      } else if (stats.score >= t3) {
        const cleanOk = stats.cleanRunEligible !== false;
        vicStarTargetEl.textContent =
          masteryCount < masteryTarget
            ? `Mastery ${masteryTarget}/${masteryTarget} needed for ★★★`
            : !cleanOk
              ? 'Clean run (≤2 hits) needed for ★★★'
              : `Mastery ${masteryTarget}/${masteryTarget} & clean run needed for ★★★`;
        vicStarTargetEl.classList.remove('is-perfect');
      } else if (stats.starsEarned === 2 || stats.score >= t2) {
        const deficit = Math.max(1, Math.ceil(t3 - stats.score));
        vicStarTargetEl.textContent = `${formatInt(deficit)} more for ★★★`;
        vicStarTargetEl.classList.remove('is-perfect');
      } else {
        const deficit = Math.max(1, Math.ceil(t2 - stats.score));
        vicStarTargetEl.textContent = `${formatInt(deficit)} more for ★★ · ★★★ at ${formatInt(t3)}`;
        vicStarTargetEl.classList.remove('is-perfect');
      }
    }

    // Stage Medal & District Mastery badges
    vicMedalRowEl.classList.toggle('is-earned', stats.medalEarned);
    vicMedalTextEl.textContent = stats.medalEarned
      ? `${level.medalTitle} — Medal Earned!`
      : `${level.medalTitle} (${stats.medalProgress}/${stats.medalTarget})`;

    const rawMasteryTarget = stats.masteryTarget ?? 0;
    const showVicMastery = !isEndless && rawMasteryTarget > 0;
    vicMasteryRowEl.classList.toggle('rr-hidden', !showVicMastery);
    if (showVicMastery) {
      const done = masteryCount >= rawMasteryTarget;
      const shownMastery = Math.min(Math.max(0, masteryCount), rawMasteryTarget);
      vicMasteryRowEl.classList.toggle('is-earned', done);
      vicMasteryTextEl.textContent = done
        ? `Mastery ${shownMastery}/${rawMasteryTarget} — Complete!`
        : `Mastery ${shownMastery}/${rawMasteryTarget}`;
    }

    vicScoreEl.textContent = formatInt(stats.score);
    vicBestEl.textContent = `Best: ${formatInt(Math.max(stats.highScore, stats.score))}`;

    // Reconciled Coin Ledger: separate newly credited coins when retrying from Boss checkpoint!
    const ledger = stats.ledger;
    const clearBonus = Math.max(0, Math.round(ledger.clearBonus));
    const rawTotal = ledger.totalAwarded > 0
      ? Math.round(ledger.totalAwarded)
      : Math.round(ledger.distanceCoins + ledger.pickupCoins + ledger.skillCoins + ledger.bossCoins + clearBonus);
    const collected = Math.max(0, rawTotal - clearBonus);
    const prevBanked = Math.max(0, Math.round(stats.previouslyBankedCheckpointCoins));
    const newlyBanked = Math.max(0, Math.round(stats.newlyBankedCoins));
    if (prevBanked > 0) {
      if (collected >= prevBanked) {
        const newlyCollected = collected - prevBanked;
        vicLedgerEl.textContent =
          `Run ${formatInt(collected)} (${formatInt(prevBanked)} banked · +${formatInt(newlyCollected)} new) + Clear Bonus ${formatInt(clearBonus)} = +${formatInt(newlyBanked)} new`;
      } else {
        vicLedgerEl.textContent =
          `Run ${formatInt(collected)} + Clear Bonus ${formatInt(clearBonus)} (${formatInt(prevBanked)} banked · +${formatInt(newlyBanked)} new)`;
      }
    } else {
      vicLedgerEl.textContent = `Collected ${formatInt(collected)} + Clear Bonus ${formatInt(clearBonus)} = +${formatInt(rawTotal)}`;
    }

    vicEnemiesEl.textContent = formatInt(stats.enemiesDefeated);
    vicEnemiesLblEl.textContent = stats.enemiesDefeated === 1 ? 'Enemy' : 'Enemies';
    vicTotalCoinsEl.textContent = formatInt(stats.totalCoins);
    nextLevelLabel.textContent = isFinalCampaignStage ? 'ENDLESS TOUR' : 'NEXT STAGE';
  }

  function populateGameOverCard(snapshot: GameSnapshot): void {
    const { stats, level, canRetryFromBoss } = snapshot;
    const bossEscaped = stats.bossOutcome === 'escaped';
    goNewBestEl.classList.toggle('rr-hidden', !stats.isNewBest);
    goTitleEl.textContent = bossEscaped ? 'Baron Bullfrog Escaped!' : 'Run Complete';
    goSubEl.textContent = bossEscaped
      ? 'Retry right from the Boss Circuit or tune up in the Workshop'
      : level.id === 'endless'
        ? `Tour ${Math.max(1, stats.endlessTour)} · Endless Grand Tour`
        : 'Tune up your bike and ride again';

    retryBossBtn.classList.toggle('rr-hidden', !canRetryFromBoss);

    goScoreEl.textContent = formatInt(stats.score);
    goBestEl.textContent = `Best: ${formatInt(Math.max(stats.highScore, stats.score))}`;

    // Game Over Star Progress Track & Next-Star Target (matching Victory!)
    const isEndless = level.id === 'endless';
    goStarProgEl.classList.toggle('rr-hidden', isEndless);
    if (!isEndless) {
      const t1 = Math.max(1, level.starThresholds[0]);
      const t2 = Math.max(t1 + 1, level.starThresholds[1]);
      const t3 = Math.max(t2 + 1, level.starThresholds[2]);
      const fillPct = Math.max(0, Math.min(100, (stats.score / t3) * 100));
      const tick2Pct = Math.max(10, Math.min(90, (t2 / t3) * 100));
      goStarFillEl.style.width = `${fillPct.toFixed(1)}%`;
      goTick2El.style.left = `${tick2Pct.toFixed(1)}%`;
      const goMasteryTarget = stats.masteryTarget ?? 2;
      const goMasteryCount = stats.masteryCount ?? 0;
      const goCleanEligible = stats.cleanRunEligible !== false;
      if (stats.score >= t3) {
        if (goMasteryCount >= goMasteryTarget && goCleanEligible) {
          goStarTargetEl.textContent = '3★ PACE! Reach the finish for ★★★';
          goStarTargetEl.classList.add('is-perfect');
        } else if (goMasteryCount < goMasteryTarget) {
          goStarTargetEl.textContent = `Mastery ${goMasteryCount}/${goMasteryTarget} for ★★★`;
          goStarTargetEl.classList.remove('is-perfect');
        } else {
          goStarTargetEl.textContent = 'Clean run (≤2 hits) needed for ★★★';
          goStarTargetEl.classList.remove('is-perfect');
        }
      } else if (stats.score >= t2) {
        const deficit = Math.max(1, Math.ceil(t3 - stats.score));
        goStarTargetEl.textContent = `${formatInt(deficit)} more for ★★★`;
        goStarTargetEl.classList.remove('is-perfect');
      } else if (stats.score >= t1) {
        const deficit = Math.max(1, Math.ceil(t2 - stats.score));
        goStarTargetEl.textContent = `${formatInt(deficit)} more for ★★ · ★★★ at ${formatInt(t3)}`;
        goStarTargetEl.classList.remove('is-perfect');
      } else {
        const deficit = Math.max(1, Math.ceil(t1 - stats.score));
        goStarTargetEl.textContent = `${formatInt(deficit)} more for ★ · ★★ at ${formatInt(t2)}`;
        goStarTargetEl.classList.remove('is-perfect');
      }
    }

    goDistEl.textContent = `${formatInt(stats.distance)} m`;
    const totalEarned = stats.ledger.totalAwarded > 0 ? stats.ledger.totalAwarded : stats.coinsEarned;
    const prevBanked = Math.max(0, Math.round(stats.previouslyBankedCheckpointCoins));
    const newlyBanked = Math.max(0, Math.round(stats.newlyBankedCoins));
    if (prevBanked > 0) {
      goCoinsEl.textContent = `+${formatInt(newlyBanked)}`;
      goCoinsLblEl.textContent = 'New Coins';
      goLedgerEl.classList.remove('rr-hidden');
      goLedgerEl.textContent = `Coins: +${formatInt(newlyBanked)} new (${formatInt(prevBanked)} already banked)`;
    } else {
      goCoinsEl.textContent = `+${formatInt(totalEarned)}`;
      goCoinsLblEl.textContent = 'Coins Earned';
      goLedgerEl.classList.add('rr-hidden');
    }
    goEnemiesEl.textContent = formatInt(stats.enemiesDefeated);
    goEnemiesLblEl.textContent = stats.enemiesDefeated === 1 ? 'Enemy' : 'Enemies';
    goApplesEl.textContent = formatInt(stats.apples);
    goPigeonsEl.textContent = formatInt(stats.pigeonsFlushed);
    goComboEl.textContent = `×${Math.max(1, stats.maxCombo)}`;
  }

  function update(snapshot: GameSnapshot, dt: number): void {
    if (appMode === 'cinema') return;

    const { phase, stats, events, cameraMode, bellPulse, level, upgrades, boss } = snapshot;
    const affordable = canAffordAnyUpgrade(upgrades);
    syncCoinBank(upgrades.coins, affordable);

    // 1. Fresh-run / level-jump / rewind detection (resets stale hearts, boss & toasts!)
    const levelChanged = lastSnapshotLevelId !== null && level.id !== lastSnapshotLevelId;
    const elapsedRewound = lastSnapshotElapsed >= 0 && snapshot.elapsed < lastSnapshotElapsed - 0.01;
    if (levelChanged || elapsedRewound) {
      clearToasts();
      resetRunHudCaches();
    }
    lastSnapshotLevelId = level.id;

    if (phase !== lastPhase) {
      const prevPhase = lastPhase;
      lastPhase = phase;
      syncVisibility();

      if (phase === 'garage') {
        garageVisitCount++;
        garageBoughtThisVisit = false;
        setLocalGarageFocus(snapshot.garageFocusPart);
      } else if (prevPhase === 'garage') {
        activeGarageFocus = null;
        for (const ref of upgradeRefs) ref.rowEl.classList.remove('is-focused');
      }

      if (phase === 'playing' && prevPhase !== 'paused') {
        clearToasts();
        resetRunHudCaches();
        displayedScore = stats.score;
        lastScoreTarget = stats.score;
        lastCombo = stats.combo;
      }

      if (phase === 'victory') {
        clearToasts();
        populateVictoryCard(snapshot);
      }

      if (phase === 'gameover') {
        clearToasts();
        populateGameOverCard(snapshot);
      }
    }

    // 2. Title screen
    if (phase === 'title') {
      const hs = Math.round(Math.max(upgrades.globalBestScore, stats.highScore, stats.bestScore));
      if (hs !== lastRenderedTitleBest) {
        lastRenderedTitleBest = hs;
        titleBestBadge.classList.toggle('rr-hidden', hs <= 0);
        if (hs > 0) titleBestVal.textContent = formatInt(hs);
      }
      const stageTag = level.id === 'endless' ? '∞' : `S${level.index + 1}`;
      if (stageTag !== lastStageLabel) {
        lastStageLabel = stageTag;
        titleStagePill.textContent = stageTag;
      }
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      return;
    }

    // 3. Stage Select
    if (phase === 'levels') {
      syncLevelCards(snapshot);
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      return;
    }

    // 4. Live 3D Bike Workshop / Garage
    if (phase === 'garage') {
      syncGarage(snapshot);
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      return;
    }

    // 5. Stage Intro Banner (2.2s skippable cinematic banner — fades HUD cleanly, controls stay live!)
    const showIntro = phase === 'playing' && stats.stageIntroTimer > 0.01;
    if (showIntro !== lastIntroVisible || (showIntro && lastIntroLevelId !== level.id)) {
      lastIntroVisible = showIntro;
      lastIntroLevelId = level.id;
      stageIntroEl.classList.toggle('rr-hidden', !showIntro);
      hudTopEl.classList.toggle('is-intro-active', showIntro);
      if (showIntro) {
        stageIntroKickerEl.textContent = level.badge;
        stageIntroTitleEl.textContent = level.name;
        stageIntroMedalEl.textContent = `${level.medalTitle}: ${level.medalDesc}`;
      }
    }
    if (showIntro) {
      const fadeOut = stats.stageIntroTimer < 0.35 ? stats.stageIntroTimer / 0.35 : 1;
      stageIntroEl.style.opacity = fadeOut.toFixed(3);
    }

    // 6. Discrete events during active gameplay (monotonic ev.id deduplication!)
    if (events.length > 0 && phase === 'playing') {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (typeof ev.id === 'number') {
          if (consumedEventIds.has(ev.id)) continue;
          consumedEventIds.add(ev.id);
          if (consumedEventIds.size > 160) {
            const oldest = consumedEventIds.values().next().value;
            if (oldest !== undefined) consumedEventIds.delete(oldest);
          }
          handleEventCallout(ev, stats.combo);
        } else {
          const fallbackKey = `${snapshot.elapsed.toFixed(4)}|${i}|${ev.type}|${ev.label ?? ''}`;
          if (dt === 0 && fallbackKey === lastNoIdEventKey) continue;
          lastNoIdEventKey = fallbackKey;
          handleEventCallout(ev, stats.combo);
        }
      }
    }
    lastSnapshotElapsed = snapshot.elapsed;

    // 7. Animate Structured Toast Lanes (1 Hero Banner + 2 Right-Edge Minor Lanes w/ 44px spacing!)
    if (heroToast.active) {
      heroToast.age += dt;
      if (heroToast.age >= heroToast.duration) {
        heroToast.active = false;
        heroToastEl.style.opacity = '0';
      } else {
        const p = heroToast.age / heroToast.duration;
        const enter = Math.min(1, p / 0.14);
        const exit = p > 0.78 ? 1 - (p - 0.78) / 0.22 : 1;
        const scale = 0.92 + 0.08 * (1 - Math.pow(1 - enter, 3));
        heroToastEl.style.opacity = (enter * exit).toFixed(3);
        heroToastEl.style.transform = `translate(-50%, 0px) scale(${scale.toFixed(3)})`;
      }
    }

    // Sort active minor lanes cleanly by age (newest top = lane 0, older = lane 1 at +44px)
    const activeMinors: MinorToastSlot[] = [];
    for (let i = 0; i < MINOR_LANE_COUNT; i++) {
      const slot = minorSlots[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.duration) {
        slot.active = false;
        slot.el.style.opacity = '0';
        continue;
      }
      activeMinors.push(slot);
    }
    activeMinors.sort((a, b) => a.age - b.age);
    for (let lane = 0; lane < activeMinors.length; lane++) {
      const slot = activeMinors[lane];
      const p = slot.age / slot.duration;
      const enter = Math.min(1, p / 0.16);
      const exit = p > 0.74 ? 1 - (p - 0.74) / 0.26 : 1;
      const slideX = (1 - enter) * 18;
      const laneY = lane * 44;
      slot.el.style.opacity = (enter * exit).toFixed(3);
      slot.el.style.transform = `translate(${slideX.toFixed(1)}px, ${laneY}px)`;
    }

    // 7B. Animate Rider-Anchored Score Tickers (clamped safely inside viewport & below top HUD!)
    const activeTickers: RiderTickerSlot[] = [];
    for (let i = 0; i < RIDER_TICKER_COUNT; i++) {
      const slot = riderTickerSlots[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.duration) {
        slot.active = false;
        slot.el.style.opacity = '0';
        continue;
      }
      activeTickers.push(slot);
    }
    if (activeTickers.length > 0) {
      activeTickers.sort((a, b) => a.age - b.age);
      const vw = Math.max(320, window.innerWidth);
      const vh = Math.max(320, window.innerHeight);
      const isCompact = vw <= 820;
      const offsetX = vw <= 540 ? 54 : 95;
      const offsetY = -35;
      const minY = isCompact ? 116 : 74;
      const maxY = Math.max(minY, vh - (isCompact ? 114 : 68));
      const baseAnchorX = riderAnchorSx * vw + offsetX;
      const baseAnchorY = riderAnchorSy * vh + offsetY;

      for (let idx = 0; idx < activeTickers.length; idx++) {
        const slot = activeTickers[idx];
        const p = slot.age / slot.duration;
        const enter = Math.min(1, 0.58 + (p / 0.09) * 0.42);
        const exit = p > 0.68 ? 1 - (p - 0.68) / 0.32 : 1;
        const scale = 0.88 + 0.12 * (1 - Math.pow(1 - enter, 3));
        const riseY = -14 * p;
        const estW = slot.el.offsetWidth || 168;
        const clampedX = Math.max(12, Math.min(vw - estW - 12, baseAnchorX));
        const clampedY = Math.max(minY, Math.min(maxY, baseAnchorY - idx * 32 + riseY));
        slot.el.style.opacity = (enter * exit).toFixed(3);
        slot.el.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      }
    }

    // 8. Edge flash & subtle neutral/cool boost vignette (speed lines live in WebGPU postprocess!)
    const flashOpacity = phase === 'playing' ? Math.max(0, Math.min(1, stats.hitFlash)) * 0.72 : 0;
    flashEl.style.opacity = flashOpacity > 0.005 ? flashOpacity.toFixed(3) : '0';

    const boostVigOpacity = phase === 'playing' && stats.boostActive > 0 ? Math.min(1, stats.boostActive * 1.1) : 0;
    boostVigEl.style.opacity = boostVigOpacity > 0.005 ? boostVigOpacity.toFixed(3) : '0';

    // 9. Hearts (3–5 dynamic slots matching armor upgrade, reset cleanly on fresh runs!)
    const maxHearts = Math.max(1, Math.min(MAX_RENDERED_HEARTS, stats.maxHearts));
    if (maxHearts !== lastMaxHearts || stats.hearts !== lastHearts) {
      const hadValidPrev = lastHearts >= 0 && lastMaxHearts === maxHearts;
      const lost = hadValidPrev && stats.hearts < lastHearts;
      for (let i = 0; i < MAX_RENDERED_HEARTS; i++) {
        const el = heartEls[i];
        const inRange = i < maxHearts;
        el.classList.toggle('rr-hidden', !inRange);
        if (!inRange) continue;
        const filled = i < stats.hearts;
        const wasFilled = i < lastHearts;
        el.classList.toggle('is-empty', !filled);
        el.classList.remove('is-lost', 'is-healed');
        if (hadValidPrev) {
          if (lost && wasFilled && !filled) {
            void el.offsetWidth;
            el.classList.add('is-lost');
          } else if (!lost && !wasFilled && filled) {
            void el.offsetWidth;
            el.classList.add('is-healed');
          }
        }
      }
      lastHearts = stats.hearts;
      lastMaxHearts = maxHearts;
    }

    // 10. Bubble Shield pill (armor >= 2)
    const hasShield = stats.shieldMaxCooldown > 0;
    shieldPillEl.classList.toggle('rr-hidden', !hasShield);
    if (hasShield) {
      const sText = stats.shieldReady ? 'READY' : `${Math.ceil(stats.shieldCooldown)}s`;
      if (sText !== lastShieldText) {
        lastShieldText = sText;
        shieldValEl.textContent = sText;
      }
      shieldPillEl.classList.toggle('is-ready', stats.shieldReady);
      shieldPillEl.classList.toggle('is-recharging', !stats.shieldReady);
    }

    // 11. Animated Score ticker
    if (stats.score !== lastScoreTarget) {
      if (stats.score < lastScoreTarget) displayedScore = stats.score;
      lastScoreTarget = stats.score;
    }
    const diff = lastScoreTarget - displayedScore;
    if (Math.abs(diff) < 1) {
      displayedScore = lastScoreTarget;
    } else {
      displayedScore += diff * Math.min(1, dt * 14);
    }
    const scoreText = formatInt(displayedScore);
    if (scoreText !== lastRenderedScoreText) {
      lastRenderedScoreText = scoreText;
      scoreValEl.textContent = scoreText;
    }
    if (scoreBumpTimer > 0) {
      scoreBumpTimer = Math.max(0, scoreBumpTimer - dt);
      if (scoreBumpTimer === 0) scorePillEl.classList.remove('is-bump');
    }

    // 11B. Live 60m Pace Split Delta (auto-hides smoothly after 2.2s!)
    const splitBucket = Math.floor(Math.max(0, stats.distance) / 60);
    const curSplit =
      typeof stats.splitDelta === 'number' && Number.isFinite(stats.splitDelta)
        ? Math.round(stats.splitDelta)
        : null;
    if (
      phase === 'playing' &&
      curSplit !== null &&
      (curSplit !== lastSplitDelta || (splitBucket > lastSplitBucket && splitBucket > 0))
    ) {
      lastSplitDelta = curSplit;
      lastSplitBucket = splitBucket;
      splitDeltaTimer = 2.2;
      const ahead = curSplit >= 0;
      splitDeltaEl.textContent = ahead ? `+${formatInt(curSplit)}` : `-${formatInt(Math.abs(curSplit))}`;
      splitDeltaEl.classList.toggle('is-ahead', ahead);
      splitDeltaEl.classList.toggle('is-behind', !ahead);
      splitDeltaEl.classList.remove('rr-hidden');
    } else if (curSplit === null) {
      lastSplitDelta = null;
    }
    if (splitDeltaTimer > 0) {
      splitDeltaTimer = Math.max(0, splitDeltaTimer - dt);
      if (splitDeltaTimer <= 0) {
        splitDeltaEl.classList.add('rr-hidden');
        splitDeltaEl.style.opacity = '0';
      } else {
        const fade = splitDeltaTimer < 0.35 ? splitDeltaTimer / 0.35 : 1;
        splitDeltaEl.style.opacity = fade.toFixed(3);
      }
    }

    // 12. Coins Earned HUD pill
    const runCoins = Math.max(0, Math.round(stats.coinsEarned));
    if (runCoins !== lastRenderedRunCoins) {
      lastRenderedRunCoins = runCoins;
      hudCoinsValEl.textContent = `+${formatInt(runCoins)}`;
    }
    if (coinBumpTimer > 0) {
      coinBumpTimer = Math.max(0, coinBumpTimer - dt);
      if (coinBumpTimer === 0) hudCoinsPillEl.classList.remove('is-bump');
    }

    // 13. Top-center Level Progress Bar + Mastery Badge + Endless Contract OR 3-Segment Cracked Boiler Boss Bar
    const showBoss = boss.active && !boss.defeated;
    if (showBoss !== lastBossActive) {
      lastBossActive = showBoss;
      bossBarEl.classList.toggle('rr-hidden', !showBoss);
      centerRowEl.classList.toggle('rr-hidden', showBoss);
    }
    if (showBoss) {
      if (boss.hp !== lastBossHp) {
        lastBossHp = boss.hp;
        for (let i = 0; i < BOSS_SEGMENTS; i++) {
          boilerSegEls[i].classList.toggle('is-cracked', i >= boss.hp);
        }
      }
      if (boss.phase !== lastBossPhase) {
        lastBossPhase = boss.phase;
        bossPhaseEl.textContent = `PHASE ${boss.phase}`;
      }
      const lockReq = boss.counterLockRequired ?? 18;
      const bossLocked = (boss.counterLockTicks ?? 0) >= lockReq;
      const statusKey = `${boss.aiState}|${boss.overtime ? 1 : 0}|${bossLocked ? 1 : 0}`;
      if (statusKey !== lastBossStatusKey) {
        lastBossStatusKey = statusKey;
        const info = getBossStatusInfo(boss.aiState, boss.overtime, bossLocked);
        bossStatusEl.textContent = info.text;
        bossStatusEl.classList.toggle('is-vulnerable', info.cls === 'is-vulnerable');
        bossStatusEl.classList.toggle('is-overtime', info.cls === 'is-overtime');
        bossBarEl.classList.toggle('is-vulnerable', boss.aiState === 'vulnerable' && !boss.overtime);
        bossBarEl.classList.toggle('is-overtime', boss.overtime);
      }
    } else {
      const hasGoal = stats.goalDistance > 0;
      progressTrackEl.classList.toggle('rr-hidden', !hasGoal);
      progressFlagEl.classList.toggle('rr-hidden', !hasGoal);
      const distText = hasGoal
        ? `${formatInt(stats.distance)}/${formatInt(stats.goalDistance)}m`
        : `T${Math.max(1, stats.endlessTour)} · ${formatInt(stats.distance)} m`;
      if (distText !== lastRenderedDistText) {
        lastRenderedDistText = distText;
        distValEl.textContent = distText;
      }
      if (hasGoal) {
        const pct = Math.round(Math.max(0, Math.min(1, stats.levelProgress)) * 100);
        if (pct !== lastProgressPct) {
          lastProgressPct = pct;
          progressFillEl.style.width = `${pct}%`;
        }
      }

      // Compact Mastery Progress Badge beside stage progress pill (turns gold at 2/2!)
      const mTarget = stats.masteryTarget ?? 0;
      const mCount = Math.max(0, stats.masteryCount ?? 0);
      const showMastery = hasGoal && mTarget > 0;
      const shownMastery = showMastery ? Math.min(mCount, mTarget) : 0;
      const masteryKey = showMastery ? `${shownMastery}/${mTarget}` : '';
      if (masteryKey !== lastMasteryKey) {
        lastMasteryKey = masteryKey;
        masteryPillEl.classList.toggle('rr-hidden', !showMastery);
        if (showMastery) {
          masteryValEl.textContent = `Mastery ${shownMastery}/${mTarget}`;
          masteryPillEl.classList.toggle('is-complete', mCount >= mTarget);
        }
      }
    }

    // 13B. Endless District Contract Pill & 3-Lane Rest-Area Choice Signpost
    const contractText = stats.endlessContractText ?? '';
    const showContract = !showBoss && level.id === 'endless' && contractText.length > 0;
    const cProg = Math.max(0, stats.endlessContractProgress ?? 0);
    const cTarget = Math.max(1, stats.endlessContractTarget ?? 1);
    const cDone = stats.endlessContractDone === true;
    const contractKey = showContract ? `${contractText}|${cProg}/${cTarget}|${cDone ? 1 : 0}` : '';
    if (contractKey !== lastContractKey) {
      lastContractKey = contractKey;
      contractPillEl.classList.toggle('rr-hidden', !showContract);
      if (showContract) {
        contractTextEl.textContent = contractText;
        contractProgEl.textContent = cDone ? 'DONE' : `${cProg}/${cTarget}`;
        contractCheckEl.classList.toggle('rr-hidden', !cDone);
        contractPillEl.classList.toggle('is-done', cDone);
      }
    }

    const showRest = phase === 'playing' && !showIntro && stats.endlessRestChoiceActive === true;
    const restLabel = stats.endlessRestChoiceLabel || '← ♥ Heal · ↑ ⚡ Boost · → 1.25× Skill';
    const restKey = showRest ? restLabel : '';
    if (restKey !== lastRestChoiceKey) {
      lastRestChoiceKey = restKey;
      restSignpostEl.classList.toggle('rr-hidden', !showRest);
      if (showRest) {
        restSignpostEl.textContent = restLabel;
      }
    }

    // 14. Double-hop pip & Bell cooldown ring
    doubleHopPillEl.classList.toggle('rr-hidden', !stats.doubleHopReady);
    const bellReadyFrac =
      stats.bellMaxCooldown > 0.01
        ? 1 - Math.max(0, Math.min(1, stats.bellCooldown / stats.bellMaxCooldown))
        : 1;
    bellRingEl.style.strokeDashoffset = (bellRingCirc * (1 - bellReadyFrac)).toFixed(2);
    bellPillEl.classList.toggle('is-cooling', stats.bellCooldown > 0.05);
    bellPillEl.classList.toggle('is-ring', bellPulse > 0.15);

    // 15. Speed & Combo / 5 Named Flow Family SVG Icons / 3 Overdrive Diamonds / FLOW ×6..×8 Badge
    const speedKmh = String(Math.max(0, Math.round(stats.speed * 3.6)));
    if (speedKmh !== lastRenderedSpeedText) {
      lastRenderedSpeedText = speedKmh;
      speedValEl.textContent = speedKmh;
    }

    const families = stats.flowFamilies;
    const fallbackLitCount = Math.max(0, Math.min(5, Math.round(stats.flowCharge * 5)));
    const hasLitFamilies = families ? families.length > 0 : fallbackLitCount > 0;
    const odPips = Math.max(0, Math.min(OVERDRIVE_PIP_COUNT, Math.floor(stats.overdrivePips ?? 0)));
    const odActive = stats.overdriveActive === true;
    const showCombo = stats.combo > 1 || stats.flowActive || hasLitFamilies || odPips > 0 || odActive;
    comboPillEl.classList.toggle('rr-hidden', !showCombo);
    if (showCombo) {
      if (
        stats.combo !== lastCombo ||
        stats.flowActive !== lastFlowActive ||
        odActive !== lastOverdriveActive
      ) {
        comboValEl.textContent = odActive
          ? `OVERDRIVE ×${stats.combo}`
          : stats.flowActive
            ? `FLOW ×${stats.combo}`
            : `×${stats.combo}`;
        comboPillEl.classList.toggle('is-hot', !stats.flowActive && !odActive && stats.combo >= 4);
        comboPillEl.classList.toggle('is-flow', stats.flowActive && !odActive);
        comboPillEl.classList.toggle('is-overdrive', odActive);
        flowBarWrapEl.classList.toggle('rr-hidden', !stats.flowActive);
        if (
          stats.combo > lastCombo ||
          (stats.flowActive && !lastFlowActive) ||
          (odActive && !lastOverdriveActive)
        ) {
          comboPopTimer = 0.28;
          comboPillEl.classList.remove('is-pop');
          void comboPillEl.offsetWidth;
          comboPillEl.classList.add('is-pop');
        }
      }

      if (odPips !== lastOverdrivePips || odActive !== lastOverdriveActive) {
        lastOverdrivePips = odPips;
        for (let d = 0; d < overdrivePipEls.length; d++) {
          const lit = odActive || d < odPips;
          overdrivePipEls[d].classList.toggle('is-lit', lit);
          overdrivePipEls[d].classList.toggle('is-active', odActive);
        }
      }

      // Always keep the 5 named Flow Family micro-icons visible and up-to-date (lit golden during Flow!)
      const famKey = families
        ? families.join(',')
        : stats.flowActive
          ? 'all'
          : `n:${fallbackLitCount}`;
      if (famKey !== lastFlowFamilyKey) {
        lastFlowFamilyKey = famKey;
        for (let p = 0; p < flowFamilyEls.length; p++) {
          const lit = families
            ? families.includes(flowFamilyEls[p].family)
            : stats.flowActive || p < fallbackLitCount;
          flowFamilyEls[p].el.classList.toggle('is-lit', lit);
        }
      }

      if (stats.flowActive) {
        const flowFrac = Math.max(0, Math.min(1, stats.flowTimer / Math.max(0.1, stats.flowMaxTimer)));
        flowBarFillEl.style.width = `${(flowFrac * 100).toFixed(1)}%`;
        comboRingEl.style.strokeDashoffset = (ringCircumference * (1 - flowFrac)).toFixed(2);
      } else {
        const frac = stats.combo > 1 ? Math.max(0, Math.min(1, stats.comboTimer / COMBO_DURATION)) : 1;
        comboRingEl.style.strokeDashoffset = (ringCircumference * (1 - frac)).toFixed(2);
      }
    }
    lastCombo = stats.combo;
    lastFlowActive = stats.flowActive;
    lastOverdriveActive = odActive;
    if (comboPopTimer > 0) {
      comboPopTimer = Math.max(0, comboPopTimer - dt);
      if (comboPopTimer === 0) comboPillEl.classList.remove('is-pop');
    }

    // 16. Live pendingTrickScore Popup Chip (bright gold in Perfect Landing window w/ RELEASE! / STYLE HOLD cue!)
    const perfectWin = phase === 'playing' && stats.perfectWindowActive === true;
    const styleHold = phase === 'playing' && stats.styleHoldActive === true;
    const showTrick = phase === 'playing' && (stats.pendingTrickScore > 0 || styleHold || perfectWin);
    if (showTrick !== lastTrickVisible) {
      lastTrickVisible = showTrick;
      trickChipEl.classList.toggle('rr-hidden', !showTrick);
    }
    if (perfectWin !== lastPerfectWindow || styleHold !== lastStyleHold) {
      lastPerfectWindow = perfectWin;
      lastStyleHold = styleHold;
      trickChipEl.classList.toggle('is-perfect-window', perfectWin);
      trickChipEl.classList.toggle('is-style-hold', !perfectWin && styleHold);
      touchTrickBtn.classList.toggle('is-perfect-window', perfectWin);
      if (perfectWin) {
        trickCueEl.textContent = 'RELEASE!';
        trickCueEl.classList.remove('rr-hidden');
      } else if (styleHold) {
        trickCueEl.textContent = 'STYLE HOLD';
        trickCueEl.classList.remove('rr-hidden');
      } else {
        trickCueEl.classList.add('rr-hidden');
      }
    }
    if (showTrick) {
      const chainSuffix = (stats.trickChainCount ?? 0) > 1 ? ` ×${stats.trickChainCount}` : '';
      const tKind = `${TRICK_LABELS[stats.activeTrickKind] || 'AERIAL TRICK'}${chainSuffix}`;
      const tPts = `+${formatInt(stats.pendingTrickScore)}`;
      const key = `${tKind}|${tPts}`;
      if (key !== lastTrickText) {
        lastTrickText = key;
        trickKindEl.textContent = tKind;
        trickPtsEl.textContent = tPts;
      }
    }

    // 17. Stage 1 Non-Blocking Contextual Onboarding Prompt (touch-button badges on mobile/coarse!)
    const prompt = phase === 'playing' && !showIntro ? snapshot.onboardingPrompt : null;
    const isTouchUi =
      touchState.touchSeq > 0 ||
      window.innerWidth <= 820 ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
    const promptKey = prompt ? `${isTouchUi ? 'T' : 'K'}|${prompt.keyHint}|${prompt.text}` : '';
    if (promptKey !== lastOnboardKey) {
      lastOnboardKey = promptKey;
      onboardingEl.classList.toggle('rr-hidden', !prompt);
      if (prompt) {
        let displayKey = prompt.keyHint;
        let displayText = prompt.text;
        if (isTouchUi) {
          const kh = prompt.keyHint.trim().toUpperCase();
          if (kh === 'SHIFT' || kh.includes('SHIFT') || kh.includes('BOOST')) {
            displayKey = 'BOOST';
            displayText = 'Charge at 50%! Tap BOOST for Turbo';
          } else if (kh === 'F / Q' || kh === 'F' || kh === 'Q' || kh.includes('TRICK') || kh.includes('WAVE')) {
            displayKey = 'TRICK';
            displayText = 'Tap or hold TRICK mid-air for Style Hold!';
          } else if (kh === 'SPACE' || kh.includes('SPACE') || kh.includes('HOP')) {
            displayKey = 'HOP';
            displayText = 'Tap or hold HOP over crates & puddles';
          } else if (kh === 'E' || kh === 'B' || kh === 'B / E' || kh === 'E / B' || kh.includes('BELL')) {
            displayKey = 'BELL';
            displayText = 'Tap BELL to flush pigeons & stun';
          } else if (kh.includes('A / D') || kh.includes('←') || kh.includes('→')) {
            displayKey = '◀ ▶';
            displayText = 'Hold ◀ ▶ or drag to steer & Carve';
          }
        }
        onboardKeyEl.textContent = displayKey;
        onboardTextEl.textContent = displayText;
      }
    }

    // 18. Honest Boost Bar (drains stats.boostActive / stats.boostDuration while active!)
    const isActive = stats.boostActive > 0;
    const isRecovering = !isActive && stats.boostRecovery > 0;
    const boostFrac = isActive
      ? Math.max(0, Math.min(1, stats.boostActive / Math.max(0.1, stats.boostDuration)))
      : Math.max(0, Math.min(1, stats.boostCharge));
    const boostPct = Math.round(boostFrac * 100);
    if (boostPct !== lastBoostPct) {
      lastBoostPct = boostPct;
      boostFillEl.style.width = `${boostPct}%`;
    }
    const isReady = !isActive && !isRecovering && stats.boostCharge >= BOOST_MIN_CHARGE;
    if (isReady !== lastBoostReady) {
      lastBoostReady = isReady;
      boostBtnEl.classList.toggle('is-ready', isReady);
      touchBoostBtn.classList.toggle('is-ready', isReady);
    }
    if (isActive !== lastBoostActive) {
      lastBoostActive = isActive;
      boostBtnEl.classList.toggle('is-active', isActive);
    }
    if (isRecovering !== lastBoostRecovering) {
      lastBoostRecovering = isRecovering;
      boostBtnEl.classList.toggle('is-recovering', isRecovering);
    }

    // 19. Touch bell pulse & camera tooltip
    touchBellBtn.classList.toggle('is-ring', bellPulse > 0.15);
    if (cameraMode !== lastCameraMode) {
      lastCameraMode = cameraMode;
      cameraBtnEl.title = CAMERA_LABELS[cameraMode];
    }
  }

  function getTouchInput(): TouchInputState {
    return touchState;
  }

  function dispose(): void {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
    root.remove();
    styleEl.remove();
  }

  syncVisibility();

  return {
    setAppMode,
    setMuted,
    clearToasts,
    updateRiderAnchor,
    update,
    getTouchInput,
    dispose
  };
}
