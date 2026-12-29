import type { BikeKinematics, FrogActionState as TimelineFrogActionState } from '../timeline.ts';

/**
 * Shared game-state contracts for "Ribbit Ride" (Frog Bike Street).
 *
 * Coordinate convention (matching src/timeline.ts & src/street.ts):
 *   +Z = forward down the European cobblestone street
 *   +Y = up
 *   +X = rider's LEFT  (-X = rider's RIGHT)
 *   Cobblestone road spans x in [-2.95, +2.95]; drivable lane is x in [-2.35, +2.35].
 */

export type TrickKind = 'none' | 'ribbit' | 'tailwhip' | 'flip';

/**
 * Extend FrogActionState with optional expressive gameplay pose channels so
 * Cinema Mode (src/timeline.ts) remains untouched and 100% compatible.
 */
declare module '../timeline.ts' {
  interface FrogActionState {
    /** Aero tuck blend [0..1] during boost / high-speed sprint. */
    tuck?: number;
    /** Active aerial trick blend [0..1]. */
    trick?: number;
    /** Active aerial trick flavor. */
    trickKind?: TrickKind;
    /** Normalized trick cycle progress [0..1]. */
    trickPhase?: number;
    /** Impact/landing brace blend [0..1]. */
    brace?: number;
    /** Victory / flow celebration blend [0..1]. */
    cheer?: number;
    /** Near-hit / wobble panic blend [0..1]. */
    panic?: number;
    /** Normalized forward speed in [0..1] for pose energy & ear/scarf drive. */
    speedNorm?: number;
    /** Vertical bunny-hop velocity (m/s) for anticipation/apex follow-through. */
    jumpVy?: number;
    /** Celebratory style-hold aerial pose blend [0..1]. */
    styleHold?: number;
    /** Flow intensity [0..1] scaling rim glow & cheer from x6 -> x8 / Overdrive. */
    flowIntensity?: number;
    /** Carve lean tier [0..3] deepening lean to 0.46 rad at tier 2+. */
    carveLeanTier?: number;
  }
}

export type { BikeKinematics };
export type FrogActionState = TimelineFrogActionState;

export const ROAD_HALF_WIDTH = 2.95;
export const GAME_LANE_HALF_WIDTH = 2.35;
export const BOOST_MIN_CHARGE = 0.50;
export const MAX_HEARTS = 3;
export const MAX_COMBO = 8;
export const COMBO_DURATION = 4.2;

/** Shared Phase 3 Baron Bullfrog steam sweep warning/active timing & reach constants. */
export const BOSS_STEAM_WARN_DUR = 0.85;
export const BOSS_STEAM_ACTIVE_DUR = 1.05;
export const BOSS_STEAM_LEAD = 8.0;
export const BOSS_STEAM_REACH = 12.2;

/** Matching crowned cobblestone road height in src/street.ts. */
export function roadSurfaceY(x: number): number {
  const n = x / ROAD_HALF_WIDTH;
  return -0.025 * n * n;
}

export type GamePhase =
  | 'title'
  | 'levels'
  | 'garage'
  | 'playing'
  | 'paused'
  | 'victory'
  | 'gameover';

export type GameCameraMode = 'chase' | 'hero' | 'wheel';

export type LevelId =
  | 'bakery-morning'
  | 'sunset-market'
  | 'rainy-twilight'
  | 'carnival-night'
  | 'endless';

export type MusicThemeId = 'morning' | 'sunset' | 'rainy' | 'carnival';

export type BikeUpgradeKey = 'drivetrain' | 'suspension' | 'bell' | 'magnet' | 'armor';

export type BikePaintId = 'mint' | 'crimson' | 'royal' | 'gold';

/** The 5 explicit Flow skill families displayed as icons on the HUD. */
export type SkillFamily = 'precision' | 'bell' | 'enemy' | 'route' | 'carve';

export const SKILL_FAMILIES: readonly SkillFamily[] = [
  'precision',
  'bell',
  'enemy',
  'route',
  'carve'
];

export type UpgradeLevels = Record<BikeUpgradeKey, number>;

export interface TutorialFlags {
  steer?: number;
  jump?: number;
  bell?: number;
  boost?: number;
  trick?: number;
}

export interface UpgradeState {
  coins: number;
  levels: UpgradeLevels;
  paint: BikePaintId;
  ownedPaints: BikePaintId[];
  unlockedLevelIndex: number;
  levelStars: Partial<Record<LevelId, number>>;
  levelBestScores: Partial<Record<LevelId, number>>;
  globalBestScore: number;
  endlessBestDistance: number;
  endlessBestTour: number;
  levelMedals: Partial<Record<LevelId, boolean>>;
  firstClearAwarded: Partial<Record<LevelId, boolean>>;
  tutorialFlags: TutorialFlags;
  /** Saved best score splits recorded every 60m per level. */
  levelSplits?: Partial<Record<LevelId, number[]>>;
  /** Persisted count of completed Endless tours (0-indexed, separate from 1-indexed live tour display). */
  endlessCompletedTours?: number;
}

export type EnemyKind = 'cat' | 'gull' | 'scooter' | 'cheese' | 'dog';

export type EnemyState = 'telegraph' | 'active' | 'stunned' | 'defeated';

export type EnemyAIPhase = 'approach' | 'telegraph' | 'committed' | 'recovery';

export interface EnemyItem {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  radiusX: number;
  radiusZ: number;
  height: number;
  state: EnemyState;
  stateAge: number;
  /** Normalized telegraph progress in [0..1] while in 'telegraph' state (1 once active). */
  telegraphProgress: number;
  animPhase: number;
  seed: number;
  /** Turn signal direction for scooters (-1 = right/-X, 0 = straight, +1 = left/+X). */
  signalDir: -1 | 0 | 1;
  /** Target lane X coordinate for gull dive reticle or lane-shifting enemies. */
  targetX: number;
  hit: boolean;
  cleared: boolean;
  /** True for Phase 3 Baron Bullfrog giant reinforced cheese wheels. */
  reinforced?: boolean;
  /** Structured AI phase for clear telegraphs and animations. */
  aiPhase?: EnemyAIPhase;
  /** Shrinking Perfect Bell telegraph ring progress [0..1] while approaching (>= 0.82 flashes white inside Perfect Bell TTC window). */
  perfectWindow?: number;
  /** True when launched forward as a bowling projectile by Perfect Bell or Cheese Deflection. */
  launched?: boolean;
  /** Originating Baron Bullfrog attackSerial carried on reflected boss cheese wheels. */
  launchSerial?: number;
  /** Validated rider counter X coordinate carried on reflected boss cheese wheels. */
  launchCounterX?: number;
  /** Stage 2 Vespa drafting charge progress [0..1] driving slipstream wind streaks. */
  draftProgress?: number;
}

export type BossAIState =
  | 'entrance'
  | 'warning'
  | 'attack'
  | 'recovery'
  | 'vulnerable'
  | 'stagger'
  | 'defeat';

export type BossAttackKind =
  | 'cheese'
  | 'stagger_cheese'
  | 'swerve'
  | 'steam_sweep'
  | 'mega_cheese';

export interface BossState {
  active: boolean;
  defeated: boolean;
  x: number;
  z: number;
  vx: number;
  hp: number;
  maxHp: number;
  /** Rapidly decaying visual hit-flash [0..1] (~120ms crisp pulse). */
  hitFlash: number;
  /** Decoupled boss damage invulnerability window in seconds. */
  invulnTimer: number;
  attackCooldown: number;
  wheelAngle: number;
  steamPulse: number;
  defeatAge: number;
  phase: 1 | 2 | 3;
  aiState: BossAIState;
  stateAge: number;
  vulnerableTimer: number;
  attackKind: BossAttackKind;
  /** Lane X positions (or lane indices mapped to road X) currently telegraphed for boss attacks. */
  warningLanes: number[];
  overtime: boolean;
  attackSerial: number;
  recoilPulse: number;
  /** Number of HP hits landed on Baron Bullfrog so far in this fight (0..maxHp). */
  hitCount?: number;
  /** Course lane index (0|1|2) of the rider's last successful counter (-1 if none). */
  lastCounterLane?: -1 | 0 | 1 | 2;
  /** World X coordinate of the rider's last successful counter. */
  lastCounterX?: number;
  /** Authored warning phase duration in seconds for normalized telegraph rings. */
  warningDuration?: number;
  /** Authored recovery phase duration in seconds. */
  recoveryDuration?: number;
  /** Authored vulnerable boiler-exposed window duration in seconds. */
  vulnerableDuration?: number;
  /** World X coordinate of the active steady-aim boiler counter target. */
  counterTargetX?: number;
  /** Steady-aim boiler lock progress ticks (0..18). */
  counterLockTicks?: number;
  /** Required steady-aim ticks to snap boiler lock shut (default 18). */
  counterLockRequired?: number;
  /** Active counter mechanic expected for the exposed boiler opening. */
  counterKind?: 'bell' | 'boost' | 'reflect';
}

export interface LevelThemeConfig {
  id: LevelId;
  sunColor: string;
  sunIntensity: number;
  fillColor: string;
  fillIntensity: number;
  fogColor: string;
  fogDensity: number;
  envIntensity: number;
  exposure: number;
  skyTint: [number, number, number];
  sunBeamTint: [number, number, number];
  coolShadow: [number, number, number];
  warmHighlight: [number, number, number];
  bloomStrength: number;
  lanternBoost: number;
  cobbleWetness: number;
  rainStrength: number;
  musicTheme: MusicThemeId;
  /** Normalized directional sun/moon vector for this district. */
  sunDirection: [number, number, number];
  /** RGB rim-light tint multiplier. */
  rimTint: [number, number, number];
  /** Rim-light intensity scalar for district foliage/props (e.g. 1.0 morning, 0.35 rainy twilight). */
  rimStrength: number;
  /** Dedicated hero frog rim-light intensity scalar so hero reads crisply at night without frosting foliage. */
  heroRimStrength: number;
  /** District architecture & lighting index (0=morning, 1=sunset, 2=rainy, 3=carnival). */
  districtIndex: 0 | 1 | 2 | 3;
  /** Tire grip scalar (1.0 dry cobbles, 0.85 wet rain-slick cobbles). */
  surfaceTraction: number;
}

export interface LevelConfig {
  id: LevelId;
  index: number;
  name: string;
  subtitle: string;
  badge: string;
  /** Target run length in meters (0 for Endless mode). */
  goalDistance: number;
  startSpeed: number;
  maxSpeed: number;
  starThresholds: [number, number, number];
  clearCoinBonus: number;
  hasBoss: boolean;
  enabledEnemies: EnemyKind[];
  theme: LevelThemeConfig;
  medalTitle: string;
  medalDesc: string;
  medalTarget: number;
}

export interface GameInput {
  steerLeft: boolean;
  steerRight: boolean;
  /** Analog steering axis in [-1, +1]: -1 steers LEFT (toward +X), +1 steers RIGHT (toward -X). */
  steerAxis: number;
  /** Edge-triggered or held press for bunny-hop / double-hop (consumed with input buffering). */
  jumpPressed: boolean;
  /** Edge-triggered press to ring the Sonic Brass Bell and stun enemies / flush pigeons ahead. */
  bellPressed: boolean;
  /** Edge-triggered press to activate Turbo Boost when boostCharge >= BOOST_MIN_CHARGE. */
  boostPressed: boolean;
  /** Edge-triggered or held press to perform aerial tricks / joyful Ribbit Wave. */
  wavePressed: boolean;
  /** True while Trick/Wave key or mobile button is held for Style Hold & deliberate Flip. */
  waveHeld?: boolean;
  /** True while Jump key/button is held for variable Suspension hop height. */
  jumpHeld?: boolean;
  /** True when active input originated from touch controls (grants +0.05s Perfect Bell window). */
  isTouchInput?: boolean;
}

export type ObstacleKind =
  | 'crate'
  | 'barrel'
  | 'sign'
  | 'puddle'
  | 'ramp'
  | 'spring'
  | 'bridge'
  | 'boost_pad'
  | 'ring'
  | 'cart';

export interface ObstacleItem {
  id: number;
  kind: ObstacleKind;
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  height: number;
  yaw: number;
  hit: boolean;
  cleared: boolean;
  /** Vertical center/deck height for overhead hoops or elevated features (m). */
  y?: number;
  /** Lateral patrol center for moving bakery carts (m). */
  baseX?: number;
  /** Lateral patrol amplitude for moving bakery carts (m). */
  patrolAmp?: number;
  /** Lateral patrol angular speed (rad/s). */
  patrolSpeed?: number;
  /** Lateral patrol starting phase (rad). */
  patrolPhase?: number;
  /** Current lateral velocity for moving props (m/s). */
  vx?: number;
  /** How this obstacle was impacted/interacted with ('bash' | 'bonk' | 'pogo'). */
  hitKind?: 'bash' | 'bonk' | 'pogo';
  /** Seconds elapsed since hit/bashed/pogo'd for flying debris & pogo squash animations. */
  hitAge?: number;
  /** Debris launch velocity components (m/s) after bash/bonk. */
  hitVx?: number;
  hitVy?: number;
  hitVz?: number;
  /** Links paired Ramp + Sky Bridge / High Line features so exactly 1 route award fires. */
  routeId?: number;
}

export type CollectibleKind = 'apple' | 'croissant';

export interface CollectibleItem {
  id: number;
  kind: CollectibleKind;
  x: number;
  y: number;
  z: number;
  collected: boolean;
  /** Seconds elapsed since collection (0 while uncollected; drives pop-out animation). */
  collectAge: number;
  /** Links Stage 1 Bakery golden apple / pogo lines so completing a line spawns a golden croissant. */
  lineId?: number;
  /** 0-based index of this collectible within its linked line. */
  lineIndex?: number;
  /** Total collectible count in its linked line. */
  lineLength?: number;
}

export interface PigeonFlockItem {
  id: number;
  x: number;
  z: number;
  seed: number;
  startled: boolean;
  /** Game elapsed timestamp when the flock was startled (0 while perched). */
  startleTime: number;
  yaw: number;
}

export type GameEventType =
  | 'start'
  | 'jump'
  | 'land'
  | 'bell'
  | 'wave'
  | 'boost'
  | 'apple'
  | 'croissant'
  | 'pigeon_flush'
  | 'clean_hop'
  | 'near_miss'
  | 'puddle_splash'
  | 'ramp_launch'
  | 'spring_bounce'
  | 'speed_pad'
  | 'ring_through'
  | 'bridge_ride'
  | 'hit'
  | 'gameover'
  | 'enemy_stun'
  | 'enemy_stomp'
  | 'boost_bash'
  | 'shield_break'
  | 'double_hop'
  | 'coin_pickup'
  | 'boss_spawn'
  | 'boss_hit'
  | 'boss_defeat'
  | 'level_complete'
  | 'upgrade_buy'
  | 'carve_snap'
  | 'trick_start'
  | 'trick_land'
  | 'trick_fail'
  | 'flow_enter'
  | 'flow_exit'
  | 'boss_telegraph'
  | 'boss_vulnerable'
  | 'boss_phase'
  | 'boss_overtime'
  | 'stage_intro'
  | 'medal_earned'
  | 'enemy_telegraph'
  | 'high_line'
  | 'perfect_landing'
  | 'perfect_pump'
  | 'pogo_bounce'
  | 'perfect_bell'
  | 'slingshot'
  | 'hydroplane_skim'
  | 'firework_chain'
  | 'croissant_line'
  | 'overdrive_enter'
  | 'overdrive_exit'
  | 'contract_complete'
  | 'rest_choice'
  | 'boss_lock';

export interface GameEventPayload {
  /** Monotonic per-engine event ID so audio/VFX/UI never double-consume an event. */
  id?: number;
  combo?: number;
  points?: number;
  coins?: number;
  stars?: number;
  enemyKind?: EnemyKind;
  trickKind?: TrickKind;
  bossPhase?: 1 | 2 | 3;
  x?: number;
  y?: number;
  z?: number;
  label?: string;
  /** Active chain count (pogo / stomp / bash / firework chains). */
  chain?: number;
  /** Action tier (carve tier, near-miss tier, upgrade tier). */
  tier?: 1 | 2 | 3;
  /** Flow skill family for rider-anchored ticker & Flow family pips. */
  family?: SkillFamily;
  /** True for razor-close near-miss (< 0.18m lateral clearance). */
  isRazor?: boolean;
  /** True when triggered inside a Perfect timing window. */
  isPerfect?: boolean;
}

export type GameEvent =
  | ({ type: 'croissant'; healed?: boolean } & GameEventPayload)
  | ({ type: Exclude<GameEventType, 'croissant'> } & GameEventPayload);

export interface RewardLedger {
  distanceCoins: number;
  pickupCoins: number;
  skillCoins: number;
  bossCoins: number;
  clearBonus: number;
  totalAwarded: number;
}

export interface OnboardingPrompt {
  text: string;
  keyHint: string;
  age: number;
}

export type BossOutcome = 'none' | 'defeated' | 'escaped' | 'overtime';

export type ShieldVisualMode = 'idle' | 'pulse' | 'preview';

export interface GameStats {
  score: number;
  highScore: number;
  bestScore: number;
  distance: number;
  speed: number;
  apples: number;
  croissants: number;
  pigeonsFlushed: number;
  combo: number;
  maxCombo: number;
  /** Remaining combo decay time in seconds (0 when combo === 1). */
  comboTimer: number;
  hearts: number;
  maxHearts: number;
  /** Turbo Boost meter [0..1]; ready to fire at >= BOOST_MIN_CHARGE (0.50). */
  boostCharge: number;
  /** Remaining active Turbo Boost time in seconds (0 when inactive). */
  boostActive: number;
  /** Configured boost duration for the current bike/activation in seconds. */
  boostDuration: number;
  /** Post-boost recovery lockout timer in seconds (0 when ready). */
  boostRecovery: number;
  /** Remaining bell cooldown timer in seconds (0 when ready). */
  bellCooldown: number;
  /** Total bell cooldown interval for current Bell tier in seconds. */
  bellMaxCooldown: number;
  /** Remaining post-hit invulnerability time in seconds. */
  invulnTimer: number;
  /** Transient [0..1] red/warm impact flash intensity that decays rapidly after hitting an obstacle. */
  hitFlash: number;
  /** True when the current run has surpassed the previous stored high score. */
  isNewBest?: boolean;
  /** Coins earned during the current run (includes clear bonus on victory). */
  coinsEarned: number;
  /** Total persisted coin bank balance available in the Bike Garage. */
  totalCoins: number;
  /** Enemies stunned, stomped, or bashed during the current run. */
  enemiesDefeated: number;
  /** True when the auto-recharging energy bubble shield is ready to absorb a hit. */
  shieldReady: boolean;
  /** Remaining shield recharge seconds (0 when ready or shield not unlocked). */
  shieldCooldown: number;
  /** Total shield recharge interval in seconds (0 when shield not unlocked). */
  shieldMaxCooldown: number;
  /** Active level identifier. */
  levelId: LevelId;
  /** Normalized campaign completion progress in [0..1] (0 in Endless mode). */
  levelProgress: number;
  /** Target distance in meters (0 in Endless mode). */
  goalDistance: number;
  /** Stars earned on completion (0..3). */
  starsEarned: number;
  /** Clear coin bonus awarded upon finishing the active level. */
  levelClearBonus: number;
  /** True while airborne with Suspension L3 double-hop available. */
  doubleHopReady: boolean;
  /** True while Flow State (6x..8x multiplier ceiling) is active. */
  flowActive: boolean;
  /** Remaining Flow State duration in seconds. */
  flowTimer: number;
  /** Maximum Flow State duration cap in seconds. */
  flowMaxTimer: number;
  /** Normalized progress [0..1] toward entering Flow State (5 distinct skill actions). */
  flowCharge: number;
  /** Normalized carve build-up [0..1] during sustained lateral turns. */
  carveCharge: number;
  /** Unbanked aerial trick points waiting for a clean landing. */
  pendingTrickScore: number;
  /** Current mid-air trick flavor ('none' when idle or grounded). */
  activeTrickKind: TrickKind;
  /** Remaining stage-intro banner timer in seconds (0 once finished/skipped). */
  stageIntroTimer: number;
  /** Authored stage-intro title/tagline copy. */
  stageIntroText: string;
  /** True once the current level's skill medal has been earned during this run. */
  medalEarned: boolean;
  /** Active stage medal label. */
  medalLabel: string;
  /** Current run progress toward the stage medal target. */
  medalProgress: number;
  /** Target count/threshold to earn the stage medal. */
  medalTarget: number;
  /** Final/live outcome of the Baron Bullfrog boss pursuit. */
  bossOutcome: BossOutcome;
  /** Reconciled coin breakdown matching coinsEarned & persisted awards. */
  ledger: RewardLedger;
  /** Coins newly credited (or pending credit) to bank for this attempt (excludes already-banked checkpoint coins). */
  newlyBankedCoins: number;
  /** Coins already banked on prior failed attempt(s) before a Boss checkpoint retry (0 on fresh runs). */
  previouslyBankedCheckpointCoins: number;
  /** Active road surface traction scalar (1.0 dry, 0.85 wet cobbles). */
  surfaceTraction: number;
  /** Current Endless Grand Tour lap number (1-indexed; 1 in campaign stages). */
  endlessTour: number;
  /** Active sustained carve tier (0 = none, 1..3 = escalating carve power). */
  carveTier?: 0 | 1 | 2 | 3;
  /** True while airborne Style Hold (held Wave/Trick) is actively building style score. */
  styleHoldActive?: boolean;
  /** True during the final 0.18s Perfect Landing release window so the trick chip turns gold. */
  perfectWindowActive?: boolean;
  /** Number of tricks chained in the current airborne sequence. */
  trickChainCount?: number;
  /** Current consecutive pogo-bounce chain count. */
  pogoChain?: number;
  /** Current consecutive boost-bash chain count. */
  bashChain?: number;
  /** Current Stage 4 Carnival aerial firework chain count. */
  fireworkChain?: number;
  /** Stage 2 Vespa slipstream draft charge in [0..1]. */
  draftCharge?: number;
  /** Remaining Stage 3 Rainy hydroplane puddle-skim timer in seconds (> 0 while skimming). */
  skimTimer?: number;
  /** Distinct skill families currently lit toward entering Flow State. */
  flowFamilies?: SkillFamily[];
  /** Flow Overdrive diamond pips accumulated beside the Flow meter (0..3). */
  overdrivePips?: number;
  /** True while Flow Overdrive (peak golden burst) is active. */
  overdriveActive?: boolean;
  /** Remaining Flow Overdrive duration in seconds. */
  overdriveTimer?: number;
  /** Distinct district mastery markers earned in this run (0..2+). */
  masteryCount?: number;
  /** Target district mastery marker count for the active stage (default 2). */
  masteryTarget?: number;
  /** True while (runCrashes + runShieldBreaks) <= 2, matching 3-star clean-run eligibility in Victory & Game Over UI. */
  cleanRunEligible?: boolean;
  /** Live 60m pace split delta vs saved best (e.g. +1200 or -400; null if no saved split yet). */
  splitDelta?: number | null;
  /** Active Endless district contract objective text. */
  endlessContractText?: string;
  /** Current progress toward the active Endless district contract. */
  endlessContractProgress?: number;
  /** Target count for the active Endless district contract. */
  endlessContractTarget?: number;
  /** True once the current Endless district contract has been completed. */
  endlessContractDone?: boolean;
  /** True while riding through an Endless 35m rest-area lane choice zone. */
  endlessRestChoiceActive?: boolean;
  /** Label describing the active Endless rest-area lane choice rewards. */
  endlessRestChoiceLabel?: string;
  /** Number of completed Endless tours (0-indexed; separate from 1-indexed endlessTour). */
  endlessCompletedTours?: number;
}

export interface PredictedLanding {
  x: number;
  y: number;
  z: number;
  isPogoTarget: boolean;
}

export interface GameSnapshot {
  phase: GamePhase;
  elapsed: number;
  kinematics: BikeKinematics;
  frogAction: FrogActionState;
  /** Vertical bunny-hop displacement in meters (>= 0). */
  jumpY: number;
  /** Bicycle pitch rotation around local +X during bunny-hop takeoff/apex/landing (rad). */
  jumpPitch: number;
  /** Vertical squash-and-stretch factor around 0 (< 0 crouch/landing squash, > 0 takeoff stretch). */
  squash: number;
  /** Aerial trick roll displacement (rad). */
  trickRoll: number;
  /** Aerial trick pitch displacement (rad, e.g. full somersault flip). */
  trickPitch: number;
  /** Aerial trick yaw spin displacement (rad, e.g. tailwhip). */
  trickYaw: number;
  /** Transient shield pulse timer (s) after recharge or block. */
  shieldFlashTimer: number;
  /** Controls 3D energy shield rendering ('idle' hides bubble during normal cruise). */
  shieldVisualMode: ShieldVisualMode;
  /** Focused bike component inside Garage camera framing. */
  garageFocusPart: BikeUpgradeKey | 'frame' | null;
  /** True on Stage 4 gameover when player reached the Baron Bullfrog checkpoint. */
  canRetryFromBoss: boolean;
  /** Active contextual Stage 1 onboarding hint (null when retired or inactive). */
  onboardingPrompt: OnboardingPrompt | null;
  stats: GameStats;
  obstacles: readonly ObstacleItem[];
  collectibles: readonly CollectibleItem[];
  pigeons: readonly PigeonFlockItem[];
  events: readonly GameEvent[];
  cameraMode: GameCameraMode;
  /** Decaying [0..1] visual/audio pulse triggered when the brass bell rings. */
  bellPulse: number;
  level: LevelConfig;
  activeTheme: LevelThemeConfig;
  upgrades: UpgradeState;
  enemies: readonly EnemyItem[];
  boss: BossState;
  /** World Z coordinate of the Grand Tour Finish-Line Archway (null in Endless mode). */
  finishArchZ: number | null;
  /** Expanding Sonic Brass Bell shockwave radius in meters (0 when inactive). */
  bellWaveRadius: number;
  /** Elapsed time in seconds since the active bell wave fired. */
  bellWaveAge: number;
  /** Remaining brief arcade hit-stop freeze timer in seconds. */
  hitStopTimer: number;
  /** Predicted airborne touchdown marker for soft landing ring / pogo target reticle in props.ts. */
  predictedLanding?: PredictedLanding | null;
  /** Leftover fixed-step accumulator seconds for smooth 144Hz/60Hz visual extrapolation in main.ts. */
  renderExtrapolationSec?: number;
}

export interface GameEngine {
  start(): void;
  pause(): void;
  resume(): void;
  togglePause(): void;
  restart(): void;
  returnToTitle(): void;
  selectLevel(id: LevelId): void;
  openLevels(): void;
  openGarage(): void;
  buyUpgrade(key: BikeUpgradeKey): boolean;
  selectPaint(id: BikePaintId): boolean;
  grantCoins(amount: number): void;
  unlockAllLevels(): void;
  spawnTestEnemy(kind: EnemyKind, offsetZ?: number, x?: number): void;
  jumpToBoss(): void;
  completeLevelNow(): void;
  cycleCameraMode(): GameCameraMode;
  setCameraMode(mode: GameCameraMode): void;
  setGarageFocus(part: BikeUpgradeKey | 'frame' | null): void;
  retryFromBoss(): void;
  skipStageIntro(): void;
  setAutoBoostAccessibility(enabled: boolean): void;
  getSnapshot(): GameSnapshot;
  step(dt: number, input: GameInput): GameSnapshot;
}

export interface GameCameraFrame {
  fov: number;
  focusDistance: number;
  dofStrength: number;
  motionBlurStrength: number;
  heroProtectDist: number;
  isCutFrame: boolean;
}
