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
import { POOL_BUDGETS } from './budgets.ts';
import {
  BOSS_RECOVERY_START_Z,
  BOSS_START_Z,
  createCourseAuthority,
  ENDLESS_TOUR_LENGTH,
  overlapsStage4BossRecovery,
  type CollectibleSpawnExtras,
  type CourseSpawner,
  type ObstacleSpawnExtras
} from './course.ts';
import {
  BOOST_MIN_CHARGE,
  COMBO_DURATION,
  GAME_LANE_HALF_WIDTH,
  MAX_COMBO,
  SKILL_FAMILIES,
  type BikePaintId,
  type BikeUpgradeKey,
  type BossOutcome,
  type CollectibleItem,
  type CollectibleKind,
  type EnemyKind,
  type GameCameraMode,
  type GameEngine,
  type GameEvent,
  type GameInput,
  type GamePhase,
  type GameSnapshot,
  type GameStats,
  type LevelConfig,
  type LevelId,
  type LevelThemeConfig,
  type ObstacleItem,
  type ObstacleKind,
  type OnboardingPrompt,
  type PigeonFlockItem,
  type PredictedLanding,
  type RewardLedger,
  type ShieldVisualMode,
  type SkillFamily,
  type TrickKind
} from './types.ts';
import {
  blendThemes,
  cloneTheme,
  ENDLESS_THEME_CYCLE,
  ENDLESS_THEME_PERIOD,
  getLevelById
} from './levels.ts';
import {
  createEnemyDirector,
  type EnemyBellWaveOptions,
  type EnemyCollisionContext,
  type EnemyStepCallbacks
} from './enemies.ts';
import {
  buyOrSelectPaint as applyPaintPurchase,
  buyUpgrade as applyUpgradePurchase,
  computeBikeModifiers,
  computeClearBonus,
  grantCoins as applyGrantCoins,
  loadUpgradeState,
  recordLevelResult,
  saveUpgradeState,
  unlockAllLevels as applyUnlockAllLevels,
  type BikeModifiers
} from './upgrades.ts';

// Fixed-timestep simulation constants (120Hz physics accumulator, max 6 substeps/frame)
const FIXED_DT = 1 / 120;
const MAX_SUBSTEPS = 6;
const SPEED_RAMP_DISTANCE = 420.0;

// Bunny-hop physics (crisp 25ms crouch anticipation, peak ~1.08m stock)
const CROUCH_DURATION = 0.025;
const INPUT_BUFFER_TIME = 0.14;
const COYOTE_TIME = 0.09;
const JUMP_GRAVITY = 18.68;
const BASE_JUMP_LAUNCH_VY = 6.35;

// Bike collision core
const BIKE_HALF_X = 0.30;
const BIKE_HALF_Z = 0.56;

// Flow & combo discipline constants
const NORMAL_MAX_COMBO = 5;
const FLOW_BASE_DURATION = 6.0;
const FLOW_MAX_DURATION = 8.0;
const FLOW_PRECISION_EXTEND = 0.5;
const FLOW_ACTIONS_REQUIRED = 5;
const BOOST_RECOVERY_DURATION = 0.45;
const BOSS_OVERTIME_EXTENSION = 160.0;
const STAGE_INTRO_DURATION = 2.2;

const CAMERA_MODES: readonly GameCameraMode[] = ['chase', 'hero', 'wheel'];

type ActionFamily =
  | 'collection'
  | 'precision'
  | 'aerial'
  | 'bell'
  | 'enemy'
  | 'route'
  | 'carve';

type LedgerCategory = 'distance' | 'pickup' | 'skill' | 'boss' | 'clear';
type JumpState = 'grounded' | 'crouch' | 'airborne';
type EndlessContractKind = 'morning' | 'sunset' | 'rainy' | 'carnival';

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

function copyThemeInto(src: LevelThemeConfig, dst: LevelThemeConfig): void {
  dst.id = src.id;
  dst.sunColor = src.sunColor;
  dst.sunIntensity = src.sunIntensity;
  dst.fillColor = src.fillColor;
  dst.fillIntensity = src.fillIntensity;
  dst.fogColor = src.fogColor;
  dst.fogDensity = src.fogDensity;
  dst.envIntensity = src.envIntensity;
  dst.exposure = src.exposure;
  dst.skyTint[0] = src.skyTint[0];
  dst.skyTint[1] = src.skyTint[1];
  dst.skyTint[2] = src.skyTint[2];
  dst.sunBeamTint[0] = src.sunBeamTint[0];
  dst.sunBeamTint[1] = src.sunBeamTint[1];
  dst.sunBeamTint[2] = src.sunBeamTint[2];
  dst.coolShadow[0] = src.coolShadow[0];
  dst.coolShadow[1] = src.coolShadow[1];
  dst.coolShadow[2] = src.coolShadow[2];
  dst.warmHighlight[0] = src.warmHighlight[0];
  dst.warmHighlight[1] = src.warmHighlight[1];
  dst.warmHighlight[2] = src.warmHighlight[2];
  dst.bloomStrength = src.bloomStrength;
  dst.lanternBoost = src.lanternBoost;
  dst.cobbleWetness = src.cobbleWetness;
  dst.rainStrength = src.rainStrength;
  dst.musicTheme = src.musicTheme;
  dst.sunDirection[0] = src.sunDirection[0];
  dst.sunDirection[1] = src.sunDirection[1];
  dst.sunDirection[2] = src.sunDirection[2];
  dst.rimTint[0] = src.rimTint[0];
  dst.rimTint[1] = src.rimTint[1];
  dst.rimTint[2] = src.rimTint[2];
  dst.rimStrength = src.rimStrength;
  dst.heroRimStrength = src.heroRimStrength;
  dst.districtIndex = src.districtIndex;
  dst.surfaceTraction = src.surfaceTraction;
}

export function createGameEngine(seed = 202604): GameEngine {
  const baseSeed = seed >>> 0 || 202604;
  let runCounter = 0;

  // Separate deterministic RNG streams so cosmetic blinks never perturb course/enemy layouts!
  let courseRng = new SeededRNG((baseSeed ^ 0x1a2b3c4d) >>> 0);
  let enemyRng = new SeededRNG((baseSeed ^ 0x5e6f7a8b) >>> 0);
  let cosmeticRng = new SeededRNG((baseSeed ^ 0x9c0d1e2f) >>> 0);

  // Persisted upgrades & level progression
  const upgrades = loadUpgradeState();
  let modifiers: BikeModifiers = computeBikeModifiers(upgrades.levels);
  let activeLevel: LevelConfig = getLevelById('bakery-morning');
  const activeTheme: LevelThemeConfig = cloneTheme(activeLevel.theme);

  const courseAuthority = createCourseAuthority();
  const enemyDirector = createEnemyDirector();

  let phase: GamePhase = 'title';
  let cameraMode: GameCameraMode = 'chase';
  let elapsed = 0;
  let titleElapsed = 0;
  let garageElapsed = 0;
  let physicsAccum = 0;
  let nextEventId = 1;

  // Accessibility & UI camera states
  let autoBoostAccessibility = false;
  let garageFocusPart: BikeUpgradeKey | 'frame' | null = null;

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

  // Bunny-hop, double-hop & squash/stretch state
  let jumpState: JumpState = 'grounded';
  let jumpY = 0;
  let jumpVy = 0;
  let jumpPitch = 0;
  let crouchTimer = 0;
  let coyoteTimer = COYOTE_TIME;
  let doubleHopUsed = false;
  let doubleHopQueued = false;
  let squash = 0;
  let squashVel = 0;
  let launchedFromRampOrSpring = false;
  let jumpStartY = 0;
  let jumpCutApplied = false;
  let flightId = 0;
  let clearedObstacleThisJump = false;
  let pogoBouncedThisJump = false;
  let stompBouncedThisJump = false;
  let pickedUpAirCollectibleThisJump = false;
  let jumpHadCourseInteraction = false;
  let passedCenteredHoopThisJump = false;
  let jumpStartedFromGround = false;
  let jumpFlaggedEmptyOnTakeoff = false;
  let jumpReasonAtPress = false;
  let consecutiveEmptyFlatHops = 0;
  let lastEmptyFlatHopTime = -99;

  // Edge-buffered inputs (captured BEFORE hit-stop so no press is ever dropped!)
  let prevJumpPressed = false;
  let prevBellPressed = false;
  let prevBoostPressed = false;
  let prevWavePressed = false;
  let freshJumpEdge = false;
  let freshWaveEdge = false;
  let freshBoostEdge = false;
  let wastedPressCount = 0;
  let mashActive = false;
  let jumpBufferTimer = 0;
  let pendingAirJumpEdge = false;
  let pogoInputBufferTimer = 0;
  let bellBufferTimer = 0;
  let boostBufferTimer = 0;
  let trickBufferTimer = 0;
  let waveHoldTimer = 0;
  let airAtTrickPress = 0;
  let waveHoldConsumedForFlip = false;
  let carriedGroundRibbit = false;

  // Carving, aerial tricks, Style Hold, Perfect Landing, Perfect Pump, Pogo & Boost Bash state
  let carveSign = 0;
  let carveTime = 0;
  let carveTier: 0 | 1 | 2 | 3 = 0;
  let carveCooldown = 0;
  let carveSurgeTimer = 0;
  let carveSurgeSpeed = 2.35;
  let curbFireLocked = false;
  let curbCarveLockX = 0;

  let activeTrickKind: TrickKind = 'none';
  let trickAge = 0;
  let trickDuration = 0;
  let trickDir = 1;
  let trickRoll = 0;
  let trickPitch = 0;
  let trickYaw = 0;
  let completedTricksInFlight = 0;
  let lastCompletedTrickKind: TrickKind = 'none';
  let trickChainCount = 0;
  let styleHoldActive = false;
  let styleHoldAge = 0;
  let pendingTrickScoreFloat = 0;
  let perfectWindowActive = false;
  let perfectLandingArmed = false;
  let perfectLandingSurgeTimer = 0;
  let activeTrickLinkMult = 1.0;

  let perfectPumpArmed = false;
  let perfectPumpUsedThisFlight = false;
  let perfectPumpCooldown = 0;
  let perfectPumpSurgeTimer = 0;
  let perfectPumpSurgeSpeed = 2.4;

  let pogoChain = 0;
  let boostIgnitionTimer = 0;
  let boostWasManual = false;
  let boostFreshEdgeActive = false;
  let bashChain = 0;
  let bashHitStopUsed = 0;
  let bashExtendUsed = 0;
  let bashRecoveryRefundedThisBoost = false;
  let boostPumpExtendedThisBoost = false;

  let wobbleTimer = 0;
  let simTick = 0;

  // District verb state (S1 Croissant Lines + Magnet L2/L3, S2 Slingshot, S3 Skim, S4 Fireworks)
  const lineCollectedCounts = new Map<number, number>();
  const appleStreakZs: [number, number, number, number] = [-999, -999, -999, -999];
  let appleStreakCount = 0;
  let lastAppleZ = -999;

  let slingshotSurgeTimer = 0;
  let lastSlingshotZ = -999;
  let draftProgressUpdatedThisTick = false;

  let skimTimer = 0;
  let skimSurgeTimer = 0;

  let fireworkChain = 0;

  // Upgrade-positive scoring: completed routes, mastery markers, reference-clock trick DR, 60m splits
  const completedRouteIds = new Set<number>();
  const masteryMarkerIds = new Set<string>();
  const pendingObsCleanHopIds = new Set<number>();
  let lastCombatMasteryTick = -1;
  let lastEnemySkillScoreTick = -1;
  let activeHighLineBridgeId = -1;
  let highLineTravelZ = 0;
  let trickPaceClock = 0;
  const runSplits: number[] = [];
  let nextSplitIndex = 0;

  // Flow families & Flow Overdrive
  const flowFamiliesList: SkillFamily[] = [];
  let overdrivePips = 0;
  let overdriveActive = false;
  let overdriveTimer = 0;
  let overdriveExtendedTotal = 0;
  const overdriveEncounterIds = new Set<string>();
  const overdriveExtendedIds = new Set<string>();

  // Endless Grand Tour contracts & 35m rest-area lane choices
  let currentEndlessLeg = -1;
  let endlessContractKind: EndlessContractKind = 'morning';
  let endlessContractProgress = 0;
  let endlessContractTarget = 2;
  let endlessContractDone = false;
  let endlessCompletedContractsInTour = 0;
  let endlessCompletedToursRun = 0;
  let lastResolvedRestLeg = 0;
  let restSkillBoostUntilZ = -1;

  // Variety combo & Flow state
  let lastActionFamily: ActionFamily | null = null;
  let flowSkillSteps = 0;
  let timeSinceSkillAction = 99;
  let timeSinceSteer = 99;
  let curbHugTime = 0;
  let prevBoostActive = 0;

  // Rolling 6s/6-unit diminishing returns (tricks on real + pace clocks, clean_hops, carve_snaps)
  const TRICK_DR_CURVE: readonly [number, number, number, number] = [1.0, 0.50, 0.22, 0.08];
  const CARVE_DR_CURVE: readonly [number, number, number, number] = [1.0, 0.45, 0.15, 0.0];
  const PUMP_DR_CURVE: readonly [number, number, number, number] = [1.0, 0.40, 0.15, 0.0];
  const recentTrickRealTimes: number[] = [];
  const recentTrickPaceTimes: number[] = [];
  const recentPumpRealTimes: number[] = [];
  const recentPumpPaceTimes: number[] = [];
  const recentSkimTimes: number[] = [];
  const recentNearMissTimes: number[] = [];
  const recentCleanHopTimes: number[] = [];
  const recentCarveTimes: number[] = [];
  const recentLongCarveTimes: number[] = [];
  const steerFlipIntervals = new Float64Array(8);
  let steerFlipCount = 0;
  let lastSteerFlipSign = 0;
  let lastSteerFlipTime = -1;
  let lastSteerFlipX = 0;
  const jumpEdgeIntervals = new Float64Array(8);
  let jumpEdgeCount = 0;
  let lastJumpEdgeTime = -1;
  const trickEdgeOffsets = new Float64Array(8);
  let trickEdgeCount = 0;
  let trickEdgeRecordedThisPress = false;
  const steerOnsetIntervals = new Float64Array(8);
  let steerOnsetCount = 0;
  let lastSteerOnsetTime = -99;
  let steerNeutralSecForOnset = 99;
  let prevSteerActiveForOnset = false;
  let syncJumpSteerStreak = 0;
  let jumpSyncedThisPress = false;
  let inputClock = 0;
  let pendingJumpEdgeClock = -1;
  let pendingWaveEdgeClock = -1;
  let pendingSteerOnsetClock = -1;
  let prevSteerSegSign = 0;
  let steerSegStartClock = 0;
  let lastEndedSegSign = 0;
  let lastEndedSegDur = 0;
  let identSymmetricSegStreak = 0;
  let pendingIdentSegTrigger = false;
  let steerPairPhase = 0;
  let steerPairFirstDur = 0;
  let steerPairFirstSign = 0;
  let prevPairSignedDiff = 0;
  let prevPairHasSigned = false;
  let pairDrift1 = 0;
  let pairDrift2 = 0;
  let pairDrift3 = 0;
  let validPairCount = 0;
  let symmetricPairStreak = 0;
  let nearSymPairStreak = 0;
  let altCancelPairStreak = 0;
  let fourPairCancelStreak = 0;
  let runMaxAbsX = 0;
  let runPulseBotDetected = false;
  // Slots: 0=precision, 1=bell, 2=enemy, 3=route, 4=carve
  const nonTrickFamilyLastTime: [number, number, number, number, number] = [-99, -99, -99, -99, -99];

  // Action timers, bell shockwave, shield pulse & hit-stop
  let bellPulse = 0;
  let bellAnimAge = 99;
  let bellCooldown = 0;
  let bellSerial = 0;
  let bellFreshEdgeActive = false;
  let bellWaveActive = false;
  let bellWaveAge = 0;
  let bellWaveRadius = 0;
  let bellWaveTarget = 7.5;
  let bellWaveHitTarget = false;
  let runCrashes = 0;
  let runShieldBreaks = 0;
  let runBellWhiffs = 0;
  let runTrickFails = 0;
  let runGroundWaves = 0;
  let runEmptyDoubleHops = 0;
  let runEmptyGroundHops = 0;
  let runCurbHugSec = 0;
  let runActiveSteerSec = 0;
  let runFullSteerSec = 0;
  let continuousFullSteerSec = 0;
  let neutralSteerSec = 0;
  let runMetronomeFlips = 0;
  let runJumpMetronomeCount = 0;
  let runCleanBellStuns = 0;
  let runMashViolationSec = 0;
  let checkpointCrashes = 0;
  let checkpointShieldBreaks = 0;
  let checkpointBellWhiffs = 0;
  let checkpointTrickFails = 0;
  let checkpointGroundWaves = 0;
  let checkpointEmptyDoubleHops = 0;
  let checkpointEmptyGroundHops = 0;
  let checkpointCurbHugSec = 0;
  let checkpointActiveSteerSec = 0;
  let checkpointFullSteerSec = 0;
  let checkpointMaxAbsX = 0;
  let checkpointPulseBotDetected = false;
  let checkpointMetronomeFlips = 0;
  let checkpointJumpMetronomeCount = 0;
  let checkpointCleanBellStuns = 0;
  let checkpointMashViolationSec = 0;
  let hitStopTimer = 0;
  let waveAge = 99;
  let waveCooldown = 0;
  let puddleSlowTimer = 0;
  let hitSlowTimer = 0;
  let speedPadTimer = 0;
  let shieldFlashTimer = 0;
  let supportY = 0;
  let onRampPitch = 0;
  let activeBridgeId = -1;
  let bridgeTravelZ = 0;
  let boostBlend = 0;
  let distanceScoreRemainder = 0;
  let distanceCoinAccumulator = 0;
  let runCoinsCommitted = false;
  let alreadyPersistedCoins = 0;
  let checkpointPersistedCoins = 0;
  let prevBankedAtRunStart = 0;
  let lastCommittedNewlyBanked = 0;
  let runStartHighScore = upgrades.levelBestScores[activeLevel.id] ?? 0;
  let activeGoalDistance = activeLevel.goalDistance;

  // Stage 4 Baron checkpoint state
  let reachedBossCheckpoint = false;
  let checkpointScore = 0;
  let checkpointApples = 0;
  let checkpointCroissants = 0;
  let checkpointPigeons = 0;
  let checkpointEnemies = 0;
  let checkpointMedalProgress = 0;
  let checkpointCompletedRouteIds: number[] = [];
  let checkpointMasteryMarkerIds: string[] = [];
  let checkpointRunSplits: number[] = [];
  let checkpointNextSplitIndex = 0;
  let checkpointTrickPaceClock = 0;
  let checkpointLedger: RewardLedger = {
    distanceCoins: 0,
    pickupCoins: 0,
    skillCoins: 0,
    bossCoins: 0,
    clearBonus: 0,
    totalAwarded: 0
  };

  // Contextual onboarding prompt (Stage 1 only)
  const onboardingPromptObj: OnboardingPrompt = { text: '', keyHint: '', age: 0 };
  let activePromptKey: 'steer' | 'jump' | 'bell' | 'trick' | 'boost' | null = null;
  let steerHoldForTutorial = 0;
  let steerTutorialTicked = false;

  // Blinking scheduler
  let nextBlinkTime = 2.6;
  let currentBlinkCenter = -10;

  // Procedural entity IDs & active arrays + free-lists
  let nextObstacleId = 1;
  let nextCollectibleId = 1;
  let nextPigeonId = 1;

  const obstacles: ObstacleItem[] = [];
  const obstaclePool: ObstacleItem[] = [];
  const collectibles: CollectibleItem[] = [];
  const collectiblePool: CollectibleItem[] = [];
  const pigeons: PigeonFlockItem[] = [];
  const pigeonPool: PigeonFlockItem[] = [];

  const events: GameEvent[] = [];
  const pendingEvents: GameEvent[] = [];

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

  const ledger: RewardLedger = {
    distanceCoins: 0,
    pickupCoins: 0,
    skillCoins: 0,
    bossCoins: 0,
    clearBonus: 0,
    totalAwarded: 0
  };

  // Pre-allocated mutable snapshot sub-objects (zero steady-state GC)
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
    bellFlick: 0,
    tuck: 0,
    trick: 0,
    trickKind: 'none',
    trickPhase: 0,
    brace: 0,
    cheer: 0,
    panic: 0,
    speedNorm: 0,
    jumpVy: 0,
    styleHold: 0,
    flowIntensity: 0,
    carveLeanTier: 0
  };

  const predictedLandingObj: PredictedLanding = {
    x: 0,
    y: 0,
    z: 0,
    isPogoTarget: false
  };

  const bellWaveOpts: EnemyBellWaveOptions = {
    serial: 0,
    bellTier: 0,
    isTouchInput: false,
    bikeVz: BASE_SPEED_Z,
    bikeX: 0,
    perfectBellCooldownRefund: 0,
    perfectBellBonusPulse: false
  };

  const enemyStepCtx: EnemyCollisionContext = {
    dt: FIXED_DT,
    elapsed: 0,
    levelId: activeLevel.id,
    bikeX: 0,
    bikeZ: 0,
    bikeVz: BASE_SPEED_Z,
    jumpY: 0,
    jumpVy: 0,
    boostActive: 0,
    invulnTimer: 0,
    goalDistance: activeLevel.goalDistance,
    hasBoss: activeLevel.hasBoss,
    bellWaveRadius: 0,
    bellWaveActive: false,
    bellStunDuration: modifiers.bellStunDuration,
    endlessTour: 1,
    obstacles,
    bikeVx: 0,
    isTouchInput: false,
    bellTier: 0,
    bellSerial: 0,
    bellFreshEdge: false,
    boostFreshEdge: false,
    perfectBellCooldownRefund: 0,
    perfectBellBonusPulse: false
  };

  const stats: GameStats = {
    score: 0,
    highScore: runStartHighScore,
    bestScore: runStartHighScore,
    distance: 0,
    speed: BASE_SPEED_Z,
    apples: 0,
    croissants: 0,
    pigeonsFlushed: 0,
    combo: 1,
    maxCombo: 1,
    comboTimer: 0,
    hearts: modifiers.maxHearts,
    maxHearts: modifiers.maxHearts,
    boostCharge: 0,
    boostActive: 0,
    boostDuration: modifiers.boostDuration,
    boostRecovery: 0,
    bellCooldown: 0,
    bellMaxCooldown: modifiers.bellCooldown,
    invulnTimer: 0,
    hitFlash: 0,
    isNewBest: false,
    coinsEarned: 0,
    totalCoins: upgrades.coins,
    enemiesDefeated: 0,
    shieldReady: modifiers.shieldEnabled,
    shieldCooldown: 0,
    shieldMaxCooldown: modifiers.shieldCooldown,
    levelId: activeLevel.id,
    levelProgress: 0,
    goalDistance: activeLevel.goalDistance,
    starsEarned: 0,
    levelClearBonus: computeClearBonus(upgrades, activeLevel.id, activeLevel.clearCoinBonus),
    doubleHopReady: false,
    flowActive: false,
    flowTimer: 0,
    flowMaxTimer: FLOW_MAX_DURATION,
    flowCharge: 0,
    carveCharge: 0,
    pendingTrickScore: 0,
    activeTrickKind: 'none',
    stageIntroTimer: 0,
    stageIntroText: '',
    medalEarned: false,
    medalLabel: activeLevel.medalTitle,
    medalProgress: 0,
    medalTarget: activeLevel.medalTarget,
    bossOutcome: 'none',
    ledger,
    newlyBankedCoins: 0,
    previouslyBankedCheckpointCoins: 0,
    surfaceTraction: activeLevel.theme.surfaceTraction,
    endlessTour: 1,
    carveTier: 0,
    styleHoldActive: false,
    perfectWindowActive: false,
    trickChainCount: 0,
    pogoChain: 0,
    bashChain: 0,
    fireworkChain: 0,
    draftCharge: 0,
    skimTimer: 0,
    flowFamilies: flowFamiliesList,
    overdrivePips: 0,
    overdriveActive: false,
    overdriveTimer: 0,
    masteryCount: 0,
    masteryTarget: 2,
    cleanRunEligible: true,
    splitDelta: null,
    endlessContractText: '',
    endlessContractProgress: 0,
    endlessContractTarget: 0,
    endlessContractDone: false,
    endlessRestChoiceActive: false,
    endlessRestChoiceLabel: '',
    endlessCompletedTours: 0
  };

  const snapshot: GameSnapshot = {
    phase,
    elapsed,
    kinematics,
    frogAction,
    jumpY,
    jumpPitch,
    squash,
    trickRoll: 0,
    trickPitch: 0,
    trickYaw: 0,
    shieldFlashTimer: 0,
    shieldVisualMode: 'idle',
    garageFocusPart: null,
    canRetryFromBoss: false,
    onboardingPrompt: null,
    stats,
    obstacles,
    collectibles,
    pigeons,
    events,
    cameraMode,
    bellPulse,
    level: activeLevel,
    activeTheme,
    upgrades,
    enemies: enemyDirector.enemies,
    boss: enemyDirector.boss,
    finishArchZ: activeLevel.goalDistance > 0 ? activeLevel.goalDistance : null,
    bellWaveRadius: 0,
    bellWaveAge: 0,
    hitStopTimer: 0,
    predictedLanding: null,
    renderExtrapolationSec: 0
  };

  function emit(ev: GameEvent): void {
    ev.id = nextEventId++;
    events.push(ev);
  }

  function queueEvent(ev: GameEvent): void {
    ev.id = nextEventId++;
    pendingEvents.push(ev);
    events.push(ev);
  }

  function addScore(points: number): void {
    if (points <= 0) return;
    stats.score += Math.round(points);
    if (stats.score > stats.highScore) {
      stats.highScore = stats.score;
      stats.bestScore = stats.score;
      if (stats.score > runStartHighScore) {
        stats.isNewBest = true;
      }
    }
  }

  /** Speed-pace multiplier so faster upgraded bikes earn slightly higher skill scores rather than less! */
  function speedPaceScale(): number {
    const u = clamp((vz - 6.0) / 11.0, 0, 1);
    return 1.0 + 0.12 * u + 0.34 * u * u;
  }

  function addLedgerCoins(category: LedgerCategory, baseAmount: number): number {
    if (baseAmount <= 0) return 0;
    const gain =
      category === 'clear'
        ? Math.round(baseAmount)
        : Math.max(1, Math.round(baseAmount * modifiers.coinBonusMultiplier));
    if (category === 'distance') ledger.distanceCoins += gain;
    else if (category === 'pickup') ledger.pickupCoins += gain;
    else if (category === 'skill') ledger.skillCoins += gain;
    else if (category === 'boss') ledger.bossCoins += gain;
    else ledger.clearBonus += gain;

    ledger.totalAwarded =
      ledger.distanceCoins +
      ledger.pickupCoins +
      ledger.skillCoins +
      ledger.bossCoins +
      ledger.clearBonus;
    stats.coinsEarned = ledger.totalAwarded;
    stats.totalCoins =
      upgrades.coins +
      (runCoinsCommitted ? 0 : Math.max(0, stats.coinsEarned - alreadyPersistedCoins));
    return gain;
  }

  function addBoostCharge(rawAmount: number): void {
    if (rawAmount <= 0) return;
    // Boost Discipline: while Boost is active, charge gain is scaled to 20% to prevent infinite self-loop!
    const eff = stats.boostActive > 0 ? rawAmount * 0.2 : rawAmount;
    stats.boostCharge = clamp(stats.boostCharge + eff, 0, 1);
  }

  function creditShieldSkillBoost(seconds = 2.0): void {
    if (seconds <= 0) return;
    timeSinceSkillAction = 0;
    if (modifiers.shieldEnabled && !stats.shieldReady && stats.shieldCooldown > 0) {
      stats.shieldCooldown = Math.max(0, stats.shieldCooldown - seconds);
      if (stats.shieldCooldown <= 0) {
        stats.shieldReady = true;
        shieldFlashTimer = 0.6;
      }
    }
  }

  function nonTrickFamilyIndex(family: ActionFamily): number {
    if (family === 'precision') return 0;
    if (family === 'bell') return 1;
    if (family === 'enemy') return 2;
    if (family === 'route') return 3;
    if (family === 'carve') return 4;
    return -1;
  }

  function countDistinctNonTrickFamilies(windowSec: number): number {
    let count = 0;
    const minT = elapsed - windowSec;
    for (let i = 0; i < 5; i++) {
      if (nonTrickFamilyLastTime[i] >= minT && nonTrickFamilyLastTime[i] >= 0) {
        count++;
      }
    }
    return count;
  }

  function syncFlowFamilies(): void {
    const windowSec = stats.flowActive ? 8.0 : 14.0;
    const minT = elapsed - windowSec;
    flowFamiliesList.length = 0;
    for (let i = 0; i < 5; i++) {
      if (nonTrickFamilyLastTime[i] >= minT && nonTrickFamilyLastTime[i] >= 0) {
        flowFamiliesList.push(SKILL_FAMILIES[i]);
      }
    }
  }

  function resetNonTrickFamilies(): void {
    for (let i = 0; i < 5; i++) {
      nonTrickFamilyLastTime[i] = -99;
    }
    flowFamiliesList.length = 0;
  }

  function scoreBoostMult(isPrecision: boolean): number {
    let m = 1.0;
    if (overdriveActive && isPrecision) m *= 1.25;
    if (z < restSkillBoostUntilZ) m *= 1.25;
    return m;
  }

  function resetOverdrive(emitExit: boolean): void {
    const wasActive = overdriveActive;
    overdriveActive = false;
    overdriveTimer = 0;
    overdrivePips = 0;
    overdriveExtendedTotal = 0;
    overdriveEncounterIds.clear();
    overdriveExtendedIds.clear();
    stats.overdriveActive = false;
    stats.overdriveTimer = 0;
    stats.overdrivePips = 0;
    if (wasActive && emitExit) {
      emit({ type: 'overdrive_exit', x, y: jumpY + 1.1, z });
    }
  }

  function creditOverdrivePip(encounterId: string): void {
    if (!encounterId || mashActive) return;
    if (overdriveActive) {
      if (!overdriveExtendedIds.has(encounterId) && overdriveExtendedTotal < 0.60) {
        overdriveExtendedIds.add(encounterId);
        const ext = Math.min(0.20, 0.60 - overdriveExtendedTotal);
        overdriveExtendedTotal += ext;
        overdriveTimer = Math.min(2.1, overdriveTimer + ext);
        stats.overdriveTimer = overdriveTimer;
      }
      return;
    }
    if (!stats.flowActive || overdrivePips >= 3) return;
    if (countDistinctNonTrickFamilies(5.0) < 2) return;
    if (overdriveEncounterIds.has(encounterId)) return;
    overdriveEncounterIds.add(encounterId);
    overdrivePips = Math.min(3, overdrivePips + 1);
    stats.overdrivePips = overdrivePips;
  }

  function initEndlessLeg(legIdx: number): void {
    if (activeLevel.id !== 'endless') return;
    if (legIdx > currentEndlessLeg && legIdx > 0 && legIdx % 4 === 0) {
      endlessCompletedToursRun = Math.floor(legIdx / 4);
      stats.endlessCompletedTours = endlessCompletedToursRun;
      if (endlessCompletedContractsInTour > 0) {
        const tourBonus = 1000 * endlessCompletedContractsInTour;
        addScore(tourBonus);
        emit({
          type: 'contract_complete',
          points: tourBonus,
          x,
          y: jumpY + 1.45,
          z,
          label: `TOUR BONUS +${tourBonus}!`
        });
      }
      endlessCompletedContractsInTour = 0;
    }
    currentEndlessLeg = legIdx;
    const districtIdx = legIdx % 4;
    endlessContractProgress = 0;
    endlessContractDone = false;
    if (districtIdx === 0) {
      endlessContractKind = 'morning';
      endlessContractTarget = 2;
      stats.endlessContractText = '2 Aerial Routes';
    } else if (districtIdx === 1) {
      endlessContractKind = 'sunset';
      endlessContractTarget = 2;
      stats.endlessContractText = '2 Overtakes / Carves';
    } else if (districtIdx === 2) {
      endlessContractKind = 'rainy';
      endlessContractTarget = 3;
      stats.endlessContractText = '3 Skims / Counters';
    } else {
      endlessContractKind = 'carnival';
      endlessContractTarget = 3;
      stats.endlessContractText = '3 Mastery Actions';
    }
    stats.endlessContractProgress = 0;
    stats.endlessContractTarget = endlessContractTarget;
    stats.endlessContractDone = false;
  }

  function advanceEndlessContract(kind: EndlessContractKind, amount = 1): void {
    if (activeLevel.id !== 'endless' || endlessContractDone || amount <= 0) return;
    // Pause contract tracking during even-tour mini-Baron!
    if (enemyDirector.boss.active) return;
    if (endlessContractKind !== kind) return;
    endlessContractProgress = Math.min(endlessContractTarget, endlessContractProgress + amount);
    stats.endlessContractProgress = endlessContractProgress;
    if (endlessContractProgress >= endlessContractTarget) {
      endlessContractDone = true;
      stats.endlessContractDone = true;
      endlessCompletedContractsInTour++;
      addScore(500);
      const gained = addLedgerCoins('skill', 10);
      emit({
        type: 'contract_complete',
        points: 500,
        coins: gained,
        x,
        y: jumpY + 1.35,
        z,
        label: 'CONTRACT COMPLETE! +500'
      });
    }
  }

  function getEffectiveMasteryCount(): number {
    let activeCombatCount = 0;
    if (masteryMarkerIds.has('perfect_bell')) activeCombatCount++;
    if (masteryMarkerIds.has('bell_combat')) activeCombatCount++;
    if (masteryMarkerIds.has('pogo_chain')) activeCombatCount++;
    if (masteryMarkerIds.has('draft_slingshot')) activeCombatCount++;
    if (masteryMarkerIds.has('dog_evade')) activeCombatCount++;
    if (masteryMarkerIds.has('boss_counter')) activeCombatCount++;

    // Combat-Verified Mastery 2/2: unlocking Mastery 2/2 always requires >= 1 genuine combat marker
    // (perfect_bell / disciplined bell_combat / pogo_chain / draft_slingshot / dog_evade / boss_counter)!
    if (activeCombatCount >= 1) return masteryMarkerIds.size;
    return Math.min(1, masteryMarkerIds.size);
  }

  function syncMasteryCount(): void {
    // True Two-Pillar Mastery: 100% 1-to-1 between HUD and triggerVictory()!
    stats.masteryCount = getEffectiveMasteryCount();
  }

  function recordMasteryMarker(markerId: string): boolean {
    if (!markerId || curbHugTime > 0.55 || mashActive || masteryMarkerIds.has(markerId)) return false;
    masteryMarkerIds.add(markerId);
    syncMasteryCount();
    advanceEndlessContract('carnival', 1);
    return true;
  }

  function enforceMashCap(): void {
    if (!mashActive) return;
    if (stats.combo > 3) {
      stats.combo = 3;
    }
    if (stats.flowActive) {
      stats.flowActive = false;
      stats.flowTimer = 0;
      emit({ type: 'flow_exit', x, y: jumpY + 1.1, z });
    }
    if (stats.flowCharge > 0.35) {
      stats.flowCharge = 0.35;
    }
    flowSkillSteps = 0;
    if (overdriveActive || overdrivePips > 0) {
      resetOverdrive(false);
    }
  }

  function recordWastedPress(amount = 1.0): void {
    wastedPressCount = Math.min(12, wastedPressCount + amount);
    if (wastedPressCount >= 5.0) {
      mashActive = true;
      enforceMashCap();
    }
  }

  function creditDeliberateSkill(): void {
    if (wastedPressCount > 0) {
      wastedPressCount = Math.max(0, wastedPressCount - 2.0);
      if (wastedPressCount < 2.2 && runMashViolationSec < 2.0) mashActive = false;
    }
  }

  function recordCombatMastery(markerId: string): void {
    if (lastCombatMasteryTick === simTick) return;
    if (recordMasteryMarker(markerId)) {
      lastCombatMasteryTick = simTick;
    }
  }

  function incrementFireworkChain(fx: number, fy: number, fz: number): void {
    if (activeTheme.districtIndex !== 3) return;
    fireworkChain++;
    stats.fireworkChain = fireworkChain;
    if (fireworkChain >= 2) {
      advanceEndlessContract('carnival', 1);
    }
    emit({
      type: 'firework_chain',
      family: 'route',
      chain: fireworkChain,
      x: fx,
      y: fy,
      z: fz,
      label: fireworkChain > 1 ? `FIREWORK ×${fireworkChain}!` : 'FIREWORK!'
    });
  }

  function evalDiminishingFactor(
    ring: number[],
    clockNow: number,
    windowUnits = 6.0,
    curve: readonly [number, number, number, number] = TRICK_DR_CURVE,
    push = true
  ): number {
    const cutoff = clockNow - windowUnits;
    let writeIdx = 0;
    for (let i = 0; i < ring.length; i++) {
      if (ring[i] >= cutoff) {
        ring[writeIdx++] = ring[i];
      }
    }
    ring.length = writeIdx;
    const idx = Math.min(ring.length, curve.length - 1);
    const scale = curve[idx];
    if (push) ring.push(clockNow);
    return scale;
  }

  function consumeDiminishingFactor(
    ring: number[],
    windowSec = 6.0,
    curve: readonly [number, number, number, number] = TRICK_DR_CURVE
  ): number {
    return evalDiminishingFactor(ring, elapsed, windowSec, curve, true);
  }

  function consumeTrickDiminishingFactor(isAuthoredOrObstacle: boolean): number {
    if (isAuthoredOrObstacle) {
      // Authored launch / obstacle-linked / pogo tricks evaluate the 6-unit DR window on trickPaceClock
      // so faster Drivetrain L3 bikes are NOT penalized for compressing authored tricks in real time!
      const paceScale = evalDiminishingFactor(recentTrickPaceTimes, trickPaceClock, 6.0, TRICK_DR_CURVE, true);
      evalDiminishingFactor(recentTrickRealTimes, elapsed, 6.0, TRICK_DR_CURVE, true);
      return paceScale;
    }
    // Unassisted flat-road trick spam takes the harsher penalty: Math.max(realTimePenalty, pacePenalty) === Math.min(realScale, paceScale)!
    const realScale = evalDiminishingFactor(recentTrickRealTimes, elapsed, 6.0, TRICK_DR_CURVE, true);
    const paceScale = evalDiminishingFactor(recentTrickPaceTimes, trickPaceClock, 6.0, TRICK_DR_CURVE, true);
    return Math.min(realScale, paceScale);
  }

  function consumePumpDiminishingFactor(isAuthoredLaunch: boolean): number {
    if (isAuthoredLaunch) {
      const paceScale = evalDiminishingFactor(recentPumpPaceTimes, trickPaceClock, 6.0, PUMP_DR_CURVE, true);
      evalDiminishingFactor(recentPumpRealTimes, elapsed, 6.0, PUMP_DR_CURVE, true);
      return paceScale;
    }
    const realScale = evalDiminishingFactor(recentPumpRealTimes, elapsed, 6.0, PUMP_DR_CURVE, true);
    const paceScale = evalDiminishingFactor(recentPumpPaceTimes, trickPaceClock, 6.0, PUMP_DR_CURVE, true);
    return Math.min(realScale, paceScale);
  }

  function computeRemainingAir(): number {
    if (jumpState !== 'airborne') return 0;
    const heightAboveSupport = Math.max(0, jumpY - supportY);
    return (
      (jumpVy + Math.sqrt(Math.max(0, jumpVy * jumpVy + 2 * JUMP_GRAVITY * heightAboveSupport))) /
      JUMP_GRAVITY
    );
  }

  function hasUpcomingPogoTarget(lookaheadSec: number): boolean {
    if (jumpState !== 'airborne' || jumpVy > 0.6) return false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if ((obs.kind !== 'crate' && obs.kind !== 'barrel') || obs.hit) continue;
      if (obs.z < z - 1.0 || obs.z > z + 14.0) continue;
      const topY = obs.height;
      if (jumpY < topY - 0.24) continue;
      const tHit =
        jumpY <= topY + 0.14
          ? 0
          : (jumpVy + Math.sqrt(Math.max(0, jumpVy * jumpVy + 2 * JUMP_GRAVITY * (jumpY - topY)))) /
            JUMP_GRAVITY;
      if (tHit >= 0 && tHit <= lookaheadSec) {
        const predX = clamp(x + vx * tHit, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
        const predZ = z + vz * tHit;
        if (
          Math.abs(predX - obs.x) <= obs.radiusX + BIKE_HALF_X + 0.26 &&
          Math.abs(predZ - obs.z) <= obs.radiusZ + BIKE_HALF_Z + 0.48
        ) {
          return true;
        }
      }
    }
    const enemiesArr = enemyDirector.enemies;
    for (let i = 0; i < enemiesArr.length; i++) {
      const e = enemiesArr[i];
      if (e.hit || e.state === 'defeated' || e.state === 'stunned' || e.reinforced) continue;
      if (e.z < z - 1.0 || e.z > z + 14.0) continue;
      if (e.kind === 'gull' && e.y > jumpY + 1.1) continue;
      const topY = e.y + e.height;
      if (jumpY < topY - 0.28) continue;
      const tHit =
        jumpY <= topY + 0.16
          ? 0
          : (jumpVy + Math.sqrt(Math.max(0, jumpVy * jumpVy + 2 * JUMP_GRAVITY * (jumpY - topY)))) /
            JUMP_GRAVITY;
      if (tHit >= 0 && tHit <= lookaheadSec) {
        const predX = clamp(x + (vx - e.vx) * tHit, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
        const predZ = z + (vz - e.vz) * tHit;
        if (
          Math.abs(predX - e.x) <= e.radiusX + BIKE_HALF_X + 0.26 &&
          Math.abs(predZ - e.z) <= e.radiusZ + BIKE_HALF_Z + 0.48
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function executePogoBounce(
    targetX: number,
    topY: number,
    targetZ: number,
    targetIdTag: string
  ): void {
    pogoInputBufferTimer = 0;
    jumpBufferTimer = 0;
    doubleHopQueued = false;
    pendingAirJumpEdge = false;

    pogoChain = Math.min(5, pogoChain + 1);
    stats.pogoChain = pogoChain;
    jumpState = 'airborne';
    jumpReasonAtPress = false;
    doubleHopUsed = false;
    pogoBouncedThisJump = true;
    launchedFromRampOrSpring = true;
    clearedObstacleThisJump = true;
    jumpHadCourseInteraction = true;
    consecutiveEmptyFlatHops = 0;
    perfectPumpUsedThisFlight = false;
    perfectPumpArmed = false;
    jumpStartY = topY;
    jumpCutApplied = false;

    // Assisted Arc: scan 4.5-13.0m ahead (|dx| <= 1.9) for next crate/barrel/ordinary enemy!
    let bestDz = Infinity;
    let bestNextY = 0.72;
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i];
      if ((ob.kind !== 'crate' && ob.kind !== 'barrel') || ob.hit) continue;
      const dzAhead = ob.z - z;
      if (dzAhead >= 4.5 && dzAhead <= 13.0 && Math.abs(ob.x - x) <= 1.9 && dzAhead < bestDz) {
        bestDz = dzAhead;
        bestNextY = ob.height;
      }
    }
    const enemiesArr = enemyDirector.enemies;
    for (let i = 0; i < enemiesArr.length; i++) {
      const e = enemiesArr[i];
      if (e.hit || e.state === 'defeated' || e.state === 'stunned' || e.reinforced) continue;
      const dzAhead = e.z - z;
      if (dzAhead >= 4.5 && dzAhead <= 13.0 && Math.abs(e.x - x) <= 1.9 && dzAhead < bestDz) {
        bestDz = dzAhead;
        bestNextY = e.y + e.height;
      }
    }

    jumpY = Math.max(jumpY, topY + 0.04);
    if (bestDz < Infinity) {
      // Allow crisp low-arc assisted hops (T down to 0.32s, vy down to 3.6) so fast Drivetrain L3
      // bikes land DEAD ON 6.6-7.2m stepping-stone pairs instead of overshooting!
      const T = clamp(bestDz / Math.max(6, vz), 0.32, 1.18);
      jumpVy = clamp(JUMP_GRAVITY * T * 0.5 + (bestNextY - jumpY) / T, 3.6, 10.8);
    } else {
      jumpVy = 7.1;
    }

    squash = 0.22;
    squashVel = -0.35;
    jumpPitch = -0.30;
    hitStopTimer = Math.max(hitStopTimer, 0.033);

    registerAction('route', true);
    const basePts = 200 * Math.min(pogoChain, 5);
    const pts = Math.round(basePts * stats.combo * speedPaceScale() * scoreBoostMult(false));
    addScore(pts);
    const coins = Math.min(8, 3 + pogoChain);
    const gained = addLedgerCoins('skill', coins);
    addBoostCharge(0.07);
    if (pogoChain >= 2) {
      recordMasteryMarker('pogo_chain');
      creditOverdrivePip('pogo:' + targetIdTag);
      advanceEndlessContract('carnival', 1);
    }
    incrementFireworkChain(targetX, topY + 0.5, targetZ);
    emit({
      type: 'pogo_bounce',
      family: 'route',
      chain: pogoChain,
      combo: stats.combo,
      points: pts,
      coins: gained,
      x: targetX,
      y: topY,
      z: targetZ,
      label: pogoChain > 1 ? `+${pts} POGO ×${pogoChain}!` : `+${pts} POGO!`
    });
  }

  function updatePredictedLanding(): void {
    if (phase !== 'playing' || jumpState !== 'airborne' || jumpY <= 0.08) {
      snapshot.predictedLanding = null;
      return;
    }

    const tGround =
      (jumpVy + Math.sqrt(Math.max(0, jumpVy * jumpVy + 2 * JUMP_GRAVITY * Math.max(0, jumpY)))) /
      JUMP_GRAVITY;
    let landT = tGround;
    let landY = 0;
    let landX = clamp(x + vx * landT, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
    let landZ = z + vz * landT;
    let isPogo = false;

    // Check elevated bridge decks first
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (obs.kind !== 'bridge') continue;
      if (obs.z + obs.radiusZ < z - 0.5 || obs.z - obs.radiusZ > z + 24.0) continue;
      const disc = jumpVy * jumpVy + 2 * JUMP_GRAVITY * (jumpY - obs.height);
      if (disc < 0) continue;
      const tBridge = (jumpVy + Math.sqrt(disc)) / JUMP_GRAVITY;
      if (tBridge > 0.01 && tBridge < landT) {
        const bx = clamp(x + vx * tBridge, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
        const bz = z + vz * tBridge;
        if (Math.abs(bx - obs.x) <= obs.radiusX + 0.22 && Math.abs(bz - obs.z) <= obs.radiusZ + 0.25) {
          landT = tBridge;
          landY = obs.height;
          landX = bx;
          landZ = bz;
        }
      }
    }

    // Check pogo-eligible crates & barrels
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if ((obs.kind !== 'crate' && obs.kind !== 'barrel') || obs.hit) continue;
      if (obs.z < z - 0.5 || obs.z > z + 22.0) continue;
      const disc = jumpVy * jumpVy + 2 * JUMP_GRAVITY * (jumpY - obs.height);
      if (disc < 0) continue;
      const tHit = (jumpVy + Math.sqrt(disc)) / JUMP_GRAVITY;
      if (tHit > 0 && tHit <= landT + 0.04) {
        const px = clamp(x + vx * tHit, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
        const pz = z + vz * tHit;
        if (
          Math.abs(px - obs.x) <= obs.radiusX + BIKE_HALF_X + 0.18 &&
          Math.abs(pz - obs.z) <= obs.radiusZ + BIKE_HALF_Z + 0.35
        ) {
          landT = tHit;
          landY = obs.height;
          landX = obs.x;
          landZ = obs.z;
          isPogo = true;
        }
      }
    }

    // Check pogo-eligible ordinary enemies
    const enemiesArr = enemyDirector.enemies;
    for (let i = 0; i < enemiesArr.length; i++) {
      const e = enemiesArr[i];
      if (e.hit || e.cleared || e.state === 'defeated' || e.state === 'stunned' || e.reinforced) continue;
      if (e.z < z - 0.5 || e.z > z + 22.0) continue;
      if (e.kind === 'gull' && e.y > jumpY + 1.2) continue;
      const topY = e.y + e.height;
      const disc = jumpVy * jumpVy + 2 * JUMP_GRAVITY * (jumpY - topY);
      if (disc < 0) continue;
      const tHit = (jumpVy + Math.sqrt(disc)) / JUMP_GRAVITY;
      if (tHit > 0 && tHit <= landT + 0.04) {
        const px = clamp(x + (vx - e.vx) * tHit, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);
        const pz = z + (vz - e.vz) * tHit;
        if (
          Math.abs(px - e.x) <= e.radiusX + BIKE_HALF_X + 0.18 &&
          Math.abs(pz - e.z) <= e.radiusZ + BIKE_HALF_Z + 0.35
        ) {
          landT = tHit;
          landY = topY;
          landX = e.x + e.vx * tHit;
          landZ = e.z + e.vz * tHit;
          isPogo = true;
        }
      }
    }

    predictedLandingObj.x = landX;
    predictedLandingObj.y = landY;
    predictedLandingObj.z = landZ;
    predictedLandingObj.isPogoTarget = isPogo;
    snapshot.predictedLanding = predictedLandingObj;
  }

  function fireCarveMiniTurbo(tier: 1 | 2 | 3, fromCurb: boolean): void {
    carveCooldown = 0.42;
    if (fromCurb) {
      curbFireLocked = true;
      curbCarveLockX = x;
    }
    if (tier === 1) {
      // Tier 1: crisp tactile speed boost only — NO score or Flow credit!
      carveSurgeTimer = 0.25;
      carveSurgeSpeed = 1.6;
      emit({
        type: 'carve_snap',
        family: 'carve',
        tier: 1,
        combo: stats.combo,
        points: 0,
        coins: 0,
        x,
        y: jumpY + 0.55,
        z
      });
    } else {
      const carveScale = consumeDiminishingFactor(recentCarveTimes, 6.0, CARVE_DR_CURVE);
      // Long-window carve spam guard: >5 Tier 2/3 carves in 16s drops Flow/coins & scales points 0.25x
      // (normal reactive play uses 4-5 carves across an entire 30s stage -> 100% reward!).
      let writeLongIdx = 0;
      const longCutoff = elapsed - 16.0;
      for (let i = 0; i < recentLongCarveTimes.length; i++) {
        if (recentLongCarveTimes[i] >= longCutoff) {
          recentLongCarveTimes[writeLongIdx++] = recentLongCarveTimes[i];
        }
      }
      recentLongCarveTimes.length = writeLongIdx;
      recentLongCarveTimes.push(elapsed);
      const longCarveSpam = recentLongCarveTimes.length > 5;
      const baseDur = tier === 3 ? 0.55 : 0.40;
      const baseSpd = tier === 3 ? 3.6 : 2.6;
      carveSurgeTimer = baseDur * Math.max(0.35, carveScale);
      carveSurgeSpeed = baseSpd;
      if (carveScale > 0) {
        const mashCarveMult = mashActive || longCarveSpam ? 0.25 : 1.0;
        const allowCarveSkill = !mashActive && !longCarveSpam && carveScale >= 0.45;
        registerAction('carve', allowCarveSkill, carveScale * mashCarveMult);
        const basePts = tier === 3 ? 280 : 190;
        const pts = Math.round(
          basePts * carveScale * mashCarveMult * stats.combo * scoreBoostMult(false)
        );
        addScore(pts);
        const coins = allowCarveSkill
          ? Math.max(1, Math.round((tier === 3 ? 5 : 3) * carveScale))
          : 0;
        if (coins > 0) addLedgerCoins('skill', coins);
        addBoostCharge((tier === 3 ? 0.15 : 0.10) * carveScale * mashCarveMult);
        if (
          allowCarveSkill &&
          (activeLevel.id === 'sunset-market' || activeLevel.id === 'rainy-twilight')
        ) {
          advanceMedal(1);
        }
        if (allowCarveSkill) {
          advanceEndlessContract('sunset', 1);
        }
        emit({
          type: 'carve_snap',
          family: 'carve',
          tier,
          combo: stats.combo,
          points: pts,
          coins,
          x,
          y: jumpY + 0.6,
          z,
          label: tier === 3 ? `+${pts} TURBO CARVE!` : `+${pts} CARVE SNAP!`
        });
      }
    }
    carveSign = 0;
    carveTime = 0;
    carveTier = 0;
    stats.carveTier = 0;
    stats.carveCharge = 0;
  }

  function registerAction(
    family: ActionFamily,
    isSkillAction: boolean,
    skillWeight = 1.0,
    maxComboCeiling = MAX_COMBO
  ): void {
    if (mashActive) {
      enforceMashCap();
    }
    const prevCombo = stats.combo;
    stats.comboTimer = COMBO_DURATION;
    const pinnedCurbCap = curbHugTime > 0.55 ? 2 : mashActive ? 3 : MAX_COMBO;
    const maxCap = Math.min(
      pinnedCurbCap,
      maxComboCeiling,
      stats.flowActive ? MAX_COMBO : NORMAL_MAX_COMBO
    );

    const ntIdx = nonTrickFamilyIndex(family);
    if (!mashActive && isSkillAction && ntIdx >= 0 && curbHugTime <= 0.55 && skillWeight >= 0.45) {
      nonTrickFamilyLastTime[ntIdx] = elapsed;
    }
    syncFlowFamilies();

    if (family === 'collection') {
      // Passive pickups sustain comboTimer without solo-escalating combo past 3!
      if (lastActionFamily !== 'collection' && prevCombo < 2 && isSkillAction) {
        stats.combo = Math.min(Math.min(maxCap, 3), prevCombo + 1);
      }
    } else if (isSkillAction && skillWeight >= 0.45) {
      if (prevCombo < maxCap) {
        if (lastActionFamily !== family || stats.flowActive) {
          stats.combo = Math.min(maxCap, prevCombo + 1);
        } else if (prevCombo < 2) {
          stats.combo = Math.min(maxCap, 2);
        }
      }
    }

    if (stats.combo > stats.maxCombo) {
      stats.maxCombo = stats.combo;
    }

    if (!mashActive && isSkillAction && curbHugTime <= 0.55 && skillWeight > 0) {
      creditShieldSkillBoost(2.0 * skillWeight);
      const distinctNonTrickEntry = countDistinctNonTrickFamilies(14.0);
      const distinctNonTrickSustain = countDistinctNonTrickFamilies(8.0);

      if (stats.flowActive) {
        // Sustaining Flow requires genuine non-trick variety (>= 3 distinct non-trick families)!
        if (family !== 'aerial') {
          if (distinctNonTrickSustain >= 3) {
            stats.flowTimer = Math.min(
              FLOW_MAX_DURATION,
              stats.flowTimer + FLOW_PRECISION_EXTEND * skillWeight
            );
          }
        } else if (distinctNonTrickSustain >= 3 && skillWeight >= 0.5) {
          stats.flowTimer = Math.min(
            FLOW_MAX_DURATION,
            stats.flowTimer + FLOW_PRECISION_EXTEND * 0.65 * skillWeight
          );
        }
      } else {
        const baseStep = lastActionFamily !== family ? 1.0 : 0.45;
        const cappedStep = family === 'aerial' ? Math.min(0.65, baseStep * skillWeight) : baseStep * skillWeight;
        flowSkillSteps = Math.min(FLOW_ACTIONS_REQUIRED, flowSkillSteps + cappedStep);
        // Flow entry strictly requires >= 3 distinct non-trick action families!
        const varietyFrac = clamp(distinctNonTrickEntry / 3, 0, 1);
        stats.flowCharge = clamp(
          Math.min(flowSkillSteps / FLOW_ACTIONS_REQUIRED, varietyFrac),
          0,
          1
        );
        if (flowSkillSteps >= FLOW_ACTIONS_REQUIRED && distinctNonTrickEntry >= 3) {
          stats.flowActive = true;
          stats.flowTimer = FLOW_BASE_DURATION;
          stats.flowCharge = 1.0;
          stats.combo = Math.max(stats.combo, NORMAL_MAX_COMBO + 1);
          if (stats.combo > stats.maxCombo) stats.maxCombo = stats.combo;
          // Flow Ignition Bonus rewards genuine multi-family skilled chains!
          addScore(1500);
          emit({
            type: 'flow_enter',
            combo: stats.combo,
            points: 1500,
            x,
            y: jumpY + 1.35,
            z,
            label: 'FLOW STATE! +1500'
          });
        }
      }
    }

    lastActionFamily = family;
  }

  function advanceMedal(amount = 1): void {
    if (stats.medalEarned) return;
    stats.medalProgress = Math.min(stats.medalTarget, stats.medalProgress + amount);
    if (stats.medalProgress >= stats.medalTarget) {
      stats.medalEarned = true;
      emit({
        type: 'medal_earned',
        x,
        y: jumpY + 1.45,
        z,
        label: `MEDAL: ${activeLevel.medalTitle.toUpperCase()}!`
      });
    }
  }

  function recordTutorialUse(key: 'steer' | 'jump' | 'bell' | 'boost' | 'trick'): void {
    if (activeLevel.id !== 'bakery-morning') return;
    const cur = upgrades.tutorialFlags[key] ?? 0;
    if (cur < 2) {
      upgrades.tutorialFlags[key] = cur + 1;
    }
  }

  function computeShieldVisualMode(): ShieldVisualMode {
    if (phase === 'garage' && garageFocusPart === 'armor') {
      return 'preview';
    }
    if (shieldFlashTimer > 0) {
      return 'pulse';
    }
    return 'idle';
  }

  function commitRunProgress(completed: boolean): void {
    if (runCoinsCommitted) return;
    runCoinsCommitted = true;
    // Astra P0.3: Persist ONLY newly earned coin delta so Boss Checkpoint retries NEVER duplicate coins!
    const coinsDelta = Math.max(0, stats.coinsEarned - alreadyPersistedCoins);
    lastCommittedNewlyBanked = coinsDelta;
    stats.newlyBankedCoins = coinsDelta;
    stats.previouslyBankedCheckpointCoins = prevBankedAtRunStart;
    recordLevelResult(
      upgrades,
      activeLevel.id,
      stats.score,
      stats.starsEarned,
      completed,
      coinsDelta,
      {
        medalEarned: stats.medalEarned,
        distance: stats.distance,
        endlessTour: stats.endlessTour,
        endlessCompletedTours: endlessCompletedToursRun,
        splits: completed || activeLevel.id === 'endless' ? runSplits : undefined
      }
    );
    alreadyPersistedCoins += coinsDelta;
    if (reachedBossCheckpoint) {
      checkpointPersistedCoins = Math.max(checkpointPersistedCoins, alreadyPersistedCoins);
    }
    stats.totalCoins = upgrades.coins;
  }

  function clearWorldItems(): void {
    while (obstacles.length > 0) {
      obstaclePool.push(obstacles.pop()!);
    }
    while (collectibles.length > 0) {
      collectiblePool.push(collectibles.pop()!);
    }
    while (pigeons.length > 0) {
      pigeonPool.push(pigeons.pop()!);
    }
    pendingObsCleanHopIds.clear();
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
    enemyDirector.reset();
    courseAuthority.reset(20.0);
  }

  function canSpawnObstacle(kind: ObstacleKind): boolean {
    switch (kind) {
      case 'crate':
        return obstacleCounts.crate < POOL_BUDGETS.CRATES;
      case 'barrel':
        return obstacleCounts.barrel < POOL_BUDGETS.BARRELS;
      case 'sign':
        return obstacleCounts.sign < POOL_BUDGETS.SIGNS;
      case 'puddle':
        return obstacleCounts.puddle < POOL_BUDGETS.PUDDLES;
      case 'ramp':
        return obstacleCounts.ramp < POOL_BUDGETS.RAMPS;
      case 'spring':
        return obstacleCounts.spring < POOL_BUDGETS.SPRINGS;
      case 'bridge':
        return obstacleCounts.bridge < POOL_BUDGETS.BRIDGES;
      case 'boost_pad':
        return obstacleCounts.boost_pad < POOL_BUDGETS.BOOST_PADS;
      case 'ring':
        return obstacleCounts.ring < POOL_BUDGETS.RINGS;
      case 'cart':
        return obstacleCounts.cart < POOL_BUDGETS.CARTS;
    }
  }

  function spawnObstacle(
    kind: ObstacleKind,
    ox: number,
    oz: number,
    oyaw = 0,
    extras?: ObstacleSpawnExtras
  ): void {
    if (!canSpawnObstacle(kind)) return;
    // Astra P1.3 hard guard: ZERO solid obstacles or puddles may ever leak into Stage 4's 435-465m recovery straight!
    if (
      (kind === 'crate' || kind === 'barrel' || kind === 'sign' || kind === 'cart' || kind === 'puddle') &&
      overlapsStage4BossRecovery(activeLevel.id, oz, kind === 'puddle' ? 1.4 : 0.7)
    ) {
      return;
    }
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
    item.hitKind = undefined;
    item.hitAge = 0;
    item.hitVx = 0;
    item.hitVy = 0;
    item.hitVz = 0;
    item.routeId = extras?.routeId;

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
      item.radiusX = 0.74;
      item.radiusZ = 1.65;
      item.height = 0.82;
      item.yaw = 0;
    } else if (kind === 'spring') {
      item.radiusX = 0.74;
      item.radiusZ = 0.80;
      item.height = 0.28;
      item.yaw = 0;
    } else if (kind === 'bridge') {
      item.radiusX = 0.90;
      item.radiusZ = extras?.radiusZ ?? 6.2;
      item.height = 1.05;
      item.yaw = 0;
    } else if (kind === 'boost_pad') {
      item.radiusX = 0.76;
      item.radiusZ = 1.38;
      item.height = 0.05;
      item.yaw = 0;
    } else if (kind === 'ring') {
      item.radiusX = 0.96;
      item.radiusZ = 0.55;
      item.height = 0.96;
      item.y = extras?.y ?? 2.16;
      item.yaw = 0;
    } else {
      item.radiusX = 0.52;
      item.radiusZ = 0.54;
      item.height = 0.80;
    }

    obstacles.push(item);
    obstacleCounts[kind]++;
  }

  function spawnCollectible(
    kind: CollectibleKind,
    cx: number,
    cy: number,
    cz: number,
    extras?: CollectibleSpawnExtras
  ): void {
    if (kind === 'apple' && collectibleCounts.apple >= POOL_BUDGETS.APPLES) return;
    if (kind === 'croissant' && collectibleCounts.croissant >= POOL_BUDGETS.CROISSANTS) return;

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
    item.lineId = extras?.lineId;
    item.lineIndex = extras?.lineIndex;
    item.lineLength = extras?.lineLength;

    collectibles.push(item);
    collectibleCounts[kind]++;
  }

  function spawnPigeonFlock(px: number, pz: number): void {
    if (pigeons.length >= POOL_BUDGETS.PIGEON_FLOCKS) return;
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
    item.seed = cosmeticRng.int(1, 99999);
    item.startled = false;
    item.startleTime = 0;
    item.yaw = cosmeticRng.range(-Math.PI, Math.PI);

    pigeons.push(item);
  }

  const courseSpawner: CourseSpawner = {
    spawnObstacle,
    spawnCollectible,
    spawnPigeonFlock
  };

  function pruneOldItems(dt: number): void {
    const cullZ = z - 14.0;
    courseAuthority.prune(cullZ);

    for (let i = obstacles.length - 1; i >= 0; i--) {
      const obs = obstacles[i];
      if (obs.hit && obs.hitAge !== undefined && obs.hitAge > 0) {
        obs.hitAge += dt;
      }
      if (obs.z + obs.radiusZ < cullZ) {
        pendingObsCleanHopIds.delete(obs.id);
        obstacleCounts[obs.kind] = Math.max(0, obstacleCounts[obs.kind] - 1);
        const last = obstacles.pop()!;
        if (i < obstacles.length) obstacles[i] = last;
        obstaclePool.push(obs);
      }
    }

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
      nextBlinkTime = t + cosmeticRng.range(3.0, 5.1);
    }
    return blinkEnvelope(t, currentBlinkCenter);
  }

  function updateActiveTheme(): void {
    if (activeLevel.id === 'endless' && phase === 'playing') {
      const len = ENDLESS_THEME_CYCLE.length;
      const cyclePos = (stats.distance / ENDLESS_THEME_PERIOD) % len;
      const idxA = Math.floor(cyclePos) % len;
      const idxB = (idxA + 1) % len;
      const frac = cyclePos - Math.floor(cyclePos);
      const blendT = smoothstep(0.68, 1.0, frac);
      blendThemes(ENDLESS_THEME_CYCLE[idxA], ENDLESS_THEME_CYCLE[idxB], blendT, activeTheme);
    } else {
      copyThemeInto(activeLevel.theme, activeTheme);
    }
    stats.surfaceTraction = activeTheme.surfaceTraction;
  }

  function updateOnboardingPrompt(dt: number): void {
    if (phase !== 'playing' || activeLevel.id !== 'bakery-morning' || stats.stageIntroTimer > 0) {
      activePromptKey = null;
      snapshot.onboardingPrompt = null;
      return;
    }

    let wanted: 'steer' | 'jump' | 'bell' | 'trick' | 'boost' | null = null;
    if (stats.boostCharge >= BOOST_MIN_CHARGE && (upgrades.tutorialFlags.boost ?? 0) < 2) {
      wanted = 'boost';
    } else if (
      jumpState === 'airborne' &&
      jumpY > 0.65 &&
      (upgrades.tutorialFlags.trick ?? 0) < 2
    ) {
      wanted = 'trick';
    } else if (z < 52 && (upgrades.tutorialFlags.steer ?? 0) < 2) {
      wanted = 'steer';
    } else if (z >= 52 && z < 135 && (upgrades.tutorialFlags.jump ?? 0) < 2) {
      wanted = 'jump';
    } else if (z >= 24 && z < 200 && (upgrades.tutorialFlags.bell ?? 0) < 2) {
      // Show bell prompt when pigeons or a cat are visible ahead!
      for (let i = 0; i < pigeons.length; i++) {
        const dz = pigeons[i].z - z;
        if (!pigeons[i].startled && dz > 3 && dz < 18) {
          wanted = 'bell';
          break;
        }
      }
      if (!wanted) {
        for (let i = 0; i < enemyDirector.enemies.length; i++) {
          const e = enemyDirector.enemies[i];
          const dz = e.z - z;
          if (e.state !== 'stunned' && e.state !== 'defeated' && dz > 4 && dz < 20) {
            wanted = 'bell';
            break;
          }
        }
      }
    } else if (z >= 145 && z < 245 && (upgrades.tutorialFlags.trick ?? 0) < 2) {
      wanted = 'trick';
    }

    if (wanted !== activePromptKey) {
      activePromptKey = wanted;
      onboardingPromptObj.age = 0;
      if (wanted === 'steer') {
        onboardingPromptObj.text = 'Steer cleanly & hold turns to Carve';
        onboardingPromptObj.keyHint = 'A / D · ← / →';
      } else if (wanted === 'jump') {
        onboardingPromptObj.text = 'Bunny-hop over crates & puddles';
        onboardingPromptObj.keyHint = 'SPACE';
      } else if (wanted === 'bell') {
        onboardingPromptObj.text = 'Ring Brass Bell to flush pigeons & stun';
        onboardingPromptObj.keyHint = 'E';
      } else if (wanted === 'trick') {
        onboardingPromptObj.text = 'Tap or hold Wave mid-air for Tricks!';
        onboardingPromptObj.keyHint = 'F / Q';
      } else if (wanted === 'boost') {
        onboardingPromptObj.text = 'Charge at 50%! Trigger Turbo Boost';
        onboardingPromptObj.keyHint = 'SHIFT';
      }
    } else if (wanted !== null) {
      onboardingPromptObj.age += dt;
    }

    snapshot.onboardingPrompt = activePromptKey ? onboardingPromptObj : null;
  }

  function syncSnapshotFields(): void {
    const activeTime =
      phase === 'title' || phase === 'levels'
        ? titleElapsed
        : phase === 'garage'
          ? garageElapsed
          : elapsed;

    kinematics.t = activeTime;
    kinematics.x = x;
    kinematics.z = z;
    kinematics.yaw = yaw;
    kinematics.roll = roll;
    const wobbleSteer =
      phase === 'playing' && wobbleTimer > 0
        ? Math.sin(elapsed * 32.0 + 0.6) * 0.14 * (wobbleTimer / 0.45)
        : 0;
    kinematics.steer = clamp(steer + wobbleSteer, -0.52, 0.52);
    kinematics.arcLength = arcLength;
    kinematics.speed = Math.hypot(vx, vz);
    kinematics.wheelAngle = wheelAngle;
    kinematics.crankAngle = crankAngle;
    const spd = Math.max(0.5, kinematics.speed);
    kinematics.curvature = (vz * ax) / (spd * spd * spd);

    stats.speed = kinematics.speed;
    const liveNewDelta = Math.max(0, stats.coinsEarned - alreadyPersistedCoins);
    stats.newlyBankedCoins = runCoinsCommitted ? lastCommittedNewlyBanked : liveNewDelta;
    stats.previouslyBankedCheckpointCoins = prevBankedAtRunStart;
    stats.totalCoins = upgrades.coins + (runCoinsCommitted ? 0 : liveNewDelta);
    stats.levelId = activeLevel.id;
    stats.goalDistance = activeGoalDistance;
    stats.levelProgress =
      activeGoalDistance > 0 ? clamp(stats.distance / activeGoalDistance, 0, 1) : 0;
    stats.levelClearBonus = computeClearBonus(upgrades, activeLevel.id, activeLevel.clearCoinBonus);
    stats.doubleHopReady =
      phase === 'playing' &&
      modifiers.doubleHopEnabled &&
      jumpState === 'airborne' &&
      !doubleHopUsed;
    stats.boostDuration = modifiers.boostDuration;
    stats.bellCooldown = bellCooldown;
    stats.bellMaxCooldown = modifiers.bellCooldown;
    stats.activeTrickKind = activeTrickKind;
    stats.surfaceTraction = activeTheme.surfaceTraction;
    stats.endlessTour =
      activeLevel.id === 'endless'
        ? Math.floor(stats.distance / ENDLESS_TOUR_LENGTH) + 1
        : 1;
    stats.carveTier = carveTier;
    stats.styleHoldActive = styleHoldActive;
    stats.perfectWindowActive = perfectWindowActive;
    stats.trickChainCount = trickChainCount;
    stats.pogoChain = pogoChain;
    stats.bashChain = bashChain;
    stats.fireworkChain = fireworkChain;
    stats.skimTimer = skimTimer;
    stats.overdrivePips = overdrivePips;
    stats.overdriveActive = overdriveActive;
    stats.overdriveTimer = overdriveTimer;
    syncMasteryCount();
    stats.masteryTarget = 2;
    stats.cleanRunEligible = (runCrashes + runShieldBreaks) <= 2;
    stats.endlessCompletedTours = endlessCompletedToursRun;

    snapshot.phase = phase;
    snapshot.elapsed = activeTime;
    snapshot.jumpY = jumpY;
    snapshot.jumpPitch = jumpPitch;
    snapshot.squash = squash;
    snapshot.trickRoll = trickRoll;
    snapshot.trickPitch = trickPitch;
    snapshot.trickYaw = trickYaw;
    snapshot.shieldFlashTimer = shieldFlashTimer;
    snapshot.shieldVisualMode = computeShieldVisualMode();
    snapshot.garageFocusPart = garageFocusPart;
    snapshot.canRetryFromBoss =
      phase === 'gameover' && activeLevel.hasBoss && reachedBossCheckpoint;
    snapshot.cameraMode = cameraMode;
    snapshot.bellPulse = bellPulse;
    snapshot.level = activeLevel;
    snapshot.finishArchZ = activeGoalDistance > 0 ? activeGoalDistance : null;
    snapshot.bellWaveRadius = bellWaveActive ? bellWaveRadius : 0;
    snapshot.bellWaveAge = bellWaveActive ? bellWaveAge : 0;
    snapshot.hitStopTimer = hitStopTimer;
    snapshot.renderExtrapolationSec =
      phase === 'playing' && hitStopTimer <= 0 && physicsAccum > 1e-6 ? physicsAccum : 0;
  }

  function triggerDamage(ox: number, oy: number, oz: number, label: string): boolean {
    if (stats.invulnTimer > 0) return false;
    fireworkChain = 0;
    stats.fireworkChain = 0;
    resetOverdrive(true);

    if (stats.shieldReady) {
      runShieldBreaks++;
      stats.cleanRunEligible = (runCrashes + runShieldBreaks) <= 2;
      stats.shieldReady = false;
      stats.shieldCooldown = modifiers.shieldCooldown;
      shieldFlashTimer = 0.6;
      stats.invulnTimer = 1.15;
      stats.hitFlash = 0.55;
      squash = -0.10;
      squashVel = 1.15;
      // Armor L2/L3 milestone perk: Bubble Shield break radially stuns nearby enemies!
      if (modifiers.shieldBreakStunRadius > 0) {
        enemyDirector.applyShieldBreakStun?.(
          x,
          z,
          modifiers.shieldBreakStunRadius,
          enemyCallbacks
        );
      }
      // Astra P0 Exploit B: Shield protects your heart, but a crash breaks combo momentum & cancels Flow!
      stats.combo = stats.combo < 4 ? 1 : Math.max(1, Math.floor(stats.combo * 0.35));
      if (stats.combo <= 1) {
        stats.comboTimer = 0;
        lastActionFamily = null;
      } else {
        stats.comboTimer = Math.min(stats.comboTimer, 2.2);
      }
      flowSkillSteps = 0;
      resetNonTrickFamilies();
      stats.flowCharge = 0;
      if (stats.flowActive) {
        stats.flowActive = false;
        stats.flowTimer = 0;
        emit({ type: 'flow_exit', x, y: jumpY + 1.1, z });
      }
      emit({
        type: 'shield_break',
        x: ox,
        y: oy + 0.35,
        z: oz,
        label: 'SHIELD SAVED!'
      });
      return false;
    }

    runCrashes++;
    stats.cleanRunEligible = (runCrashes + runShieldBreaks) <= 2;
    stats.hearts = Math.max(0, stats.hearts - 1);
    stats.combo = 1;
    stats.comboTimer = 0;
    lastActionFamily = null;
    flowSkillSteps = 0;
    resetNonTrickFamilies();
    stats.flowCharge = 0;
    if (stats.flowActive) {
      stats.flowActive = false;
      stats.flowTimer = 0;
      emit({ type: 'flow_exit', x, y: jumpY + 1.1, z });
    }
    stats.pendingTrickScore = 0;
    pendingTrickScoreFloat = 0;
    activeTrickKind = 'none';
    styleHoldActive = false;
    styleHoldAge = 0;
    perfectWindowActive = false;
    perfectLandingArmed = false;
    trickChainCount = 0;
    pogoChain = 0;
    trickRoll = 0;
    trickPitch = 0;
    trickYaw = 0;

    stats.invulnTimer = 1.6;
    stats.hitFlash = 1.0;
    hitSlowTimer = 0.85;
    squash = -0.18;
    squashVel = 1.45;
    emit({
      type: 'hit',
      x: ox,
      y: oy,
      z: oz,
      label
    });
    return stats.hearts <= 0;
  }

  function triggerVictory(): void {
    phase = 'victory';
    const totalHits = runCrashes + runShieldBreaks;
    const earnedMastery = getEffectiveMasteryCount() >= 2;
    const cleanForThreeStar = totalHits <= 2;
    const openLoopDisqualified =
      runMashViolationSec >= 0.35 ||
      runMetronomeFlips > 5 ||
      runPulseBotDetected ||
      runJumpMetronomeCount >= 2 ||
      (runJumpMetronomeCount >= 1 && runActiveSteerSec < 2.5) ||
      (activeLevel.goalDistance > 0 && (runActiveSteerSec < 1.2 || runMaxAbsX < 1.15)) ||
      runFullSteerSec > Math.max(7.5, elapsed * 0.55);
    const disciplinedInput =
      !openLoopDisqualified &&
      runBellWhiffs <= 3 &&
      runGroundWaves <= 6 &&
      runEmptyDoubleHops <= 8 &&
      runEmptyGroundHops <= 12 &&
      runCurbHugSec <= 3.5;

    // Earned Drivetrain Mastery Payout: requires >= 2 distinct mastery markers (incl. >= 1 active combat),
    // clean execution (<= 2 crashes/shield breaks) & disciplined non-open-loop inputs!
    if (
      activeLevel.goalDistance > 0 &&
      earnedMastery &&
      cleanForThreeStar &&
      disciplinedInput &&
      modifiers.drivetrainPacePerMeter > 0
    ) {
      const paceWhiffMult = runBellWhiffs <= 2 ? 1.0 : 0.5;
      const paceBonus = Math.round(
        activeLevel.goalDistance * modifiers.drivetrainPacePerMeter * paceWhiffMult
      );
      addScore(paceBonus);
    }
    // Smooth Clean Finish Mastery Bonus (no brutal cliff for a single sloppy hold; 0 for open-loop spam!)
    if (
      activeLevel.goalDistance > 0 &&
      !openLoopDisqualified &&
      runBellWhiffs <= 2 &&
      totalHits <= 3 &&
      runTrickFails <= 3 &&
      runGroundWaves <= 6 &&
      runEmptyDoubleHops <= 8 &&
      runEmptyGroundHops <= 12 &&
      runCurbHugSec <= 3.5
    ) {
      const baseClean = activeLevel.goalDistance * 32;
      const crashMult =
        totalHits === 0 ? 1.0 : totalHits === 1 ? 0.65 : totalHits === 2 ? 0.35 : 0.12;
      const sloppyMult =
        runTrickFails === 0 ? 1.0 : runTrickFails === 1 ? 0.72 : runTrickFails === 2 ? 0.42 : 0.15;
      const whiffMult = runBellWhiffs === 0 ? 1.0 : runBellWhiffs === 1 ? 0.85 : 0.65;
      addScore(Math.round(baseClean * crashMult * sloppyMult * whiffMult));
    }
    const [t1, t2, t3] = activeLevel.starThresholds;
    let stars = 1;
    if (stats.score >= t2) stars = 2;
    // Strict 3★ Earned Mastery + Clean Execution + Non-Open-Loop Gate: campaign 3★ requires score >= t3,
    // Mastery 2/2 (>= 1 active combat marker), clean execution (<= 2 hits), and !openLoopDisqualified!
    if (
      stats.score >= t3 &&
      (activeLevel.goalDistance <= 0 || (earnedMastery && cleanForThreeStar && !openLoopDisqualified))
    ) {
      stars = 3;
    }
    void t1;
    stats.starsEarned = stars;
    const clearBonus = computeClearBonus(upgrades, activeLevel.id, activeLevel.clearCoinBonus);
    if (clearBonus > 0) {
      addLedgerCoins('clear', clearBonus);
    }
    commitRunProgress(true);
    waveAge = 0;
    emit({
      type: 'level_complete',
      points: stats.score,
      coins: clearBonus,
      stars,
      x,
      y: jumpY + 1.4,
      z,
      label: 'ARRIVÉE!'
    });
  }

  function resetLedger(): void {
    ledger.distanceCoins = 0;
    ledger.pickupCoins = 0;
    ledger.skillCoins = 0;
    ledger.bossCoins = 0;
    ledger.clearBonus = 0;
    ledger.totalAwarded = 0;
  }

  function resetRunState(targetPhase: GamePhase): void {
    runCounter++;
    const runSeed = (baseSeed + runCounter * 7919) >>> 0;
    courseRng = new SeededRNG((runSeed ^ 0x1a2b3c4d) >>> 0);
    enemyRng = new SeededRNG((runSeed ^ 0x5e6f7a8b) >>> 0);
    cosmeticRng = new SeededRNG((runSeed ^ 0x9c0d1e2f) >>> 0);

    modifiers = computeBikeModifiers(upgrades.levels);
    copyThemeInto(activeLevel.theme, activeTheme);
    activeGoalDistance = activeLevel.goalDistance;

    clearWorldItems();
    events.length = 0;
    pendingEvents.length = 0;
    resetLedger();

    phase = targetPhase;
    elapsed = 0;
    physicsAccum = 0;
    x = 0;
    z = 0;
    vx = 0;
    vz =
      targetPhase === 'garage'
        ? 0
        : targetPhase === 'title' || targetPhase === 'levels'
          ? BASE_SPEED_Z
          : activeLevel.startSpeed * modifiers.speedMultiplier;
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
    coyoteTimer = COYOTE_TIME;
    doubleHopUsed = false;
    doubleHopQueued = false;
    squash = 0;
    squashVel = 0;
    launchedFromRampOrSpring = false;
    jumpStartY = 0;
    jumpCutApplied = false;
    flightId = 0;
    clearedObstacleThisJump = false;
    pogoBouncedThisJump = false;
    stompBouncedThisJump = false;
    pickedUpAirCollectibleThisJump = false;
    jumpHadCourseInteraction = false;
    passedCenteredHoopThisJump = false;
    jumpStartedFromGround = false;
    jumpFlaggedEmptyOnTakeoff = false;
    jumpReasonAtPress = false;
    consecutiveEmptyFlatHops = 0;
    lastEmptyFlatHopTime = -99;

    prevJumpPressed = false;
    prevBellPressed = false;
    prevBoostPressed = false;
    prevWavePressed = false;
    freshJumpEdge = false;
    freshWaveEdge = false;
    freshBoostEdge = false;
    wastedPressCount = 0;
    mashActive = false;
    jumpBufferTimer = 0;
    pendingAirJumpEdge = false;
    pogoInputBufferTimer = 0;
    bellBufferTimer = 0;
    boostBufferTimer = 0;
    trickBufferTimer = 0;
    waveHoldTimer = 0;
    airAtTrickPress = 0;
    waveHoldConsumedForFlip = false;
    carriedGroundRibbit = false;

    carveSign = 0;
    carveTime = 0;
    carveTier = 0;
    carveCooldown = 0;
    carveSurgeTimer = 0;
    carveSurgeSpeed = 2.35;
    curbFireLocked = false;
    curbCarveLockX = 0;

    activeTrickKind = 'none';
    trickAge = 0;
    trickDuration = 0;
    trickDir = 1;
    trickRoll = 0;
    trickPitch = 0;
    trickYaw = 0;
    completedTricksInFlight = 0;
    lastCompletedTrickKind = 'none';
    trickChainCount = 0;
    styleHoldActive = false;
    styleHoldAge = 0;
    pendingTrickScoreFloat = 0;
    perfectWindowActive = false;
    perfectLandingArmed = false;
    perfectLandingSurgeTimer = 0;
    activeTrickLinkMult = 1.0;

    perfectPumpArmed = false;
    perfectPumpUsedThisFlight = false;
    perfectPumpCooldown = 0;
    perfectPumpSurgeTimer = 0;
    perfectPumpSurgeSpeed = 2.4;

    pogoChain = 0;
    boostIgnitionTimer = 0;
    boostWasManual = false;
    boostFreshEdgeActive = false;
    bashChain = 0;
    bashHitStopUsed = 0;
    bashExtendUsed = 0;
    bashRecoveryRefundedThisBoost = false;
    boostPumpExtendedThisBoost = false;

    wobbleTimer = 0;
    simTick = 0;

    lineCollectedCounts.clear();
    appleStreakZs[0] = -999;
    appleStreakZs[1] = -999;
    appleStreakZs[2] = -999;
    appleStreakZs[3] = -999;
    appleStreakCount = 0;
    lastAppleZ = -999;
    slingshotSurgeTimer = 0;
    lastSlingshotZ = -999;
    draftProgressUpdatedThisTick = false;
    skimTimer = 0;
    skimSurgeTimer = 0;
    fireworkChain = 0;

    completedRouteIds.clear();
    masteryMarkerIds.clear();
    pendingObsCleanHopIds.clear();
    lastCombatMasteryTick = -1;
    lastEnemySkillScoreTick = -1;
    activeHighLineBridgeId = -1;
    highLineTravelZ = 0;
    trickPaceClock = 0;
    runSplits.length = 0;
    nextSplitIndex = 0;

    resetOverdrive(false);
    currentEndlessLeg = -1;
    endlessContractKind = 'morning';
    endlessContractProgress = 0;
    endlessContractTarget = 2;
    endlessContractDone = false;
    endlessCompletedContractsInTour = 0;
    endlessCompletedToursRun = 0;
    lastResolvedRestLeg = 0;
    restSkillBoostUntilZ = -1;

    lastActionFamily = null;
    flowSkillSteps = 0;
    resetNonTrickFamilies();
    recentTrickRealTimes.length = 0;
    recentTrickPaceTimes.length = 0;
    recentPumpRealTimes.length = 0;
    recentPumpPaceTimes.length = 0;
    recentSkimTimes.length = 0;
    recentNearMissTimes.length = 0;
    recentCleanHopTimes.length = 0;
    recentCarveTimes.length = 0;
    recentLongCarveTimes.length = 0;
    steerFlipIntervals.fill(0);
    steerFlipCount = 0;
    lastSteerFlipSign = 0;
    lastSteerFlipTime = -1;
    lastSteerFlipX = 0;
    jumpEdgeIntervals.fill(0);
    jumpEdgeCount = 0;
    lastJumpEdgeTime = -1;
    trickEdgeOffsets.fill(0);
    trickEdgeCount = 0;
    trickEdgeRecordedThisPress = false;
    steerOnsetIntervals.fill(0);
    steerOnsetCount = 0;
    lastSteerOnsetTime = -99;
    steerNeutralSecForOnset = 99;
    prevSteerActiveForOnset = false;
    syncJumpSteerStreak = 0;
    jumpSyncedThisPress = false;
    inputClock = 0;
    pendingJumpEdgeClock = -1;
    pendingWaveEdgeClock = -1;
    pendingSteerOnsetClock = -1;
    prevSteerSegSign = 0;
    steerSegStartClock = 0;
    lastEndedSegSign = 0;
    lastEndedSegDur = 0;
    identSymmetricSegStreak = 0;
    pendingIdentSegTrigger = false;
    steerPairPhase = 0;
    steerPairFirstDur = 0;
    steerPairFirstSign = 0;
    prevPairSignedDiff = 0;
    prevPairHasSigned = false;
    pairDrift1 = 0;
    pairDrift2 = 0;
    pairDrift3 = 0;
    validPairCount = 0;
    symmetricPairStreak = 0;
    nearSymPairStreak = 0;
    altCancelPairStreak = 0;
    fourPairCancelStreak = 0;
    runMaxAbsX = 0;
    runPulseBotDetected = false;
    timeSinceSkillAction = 99;
    timeSinceSteer = 99;
    curbHugTime = 0;
    prevBoostActive = 0;

    bellPulse = 0;
    bellAnimAge = 99;
    bellCooldown = 0;
    bellSerial = 0;
    bellFreshEdgeActive = false;
    bellWaveActive = false;
    bellWaveAge = 0;
    bellWaveRadius = 0;
    bellWaveTarget = modifiers.bellRadius;
    bellWaveHitTarget = false;
    runCrashes = 0;
    runShieldBreaks = 0;
    runBellWhiffs = 0;
    runTrickFails = 0;
    runGroundWaves = 0;
    runEmptyDoubleHops = 0;
    runEmptyGroundHops = 0;
    runCurbHugSec = 0;
    runActiveSteerSec = 0;
    runFullSteerSec = 0;
    continuousFullSteerSec = 0;
    neutralSteerSec = 0;
    runMetronomeFlips = 0;
    runJumpMetronomeCount = 0;
    runCleanBellStuns = 0;
    runMashViolationSec = 0;
    hitStopTimer = 0;
    waveAge = 99;
    waveCooldown = 0;
    puddleSlowTimer = 0;
    hitSlowTimer = 0;
    speedPadTimer = 0;
    shieldFlashTimer = 0;
    supportY = 0;
    onRampPitch = 0;
    activeBridgeId = -1;
    bridgeTravelZ = 0;
    boostBlend = 0;
    distanceScoreRemainder = 0;
    distanceCoinAccumulator = 0;
    runCoinsCommitted = false;
    alreadyPersistedCoins = 0;
    checkpointPersistedCoins = 0;
    prevBankedAtRunStart = 0;
    lastCommittedNewlyBanked = 0;

    reachedBossCheckpoint = false;
    activePromptKey = null;
    steerHoldForTutorial = 0;
    steerTutorialTicked = false;
    snapshot.onboardingPrompt = null;

    nextBlinkTime = 2.4;
    currentBlinkCenter = -10;

    runStartHighScore = upgrades.levelBestScores[activeLevel.id] ?? 0;

    stats.score = 0;
    stats.highScore = runStartHighScore;
    stats.bestScore = runStartHighScore;
    stats.distance = 0;
    stats.speed = vz;
    stats.apples = 0;
    stats.croissants = 0;
    stats.pigeonsFlushed = 0;
    stats.combo = 1;
    stats.maxCombo = 1;
    stats.comboTimer = 0;
    stats.hearts = modifiers.maxHearts;
    stats.maxHearts = modifiers.maxHearts;
    stats.boostCharge = 0;
    stats.boostActive = 0;
    stats.boostDuration = modifiers.boostDuration;
    stats.boostRecovery = 0;
    stats.bellCooldown = 0;
    stats.bellMaxCooldown = modifiers.bellCooldown;
    stats.invulnTimer = 0;
    stats.hitFlash = 0;
    stats.isNewBest = false;
    stats.coinsEarned = 0;
    stats.totalCoins = upgrades.coins;
    stats.enemiesDefeated = 0;
    stats.shieldReady = modifiers.shieldEnabled;
    stats.shieldCooldown = 0;
    stats.shieldMaxCooldown = modifiers.shieldCooldown;
    stats.starsEarned = 0;
    stats.levelProgress = 0;
    stats.goalDistance = activeGoalDistance;
    stats.levelClearBonus = computeClearBonus(upgrades, activeLevel.id, activeLevel.clearCoinBonus);
    stats.doubleHopReady = false;
    stats.flowActive = false;
    stats.flowTimer = 0;
    stats.flowMaxTimer = FLOW_MAX_DURATION;
    stats.flowCharge = 0;
    stats.carveCharge = 0;
    stats.pendingTrickScore = 0;
    stats.activeTrickKind = 'none';
    stats.stageIntroTimer = targetPhase === 'playing' ? STAGE_INTRO_DURATION : 0;
    stats.stageIntroText = `${activeLevel.badge} · ${activeLevel.name}`;
    stats.medalEarned = false;
    stats.medalLabel = activeLevel.medalTitle;
    stats.medalProgress = 0;
    stats.medalTarget = activeLevel.medalTarget;
    stats.bossOutcome = 'none';
    stats.newlyBankedCoins = 0;
    stats.previouslyBankedCheckpointCoins = 0;
    stats.surfaceTraction = activeTheme.surfaceTraction;
    stats.endlessTour = 1;
    stats.carveTier = 0;
    stats.styleHoldActive = false;
    stats.perfectWindowActive = false;
    stats.trickChainCount = 0;
    stats.pogoChain = 0;
    stats.bashChain = 0;
    stats.fireworkChain = 0;
    stats.draftCharge = 0;
    stats.skimTimer = 0;
    stats.overdrivePips = 0;
    stats.overdriveActive = false;
    stats.overdriveTimer = 0;
    stats.masteryCount = 0;
    stats.masteryTarget = 2;
    stats.cleanRunEligible = true;
    stats.splitDelta = null;
    stats.endlessContractText = '';
    stats.endlessContractProgress = 0;
    stats.endlessContractTarget = 0;
    stats.endlessContractDone = false;
    stats.endlessRestChoiceActive = false;
    stats.endlessRestChoiceLabel = '';
    stats.endlessCompletedTours = 0;
    snapshot.predictedLanding = null;
    snapshot.renderExtrapolationSec = 0;

    if (targetPhase === 'playing') {
      if (activeLevel.id === 'endless') {
        initEndlessLeg(0);
      }
      courseAuthority.ensureCourseAhead(
        z,
        activeLevel.id,
        activeGoalDistance,
        false,
        1,
        courseRng,
        courseSpawner
      );
      queueEvent({ type: 'start', x: 0, y: 0.9, z: 0 });
      queueEvent({
        type: 'stage_intro',
        x: 0,
        y: 1.4,
        z: 0,
        label: stats.stageIntroText
      });
    }

    syncSnapshotFields();
  }

  function stepTitle(dt: number): void {
    titleElapsed += dt;
    const t = titleElapsed;

    x = bikeX(t);
    vx = bikeVx(t);
    vz = BASE_SPEED_Z;
    ax = bikeAx(t);
    z += vz * dt;

    const speed = Math.hypot(vx, vz);
    arcLength += speed * dt;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle = wheelAngle / GEAR_RATIO;

    yaw = Math.atan2(vx, vz);
    const curvature = (vz * ax) / (speed * speed * speed);
    const lateralAccel = speed * speed * curvature;
    const idealLean = Math.atan2(lateralAccel, 9.81);
    roll = clamp(-idealLean * 1.35 + 0.022 * Math.sin(crankAngle), -0.16, 0.16);
    steer = clamp(Math.atan(WHEELBASE * curvature) * 1.45 + 0.015 * fbm1D(t * 0.9, 41), -0.26, 0.26);

    jumpY = 0;
    jumpPitch = 0;
    squash = 0;
    trickRoll = 0;
    trickPitch = 0;
    trickYaw = 0;
    bellPulse = 0;
    bellWaveActive = false;
    bellWaveRadius = 0;
    shieldFlashTimer = 0;

    const stroke2 = crankAngle * 2;
    const breath = 0.5 + 0.5 * Math.sin(t * 2.15 + 0.4);
    const blink = updateBlink(t);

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

    frogAction.bodyBob =
      0.015 * Math.sin(stroke2 - 0.35) + 0.004 * Math.cos(crankAngle) + 0.0025 * (breath - 0.5);
    frogAction.bodyPitch = 0.016 * Math.cos(stroke2) + 0.024 * waveAnticipate - 0.028 * waveBlend;
    frogAction.bodyRoll = 0.028 * Math.sin(crankAngle) - 0.018 * waveAnticipate + 0.032 * waveBlend;
    frogAction.breath = breath;
    frogAction.headYaw = -0.15 + 0.09 * Math.sin(t * 0.72);
    frogAction.headPitch = -0.05 + 0.025 * Math.sin(t * 1.1) + 0.08 * puffAnticipate - 0.11 * throatPuff;
    frogAction.headRoll =
      0.06 * Math.sin(t * 0.85 + 0.4) - 0.05 * puffAnticipate + 0.14 * throatPuff - 0.08 * waveBlend;
    frogAction.blink = blink;
    frogAction.throatPuff = throatPuff;
    frogAction.puffAnticipate = puffAnticipate;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = waveAnticipate;
    frogAction.waveOsc = waveOsc;
    frogAction.waveWristOsc = waveWristOsc;
    frogAction.bellFlick = 0;
    frogAction.tuck = 0;
    frogAction.trick = 0;
    frogAction.trickKind = 'none';
    frogAction.trickPhase = 0;
    frogAction.brace = 0;
    frogAction.cheer = 0;
    frogAction.panic = 0;
    frogAction.speedNorm = 0.2;
    frogAction.jumpVy = 0;
    frogAction.styleHold = 0;
    frogAction.flowIntensity = 0;
    frogAction.carveLeanTier = 0;
    snapshot.predictedLanding = null;

    updateActiveTheme();
    syncSnapshotFields();
  }

  function stepGarage(dt: number): void {
    garageElapsed += dt;
    const t = garageElapsed;

    x = 0;
    vx = 0;
    vz = 0;
    ax = 0;
    yaw = 0;
    roll = 0;
    steer = 0.08 * Math.sin(t * 0.7);
    jumpY = 0;
    jumpPitch = 0;
    squash = 0;
    trickRoll = 0;
    trickPitch = 0;
    trickYaw = 0;
    bellPulse = Math.max(0, bellPulse - dt * 1.8);
    shieldFlashTimer = Math.max(0, shieldFlashTimer - dt);

    if (bellWaveActive) {
      bellWaveAge += dt;
      bellWaveRadius = lerp(0.5, bellWaveTarget, smootherstep(0, 0.42, bellWaveAge));
      if (bellWaveAge > 0.62) {
        bellWaveActive = false;
        bellWaveRadius = 0;
      }
    }

    crankAngle += dt * 0.55;
    wheelAngle = crankAngle * GEAR_RATIO * 0.25;

    const breath = 0.5 + 0.5 * Math.sin(t * 2.0);
    const blink = updateBlink(t);
    const cycleT = t % 7.5;
    const puff = 0.55 * pulseBellCurve(cycleT, 3.6, 0.28);
    const waveBlend = smootherstep(4.2, 4.55, cycleT) * (1.0 - smootherstep(5.5, 6.0, cycleT));

    frogAction.bodyBob = 0.004 * (breath - 0.5);
    frogAction.bodyPitch = 0.015 * Math.sin(t * 0.9);
    frogAction.bodyRoll = 0.016 * Math.sin(t * 0.65);
    frogAction.breath = breath;
    frogAction.headYaw = -0.18 + 0.14 * Math.sin(t * 0.75);
    frogAction.headPitch = -0.04 + 0.03 * Math.sin(t * 1.0) - 0.07 * puff;
    frogAction.headRoll = 0.07 * Math.sin(t * 0.6) + 0.08 * puff - 0.05 * waveBlend;
    frogAction.blink = blink;
    frogAction.throatPuff = puff;
    frogAction.puffAnticipate = 0;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = 0;
    frogAction.waveOsc = Math.sin((cycleT - 4.5) * Math.PI * 3.0) * waveBlend;
    frogAction.waveWristOsc = Math.sin((cycleT - 4.55) * Math.PI * 3.0) * waveBlend;
    frogAction.bellFlick = 0;
    frogAction.tuck = 0;
    frogAction.trick = 0;
    frogAction.trickKind = 'none';
    frogAction.trickPhase = 0;
    frogAction.brace = 0;
    frogAction.cheer = 0;
    frogAction.panic = 0;
    frogAction.speedNorm = 0;
    frogAction.jumpVy = 0;
    frogAction.styleHold = 0;
    frogAction.flowIntensity = 0;
    frogAction.carveLeanTier = 0;
    snapshot.predictedLanding = null;

    updateActiveTheme();
    syncSnapshotFields();
  }

  function stepVictory(dt: number): void {
    elapsed += dt;
    const targetZ = (activeGoalDistance > 0 ? activeGoalDistance : z) + 4.5;
    const distLeft = targetZ - z;
    const cruiseVz = distLeft > 0.35 ? clamp(distLeft * 1.6, 0.6, 4.2) : 0;
    vz += (cruiseVz - vz) * (1 - Math.exp(-3.5 * dt));
    vx += (-x * 2.2 - vx) * (1 - Math.exp(-5.0 * dt));
    z += vz * dt;
    x = clamp(x + vx * dt, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);

    const speed = Math.hypot(vx, vz);
    arcLength += speed * dt;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle += (speed * 0.4 * dt) / (WHEEL_RADIUS * GEAR_RATIO);

    roll *= Math.exp(-5.0 * dt);
    steer *= Math.exp(-5.0 * dt);
    yaw = speed > 0.2 ? Math.atan2(vx, vz) : yaw * Math.exp(-5.0 * dt);
    jumpY = Math.max(0, jumpY - 5.2 * dt);
    jumpPitch *= Math.exp(-8.0 * dt);
    squash *= Math.exp(-8.0 * dt);
    trickRoll *= Math.exp(-10.0 * dt);
    trickPitch *= Math.exp(-10.0 * dt);
    trickYaw *= Math.exp(-10.0 * dt);
    stats.hitFlash = Math.max(0, stats.hitFlash - dt * 2.8);
    bellPulse = Math.max(0, bellPulse - dt * 1.6);
    shieldFlashTimer = Math.max(0, shieldFlashTimer - dt);

    if (bellWaveActive) {
      bellWaveAge += dt;
      bellWaveRadius = lerp(0.5, bellWaveTarget, smootherstep(0, 0.42, bellWaveAge));
      if (bellWaveAge > 0.62) {
        bellWaveActive = false;
        bellWaveRadius = 0;
      }
    }

    pruneOldItems(dt);

    const cycleT = elapsed % 3.2;
    const waveBlend = smootherstep(0.15, 0.45, cycleT) * (1.0 - smootherstep(2.4, 2.9, cycleT));
    // Opus P0-F: subtle natural victory throat puff (0.38 instead of oversized 0.85)
    const puff = 0.38 * pulseBellCurve(cycleT, 1.4, 0.26);
    const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.8);
    frogAction.bodyBob = 0.012 * Math.sin(elapsed * 5.2) + 0.004 * (breath - 0.5);
    frogAction.bodyPitch = -0.04 * waveBlend;
    frogAction.bodyRoll = 0.05 * Math.sin(elapsed * 3.1);
    frogAction.breath = breath;
    frogAction.headYaw = 0.14 * Math.sin(elapsed * 1.8);
    frogAction.headPitch = -0.08 - 0.09 * puff;
    frogAction.headRoll = 0.10 * Math.sin(elapsed * 2.1);
    frogAction.blink = updateBlink(elapsed);
    frogAction.throatPuff = puff;
    frogAction.puffAnticipate = 0;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = 0;
    frogAction.waveOsc = Math.sin(cycleT * Math.PI * 3.8) * waveBlend;
    frogAction.waveWristOsc = Math.sin((cycleT - 0.05) * Math.PI * 3.8) * waveBlend;
    frogAction.bellFlick = 0;
    frogAction.tuck = 0;
    frogAction.trick = 0;
    frogAction.trickKind = 'none';
    frogAction.trickPhase = 0;
    frogAction.brace = 0;
    frogAction.cheer = 1.0;
    frogAction.panic = 0;
    frogAction.speedNorm = clamp(speed / 12.0, 0, 1);
    frogAction.jumpVy = 0;
    frogAction.styleHold = 0;
    frogAction.flowIntensity = 0;
    frogAction.carveLeanTier = 0;
    snapshot.predictedLanding = null;

    syncSnapshotFields();
  }

  function stepGameOver(dt: number): void {
    elapsed += dt;
    vz = Math.max(0, vz * Math.exp(-3.4 * dt));
    vx *= Math.exp(-5.5 * dt);
    ax = 0;
    z += vz * dt;
    x = clamp(x + vx * dt, -GAME_LANE_HALF_WIDTH, GAME_LANE_HALF_WIDTH);

    const speed = Math.hypot(vx, vz);
    arcLength += speed * dt;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle += (speed * 0.35 * dt) / (WHEEL_RADIUS * GEAR_RATIO);

    roll *= Math.exp(-5.0 * dt);
    steer *= Math.exp(-5.0 * dt);
    yaw = speed > 0.2 ? Math.atan2(vx, vz) : yaw * Math.exp(-5.0 * dt);
    jumpY = Math.max(0, jumpY - 5.5 * dt);
    jumpPitch *= Math.exp(-8.0 * dt);
    squash *= Math.exp(-8.0 * dt);
    trickRoll *= Math.exp(-10.0 * dt);
    trickPitch *= Math.exp(-10.0 * dt);
    trickYaw *= Math.exp(-10.0 * dt);
    stats.hitFlash = Math.max(0, stats.hitFlash - dt * 2.6);
    bellPulse = Math.max(0, bellPulse - dt * 1.8);
    shieldFlashTimer = Math.max(0, shieldFlashTimer - dt);

    pruneOldItems(dt);

    const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.2);
    frogAction.bodyBob = 0.004 * (breath - 0.5);
    frogAction.bodyPitch = 0.04;
    frogAction.bodyRoll = 0.02 * Math.sin(elapsed * 1.1);
    frogAction.breath = breath;
    frogAction.headYaw = 0.12 * Math.sin(elapsed * 0.8);
    frogAction.headPitch = 0.04;
    frogAction.headRoll = 0.11 * Math.sin(elapsed * 0.65);
    frogAction.blink = updateBlink(elapsed);
    frogAction.throatPuff = 0;
    frogAction.puffAnticipate = 0;
    frogAction.waveBlend = 0;
    frogAction.waveAnticipate = 0;
    frogAction.waveOsc = 0;
    frogAction.waveWristOsc = 0;
    frogAction.bellFlick = 0;
    frogAction.tuck = 0;
    frogAction.trick = 0;
    frogAction.trickKind = 'none';
    frogAction.trickPhase = 0;
    frogAction.brace = 0.3;
    frogAction.cheer = 0;
    frogAction.panic = 0.35;
    frogAction.speedNorm = 0;
    frogAction.jumpVy = 0;
    frogAction.styleHold = 0;
    frogAction.flowIntensity = 0;
    frogAction.carveLeanTier = 0;
    snapshot.predictedLanding = null;

    syncSnapshotFields();
  }

  let triggeredGameOverThisStep = false;
  const enemyCallbacks: EnemyStepCallbacks = {
    onEvent(ev) {
      if (
        bellWaveActive &&
        ((ev.type === 'enemy_stun' && ev.family === 'bell' && ev.label !== 'SHIELD STUN!') ||
          ev.type === 'perfect_bell' ||
          ev.type === 'boss_hit' ||
          (ev.type === 'boss_telegraph' && ev.label === 'CHANGE LANE!'))
      ) {
        bellWaveHitTarget = true;
      }
      if (ev.type === 'boss_hit') {
        consecutiveEmptyFlatHops = 0;
        if (jumpState === 'airborne') jumpHadCourseInteraction = true;
        recordCombatMastery('boss_counter');
        creditOverdrivePip('baron:' + enemyDirector.boss.attackSerial);
      } else if (ev.type === 'enemy_stun' || ev.type === 'enemy_stomp') {
        consecutiveEmptyFlatHops = 0;
        if (jumpState === 'airborne') jumpHadCourseInteraction = true;
        if (
          ev.type === 'enemy_stun' &&
          ev.family === 'bell' &&
          ev.label !== 'SHIELD STUN!' &&
          !mashActive
        ) {
          runCleanBellStuns++;
          if (runCleanBellStuns >= 4 && runBellWhiffs <= 1) {
            recordMasteryMarker('bell_combat');
          }
        }
        advanceEndlessContract('rainy', 1);
      } else if (ev.type === 'near_miss') {
        if (ev.isRazor && jumpState === 'airborne') jumpHadCourseInteraction = true;
        if (ev.enemyKind === 'scooter') advanceEndlessContract('sunset', 1);
        else if (ev.enemyKind === 'dog') advanceEndlessContract('rainy', 1);
      }
      emit(ev);
    },
    onSkillScore(family, points, coins, ledgerKind, advanceSkill) {
      lastEnemySkillScoreTick = simTick;
      // Enemy clean_hop passes advanceSkill=false -> subject to clean_hop DR & combo ceiling 3!
      if (family === 'precision' && !advanceSkill) {
        clearedObstacleThisJump = true;
        jumpHadCourseInteraction = true;
        consecutiveEmptyFlatHops = 0;
        const hopScale = consumeDiminishingFactor(recentCleanHopTimes, 6.0);
        const mashMult = mashActive ? 0.25 : 1.0;
        registerAction('precision', !mashActive && hopScale >= 0.45, hopScale * mashMult, 3);
        const effPts = Math.max(5, Math.round(points * hopScale * mashMult)) * Math.min(stats.combo, 3);
        addScore(effPts);
        if (!mashActive && hopScale >= 0.45 && coins > 0) addLedgerCoins(ledgerKind, coins);
        return;
      }
      registerAction(family, advanceSkill);
      addScore(points * stats.combo * speedPaceScale() * scoreBoostMult(family === 'precision'));
      addLedgerCoins(ledgerKind, coins);
    },
    onEnemyDefeated() {
      stats.enemiesDefeated++;
    },
    onStompBounce(vy) {
      jumpState = 'airborne';
      jumpReasonAtPress = false;
      jumpVy = vy;
      doubleHopUsed = false;
      launchedFromRampOrSpring = true;
      stompBouncedThisJump = true;
      clearedObstacleThisJump = true;
      jumpHadCourseInteraction = true;
      consecutiveEmptyFlatHops = 0;
      perfectPumpUsedThisFlight = false;
      perfectPumpArmed = false;
      jumpStartY = jumpY;
      jumpCutApplied = false;
      squash = 0.18;
      squashVel = -0.35;
      jumpPitch = -0.28;
    },
    onHitStop(seconds) {
      hitStopTimer = Math.max(hitStopTimer, seconds);
    },
    onPlayerDamage(ox, oy, oz, label) {
      if (triggerDamage(ox, oy, oz, label)) {
        triggeredGameOverThisStep = true;
      }
    },
    onBoostGain(amount) {
      addBoostCharge(amount);
    },
    onMedalProgress(kind) {
      if (kind === 'scooter_overtake' && activeLevel.id === 'sunset-market') {
        advanceMedal(1);
      } else if (kind === 'rain_counter' && activeLevel.id === 'rainy-twilight') {
        advanceMedal(1);
      } else if (kind === 'boss_hit_reg' && activeLevel.id === 'carnival-night') {
        advanceMedal(1);
      }
    },
    onEndlessBossEnd(bikeZ) {
      // Astra P0.2: Immediately resync course waves after Endless mini-boss ends or times out!
      courseAuthority.setWaveCursor(bikeZ + 24.0);
      courseAuthority.ensureCourseAhead(
        bikeZ,
        activeLevel.id,
        activeGoalDistance,
        false,
        stats.endlessTour,
        courseRng,
        courseSpawner
      );
    },
    onPerfectBell(refundFrac, bonusPulse) {
      bellWaveHitTarget = true;
      if (refundFrac > 0) {
        bellCooldown = Math.max(0, bellCooldown - modifiers.bellCooldown * clamp(refundFrac, 0, 0.8));
      }
      if (modifiers.shieldPerfectCreditSec > 0) {
        creditShieldSkillBoost(modifiers.shieldPerfectCreditSec);
      }
      if (bonusPulse) {
        bellWaveTarget = Math.max(bellWaveTarget, modifiers.bellRadius + 3.0);
        bellPulse = 1.0;
      }
      consecutiveEmptyFlatHops = 0;
      if (jumpState === 'airborne') jumpHadCourseInteraction = true;
      creditDeliberateSkill();
      recordCombatMastery('perfect_bell');
      creditOverdrivePip('pbell:' + bellSerial);
      advanceEndlessContract('rainy', 1);
    },
    onDraftProgress(charge) {
      draftProgressUpdatedThisTick = true;
      stats.draftCharge = clamp(charge, 0, 1);
    },
    onDraftSlingshot(points, coins, boostGain, sx, sz) {
      slingshotSurgeTimer = 0.70;
      stats.draftCharge = 0;
      const isChainPass = lastSlingshotZ > 0 && z - lastSlingshotZ <= 55.0;
      lastSlingshotZ = z;
      if (lastEnemySkillScoreTick !== simTick) {
        registerAction('precision', true);
        const pts = Math.round(points * stats.combo * speedPaceScale() * scoreBoostMult(true));
        addScore(pts);
        if (coins > 0) addLedgerCoins('skill', coins);
        if (boostGain > 0) addBoostCharge(boostGain);
      }
      if (isChainPass) {
        const chainBonus = Math.round(250 * stats.combo * scoreBoostMult(true));
        addScore(chainBonus);
      }
      consecutiveEmptyFlatHops = 0;
      if (jumpState === 'airborne') jumpHadCourseInteraction = true;
      creditDeliberateSkill();
      advanceEndlessContract('sunset', 1);
      recordCombatMastery('draft_slingshot');
      creditOverdrivePip('slingshot:' + Math.floor(sz));
      void sx;
    },
    onMasteryMarker(markerId) {
      recordCombatMastery(markerId);
    },
    onBossLock() {
      // Visual/audio event already emitted by enemies.ts ('boss_lock')
    },
    onStompChain(chain, sx, sy, sz) {
      stompBouncedThisJump = true;
      incrementFireworkChain(sx, sy, sz);
      if (chain >= 2) {
        creditOverdrivePip('stomp:' + flightId + ':' + chain);
      }
    }
  };

  function captureBossCheckpoint(): void {
    reachedBossCheckpoint = true;
    checkpointScore = stats.score;
    checkpointApples = stats.apples;
    checkpointCroissants = stats.croissants;
    checkpointPigeons = stats.pigeonsFlushed;
    checkpointEnemies = stats.enemiesDefeated;
    checkpointMedalProgress = stats.medalProgress;
    checkpointCrashes = runCrashes;
    checkpointShieldBreaks = runShieldBreaks;
    checkpointBellWhiffs = runBellWhiffs;
    checkpointTrickFails = runTrickFails;
    checkpointGroundWaves = runGroundWaves;
    checkpointEmptyDoubleHops = runEmptyDoubleHops;
    checkpointEmptyGroundHops = runEmptyGroundHops;
    checkpointCurbHugSec = runCurbHugSec;
    checkpointActiveSteerSec = runActiveSteerSec;
    checkpointFullSteerSec = runFullSteerSec;
    checkpointMaxAbsX = runMaxAbsX;
    checkpointPulseBotDetected = runPulseBotDetected;
    checkpointMetronomeFlips = runMetronomeFlips;
    checkpointJumpMetronomeCount = runJumpMetronomeCount;
    checkpointCleanBellStuns = runCleanBellStuns;
    checkpointMashViolationSec = runMashViolationSec;
    checkpointCompletedRouteIds = Array.from(completedRouteIds);
    checkpointMasteryMarkerIds = Array.from(masteryMarkerIds);
    checkpointRunSplits = runSplits.slice();
    checkpointNextSplitIndex = nextSplitIndex;
    checkpointTrickPaceClock = trickPaceClock;
    checkpointLedger = { ...ledger };
  }

  function repeatsCycle(
    intervals: Float64Array,
    count: number,
    period: number,
    minMatches = period
  ): boolean {
    if (count < period + minMatches) return false;
    const checks = Math.min(period, count - period);
    for (let k = 1; k <= checks; k++) {
      const a = intervals[(count - k) & 7];
      const b = intervals[(count - k - period) & 7];
      if (Math.abs(a - b) > 0.06 * Math.max(a, b)) return false;
    }
    return true;
  }

  function hasNearbyJumpReason(): boolean {
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i];
      if (ob.hit || ob.kind === 'boost_pad' || ob.kind === 'puddle') continue;
      const odz = ob.z - z;
      if (odz >= -0.8 && odz <= 9.0 && Math.abs(ob.x - x) <= 1.05) {
        return true;
      }
    }
    const enemiesArr = enemyDirector.enemies;
    for (let i = 0; i < enemiesArr.length; i++) {
      const e = enemiesArr[i];
      if (e.hit || e.state === 'defeated') continue;
      const edz = e.z - z;
      if (edz >= -0.8 && edz <= 9.0 && Math.abs(e.x - x) <= 1.05) {
        return true;
      }
    }
    for (let i = 0; i < collectibles.length; i++) {
      const c = collectibles[i];
      if (c.collected || c.y < 1.15) continue;
      const cdz = c.z - z;
      if (cdz >= -0.8 && cdz <= 9.0 && Math.abs(c.x - x) <= 1.05) {
        return true;
      }
    }
    return false;
  }

  function updateSteerSegmentTracker(rawSteerVal: number): boolean {
    const segSign = rawSteerVal >= 0.12 ? 1 : rawSteerVal <= -0.12 ? -1 : 0;
    let triggered = false;
    if (segSign !== prevSteerSegSign) {
      let segDur = 0;
      if (prevSteerSegSign !== 0) {
        segDur = inputClock - steerSegStartClock;
        if (segDur >= 0.08 - 1e-4) {
          if (
            prevSteerSegSign === -lastEndedSegSign &&
            Math.abs(segDur - lastEndedSegDur) <= 1e-4
          ) {
            identSymmetricSegStreak++;
          } else {
            identSymmetricSegStreak = 1;
          }
          lastEndedSegSign = prevSteerSegSign;
          lastEndedSegDur = segDur;
          if (identSymmetricSegStreak >= 6) {
            triggered = true;
          }
        } else {
          identSymmetricSegStreak = 0;
          lastEndedSegSign = 0;
          lastEndedSegDur = 0;
        }
      }
      // Neutral-separated symmetric / near-symmetric / alternating-cancelling two-segment pair state machine:
      // neutral -> segA(signA, durA) -> segB(-signA, durB) -> neutral
      if (prevSteerSegSign === 0 && segSign !== 0) {
        steerPairPhase = 1;
      } else if (steerPairPhase === 1 && segSign === -prevSteerSegSign) {
        steerPairFirstDur = segDur;
        steerPairFirstSign = prevSteerSegSign;
        steerPairPhase = 2;
      } else if (steerPairPhase === 2 && segSign === 0) {
        const pairValid =
          steerPairFirstDur >= 0.08 - 1e-4 &&
          segDur >= 0.08 - 1e-4;
        const pairDiff = Math.abs(steerPairFirstDur - segDur);
        if (pairValid && pairDiff <= 1e-4) {
          symmetricPairStreak++;
          if (symmetricPairStreak >= 4) {
            triggered = true;
          }
        } else {
          symmetricPairStreak = 0;
        }
        if (pairValid && pairDiff <= 6 / 60 + 1e-4) {
          nearSymPairStreak++;
          if (nearSymPairStreak >= 5) {
            triggered = true;
          }
        } else {
          nearSymPairStreak = 0;
        }
        if (pairValid) {
          validPairCount++;
          if (validPairCount >= 6) {
            triggered = true;
          }
          const signedDiff = steerPairFirstSign * (steerPairFirstDur - segDur);
          if (prevPairHasSigned && Math.abs(prevPairSignedDiff + signedDiff) <= 4 / 60 + 1e-4) {
            altCancelPairStreak++;
            if (altCancelPairStreak >= 5) {
              triggered = true;
            }
          } else {
            altCancelPairStreak = 1;
          }
          prevPairSignedDiff = signedDiff;
          prevPairHasSigned = true;
          if (validPairCount >= 4) {
            if (Math.abs(pairDrift3 + pairDrift2 + pairDrift1 + signedDiff) <= 4 / 60 + 1e-4) {
              fourPairCancelStreak++;
              if (fourPairCancelStreak >= 2) {
                triggered = true;
              }
            } else {
              fourPairCancelStreak = 0;
            }
          }
          pairDrift3 = pairDrift2;
          pairDrift2 = pairDrift1;
          pairDrift1 = signedDiff;
        } else {
          altCancelPairStreak = 0;
          fourPairCancelStreak = 0;
          validPairCount = 0;
          pairDrift1 = 0;
          pairDrift2 = 0;
          pairDrift3 = 0;
          prevPairSignedDiff = 0;
          prevPairHasSigned = false;
        }
        steerPairPhase = 0;
      } else {
        steerPairPhase = 0;
        symmetricPairStreak = 0;
        nearSymPairStreak = 0;
        altCancelPairStreak = 0;
        fourPairCancelStreak = 0;
        validPairCount = 0;
        pairDrift1 = 0;
        pairDrift2 = 0;
        pairDrift3 = 0;
        prevPairSignedDiff = 0;
        prevPairHasSigned = false;
      }
      prevSteerSegSign = segSign;
      if (segSign !== 0) {
        steerSegStartClock = inputClock;
      }
    }
    return triggered;
  }

  function stepPlayingFixed(dt: number, input: GameInput): void {
    // Unpaused fixed-step input clock so hit-stop micro-freezes never skew input-cadence intervals.
    inputClock += dt;

    // Hit-stop micro freeze: buffered inputs stay warm & fire on very first live physics tick!
    if (hitStopTimer > 0) {
      if (!enemyDirector.boss.active) {
        if (freshJumpEdge && pendingJumpEdgeClock < 0) pendingJumpEdgeClock = inputClock;
        if (freshWaveEdge && pendingWaveEdgeClock < 0) pendingWaveEdgeClock = inputClock;
        const hsDigital = (input.steerRight ? 1 : 0) - (input.steerLeft ? 1 : 0);
        const hsAnalog = Number.isFinite(input.steerAxis) ? clamp(input.steerAxis, -1, 1) : 0;
        const hsSteer = clamp(hsDigital !== 0 ? hsDigital : hsAnalog, -1, 1);
        if (updateSteerSegmentTracker(hsSteer)) {
          pendingIdentSegTrigger = true;
        }
        const hsSteerActive = Math.abs(hsSteer) >= 0.12;
        if (hsSteerActive) {
          if (!prevSteerActiveForOnset && steerNeutralSecForOnset >= 0.15 && pendingSteerOnsetClock < 0) {
            pendingSteerOnsetClock = inputClock;
          }
          steerNeutralSecForOnset = 0;
        } else {
          steerNeutralSecForOnset += dt;
        }
        prevSteerActiveForOnset = hsSteerActive;
      }
      hitStopTimer = Math.max(0, hitStopTimer - dt);
      stats.hitFlash = Math.max(0, stats.hitFlash - dt * 1.4);
      bellPulse = Math.max(0, bellPulse - dt * 1.2);
      shieldFlashTimer = Math.max(0, shieldFlashTimer - dt * 0.5);
      return;
    }

    simTick++;
    elapsed += dt;
    triggeredGameOverThisStep = false;
    timeSinceSkillAction += dt;
    bellFreshEdgeActive = false;
    boostFreshEdgeActive = false;
    draftProgressUpdatedThisTick = false;

    const isWaveHeld = input.waveHeld ?? input.wavePressed;
    const isJumpHeld = input.jumpHeld ?? input.jumpPressed;
    const jumpLaunchVy = BASE_JUMP_LAUNCH_VY * modifiers.jumpMultiplier;

    // 1. Decay timers, rolling input-mash detector, Flow state, Overdrive & skill-accelerated shield recharge
    if (enemyDirector.boss.active) {
      consecutiveEmptyFlatHops = 0;
    }
    if (curbHugTime > 0.35) {
      runCurbHugSec += dt;
    }
    if (wastedPressCount > 0) {
      const mashDecayRate = curbHugTime > 0.55 ? 0.30 : 0.55;
      wastedPressCount = Math.max(0, wastedPressCount - mashDecayRate * dt);
      if (wastedPressCount < 2.2 && runMashViolationSec < 2.0) mashActive = false;
    }
    if (mashActive) {
      runMashViolationSec += dt;
      enforceMashCap();
    }
    const tickJumpEdge = freshJumpEdge;
    const tickWaveEdge = freshWaveEdge;
    const tickBoostEdge = freshBoostEdge;
    freshJumpEdge = false;
    freshWaveEdge = false;
    freshBoostEdge = false;

    if (stats.stageIntroTimer > 0) {
      stats.stageIntroTimer = Math.max(0, stats.stageIntroTimer - dt);
    }
    if (jumpBufferTimer > 0) jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    if (pogoInputBufferTimer > 0) pogoInputBufferTimer = Math.max(0, pogoInputBufferTimer - dt);
    if (bellBufferTimer > 0) bellBufferTimer = Math.max(0, bellBufferTimer - dt);
    if (boostBufferTimer > 0) boostBufferTimer = Math.max(0, boostBufferTimer - dt);
    if (trickBufferTimer > 0) trickBufferTimer = Math.max(0, trickBufferTimer - dt);

    if (stats.comboTimer > 0) {
      stats.comboTimer = Math.max(0, stats.comboTimer - dt);
      if (stats.comboTimer === 0) {
        stats.combo = 1;
        lastActionFamily = null;
      }
    }

    if (stats.flowActive) {
      stats.flowTimer = Math.max(0, stats.flowTimer - dt);
      stats.flowCharge = clamp(stats.flowTimer / FLOW_BASE_DURATION, 0, 1);
      if (stats.flowTimer <= 0) {
        stats.flowActive = false;
        flowSkillSteps = 0;
        resetNonTrickFamilies();
        stats.flowCharge = 0;
        stats.combo = Math.min(stats.combo, NORMAL_MAX_COMBO);
        resetOverdrive(true);
        emit({ type: 'flow_exit', x, y: jumpY + 1.1, z });
      }
    }

    if (overdriveActive) {
      overdriveTimer = Math.max(0, overdriveTimer - dt);
      stats.overdriveTimer = overdriveTimer;
      if (overdriveTimer <= 0) {
        overdriveActive = false;
        stats.overdriveActive = false;
        stats.overdriveTimer = 0;
        emit({ type: 'overdrive_exit', x, y: jumpY + 1.1, z });
      }
    }

    syncFlowFamilies();

    if (stats.invulnTimer > 0) stats.invulnTimer = Math.max(0, stats.invulnTimer - dt);
    if (stats.hitFlash > 0) stats.hitFlash = Math.max(0, stats.hitFlash - dt * 2.8);
    if (puddleSlowTimer > 0) puddleSlowTimer = Math.max(0, puddleSlowTimer - dt);
    if (hitSlowTimer > 0) hitSlowTimer = Math.max(0, hitSlowTimer - dt);
    if (speedPadTimer > 0) speedPadTimer = Math.max(0, speedPadTimer - dt);
    if (carveSurgeTimer > 0) carveSurgeTimer = Math.max(0, carveSurgeTimer - dt);
    if (carveCooldown > 0) carveCooldown = Math.max(0, carveCooldown - dt);
    if (perfectLandingSurgeTimer > 0) perfectLandingSurgeTimer = Math.max(0, perfectLandingSurgeTimer - dt);
    if (perfectPumpCooldown > 0) perfectPumpCooldown = Math.max(0, perfectPumpCooldown - dt);
    if (perfectPumpSurgeTimer > 0) perfectPumpSurgeTimer = Math.max(0, perfectPumpSurgeTimer - dt);
    if (slingshotSurgeTimer > 0) slingshotSurgeTimer = Math.max(0, slingshotSurgeTimer - dt);
    if (skimTimer > 0) skimTimer = Math.max(0, skimTimer - dt);
    if (skimSurgeTimer > 0) skimSurgeTimer = Math.max(0, skimSurgeTimer - dt);
    if (boostIgnitionTimer > 0) boostIgnitionTimer = Math.max(0, boostIgnitionTimer - dt);
    if (wobbleTimer > 0) wobbleTimer = Math.max(0, wobbleTimer - dt);
    if (bellCooldown > 0) bellCooldown = Math.max(0, bellCooldown - dt);
    if (waveCooldown > 0) waveCooldown = Math.max(0, waveCooldown - dt);
    if (stats.boostRecovery > 0) stats.boostRecovery = Math.max(0, stats.boostRecovery - dt);
    if (shieldFlashTimer > 0) shieldFlashTimer = Math.max(0, shieldFlashTimer - dt);

    // Shield recharges at full rate (1.0x) when actively steering/performing skills,
    // drops to 0.15x when grinding curb walls or completely hands-off AFK.
    if (modifiers.shieldEnabled && !stats.shieldReady) {
      const handsOffIdle = timeSinceSteer > 4.0 && timeSinceSkillAction > 4.0;
      const shieldRate =
        curbHugTime > 0.55 || handsOffIdle
          ? 0.15
          : timeSinceSkillAction <= 3.5 || timeSinceSteer <= 3.0
            ? 1.0
            : 0.5;
      stats.shieldCooldown = Math.max(0, stats.shieldCooldown - dt * shieldRate);
      if (stats.shieldCooldown <= 0) {
        stats.shieldReady = true;
        shieldFlashTimer = 0.6;
      }
    }

    bellPulse = Math.max(0, bellPulse - dt * 1.65);
    bellAnimAge += dt;
    waveAge += dt;

    if (bellWaveActive) {
      bellWaveAge += dt;
      bellWaveRadius = lerp(0.5, bellWaveTarget, smootherstep(0, 0.42, bellWaveAge));
      if (bellWaveAge > 0.62) {
        // Astra P0 Exploit B: Empty Bell whiff adds +0.75s extra cooldown, drops combo, drains Flow & cancels Overdrive buildup!
        if (!bellWaveHitTarget) {
          runBellWhiffs++;
          recordWastedPress(1.35);
          bellCooldown += 0.75;
          stats.combo = Math.max(1, stats.combo - 2);
          stats.comboTimer = stats.combo <= 1 ? 0 : Math.max(0, stats.comboTimer - 1.8);
          if (stats.comboTimer === 0) {
            stats.combo = 1;
            lastActionFamily = null;
          }
          flowSkillSteps = 0;
          resetNonTrickFamilies();
          if (stats.flowActive) {
            stats.flowTimer = Math.max(0, stats.flowTimer - 2.0);
            stats.flowCharge = clamp(stats.flowTimer / FLOW_BASE_DURATION, 0, 1);
            if (stats.flowTimer <= 0) {
              stats.flowActive = false;
              stats.flowCharge = 0;
              stats.combo = Math.min(stats.combo, NORMAL_MAX_COMBO);
              resetOverdrive(true);
              emit({ type: 'flow_exit', x, y: jumpY + 1.1, z });
            } else {
              resetOverdrive(false);
            }
          } else {
            stats.flowCharge = 0;
          }
        }
        bellWaveActive = false;
        bellWaveRadius = 0;
        bellWaveAge = 0;
        bellWaveHitTarget = false;
      }
    }

    // 2. Boost Discipline + Snappy Ignition + Flow Overdrive Trigger
    const manualBoostReq = boostBufferTimer > 0;
    const wantBoost =
      manualBoostReq || (autoBoostAccessibility && stats.boostCharge >= BOOST_MIN_CHARGE);
    if (
      wantBoost &&
      stats.boostActive <= 0 &&
      stats.boostRecovery <= 0 &&
      stats.boostCharge >= BOOST_MIN_CHARGE
    ) {
      boostBufferTimer = 0;
      boostWasManual = manualBoostReq;
      boostFreshEdgeActive = manualBoostReq;
      stats.boostActive = modifiers.boostDuration;
      stats.boostCharge = Math.max(0, stats.boostCharge - BOOST_MIN_CHARGE);
      boostIgnitionTimer = 0.25;
      // Snappy Boost Ignition: instant +2.2 m/s kick + immediate blend ramp on tick 1 (<0.20s to >90% peak)!
      vz += 2.2;
      boostBlend = Math.max(boostBlend, 0.75);
      bashChain = 0;
      stats.bashChain = 0;
      bashHitStopUsed = 0;
      bashExtendUsed = 0;
      bashRecoveryRefundedThisBoost = false;
      boostPumpExtendedThisBoost = false;

      if (boostWasManual && stats.flowActive && overdrivePips >= 3 && !overdriveActive) {
        overdriveActive = true;
        overdriveTimer = 1.5;
        overdriveExtendedTotal = 0;
        overdriveExtendedIds.clear();
        overdrivePips = 0;
        stats.overdriveActive = true;
        stats.overdriveTimer = 1.5;
        stats.overdrivePips = 0;
        emit({
          type: 'overdrive_enter',
          combo: stats.combo,
          x,
          y: jumpY + 1.4,
          z,
          label: 'FLOW OVERDRIVE!'
        });
      }

      recordTutorialUse('boost');
      emit({
        type: 'boost',
        combo: stats.combo,
        x,
        y: jumpY + 0.65,
        z,
        label: overdriveActive ? 'OVERDRIVE BOOST!' : 'TURBO BOOST!'
      });
    } else if (manualBoostReq && stats.boostActive > 0) {
      boostBufferTimer = 0;
      boostFreshEdgeActive = true;
      if (!(enemyDirector.boss.active && enemyDirector.boss.aiState === 'vulnerable')) {
        recordWastedPress();
      }
    } else if (
      tickBoostEdge &&
      (stats.boostCharge < BOOST_MIN_CHARGE || stats.boostRecovery > 0)
    ) {
      recordWastedPress();
    }

    prevBoostActive = stats.boostActive;
    if (stats.boostActive > 0) {
      stats.boostActive = Math.max(0, stats.boostActive - dt);
      if (prevBoostActive > 0 && stats.boostActive <= 0) {
        bashChain = 0;
        stats.bashChain = 0;
        boostWasManual = false;
        const recoveryRefund = bashRecoveryRefundedThisBoost ? modifiers.bashRecoveryRefundSec : 0;
        stats.boostRecovery = Math.max(0, BOOST_RECOVERY_DURATION - recoveryRefund);
      }
    }
    const targetBoostBlend = stats.boostActive > 0 ? smoothstep(0, 0.22, stats.boostActive) : 0;
    boostBlend += (targetBoostBlend - boostBlend) * (1 - Math.exp(-(boostIgnitionTimer > 0 ? 18.0 : 10.0) * dt));

    // 3. Sonic Brass Bell (cooldown 1.60s -> 1.05s, NEVER resets an active wave!)
    if (bellBufferTimer > 0 && bellCooldown <= 0 && !bellWaveActive) {
      bellBufferTimer = 0;
      bellSerial++;
      bellFreshEdgeActive = true;
      bellCooldown = modifiers.bellCooldown;
      bellAnimAge = 0;
      bellPulse = 1.0;
      bellWaveActive = true;
      bellWaveAge = 0;
      bellWaveRadius = 0.9;
      bellWaveTarget = modifiers.bellRadius;
      bellWaveHitTarget = false;
      recordTutorialUse('bell');
      emit({ type: 'bell', x, y: jumpY + 1.02, z });

      const flushRange = Math.max(12.0, modifiers.bellRadius + 1.5);
      for (let i = 0; i < pigeons.length; i++) {
        const p = pigeons[i];
        const dz = p.z - z;
        if (!p.startled && dz >= -1.5 && dz <= flushRange) {
          bellWaveHitTarget = true;
          p.startled = true;
          p.startleTime = elapsed;
          registerAction('bell', timeSinceSteer < 3.0);
          stats.pigeonsFlushed++;
          addBoostCharge(0.06);
          const pts = Math.round(75 * stats.combo * scoreBoostMult(false));
          addScore(pts);
          addLedgerCoins('skill', 3);
          emit({
            type: 'pigeon_flush',
            family: 'bell',
            combo: stats.combo,
            points: pts,
            coins: 3,
            x: p.x,
            y: 0.35,
            z: p.z,
            label: `+${pts} PIGEON FLUSH!`
          });
        }
      }

      bellWaveOpts.serial = bellSerial;
      bellWaveOpts.bellTier = upgrades.levels.bell;
      bellWaveOpts.isTouchInput = Boolean(input.isTouchInput);
      bellWaveOpts.bikeVz = vz;
      bellWaveOpts.bikeX = x;
      bellWaveOpts.perfectBellCooldownRefund = modifiers.perfectBellCooldownRefund;
      bellWaveOpts.perfectBellBonusPulse = modifiers.perfectBellBonusPulse;

        if (
          enemyDirector.applyBellWave(
            x,
            z,
            bellWaveRadius,
            modifiers.bellStunDuration,
            enemyCallbacks,
            bellWaveOpts
          )
        ) {
          bellWaveHitTarget = true;
          consecutiveEmptyFlatHops = 0;
          if (jumpState === 'airborne') jumpHadCourseInteraction = true;
        }
    }

    // 4. Steering, Surface Traction & 3-Stage Carve Mini-Turbo
    const digital = (input.steerRight ? 1 : 0) - (input.steerLeft ? 1 : 0);
    const analog = Number.isFinite(input.steerAxis) ? clamp(input.steerAxis, -1, 1) : 0;
    const rawSteer = clamp(digital !== 0 ? digital : analog, -1, 1);
    const steerDir = -rawSteer; // -1 left -> +X, +1 right -> -X

    if (!enemyDirector.boss.active) {
      if (Math.abs(rawSteer) >= 0.12) {
        runActiveSteerSec += dt;
      }
      if (Math.abs(rawSteer) >= 0.45) {
        neutralSteerSec = 0;
        continuousFullSteerSec += dt;
        runFullSteerSec += dt;
        if (continuousFullSteerSec > 5.0) {
          recordWastedPress(1.45 * dt);
        }
      } else if (Math.abs(rawSteer) < 0.25) {
        neutralSteerSec += dt;
        if (neutralSteerSec >= 0.26) {
          continuousFullSteerSec = 0;
        }
      }

      // Rolling steering-reversal metronome guard (last 8 real lateral sweeps of |rawSteer| >= 0.15):
      // Requires steerFlipCount >= 7, interval >= 0.22s, latTravel >= 0.32m, cv < 0.12, and >= 2 hits
      // so coincidental course-steering windows never false-trigger while mechanical waves trip reliably!
      if (Math.abs(rawSteer) >= 0.15 && (Math.abs(vx) > 0.20 || Math.abs(rawSteer) >= 0.25)) {
        const sgn = rawSteer > 0 ? 1 : -1;
        if (lastSteerFlipSign !== 0 && sgn !== lastSteerFlipSign) {
          const interval = elapsed - lastSteerFlipTime;
          const latTravel = Math.abs(x - lastSteerFlipX);
          if (interval >= 0.22 && interval <= 2.5 && latTravel >= 0.32) {
            steerFlipIntervals[steerFlipCount & 7] = interval;
            steerFlipCount++;
            if (steerFlipCount >= 7) {
              const n = Math.min(8, steerFlipCount);
              let sum = 0;
              for (let fi = 0; fi < n; fi++) sum += steerFlipIntervals[fi];
              const mean = sum / n;
              let varSum = 0;
              for (let fi = 0; fi < n; fi++) {
                const d = steerFlipIntervals[fi] - mean;
                varSum += d * d;
              }
              const std = Math.sqrt(varSum / n);
              const cv = mean > 1e-4 ? std / mean : 1;
              if (cv < 0.12) {
                runMetronomeFlips++;
                if (runMetronomeFlips >= 2) {
                  recordWastedPress(1.35);
                }
              }
            }
            lastSteerFlipSign = sgn;
            lastSteerFlipTime = elapsed;
            lastSteerFlipX = x;
          } else if (interval > 2.5) {
            lastSteerFlipSign = sgn;
            lastSteerFlipTime = elapsed;
            lastSteerFlipX = x;
          }
        } else if (lastSteerFlipSign === 0) {
          lastSteerFlipSign = sgn;
          lastSteerFlipTime = elapsed;
          lastSteerFlipX = x;
        }
      }
    }

    const pinnedAtCurb =
      Math.abs(x) >= GAME_LANE_HALF_WIDTH - 0.14 ||
      (Math.abs(x) >= GAME_LANE_HALF_WIDTH - 0.25 && Math.sign(steerDir) === Math.sign(x));

    // Only credit active steering when bike genuinely moves laterally away from curb walls (Astra P0.1)!
    if (Math.abs(rawSteer) >= 0.35 && Math.abs(vx) > 0.65 && !pinnedAtCurb) {
      timeSinceSteer = 0;
    } else {
      timeSinceSteer += dt;
    }

    // Zero-GC Raw Jump Rising-Edge, Steering-Onset Sync & Jump-to-Trick Cadence Detector (independent of grounded launches!):
    // Catches zero-steer, tiny-nudge, repeating synced/offset steering-pulse & center-lane wiggle bots!
    if (!enemyDirector.boss.active) {
      if (Math.abs(x) > runMaxAbsX) runMaxAbsX = Math.abs(x);

      const steerNowActive = Math.abs(rawSteer) >= 0.12;
      let steerOnsetThisTick = false;
      let steerOnsetClock = inputClock;
      if (pendingSteerOnsetClock >= 0) {
        steerOnsetThisTick = true;
        steerOnsetClock = pendingSteerOnsetClock;
        pendingSteerOnsetClock = -1;
      }
      if (steerNowActive) {
        if (!steerOnsetThisTick && !prevSteerActiveForOnset && steerNeutralSecForOnset >= 0.15) {
          steerOnsetThisTick = true;
          steerOnsetClock = inputClock;
        }
        steerNeutralSecForOnset = 0;
      } else {
        steerNeutralSecForOnset += dt;
      }
      prevSteerActiveForOnset = steerNowActive;

      if (steerOnsetThisTick) {
        if (lastSteerOnsetTime >= 0) {
          const dtOnset = steerOnsetClock - lastSteerOnsetTime;
          if (dtOnset >= 0.30 && dtOnset <= 8.0) {
            steerOnsetIntervals[steerOnsetCount & 7] = dtOnset;
            steerOnsetCount++;
          }
        }
        lastSteerOnsetTime = steerOnsetClock;
        if (!jumpSyncedThisPress && lastJumpEdgeTime >= 0 && Math.abs(steerOnsetClock - lastJumpEdgeTime) <= 0.036) {
          syncJumpSteerStreak++;
          jumpSyncedThisPress = true;
        }
      }

      if (!jumpSyncedThisPress && lastJumpEdgeTime >= 0 && inputClock - lastJumpEdgeTime > 0.036) {
        syncJumpSteerStreak = 0;
      }

      const jumpEdgeClock = tickJumpEdge
        ? pendingJumpEdgeClock >= 0
          ? pendingJumpEdgeClock
          : inputClock
        : -1;
      const waveEdgeClock = tickWaveEdge
        ? pendingWaveEdgeClock >= 0
          ? pendingWaveEdgeClock
          : inputClock
        : -1;
      if (tickJumpEdge) pendingJumpEdgeClock = -1;
      if (tickWaveEdge) pendingWaveEdgeClock = -1;

      const waveBeforeJump = tickWaveEdge && tickJumpEdge && waveEdgeClock < jumpEdgeClock;

      if (waveBeforeJump && !trickEdgeRecordedThisPress && lastJumpEdgeTime >= 0) {
        const dtTrick = waveEdgeClock - lastJumpEdgeTime;
        if (dtTrick >= 0.03 && dtTrick <= 0.95) {
          trickEdgeOffsets[trickEdgeCount & 7] = dtTrick;
          trickEdgeCount++;
          trickEdgeRecordedThisPress = true;
        }
      }

      if (tickJumpEdge) {
        if (
          jumpState === 'grounded' ||
          jumpState === 'crouch' ||
          (jumpState === 'airborne' && jumpVy < 0 && computeRemainingAir() <= INPUT_BUFFER_TIME)
        ) {
          jumpReasonAtPress = jumpReasonAtPress || hasNearbyJumpReason();
        }
        if (lastJumpEdgeTime >= 0) {
          const dtEdge = jumpEdgeClock - lastJumpEdgeTime;
          if (dtEdge >= 0.25 && dtEdge <= 8.0) {
            jumpEdgeIntervals[jumpEdgeCount & 7] = dtEdge;
            jumpEdgeCount++;
          }
        }
        lastJumpEdgeTime = jumpEdgeClock;
        trickEdgeRecordedThisPress = false;
        if (lastSteerOnsetTime >= 0 && Math.abs(jumpEdgeClock - lastSteerOnsetTime) <= 0.036) {
          syncJumpSteerStreak++;
          jumpSyncedThisPress = true;
        } else {
          jumpSyncedThisPress = false;
        }
      }

      if (tickWaveEdge && !waveBeforeJump && !trickEdgeRecordedThisPress && lastJumpEdgeTime >= 0) {
        const dtTrick = waveEdgeClock - lastJumpEdgeTime;
        if (dtTrick >= 0.03 && dtTrick <= 0.95) {
          trickEdgeOffsets[trickEdgeCount & 7] = dtTrick;
          trickEdgeCount++;
          trickEdgeRecordedThisPress = true;
        }
      }

      let pulseTriggerThisTick = false;
      let jumpCadenceTriggerThisTick = false;

      if (updateSteerSegmentTracker(rawSteer) || pendingIdentSegTrigger) {
        pulseTriggerThisTick = true;
        pendingIdentSegTrigger = false;
      }

      if (steerOnsetThisTick && steerOnsetCount >= 5 && runActiveSteerSec < elapsed * 0.28) {
        const nSOp = Math.min(8, steerOnsetCount);
        let sumSOp = 0;
        for (let si = 0; si < nSOp; si++) sumSOp += steerOnsetIntervals[si];
        const meanSOp = sumSOp / nSOp;
        let varSOp = 0;
        for (let si = 0; si < nSOp; si++) {
          const dso = steerOnsetIntervals[si] - meanSOp;
          varSOp += dso * dso;
        }
        const cvSOp = meanSOp > 1e-4 ? Math.sqrt(varSOp / nSOp) / meanSOp : 1;
        if (cvSOp < 0.04) {
          pulseTriggerThisTick = true;
        }
      }

      if ((tickJumpEdge || steerOnsetThisTick) && jumpEdgeCount >= 3) {
        const nE = Math.min(8, jumpEdgeCount);
        let sumE = 0;
        for (let ei = 0; ei < nE; ei++) sumE += jumpEdgeIntervals[ei];
        const meanEdge = sumE / nE;
        let varE = 0;
        for (let ei = 0; ei < nE; ei++) {
          const de = jumpEdgeIntervals[ei] - meanEdge;
          varE += de * de;
        }
        const cvEdge = meanEdge > 1e-4 ? Math.sqrt(varE / nE) / meanEdge : 1;

        let cvTrickEdge = 1;
        if (trickEdgeCount >= 3) {
          const nTE = Math.min(8, trickEdgeCount);
          let sumTE = 0;
          for (let ti = 0; ti < nTE; ti++) sumTE += trickEdgeOffsets[ti];
          const meanTE = sumTE / nTE;
          let varTE = 0;
          for (let ti = 0; ti < nTE; ti++) {
            const dte = trickEdgeOffsets[ti] - meanTE;
            varTE += dte * dte;
          }
          cvTrickEdge = meanTE > 1e-4 ? Math.sqrt(varTE / nTE) / meanTE : 1;
        }

        let cvSteerOnset = 1;
        if (steerOnsetCount >= 3) {
          const nSO = Math.min(8, steerOnsetCount);
          let sumSO = 0;
          for (let si = 0; si < nSO; si++) sumSO += steerOnsetIntervals[si];
          const meanSO = sumSO / nSO;
          let varSO = 0;
          for (let si = 0; si < nSO; si++) {
            const dso = steerOnsetIntervals[si] - meanSO;
            varSO += dso * dso;
          }
          cvSteerOnset = meanSO > 1e-4 ? Math.sqrt(varSO / nSO) / meanSO : 1;
        }

        const passiveSteer =
          runActiveSteerSec < 0.85 ||
          (elapsed >= 13.0 && runActiveSteerSec < 1.5) ||
          (elapsed >= 8.0 && runActiveSteerSec < elapsed * 0.08) ||
          timeSinceSteer >= 6.0 ||
          runMetronomeFlips >= 2;
        const strongSyncPulse =
          jumpEdgeCount >= 3 &&
          cvEdge < 0.12 &&
          runActiveSteerSec < elapsed * 0.32 &&
          syncJumpSteerStreak >= 4;
        const strongPeriodicOnset =
          jumpEdgeCount >= 3 &&
          cvEdge < 0.12 &&
          runActiveSteerSec < elapsed * 0.32 &&
          steerOnsetCount >= 3 &&
          cvSteerOnset < 0.06;
        const centerWiggleBot =
          jumpEdgeCount >= 4 &&
          trickEdgeCount >= 4 &&
          cvEdge < 0.06 &&
          cvTrickEdge < 0.06 &&
          runActiveSteerSec < elapsed * 0.32 &&
          runMaxAbsX < 0.85;
        let strongPair = false;
        let strongTriple = false;
        if (runActiveSteerSec < elapsed * 0.32) {
          if (syncJumpSteerStreak >= 5) {
            strongPair = true;
          } else if (
            jumpEdgeCount >= 4 &&
            steerOnsetCount >= 3 &&
            Math.abs(jumpEdgeCount - steerOnsetCount) <= 1
          ) {
            const twoJumps =
              jumpEdgeIntervals[(jumpEdgeCount - 1) & 7] +
              jumpEdgeIntervals[(jumpEdgeCount - 2) & 7];
            const twoOnsets =
              steerOnsetIntervals[(steerOnsetCount - 1) & 7] +
              steerOnsetIntervals[(steerOnsetCount - 2) & 7];
            if (
              Math.abs(twoJumps - twoOnsets) <= 0.06 * Math.max(twoJumps, twoOnsets) &&
              repeatsCycle(jumpEdgeIntervals, jumpEdgeCount, 2) &&
              repeatsCycle(steerOnsetIntervals, steerOnsetCount, 2, 1)
            ) {
              strongPair = true;
            }
          }
          if (!strongPair && jumpEdgeCount >= 5 && steerOnsetCount >= 5) {
            const threeJumps =
              jumpEdgeIntervals[(jumpEdgeCount - 1) & 7] +
              jumpEdgeIntervals[(jumpEdgeCount - 2) & 7] +
              jumpEdgeIntervals[(jumpEdgeCount - 3) & 7];
            const threeOnsets =
              steerOnsetIntervals[(steerOnsetCount - 1) & 7] +
              steerOnsetIntervals[(steerOnsetCount - 2) & 7] +
              steerOnsetIntervals[(steerOnsetCount - 3) & 7];
            if (
              Math.abs(threeJumps - threeOnsets) <= 0.06 * Math.max(threeJumps, threeOnsets) &&
              repeatsCycle(jumpEdgeIntervals, jumpEdgeCount, 3, 2) &&
              repeatsCycle(steerOnsetIntervals, steerOnsetCount, 3, 2)
            ) {
              strongTriple = true;
            }
          }
        }
        let coupledCadence = false;
        if (
          Math.abs(jumpEdgeCount - steerOnsetCount) <= 1 &&
          jumpEdgeCount >= 4 &&
          steerOnsetCount >= 4
        ) {
          const minCount = Math.min(jumpEdgeCount, steerOnsetCount);
          const exactTol = 2 / 120 + 1e-4;
          const j0 = jumpEdgeIntervals[(minCount - 4) & 7];
          const j1 = jumpEdgeIntervals[(minCount - 3) & 7];
          const j2 = jumpEdgeIntervals[(minCount - 2) & 7];
          const j3 = jumpEdgeIntervals[(minCount - 1) & 7];
          const o0 = steerOnsetIntervals[(minCount - 4) & 7];
          const o1 = steerOnsetIntervals[(minCount - 3) & 7];
          const o2 = steerOnsetIntervals[(minCount - 2) & 7];
          const o3 = steerOnsetIntervals[(minCount - 1) & 7];
          const e0 = j0 - o0;
          const e1 = j1 - o1;
          const e2 = j2 - o2;
          const e3 = j3 - o3;
          let matches = 0;
          let exactMatches = 0;
          if (Math.abs(e0) <= 0.06 * Math.max(j0, o0)) matches++;
          if (Math.abs(e1) <= 0.06 * Math.max(j1, o1)) matches++;
          if (Math.abs(e2) <= 0.06 * Math.max(j2, o2)) matches++;
          if (Math.abs(e3) <= 0.06 * Math.max(j3, o3)) matches++;
          if (Math.abs(e0) <= exactTol) exactMatches++;
          if (Math.abs(e1) <= exactTol) exactMatches++;
          if (Math.abs(e2) <= exactTol) exactMatches++;
          if (Math.abs(e3) <= exactTol) exactMatches++;
          const adjCancel =
            matches === 4 &&
            Math.abs(e0 + e1) <= exactTol &&
            Math.abs(e1 + e2) <= exactTol &&
            Math.abs(e2 + e3) <= exactTol;
          const s1 = e0;
          const s2 = s1 + e1;
          const s3 = s2 + e2;
          const s4 = s3 + e3;
          const minS = Math.min(0, s1, s2, s3, s4);
          const maxS = Math.max(0, s1, s2, s3, s4);
          const boundedDrift =
            matches === 4 &&
            maxS - minS <= 8 / 120 + 1e-4;
          const j5 = minCount >= 5 ? jumpEdgeIntervals[(minCount - 5) & 7] : 0;
          const o5 = minCount >= 5 ? steerOnsetIntervals[(minCount - 5) & 7] : 0;
          const e5 = j5 - o5;
          const j6 = minCount >= 6 ? jumpEdgeIntervals[(minCount - 6) & 7] : 0;
          const o6 = minCount >= 6 ? steerOnsetIntervals[(minCount - 6) & 7] : 0;
          const e6 = j6 - o6;
          const fiveMatch =
            matches === 4 &&
            minCount >= 5 &&
            Math.abs(e5) <= 0.06 * Math.max(j5, o5);
          const fourOfFiveExact =
            minCount >= 5 &&
            Math.abs(e5) <= exactTol &&
            exactMatches >= 3;
          const s4Prev = e5 + e0 + e1 + e2;
          const periodicCancel4 =
            minCount >= 5 &&
            matches >= 3 &&
            Math.abs(s4) <= exactTol &&
            Math.abs(s4Prev) <= exactTol;
          const periodicCancel4Exact =
            minCount >= 5 &&
            Math.abs(s4) <= 1e-4 &&
            Math.abs(s4Prev) <= 1e-4;
          const s3Cur = e1 + e2 + e3;
          const s3Mid = e0 + e1 + e2;
          const s3Prev = e5 + e0 + e1;
          const periodicCancel3 =
            minCount >= 5 &&
            matches >= 2 &&
            Math.abs(s3Cur) <= exactTol &&
            Math.abs(s3Mid) <= exactTol &&
            Math.abs(s3Prev) <= exactTol;
          const periodicCancel3Exact =
            minCount >= 5 &&
            Math.abs(s3Cur) <= 1e-4 &&
            Math.abs(s3Mid) <= 1e-4 &&
            Math.abs(s3Prev) <= 1e-4;
          const s5Cur = e5 + s4;
          const s5Prev = e6 + s4Prev;
          const periodicCancel5 =
            minCount >= 6 &&
            Math.abs(s5Cur) <= exactTol &&
            Math.abs(s5Prev) <= exactTol &&
            (matches >= 3 || (Math.abs(s5Cur) <= 1e-4 && Math.abs(s5Prev) <= 1e-4));
          coupledCadence =
            exactMatches === 4 ||
            fiveMatch ||
            fourOfFiveExact ||
            adjCancel ||
            periodicCancel4 ||
            periodicCancel4Exact ||
            periodicCancel3 ||
            periodicCancel3Exact ||
            periodicCancel5 ||
            boundedDrift ||
            (runActiveSteerSec < elapsed * 0.25 && matches === 4) ||
            (runActiveSteerSec < elapsed * 0.20 &&
              matches >= 3 &&
              trickEdgeCount >= 3 &&
              cvTrickEdge < 0.12);
        }

        if (
          strongSyncPulse ||
          strongPeriodicOnset ||
          centerWiggleBot ||
          strongPair ||
          strongTriple ||
          coupledCadence
        ) {
          pulseTriggerThisTick = true;
        } else if (
          tickJumpEdge &&
          ((passiveSteer &&
            ((jumpEdgeCount >= 3 && cvEdge < 0.06) ||
              (jumpEdgeCount >= 4 && cvEdge < 0.11))) ||
            (!passiveSteer &&
              jumpEdgeCount >= 5 &&
              meanEdge < 2.6 &&
              runEmptyGroundHops >= 4 &&
              cvEdge < 0.06 &&
              trickEdgeCount >= 4 &&
              cvTrickEdge < 0.06))
        ) {
          jumpCadenceTriggerThisTick = true;
        }
      }

      if (pulseTriggerThisTick) {
        runPulseBotDetected = true;
        runJumpMetronomeCount++;
        recordWastedPress(2.5);
      } else if (jumpCadenceTriggerThisTick) {
        runJumpMetronomeCount++;
        recordWastedPress(2.5);
      }
    }

    if (Math.abs(x) > 2.02) {
      curbHugTime += dt;
    } else {
      curbHugTime = Math.max(0, curbHugTime - dt * 2.5);
    }

    if (
      curbFireLocked &&
      Math.abs(x - curbCarveLockX) >= 0.55 &&
      Math.abs(x) <= GAME_LANE_HALF_WIDTH - 0.55
    ) {
      curbFireLocked = false;
    }

    if (Math.abs(rawSteer) >= 0.4) {
      steerHoldForTutorial += dt;
      if (!steerTutorialTicked && steerHoldForTutorial > 0.25) {
        steerTutorialTicked = true;
        recordTutorialUse('steer');
      }
    } else {
      steerHoldForTutorial = 0;
      steerTutorialTicked = false;
    }

    const traction = activeTheme.surfaceTraction;
    const levelStart = activeLevel.startSpeed * modifiers.speedMultiplier;
    const levelMax = activeLevel.maxSpeed * modifiers.speedMultiplier;
    const tourBonus =
      activeLevel.id === 'endless' ? Math.min(2.2, (stats.endlessTour - 1) * 0.55) : 0;
    const baseSpeed =
      levelStart +
      tourBonus +
      (levelMax - levelStart) * (1 - Math.exp(-stats.distance / SPEED_RAMP_DISTANCE));

    let targetVz = baseSpeed + modifiers.boostSpeedBonus * boostBlend;
    if (speedPadTimer > 0) targetVz += 3.2 * Math.min(1, speedPadTimer / 0.45);
    if (carveSurgeTimer > 0) targetVz += carveSurgeSpeed * Math.min(1, carveSurgeTimer / 0.22);
    if (perfectLandingSurgeTimer > 0) targetVz += 2.2 * Math.min(1, perfectLandingSurgeTimer / 0.20);
    if (perfectPumpSurgeTimer > 0) targetVz += perfectPumpSurgeSpeed * Math.min(1, perfectPumpSurgeTimer / 0.18);
    if (slingshotSurgeTimer > 0) targetVz += 3.4 * Math.min(1, slingshotSurgeTimer / 0.25);
    if (skimSurgeTimer > 0) targetVz += 1.6 * Math.min(1, skimSurgeTimer / 0.18);
    if (curbHugTime > 0.55) targetVz -= 1.65;
    if (puddleSlowTimer > 0) targetVz -= 1.85 * (puddleSlowTimer / 0.65);
    if (hitSlowTimer > 0) targetVz -= 2.6 * (hitSlowTimer / 0.85);
    if (wobbleTimer > 0) targetVz *= 1.0 - 0.12 * clamp(wobbleTimer / 0.45, 0, 1);
    targetVz = Math.max(3.8, targetVz);
    const vzRespRate = boostIgnitionTimer > 0 ? 14.0 : 6.5;
    vz += (targetVz - vz) * (1 - Math.exp(-vzRespRate * dt));

    const maxLatSpeed = 4.6 + 0.18 * Math.max(0, vz - levelStart);
    const targetVx = steerDir * maxLatSpeed;
    const grounded = jumpState !== 'airborne';
    // Wet traction (0.85 on Stage 3) lowers corner grip slightly, rewarding carving!
    let latAccelRate = (rawSteer !== 0 ? 15.8 : 13.5) * lerp(0.68, 1.0, clamp((traction - 0.5) / 0.5, 0, 1));
    if (!grounded) latAccelRate *= 0.64;

    const prevVx = vx;
    vx += (targetVx - vx) * (1 - Math.exp(-latAccelRate * dt));
    ax = dt > 1e-5 ? (vx - prevVx) / dt : 0;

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

    // 3-Stage Carve Mini-Turbo (Tier 1: 0.22s no score/Flow, Tier 2: 0.42s, Tier 3: 0.62s)
    // Fires on release, direction reversal, OR reaching curb with banked tier >= 1!
    const steerSign = Math.abs(rawSteer) >= 0.45 ? Math.sign(rawSteer) : 0;
    const carveBuildRate = (traction < 0.95 ? 1.28 : 1.0) * (skimTimer > 0 ? 2.0 : 1.0);
    if (grounded && carveCooldown <= 0) {
      if (pinnedAtCurb) {
        if (carveTier === 1 || carveTier === 2 || carveTier === 3) {
          fireCarveMiniTurbo(carveTier, true);
        } else {
          carveSign = 0;
          carveTime = Math.max(0, carveTime - dt * 2.8);
          carveTier = 0;
          stats.carveTier = 0;
          stats.carveCharge = 0;
        }
      } else if (!curbFireLocked && steerSign !== 0 && Math.abs(vx) > 1.15) {
        if (carveSign === 0 || carveSign === steerSign) {
          carveSign = steerSign;
          carveTime = Math.min(0.75, carveTime + dt * carveBuildRate);
          carveTier = carveTime >= 0.62 ? 3 : carveTime >= 0.42 ? 2 : carveTime >= 0.22 ? 1 : 0;
          stats.carveTier = carveTier;
          stats.carveCharge = clamp(carveTime / 0.62, 0, 1);
        } else {
          if (carveTier === 1 || carveTier === 2 || carveTier === 3) {
            fireCarveMiniTurbo(carveTier, false);
          } else {
            carveTime = 0;
            carveTier = 0;
            stats.carveTier = 0;
            stats.carveCharge = 0;
          }
          carveSign = steerSign;
        }
      } else {
        if (carveTier === 1 || carveTier === 2 || carveTier === 3) {
          fireCarveMiniTurbo(carveTier, false);
        } else {
          carveSign = 0;
          carveTime = Math.max(0, carveTime - dt * 2.8);
          carveTier = carveTime >= 0.62 ? 3 : carveTime >= 0.42 ? 2 : carveTime >= 0.22 ? 1 : 0;
          stats.carveTier = carveTier;
          stats.carveCharge = clamp(carveTime / 0.62, 0, 1);
        }
      }
    } else {
      carveSign = 0;
      carveTime = Math.max(0, carveTime - dt * 2.8);
      carveTier = 0;
      stats.carveTier = 0;
      stats.carveCharge = 0;
    }

    // 5. Advance Z, distance, reference-clock trickPaceClock, 60m splits & Endless contracts/rest choices
    const dzStep = vz * dt;
    z += dzStep;
    stats.distance += dzStep;

    const referenceSpeed =
      activeLevel.startSpeed +
      (activeLevel.maxSpeed - activeLevel.startSpeed) *
        (1 - Math.exp(-stats.distance / SPEED_RAMP_DISTANCE));
    trickPaceClock += dzStep / Math.max(1.0, referenceSpeed);

    // 60m Pace Splits comparison
    while (stats.distance >= (nextSplitIndex + 1) * 60.0) {
      const splitIdx = nextSplitIndex++;
      runSplits.push(stats.score);
      const savedBestSplit = upgrades.levelSplits?.[activeLevel.id]?.[splitIdx];
      stats.splitDelta = typeof savedBestSplit === 'number' ? stats.score - savedBestSplit : null;
    }

    if (activeLevel.id === 'endless') {
      stats.endlessTour = Math.floor(stats.distance / ENDLESS_TOUR_LENGTH) + 1;
      const legIdx = Math.floor(stats.distance / ENDLESS_THEME_PERIOD);
      if (legIdx !== currentEndlessLeg) {
        initEndlessLeg(legIdx);
      }
      const legLocalZ = stats.distance - legIdx * ENDLESS_THEME_PERIOD;
      if (legIdx >= 1 && lastResolvedRestLeg < legIdx) {
        if (legLocalZ < 34.0) {
          stats.endlessRestChoiceActive = true;
          stats.endlessRestChoiceLabel = '← ♥ Heal · ↑ ⚡ Boost · → 1.25× Skill';
        } else {
          lastResolvedRestLeg = legIdx;
          stats.endlessRestChoiceActive = false;
          let choiceLabel: string;
          if (x > 0.7) {
            stats.hearts = Math.min(stats.maxHearts, stats.hearts + 1);
            choiceLabel = 'REST: +1 HEART!';
          } else if (x < -0.7) {
            restSkillBoostUntilZ = z + 80.0;
            choiceLabel = 'REST: 1.25× SKILL (80m)!';
          } else {
            addBoostCharge(0.25);
            choiceLabel = 'REST: +25% BOOST!';
          }
          emit({
            type: 'rest_choice',
            x,
            y: jumpY + 1.2,
            z,
            label: choiceLabel
          });
        }
      } else {
        stats.endlessRestChoiceActive = false;
      }

      if (!stats.medalEarned && stats.distance >= activeLevel.medalTarget) {
        stats.medalProgress = activeLevel.medalTarget;
        advanceMedal(0);
      } else if (!stats.medalEarned) {
        stats.medalProgress = Math.min(activeLevel.medalTarget, Math.floor(stats.distance));
      }
    }

    // Capture Stage 4 Boss Checkpoint as rider enters the 435m recovery straight!
    if (activeLevel.hasBoss && !reachedBossCheckpoint && z >= BOSS_RECOVERY_START_Z) {
      captureBossCheckpoint();
    }

    distanceScoreRemainder += dzStep * 2.5;
    if (distanceScoreRemainder >= 1.0) {
      const distPts = Math.floor(distanceScoreRemainder);
      distanceScoreRemainder -= distPts;
      addScore(distPts);
    }

    distanceCoinAccumulator += dzStep;
    if (distanceCoinAccumulator >= 14.0) {
      distanceCoinAccumulator -= 14.0;
      const gained = addLedgerCoins('distance', 2);
      emit({
        type: 'coin_pickup',
        coins: gained,
        x,
        y: jumpY + 1.0,
        z
      });
    }

    const speed = Math.hypot(vx, vz);
    const ds = speed * dt;
    arcLength += ds;
    wheelAngle = arcLength / WHEEL_RADIUS;
    crankAngle += (grounded ? ds : ds * 0.45) / (WHEEL_RADIUS * GEAR_RATIO);

    yaw = clamp(Math.atan2(vx, Math.max(0.5, vz)), -0.52, 0.52);
    const curvature = (vz * ax) / Math.max(1.0, speed * speed * speed);

    const wobbleRoll = wobbleTimer > 0 ? Math.sin(elapsed * 32.0) * 0.22 * (wobbleTimer / 0.45) : 0;
    const leanDrive = ax * 0.58 + vx * 2.15;
    const idealLean = Math.atan2(leanDrive, 9.81);
    const pedalSway = 0.022 * Math.sin(crankAngle) * (grounded ? 1.0 : 0.25);
    const maxRoll = carveTier >= 2 ? 0.46 : 0.38;
    const leanGain = carveTier >= 2 ? 1.32 : 1.18;
    const targetRoll = clamp(-idealLean * leanGain + pedalSway + wobbleRoll, -maxRoll, maxRoll);
    const leanError = targetRoll - roll;
    roll += leanError * (1 - Math.exp(-13.5 * dt));

    const latSpeedNorm = clamp(vx / Math.max(1.0, maxLatSpeed), -1, 1);
    const carveSteerBoost =
      carveTier >= 3 ? 0.10 : carveTier === 2 ? 0.065 : carveTier === 1 ? 0.03 : 0;
    // Expressive arcade steering: turn the front fork & handlebars unmistakably into player input
    // and lateral travel (~24° cruise turn, up to ~30° at Carve T3), gentler (~7°) when pinned at the curb,
    // with smooth release & zero backward snap. Hit wobble is added undamped in syncSnapshotFields().
    const airSteerScale = grounded ? 1.0 : 0.78;
    const inputSteerGain = pinnedAtCurb ? 0.12 : 0.28;
    const directSteer =
      (steerDir * inputSteerGain + latSpeedNorm * 0.14 + steerDir * carveSteerBoost) * airSteerScale;
    const targetSteer = clamp(directSteer, -0.52, 0.52);
    const steerRate = rawSteer !== 0 ? 16.0 : 12.5;
    steer += (targetSteer - steer) * (1 - Math.exp(-steerRate * dt));

    // 7A. Animate moving bakery carts & compute vertical deck support (ramps + sky bridges + High Line)
    supportY = 0;
    onRampPitch = 0;
    let supportedBridge: ObstacleItem | null = null;
    let rampLaunchedThisFrame = false;
    let foundHighLineBridge = false;

    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (obs.kind === 'cart' && !obs.hit && obs.patrolAmp && obs.patrolSpeed) {
        const prevObsX = obs.x;
        const nextObsX = clamp(
          (obs.baseX ?? 0) +
            Math.sin(elapsed * obs.patrolSpeed + (obs.patrolPhase ?? 0)) * obs.patrolAmp,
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
              pendingAirJumpEdge = false;
              obs.cleared = true;
              obs.hit = true;
              rampLaunchedThisFrame = true;
              flightId++;
              jumpState = 'airborne';
              jumpReasonAtPress = false;
              doubleHopUsed = false;
              doubleHopQueued = false;
              trickBufferTimer = 0;
              launchedFromRampOrSpring = true;
              clearedObstacleThisJump = true;
              jumpHadCourseInteraction = true;
              passedCenteredHoopThisJump = false;
              consecutiveEmptyFlatHops = 0;
              perfectPumpUsedThisFlight = false;
              perfectPumpArmed = false;
              jumpStartY = deckY;
              jumpCutApplied = false;
              jumpY = Math.max(jumpY, deckY + 0.06);
              jumpVy = (isSuper ? 9.8 : 9.0) * (1 + (modifiers.jumpMultiplier - 1) * 0.25);
              speedPadTimer = Math.max(speedPadTimer, isSuper ? 0.85 : 0.45);
              squash = 0.18;
              squashVel = -0.35;
              jumpPitch = -0.34;
              // Passive launch ramps are launchers, not finished stunts: keep combo alive without solo-igniting x8 Flow!
              registerAction('aerial', false);
              const rampCombo = Math.min(stats.combo, 4);
              const pts = Math.round(
                (isSuper ? 160 : 110) * rampCombo * speedPaceScale() * scoreBoostMult(false)
              );
              addScore(pts);
              addLedgerCoins('skill', isSuper ? 7 : 4);
              addBoostCharge(isSuper ? 0.16 : 0.12);
              emit({
                type: 'ramp_launch',
                family: 'route',
                combo: rampCombo,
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
        const deckStartZ = obs.z - obs.radiusZ;
        const deckEndZ = obs.z + obs.radiusZ;
        if (
          dx < obs.radiusX + 0.22 &&
          z >= deckStartZ - 0.25 &&
          z <= deckEndZ + 0.32
        ) {
          if (jumpY >= obs.height - 0.38 && jumpVy <= 2.4) {
            if (obs.height > supportY) {
              supportY = obs.height;
              supportedBridge = obs;
            }
          }
        }

        // Airborne High Line: awards equivalent route credit if launched over bridge deck into final 2.6m!
        const routeKey = obs.routeId ?? obs.id;
        if (
          !completedRouteIds.has(routeKey) &&
          jumpState === 'airborne' &&
          (launchedFromRampOrSpring || !doubleHopUsed) &&
          dx <= 0.94 &&
          z >= deckStartZ - 0.25 &&
          z <= deckEndZ + 0.65 &&
          (jumpY >= obs.height - 0.08 || (launchedFromRampOrSpring && jumpY >= obs.height - 0.25))
        ) {
          foundHighLineBridge = true;
          if (activeHighLineBridgeId !== obs.id) {
            activeHighLineBridgeId = obs.id;
            highLineTravelZ = 0;
          }
          highLineTravelZ += dzStep;
          if (highLineTravelZ >= 1.5 && z >= deckEndZ - 2.6) {
            completedRouteIds.add(routeKey);
            obs.cleared = true;
            clearedObstacleThisJump = true;
            jumpHadCourseInteraction = true;
            consecutiveEmptyFlatHops = 0;
            registerAction('route', true);
            const pts = Math.round(360 * stats.combo * speedPaceScale() * scoreBoostMult(false));
            addScore(pts);
            const gained = addLedgerCoins('skill', 6);
            addBoostCharge(0.14);
            if (dx <= 0.65 && Math.abs(vx) <= 2.1) {
              recordMasteryMarker('sky_route');
            }
            creditOverdrivePip('hl:' + routeKey);
            advanceEndlessContract('morning', 1);
            emit({
              type: 'high_line',
              family: 'route',
              combo: stats.combo,
              points: pts,
              coins: gained,
              x,
              y: jumpY + 0.5,
              z,
              label: `+${pts} HIGH LINE!`
            });
          }
        }
      }
    }

    if (!foundHighLineBridge) {
      activeHighLineBridgeId = -1;
      highLineTravelZ = 0;
    }

    // Grounded Bridge Ride: award ONLY after landing + >= 1.5m supported travel, never double-firing a routeId!
    if (supportedBridge && jumpState === 'grounded' && jumpY >= supportedBridge.height - 0.06) {
      if (activeBridgeId !== supportedBridge.id) {
        activeBridgeId = supportedBridge.id;
        bridgeTravelZ = 0;
      }
      bridgeTravelZ += dzStep;
      const routeKey = supportedBridge.routeId ?? supportedBridge.id;
      if (!completedRouteIds.has(routeKey) && !supportedBridge.cleared && bridgeTravelZ >= 1.5) {
        completedRouteIds.add(routeKey);
        supportedBridge.cleared = true;
        consecutiveEmptyFlatHops = 0;
        registerAction('route', true);
        const pts = Math.round(360 * stats.combo * speedPaceScale() * scoreBoostMult(false));
        addScore(pts);
        const gained = addLedgerCoins('skill', 6);
        addBoostCharge(0.14);
        if (Math.abs(x - supportedBridge.x) <= 0.65 && Math.abs(vx) <= 2.1) {
          recordMasteryMarker('sky_route');
        }
        advanceEndlessContract('morning', 1);
        emit({
          type: 'bridge_ride',
          family: 'route',
          combo: stats.combo,
          points: pts,
          coins: gained,
          x,
          y: supportedBridge.height + 0.4,
          z,
          label: `+${pts} SKY BRIDGE!`
        });
      }
    } else if (!supportedBridge) {
      activeBridgeId = -1;
      bridgeTravelZ = 0;
    }

    // 7A-2. Safe-Tap / Greedy-Hold Auto-Fit Aerial Tricks, Style Hold & Deliberate Chaining
    if (isWaveHeld) {
      waveHoldTimer += dt;
    } else {
      waveHoldTimer = 0;
      waveHoldConsumedForFlip = false;
    }

    if (jumpState === 'airborne') {
      const remAir = computeRemainingAir();
      // Deliberate Aerial Chaining: 2nd link requires authored big air (ramp/spring/pogo/stomp),
      // 3rd link requires Suspension L3 (extraAirChain) or stomp bounce — NEVER unassisted flat double-hops!
      const isAuthoredBigAir =
        launchedFromRampOrSpring || pogoBouncedThisJump || stompBouncedThisJump;
      const maxLinks = !isAuthoredBigAir
        ? 1
        : modifiers.extraAirChain > 0 || stompBouncedThisJump
          ? 3
          : 2;

      // Fresh rising edge of wavePressed starts a trick or next chain link!
      if (trickBufferTimer > 0 && activeTrickKind === 'none' && !styleHoldActive) {
        trickBufferTimer = 0;
        if (remAir < 0.16) {
          // Too close to ground: carry press into joyful ground Ribbit (NEVER an accidental trick_fail!)
          carriedGroundRibbit = true;
        } else if (completedTricksInFlight < maxLinks) {
          recordTutorialUse('trick');
          const wantsTailwhip = Math.abs(vx) >= 1.1 && !pinnedAtCurb;
          let chosenKind: TrickKind = 'ribbit';
          let defaultDur = 0.26;
          let floorDur = 0.16;
          let basePts = 100;
          if (wantsTailwhip && remAir >= 0.28) {
            chosenKind = 'tailwhip';
            defaultDur = 0.38;
            floorDur = 0.28;
            basePts = 200;
          }
          // Opus P1-b: Cap auto-fit duration so Style Hold keeps a fair ~180ms Perfect Landing window
          // while guaranteeing 0/1,000 accidental single-tap bails!
          const fittedDur = Math.min(defaultDur, Math.max(floorDur, remAir - 0.19), remAir * 0.76);
          let linkMult = 1.0;
          if (completedTricksInFlight === 1) {
            linkMult = chosenKind !== lastCompletedTrickKind ? 1.25 : 0.35;
          } else if (completedTricksInFlight >= 2) {
            linkMult = chosenKind !== lastCompletedTrickKind ? 1.40 : 0.35;
          }
          activeTrickKind = chosenKind;
          trickAge = 0;
          trickDuration = Math.max(0.06, fittedDur);
          trickDir = chosenKind === 'tailwhip' ? (vx >= 0 ? 1 : -1) : 1;
          airAtTrickPress = remAir;
          activeTrickLinkMult = linkMult;
          waveHoldConsumedForFlip = false;
          trickChainCount = completedTricksInFlight + 1;
          stats.trickChainCount = trickChainCount;
          pendingTrickScoreFloat += basePts * linkMult;
          stats.pendingTrickScore = Math.round(pendingTrickScoreFloat);
          if (chosenKind === 'ribbit') {
            waveAge = 0;
          }
          emit({
            type: 'trick_start',
            trickKind: chosenKind,
            chain: trickChainCount,
            x,
            y: jumpY + 1.05,
            z,
            label: chosenKind === 'tailwhip' ? 'TAIL WHIP!' : 'AIR RIBBIT!'
          });
        } else if (tickWaveEdge) {
          recordWastedPress();
        }
      } else if (tickWaveEdge && (activeTrickKind !== 'none' || styleHoldActive)) {
        // Mashing wavePressed while already mid-trick or style-holding!
        recordWastedPress();
      } else if (
        // Deliberate hold for >= 0.12s on big air (remainingAir >= 0.52s) upgrades Air Ribbit -> Somersault Flip!
        activeTrickKind === 'ribbit' &&
        isWaveHeld &&
        !waveHoldConsumedForFlip &&
        waveHoldTimer >= 0.12 &&
        airAtTrickPress >= 0.52 &&
        remAir >= 0.42
      ) {
        waveHoldConsumedForFlip = true;
        activeTrickKind = 'flip';
        trickAge = 0;
        // Opus P1-b: Account for the 0.12s hold wind-up so Stock hops STILL have a full ~180ms Perfect Landing window!
        trickDuration = Math.max(
          0.12,
          Math.min(0.60, Math.max(0.28, remAir - 0.19), remAir * 0.76)
        );
        let flipMult = 1.0;
        if (completedTricksInFlight === 1) {
          flipMult = lastCompletedTrickKind !== 'flip' ? 1.25 : 0.35;
        } else if (completedTricksInFlight >= 2) {
          flipMult = lastCompletedTrickKind !== 'flip' ? 1.40 : 0.35;
        }
        pendingTrickScoreFloat += 350 * flipMult - 100 * activeTrickLinkMult;
        activeTrickLinkMult = flipMult;
        stats.pendingTrickScore = Math.round(pendingTrickScoreFloat);
        emit({
          type: 'trick_start',
          trickKind: 'flip',
          chain: trickChainCount,
          x,
          y: jumpY + 1.15,
          z,
          label: 'SOMERSAULT FLIP!'
        });
      }

      // CRITICAL FIX: Advance active trick phase cleanly all the way down to touchdown (NEVER freeze at jumpY <= 0.35!)
      if (activeTrickKind !== 'none') {
        if (!isWaveHeld && remAir > 0.01) {
          const maxSafeFinish = trickAge + Math.max(0.015, remAir * 0.85);
          if (trickDuration > maxSafeFinish) {
            trickDuration = maxSafeFinish;
          }
        }
        trickAge += dt;
        const p = clamp(trickAge / Math.max(0.05, trickDuration), 0, 1);
        const eased = smootherstep(0, 1, p);
        if (activeTrickKind === 'tailwhip') {
          trickYaw = eased * Math.PI * 2 * trickDir;
          trickRoll = Math.sin(p * Math.PI) * 0.28 * trickDir;
          trickPitch = 0;
        } else if (activeTrickKind === 'flip') {
          trickPitch = -eased * Math.PI * 2;
          trickRoll = 0;
          trickYaw = 0;
        } else {
          trickRoll = Math.sin(p * Math.PI) * 0.16;
          trickPitch = -Math.sin(p * Math.PI) * 0.14;
          trickYaw = 0;
        }
        if (trickAge >= trickDuration) {
          lastCompletedTrickKind = activeTrickKind;
          completedTricksInFlight++;
          if (passedCenteredHoopThisJump) {
            passedCenteredHoopThisJump = false;
            recordMasteryMarker('sky_hoop');
          }
          incrementFireworkChain(x, jumpY + 1.0, z);
          activeTrickKind = 'none';
          trickAge = 0;
          trickDuration = 0;
          trickRoll = 0;
          trickPitch = 0;
          trickYaw = 0;
          if (isWaveHeld) {
            styleHoldActive = true;
            styleHoldAge = 0;
          }
        }
      }

      // Style Hold & final-0.18s Perfect Landing release window
      if (styleHoldActive) {
        styleHoldAge += dt;
        perfectWindowActive = remAir > 0 && remAir <= 0.18;
        if (isWaveHeld) {
          pendingTrickScoreFloat += 120 * dt;
          stats.pendingTrickScore = Math.round(pendingTrickScoreFloat);
          perfectLandingArmed = false;
        } else {
          styleHoldActive = false;
          styleHoldAge = 0;
          if (remAir <= 0.18) {
            perfectLandingArmed = true;
          }
          perfectWindowActive = false;
        }
      } else {
        styleHoldAge = 0;
        perfectWindowActive = false;
      }
    } else if (
      (trickBufferTimer > 0 || carriedGroundRibbit) &&
      waveCooldown <= 0
    ) {
      // Grounded Ribbit Wave: joyful expression, zero passive score farming!
      trickBufferTimer = 0;
      carriedGroundRibbit = false;
      runGroundWaves++;
      if (runGroundWaves >= 2) {
        recordWastedPress(1.15);
      }
      waveAge = 0;
      waveCooldown = 1.45;
      emit({
        type: 'wave',
        combo: stats.combo,
        points: 0,
        x,
        y: jumpY + 1.28,
        z,
        label: 'RIBBIT!'
      });
    } else if (tickWaveEdge && waveCooldown > 0) {
      // Mashing wavePressed while grounded on cooldown!
      trickBufferTimer = 0;
      recordWastedPress();
    }

    // 7B. Bunny-Hop + Pogo Priority + Perfect Pump + Variable Suspension Height + Double-Hop State Machine
    if (!rampLaunchedThisFrame) {
      if (jumpState === 'grounded') {
        doubleHopUsed = false;
        doubleHopQueued = false;
        pendingAirJumpEdge = false;
        launchedFromRampOrSpring = false;
        pogoBouncedThisJump = false;
        stompBouncedThisJump = false;
        clearedObstacleThisJump = false;
        perfectPumpArmed = false;
        perfectPumpUsedThisFlight = false;
        if (jumpY > supportY + 0.06) {
          flightId++;
          jumpState = 'airborne';
          jumpReasonAtPress = false;
          jumpVy = 0;
          jumpStartY = jumpY;
          jumpCutApplied = false;
          coyoteTimer = COYOTE_TIME;
        } else {
          jumpY = supportY;
          coyoteTimer = COYOTE_TIME;
          if (jumpBufferTimer > 0) {
            jumpState = 'crouch';
            crouchTimer = CROUCH_DURATION;
            jumpReasonAtPress = jumpReasonAtPress || hasNearbyJumpReason();
            jumpBufferTimer = 0;
            coyoteTimer = 0;
            recordTutorialUse('jump');
          } else {
            jumpReasonAtPress = false;
          }
        }
      } else if (jumpState === 'crouch') {
        jumpY = Math.max(jumpY, supportY);
        crouchTimer -= dt;
        const uCrouch = clamp(1 - crouchTimer / CROUCH_DURATION, 0, 1);
        squash = lerp(squash, -0.14 * smootherstep(0, 1, uCrouch), 0.72);
        squashVel = 0;
        jumpPitch = lerp(jumpPitch, 0.04 * uCrouch, 0.55);

        if (crouchTimer <= 0) {
          flightId++;
          jumpState = 'airborne';
          jumpStartY = Math.max(jumpY, supportY);
          jumpY = jumpStartY + 0.001;
          jumpVy = jumpLaunchVy;
          jumpCutApplied = false;
          trickBufferTimer = 0;
          pendingAirJumpEdge = false;
          pickedUpAirCollectibleThisJump = false;
          jumpHadCourseInteraction = false;
          passedCenteredHoopThisJump = false;
          jumpStartedFromGround = supportY <= 0.05;
          jumpFlaggedEmptyOnTakeoff = false;
          if (!enemyDirector.boss.active && supportY <= 0.05) {
            const hasJumpReason = jumpReasonAtPress || hasNearbyJumpReason();
            if (!hasJumpReason) {
              jumpFlaggedEmptyOnTakeoff = true;
              recordWastedPress(1.05);
            }
          }
          jumpReasonAtPress = false;
          squash = 0.15;
          squashVel = -0.3;
          jumpPitch = -0.24;
          emit({ type: 'jump', x, y: jumpY, z });
        }
      } else {
        // Resolve fresh airborne jump edge with strict priority:
        // 1. Pogo Bounce target within 0.14s -> 2. Perfect Pump window -> 3. Suspension L3 Double-Hop -> 4. Landing buffer
        if (pendingAirJumpEdge) {
          pendingAirJumpEdge = false;
          const remAir = computeRemainingAir();
          const pumpEligible =
            launchedFromRampOrSpring ||
            pogoBouncedThisJump ||
            stompBouncedThisJump ||
            ((clearedObstacleThisJump || pendingObsCleanHopIds.size > 0) && !doubleHopUsed);
          const pogoWin = !mashActive && pogoBouncedThisJump ? 0.30 : 0.24;
          if (hasUpcomingPogoTarget(pogoWin)) {
            pogoInputBufferTimer = pogoWin;
            jumpBufferTimer = 0;
            jumpReasonAtPress = false;
          } else if (
            !mashActive &&
            jumpVy < 0 &&
            !perfectPumpUsedThisFlight &&
            perfectPumpCooldown <= 0 &&
            remAir > 0 &&
            remAir <= modifiers.pumpWindowSec &&
            pumpEligible
          ) {
            perfectPumpArmed = true;
            perfectPumpUsedThisFlight = true;
            pogoInputBufferTimer = 0;
            jumpBufferTimer = 0;
            jumpReasonAtPress = false;
          } else if (coyoteTimer <= 0 && modifiers.doubleHopEnabled && !doubleHopUsed) {
            doubleHopQueued = true;
            pogoInputBufferTimer = 0;
            jumpBufferTimer = 0;
            jumpReasonAtPress = false;
          } else {
            pogoInputBufferTimer = 0;
            if (coyoteTimer <= 0 && remAir > INPUT_BUFFER_TIME) {
              recordWastedPress();
            }
          }
        }

        if (coyoteTimer > 0) {
          coyoteTimer = Math.max(0, coyoteTimer - dt);
          if (jumpBufferTimer > 0 && jumpVy <= 0.5) {
            jumpBufferTimer = 0;
            jumpReasonAtPress = false;
            coyoteTimer = 0;
            jumpStartY = jumpY;
            jumpCutApplied = false;
            jumpVy = jumpLaunchVy;
            squash = 0.15;
            jumpPitch = -0.24;
            recordTutorialUse('jump');
            emit({ type: 'jump', x, y: jumpY, z });
          }
        } else if (modifiers.doubleHopEnabled && !doubleHopUsed && doubleHopQueued) {
          doubleHopUsed = true;
          doubleHopQueued = false;
          jumpBufferTimer = 0;
          jumpReasonAtPress = false;
          let nearTarget = false;
          for (let i = 0; i < obstacles.length; i++) {
            const ob = obstacles[i];
            if (
              ob.hit ||
              (ob.kind !== 'crate' &&
                ob.kind !== 'barrel' &&
                ob.kind !== 'sign' &&
                ob.kind !== 'cart' &&
                ob.kind !== 'ring' &&
                ob.kind !== 'bridge')
            ) {
              continue;
            }
            const odz = ob.z - z;
            if (odz >= -1.0 && odz <= 7.5 && Math.abs(ob.x - x) <= 1.25) {
              nearTarget = true;
              break;
            }
          }
          if (!nearTarget) {
            const enemiesArr = enemyDirector.enemies;
            for (let i = 0; i < enemiesArr.length; i++) {
              const e = enemiesArr[i];
              if (e.hit || e.state === 'defeated') continue;
              const edz = e.z - z;
              if (edz >= -1.0 && edz <= 7.5 && Math.abs(e.x - x) <= 1.25) {
                nearTarget = true;
                break;
              }
            }
          }
          if (!nearTarget) {
            runEmptyDoubleHops++;
            recordWastedPress(1.35);
          }
          jumpVy = Math.max(jumpVy, BASE_JUMP_LAUNCH_VY * 0.92);
          squash = 0.18;
          squashVel = -0.25;
          jumpPitch = -0.29;
          emit({
            type: 'double_hop',
            x,
            y: jumpY + 0.25,
            z,
            label: 'DOUBLE HOP!'
          });
        }

        // Variable Jump Height (Suspension L1+): short tap gives crisp stock hop (~0.70s), holding gives full height!
        if (
          modifiers.jumpMultiplier > 1.01 &&
          !launchedFromRampOrSpring &&
          !pogoBouncedThisJump &&
          !stompBouncedThisJump &&
          !doubleHopUsed &&
          !isJumpHeld &&
          jumpVy > 0 &&
          !jumpCutApplied
        ) {
          const shortTargetPeak = 1.13;
          const climbed = jumpY - jumpStartY;
          if (climbed < shortTargetPeak) {
            const maxShortVy = Math.sqrt(2 * JUMP_GRAVITY * (shortTargetPeak - climbed));
            if (jumpVy > maxShortVy) {
              jumpVy = maxShortVy;
            }
          }
          jumpCutApplied = true;
        }

        jumpY += jumpVy * dt - 0.5 * JUMP_GRAVITY * dt * dt;
        jumpVy -= JUMP_GRAVITY * dt;

        // Check active Pogo Bounce contact on descending crates, barrels & ordinary enemies!
        // Opus P1-a: Match ANY !obs.hit crate/barrel (never skipped by premature clean_hop!).
        if (jumpVy < 0 && pogoInputBufferTimer > 0) {
          let pogoTriggered = false;
          for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            if ((obs.kind !== 'crate' && obs.kind !== 'barrel') || obs.hit) continue;
            const pdx = Math.abs(obs.x - x);
            const pdz = Math.abs(obs.z - z);
            if (
              pdx < obs.radiusX + BIKE_HALF_X + 0.22 &&
              pdz < obs.radiusZ + BIKE_HALF_Z + 0.34 &&
              jumpY >= obs.height * 0.45 &&
              jumpY <= obs.height + 0.46
            ) {
              pendingObsCleanHopIds.delete(obs.id);
              obs.hit = true;
              obs.cleared = true;
              obs.hitKind = 'pogo';
              obs.hitAge = 0.001;
              executePogoBounce(obs.x, obs.height, obs.z, 'ob:' + obs.id);
              pogoTriggered = true;
              break;
            }
          }
          if (!pogoTriggered) {
            const enemiesArr = enemyDirector.enemies;
            for (let i = 0; i < enemiesArr.length; i++) {
              const e = enemiesArr[i];
              if (e.hit || e.state === 'defeated' || e.state === 'stunned' || e.reinforced) {
                continue;
              }
              const topY = e.y + e.height;
              const pdx = Math.abs(e.x - x);
              const pdz = Math.abs(e.z - z);
              if (
                pdx < e.radiusX + BIKE_HALF_X + 0.18 &&
                pdz < e.radiusZ + BIKE_HALF_Z + 0.30 &&
                jumpY >= e.y + e.height * 0.45 &&
                jumpY <= topY + 0.44
              ) {
                e.hit = true;
                e.cleared = true;
                e.state = 'defeated';
                e.stateAge = 0;
                e.vx = (e.x >= x ? 1 : -1) * 2.2;
                e.vz = -1.0;
                stats.enemiesDefeated++;
                executePogoBounce(e.x, topY, e.z, 'en:' + e.id);
                break;
              }
            }
          }
        }

        const targetAirPitch = clamp(-jumpVy * 0.044, -0.34, 0.19);
        jumpPitch += (targetAirPitch - jumpPitch) * (1 - Math.exp(-14.0 * dt));

        if (jumpY <= supportY && jumpVy <= 0) {
          jumpY = supportY;
          jumpVy = 0;
          jumpState = 'grounded';
          doubleHopUsed = false;
          doubleHopQueued = false;
          pendingAirJumpEdge = false;
          coyoteTimer = COYOTE_TIME;
          squash = -0.22;
          squashVel = 1.65;
          jumpPitch = 0.08;

          // Resolve aerial trick landing:
          // - Still holding waveHeld during Style Hold (>= 0.08s after entering, never a 0-frame bridge-deck ambush!) = Sloppy Landing!
          // - Released in final 0.18s while Style Holding = Perfect Landing!
          // - Released earlier or single tap = Clean Landing (ZERO accidental trick_fail from taps)!
          const sloppyLanding =
            (styleHoldActive && isWaveHeld && styleHoldAge >= 0.08 && supportY <= 0.05) ||
            (activeTrickKind !== 'none' &&
              isWaveHeld &&
              supportY <= 0.05 &&
              trickDuration > 0 &&
              trickAge / trickDuration < 0.86);

          if (sloppyLanding) {
            runTrickFails++;
            stats.pendingTrickScore = 0;
            pendingTrickScoreFloat = 0;
            activeTrickKind = 'none';
            trickAge = 0;
            trickDuration = 0;
            trickRoll = 0;
            trickPitch = 0;
            trickYaw = 0;
            wobbleTimer = 0.45;
            stats.combo = Math.max(1, Math.floor(stats.combo * 0.5));
            if (stats.combo <= 1) {
              stats.comboTimer = 0;
              lastActionFamily = null;
            }
            if (stats.flowActive) {
              stats.flowTimer = Math.max(0, stats.flowTimer - 2.5);
              if (stats.flowTimer <= 0) {
                stats.flowActive = false;
                stats.flowCharge = 0;
                flowSkillSteps = 0;
                resetNonTrickFamilies();
                stats.combo = Math.min(stats.combo, NORMAL_MAX_COMBO);
                emit({ type: 'flow_exit', x, y: supportY + 1.0, z });
              }
            } else {
              flowSkillSteps = Math.max(0, flowSkillSteps - 1.5);
              stats.flowCharge = clamp(
                Math.min(flowSkillSteps / FLOW_ACTIONS_REQUIRED, countDistinctNonTrickFamilies(14.0) / 3),
                0,
                1
              );
            }
            resetOverdrive(true);
            emit({
              type: 'trick_fail',
              x,
              y: supportY + 0.8,
              z,
              label: 'SLOPPY LANDING!'
            });
          } else if (stats.pendingTrickScore > 0) {
            const isAuthoredLaunch =
              launchedFromRampOrSpring || pogoBouncedThisJump || stompBouncedThisJump;
            const isAuthoredOrObstacle = isAuthoredLaunch || (clearedObstacleThisJump && !doubleHopUsed);
            const isCourseLinkedPerfect =
              jumpHadCourseInteraction ||
              isAuthoredLaunch ||
              supportY > 0.2 ||
              pendingObsCleanHopIds.size > 0 ||
              enemyDirector.boss.active;
            const isRepeatEmptyFlat =
              !isCourseLinkedPerfect && (consecutiveEmptyFlatHops >= 1 || mashActive);
            const trickScale = consumeTrickDiminishingFactor(isAuthoredOrObstacle);
            const curbPenalty = curbHugTime > 0.55 ? 0.25 : 1.0;
            const effScale = trickScale * curbPenalty;
            const baseRawBanked = Math.round(stats.pendingTrickScore);
            if (passedCenteredHoopThisJump) {
              passedCenteredHoopThisJump = false;
              recordMasteryMarker('sky_hoop');
            }
            stats.pendingTrickScore = 0;
            pendingTrickScoreFloat = 0;
            activeTrickKind = 'none';
            trickAge = 0;
            trickDuration = 0;
            trickRoll = 0;
            trickPitch = 0;
            trickYaw = 0;

            if (perfectLandingArmed) {
              const perfRaw = Math.round(baseRawBanked * 1.5);
              if (isRepeatEmptyFlat) {
                const flatEff = effScale * 0.22;
                const banked = Math.max(5, Math.round(perfRaw * flatEff));
                registerAction('precision', false, 0, 3);
                const effCombo = Math.min(stats.combo, 3);
                const pts = Math.round(banked * effCombo * speedPaceScale());
                addScore(pts);
                addBoostCharge(0.02);
                emit({
                  type: 'perfect_landing',
                  family: 'precision',
                  isPerfect: true,
                  combo: effCombo,
                  points: pts,
                  coins: 0,
                  x,
                  y: supportY + 0.95,
                  z,
                  label: `+${pts} PERFECT LANDING!`
                });
              } else {
                const banked = Math.max(15, Math.round(perfRaw * effScale));
                registerAction('precision', effScale >= 0.45, effScale);
                const pts = Math.round(banked * stats.combo * speedPaceScale() * scoreBoostMult(true));
                const trickCoins =
                  effScale >= 0.45 ? Math.max(1, Math.round((perfRaw / 35) * effScale)) : 0;
                addScore(pts);
                if (trickCoins > 0) addLedgerCoins('skill', trickCoins);
                addBoostCharge(0.14 * effScale + 0.10);
                perfectLandingSurgeTimer = 0.45;
                hitStopTimer = Math.max(hitStopTimer, 0.033);
                if (modifiers.shieldPerfectCreditSec > 0) {
                  creditShieldSkillBoost(modifiers.shieldPerfectCreditSec);
                }
                if (effScale >= 0.45) {
                  creditOverdrivePip('pl:' + flightId);
                  advanceEndlessContract('carnival', 1);
                }
                if (activeLevel.id === 'bakery-morning' && effScale >= 0.45) {
                  advanceMedal(1);
                }
                emit({
                  type: 'perfect_landing',
                  family: 'precision',
                  isPerfect: true,
                  combo: stats.combo,
                  points: pts,
                  coins: trickCoins,
                  x,
                  y: supportY + 0.95,
                  z,
                  label: `+${pts} PERFECT LANDING!`
                });
              }
            } else {
              const mashTrickMult = isRepeatEmptyFlat
                ? 0.22
                : !isAuthoredLaunch && mashActive
                  ? 0.25
                  : 1.0;
              const banked = Math.max(5, Math.round(baseRawBanked * effScale * mashTrickMult));
              // Safe zero-risk flat-road taps stay capped at 4x combo ceiling (3x on repeat empty flat hops); authored big air scales to full 8x Flow!
              const trickComboCap = isAuthoredLaunch ? MAX_COMBO : isRepeatEmptyFlat ? 3 : 4;
              registerAction(
                'aerial',
                !isRepeatEmptyFlat && mashTrickMult >= 1 && effScale >= 0.45,
                isRepeatEmptyFlat ? 0 : effScale * mashTrickMult,
                trickComboCap
              );
              const effCombo = Math.min(stats.combo, trickComboCap);
              const pts = Math.round(banked * effCombo * speedPaceScale() * scoreBoostMult(false));
              const trickCoins =
                !isRepeatEmptyFlat && mashTrickMult >= 1 && effScale >= 0.45
                  ? Math.max(1, Math.round((baseRawBanked / 35) * effScale))
                  : 0;
              addScore(pts);
              if (trickCoins > 0) addLedgerCoins('skill', trickCoins);
              addBoostCharge(isRepeatEmptyFlat ? 0.02 : 0.14 * effScale * mashTrickMult);
              if (!isRepeatEmptyFlat && activeLevel.id === 'bakery-morning' && effScale >= 0.45) {
                advanceMedal(1);
              }
              emit({
                type: 'trick_land',
                combo: effCombo,
                points: pts,
                coins: trickCoins,
                x,
                y: supportY + 0.9,
                z,
                label: `+${pts} CLEAN LANDING!`
              });
            }
          } else {
            activeTrickKind = 'none';
            trickRoll = 0;
            trickPitch = 0;
            trickYaw = 0;
          }

          // S4 Carnival: Bank Firework Aerial Chain bonus on clean touchdown!
          if (!sloppyLanding && fireworkChain > 0) {
            const fwBonus = Math.round(120 * fireworkChain * stats.combo * scoreBoostMult(false));
            addScore(fwBonus);
          }

          // Resolve armed Perfect Pump on touchdown!
          if (!sloppyLanding && !mashActive && perfectPumpArmed) {
            perfectPumpArmed = false;
            perfectPumpCooldown = 0.65;
            perfectPumpSurgeTimer = 0.35;
            perfectPumpSurgeSpeed = 2.4 * modifiers.pumpSurgeBonus;
            const pumpAuthored =
              launchedFromRampOrSpring || pogoBouncedThisJump || stompBouncedThisJump;
            const pumpScale = consumePumpDiminishingFactor(pumpAuthored);
            const pumpEff = pumpScale * (curbHugTime > 0.55 ? 0.25 : 1.0);
            const pumpComboCap = pumpAuthored ? MAX_COMBO : 3;
            registerAction('precision', pumpEff >= 0.45 && (pumpAuthored || !doubleHopUsed), pumpEff, pumpComboCap);
            const pumpPts = Math.round(
              160 * pumpEff * Math.min(stats.combo, pumpComboCap) * speedPaceScale() * scoreBoostMult(true)
            );
            addScore(pumpPts);
            const pumpCoins =
              pumpEff >= 0.45 ? addLedgerCoins('skill', Math.max(1, Math.round(3 * pumpEff))) : 0;
            addBoostCharge(0.08 * pumpEff);
            if (modifiers.shieldPerfectCreditSec > 0 && pumpEff >= 0.45) {
              creditShieldSkillBoost(modifiers.shieldPerfectCreditSec);
            }
            // Drivetrain L3 milestone perk: Perfect Pump extends active boost by +0.20s once!
            if (
              stats.boostActive > 0 &&
              modifiers.boostPumpExtendSec > 0 &&
              !boostPumpExtendedThisBoost
            ) {
              stats.boostActive += modifiers.boostPumpExtendSec;
              boostPumpExtendedThisBoost = true;
            }
            if (pumpEff >= 0.45 && pumpAuthored) {
              creditOverdrivePip('pp:' + flightId);
              advanceEndlessContract('carnival', 1);
            }
            emit({
              type: 'perfect_pump',
              family: 'precision',
              isPerfect: true,
              combo: stats.combo,
              points: pumpPts,
              coins: pumpCoins,
              x,
              y: supportY + 0.35,
              z,
              label: `+${pumpPts} PERFECT PUMP!`
            });
          }

          // Landing-verified empty flat-road hop tracking (closes held-trick & slow periodic blind scripts!)
          const hadFlightCourseInteraction =
            jumpHadCourseInteraction ||
            launchedFromRampOrSpring ||
            pendingObsCleanHopIds.size > 0 ||
            pogoBouncedThisJump ||
            stompBouncedThisJump ||
            pickedUpAirCollectibleThisJump ||
            supportY > 0.2;
          if (
            jumpStartedFromGround &&
            supportY <= 0.05 &&
            !enemyDirector.boss.active &&
            !hadFlightCourseInteraction &&
            jumpFlaggedEmptyOnTakeoff
          ) {
            runEmptyGroundHops++;
            if (elapsed - lastEmptyFlatHopTime <= 2.2) {
              consecutiveEmptyFlatHops++;
            } else {
              consecutiveEmptyFlatHops = 1;
            }
            lastEmptyFlatHopTime = elapsed;
            let addWaste = 0;
            if (consecutiveEmptyFlatHops >= 2) {
              addWaste += 0.45 * Math.min(3, consecutiveEmptyFlatHops - 1);
            }
            // Only apply extra cumulative empty-hop penalty on rapid (<= 2.2s) consecutive empty hops or >= 11 total
            // so isolated 3-4s rhythmic bunny-hops never falsely escalate into a spam streak!
            if (runEmptyGroundHops >= 6 && (consecutiveEmptyFlatHops >= 2 || runEmptyGroundHops >= 11)) {
              addWaste += 0.35 * Math.min(4, runEmptyGroundHops - 5);
            }
            if (addWaste > 0) {
              recordWastedPress(addWaste);
            }
          } else if (hadFlightCourseInteraction || !jumpFlaggedEmptyOnTakeoff) {
            consecutiveEmptyFlatHops = 0;
          }

          // Reset per-flight state cleanly on touchdown
          styleHoldActive = false;
          styleHoldAge = 0;
          perfectWindowActive = false;
          perfectLandingArmed = false;
          perfectPumpArmed = false;
          perfectPumpUsedThisFlight = false;
          completedTricksInFlight = 0;
          lastCompletedTrickKind = 'none';
          trickChainCount = 0;
          stats.trickChainCount = 0;
          pogoChain = 0;
          stats.pogoChain = 0;
          fireworkChain = 0;
          stats.fireworkChain = 0;
          pogoBouncedThisJump = false;
          stompBouncedThisJump = false;
          clearedObstacleThisJump = false;
          pickedUpAirCollectibleThisJump = false;
          jumpHadCourseInteraction = false;
          passedCenteredHoopThisJump = false;
          jumpStartedFromGround = false;
          jumpFlaggedEmptyOnTakeoff = false;
          pogoInputBufferTimer = 0;

          emit({ type: 'land', x, y: supportY, z });

          if (carriedGroundRibbit && waveCooldown <= 0) {
            carriedGroundRibbit = false;
            waveAge = 0;
            waveCooldown = 1.45;
            emit({
              type: 'wave',
              combo: stats.combo,
              points: 0,
              x,
              y: supportY + 1.28,
              z,
              label: 'RIBBIT!'
            });
          } else {
            carriedGroundRibbit = false;
          }

          if (jumpBufferTimer > 0) {
            jumpState = 'crouch';
            crouchTimer = CROUCH_DURATION;
            jumpReasonAtPress = jumpReasonAtPress || hasNearbyJumpReason();
            jumpBufferTimer = 0;
            recordTutorialUse('jump');
          } else {
            jumpReasonAtPress = false;
          }
        }
      }
    }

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
      jumpPitch += (onRampPitch - jumpPitch) * (1 - Math.exp(-16.0 * dt));
      if (Math.abs(jumpPitch) < 0.001 && onRampPitch === 0) jumpPitch = 0;
    }

    // 8. Authored Course Ahead & Endless Theme Blending
    courseAuthority.ensureCourseAhead(
      z,
      activeLevel.id,
      activeGoalDistance,
      enemyDirector.boss.active,
      stats.endlessTour,
      courseRng,
      courseSpawner
    );
    updateActiveTheme();

    // 9. Basket Magnet pull + Collectible pickup checks + S1 Croissant Lines + Magnet L2/L3 perks
    const riderCenterY = jumpY + 0.68;
    const magnetR = modifiers.magnetRadius;
    for (let i = 0; i < collectibles.length; i++) {
      const c = collectibles[i];
      if (c.collected) continue;

      if (magnetR > 0) {
        const effectiveMagnetR = c.kind === 'croissant' ? Math.min(magnetR, 1.45) : magnetR;
        const dxm = x - c.x;
        const dym = riderCenterY - c.y;
        const dzm = z + 0.25 - c.z;
        if (Math.abs(dym) < 1.05) {
          const distM = Math.hypot(dxm, dym, dzm);
          if (distM > 0.05 && distM < effectiveMagnetR) {
            const pullRate = 12.5 * dt * (1.25 - distM / (effectiveMagnetR * 1.4));
            const frac = Math.min(1, pullRate / distM);
            c.x += dxm * frac;
            c.y += dym * frac;
            c.z += dzm * frac;
          }
        }
      }

      if (
        Math.abs(c.z - z) < 0.96 &&
        Math.abs(c.x - x) < 0.78 &&
        Math.abs(c.y - riderCenterY) < 0.98
      ) {
        c.collected = true;
        c.collectAge = 0.001;
        if (jumpState === 'airborne' && c.y >= 1.15) {
          pickedUpAirCollectibleThisJump = true;
          jumpHadCourseInteraction = true;
          consecutiveEmptyFlatHops = 0;
        }
        registerAction('collection', false);
        if (c.kind === 'apple') {
          stats.apples++;
          const pts = 35 * Math.min(stats.combo, 4);
          addScore(pts);
          const gained = addLedgerCoins('pickup', 3);
          addBoostCharge(0.032);

          // Magnet L2 milestone perk: +0.05 boost charge per 4 linked apples within 20m!
          if (appleStreakCount > 0 && z - lastAppleZ > 20.0) {
            appleStreakCount = 0;
          }
          appleStreakZs[appleStreakCount % 4] = z;
          appleStreakCount++;
          lastAppleZ = z;
          if (appleStreakCount >= 4) {
            const oldestZ = appleStreakZs[(appleStreakCount - 4) % 4];
            if (z - oldestZ <= 20.0 && modifiers.appleStreakCharge > 0) {
              addBoostCharge(modifiers.appleStreakCharge);
            }
            appleStreakCount = 0;
          }

          emit({
            type: 'apple',
            combo: stats.combo,
            points: pts,
            coins: gained,
            x: c.x,
            y: c.y,
            z: c.z,
            label: stats.combo > 1 ? `+${pts} x${stats.combo}` : `+${pts}`
          });
        } else {
          stats.croissants++;
          const pts = 160 * Math.min(stats.combo, 5);
          addScore(pts);
          const gained = addLedgerCoins('pickup', 9);
          addBoostCharge(0.10);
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
            coins: gained,
            x: c.x,
            y: c.y,
            z: c.z,
            label: healed ? 'CROISSANT +HEART!' : `+${pts} CROISSANT!`
          });
        }

        // S1 Bakery Golden Croissant Line tracking (and Magnet L3 fruitArcCharge!)
        if (c.lineId !== undefined && c.lineLength && c.lineLength > 0) {
          const nextCnt = (lineCollectedCounts.get(c.lineId) ?? 0) + 1;
          lineCollectedCounts.set(c.lineId, nextCnt);
          if (nextCnt === c.lineLength) {
            spawnCollectible(
              'croissant',
              clamp(x, -1.65, 1.65),
              Math.max(0.82, jumpY + 0.55),
              z + 11.0
            );
            const linePts = Math.round(250 * scoreBoostMult(false));
            addScore(linePts);
            const lineCoins = addLedgerCoins('skill', 4);
            if (modifiers.fruitArcCharge > 0) {
              addBoostCharge(modifiers.fruitArcCharge);
            }
            advanceEndlessContract('morning', 1);
            emit({
              type: 'croissant_line',
              family: 'route',
              combo: stats.combo,
              points: linePts,
              coins: lineCoins,
              x,
              y: jumpY + 1.0,
              z,
              label: `+${linePts} CROISSANT LINE!`
            });
          }
        }
      }
    }

    // 10. Close-proximity natural pigeon takeoff
    for (let i = 0; i < pigeons.length; i++) {
      const p = pigeons[i];
      if (!p.startled && p.z - z < 2.6 && p.z - z > -1.0 && Math.abs(p.x - x) < 1.85) {
        p.startled = true;
        p.startleTime = elapsed;
      }
    }

    // 11. Obstacle collisions (SINGLE resolved outcome + Hydroplane Skim + Escalating Bash + Razor Near-Miss!)
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (obs.kind === 'ramp' || obs.kind === 'bridge') continue;
      if (obs.hit || obs.cleared) continue;

      const dx = Math.abs(obs.x - x);
      const dz = Math.abs(obs.z - z);
      const overlapX = dx < obs.radiusX + BIKE_HALF_X;
      const overlapZ = dz < obs.radiusZ + BIKE_HALF_Z;

      if (obs.kind === 'spring') {
        if (overlapX && overlapZ && jumpY < 0.52) {
          obs.cleared = true;
          obs.hit = true;
          flightId++;
          jumpState = 'airborne';
          jumpReasonAtPress = false;
          doubleHopUsed = false;
          doubleHopQueued = false;
          pendingAirJumpEdge = false;
          trickBufferTimer = 0;
          launchedFromRampOrSpring = true;
          clearedObstacleThisJump = true;
          jumpHadCourseInteraction = true;
          passedCenteredHoopThisJump = false;
          consecutiveEmptyFlatHops = 0;
          perfectPumpUsedThisFlight = false;
          perfectPumpArmed = false;
          jumpStartY = 0.30;
          jumpCutApplied = false;
          jumpY = Math.max(jumpY, 0.30);
          jumpVy = 8.65 * (1 + (modifiers.jumpMultiplier - 1) * 0.25);
          squash = 0.20;
          squashVel = -0.35;
          jumpPitch = -0.32;
          // Passive launch pads are launchers, not finished stunts: keep combo alive without solo-igniting x8 Flow!
          registerAction('aerial', false);
          const springCombo = Math.min(stats.combo, 4);
          const pts = Math.round(110 * springCombo * speedPaceScale() * scoreBoostMult(false));
          addScore(pts);
          addLedgerCoins('skill', 4);
          addBoostCharge(0.12);
          incrementFireworkChain(obs.x, 0.55, obs.z);
          emit({
            type: 'spring_bounce',
            family: 'route',
            combo: springCombo,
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
        if (overlapX && overlapZ && jumpY < 0.36) {
          obs.cleared = true;
          obs.hit = true;
          speedPadTimer = 1.1;
          registerAction('route', false);
          const pts = Math.round(
            180 * Math.min(stats.combo, 4) * speedPaceScale() * scoreBoostMult(false)
          );
          addScore(pts);
          addLedgerCoins('skill', 4);
          addBoostCharge(0.20);
          emit({
            type: 'speed_pad',
            family: 'route',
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
        const rcY = jumpY + 0.68;
        if (!obs.cleared && dz < 1.25 && dx < obs.radiusX + 0.14 && rcY >= ringY - 0.68 && rcY <= ringY + 1.15) {
          obs.cleared = true;
          obs.hit = true;
          clearedObstacleThisJump = true;
          jumpHadCourseInteraction = true;
          consecutiveEmptyFlatHops = 0;
          const isCentered = dx <= 0.55;
          const authoredAerial =
            launchedFromRampOrSpring || pogoBouncedThisJump || stompBouncedThisJump || !doubleHopUsed;
          const styledFlight =
            activeTrickKind !== 'none' ||
            styleHoldActive ||
            completedTricksInFlight > 0 ||
            pogoBouncedThisJump ||
            stompBouncedThisJump;
          let baseRingPts: number;
          let effCombo: number;
          if (styledFlight && authoredAerial) {
            registerAction('aerial', true, 1.0, MAX_COMBO);
            baseRingPts = isCentered ? 440 : 280;
            effCombo = stats.combo;
            if (isCentered) {
              recordMasteryMarker('sky_hoop');
            }
          } else if (!styledFlight) {
            // Hands-free hoop coast: sustains combo timer without solo-igniting x8 Flow;
            // completing a trick later in THIS same flight still awards 'sky_hoop' mastery!
            registerAction('aerial', false);
            baseRingPts = authoredAerial ? (isCentered ? 320 : 220) : (isCentered ? 220 : 160);
            effCombo = Math.min(stats.combo, 4);
            if (isCentered && authoredAerial) {
              passedCenteredHoopThisJump = true;
            }
          } else {
            registerAction('aerial', true, 0.6, NORMAL_MAX_COMBO);
            baseRingPts = isCentered ? 260 : 180;
            effCombo = Math.min(stats.combo, NORMAL_MAX_COMBO);
          }
          const pts = Math.round(baseRingPts * effCombo * speedPaceScale() * scoreBoostMult(false));
          addScore(pts);
          const gained = addLedgerCoins('skill', isCentered ? 12 : 8);
          addBoostCharge(0.20);
          if (activeLevel.id === 'bakery-morning') {
            advanceMedal(1);
          }
          advanceEndlessContract('morning', 1);
          incrementFireworkChain(obs.x, ringY, obs.z);
          emit({
            type: 'ring_through',
            family: 'route',
            combo: effCombo,
            points: pts,
            coins: gained,
            x: obs.x,
            y: ringY,
            z: obs.z,
            label: `+${pts} SKY HOOP!`
          });
        }
        continue;
      }

      if (obs.kind === 'puddle') {
        if (overlapX && overlapZ) {
          if (jumpY < 0.14) {
            const canHydroSkim =
              ((stats.carveCharge >= 0.25 && Math.abs(vx) >= 1.5) || stats.boostActive > 0) &&
              curbHugTime < 0.15 &&
              wobbleTimer <= 0;
            if (canHydroSkim) {
              obs.hit = true;
              obs.cleared = true;
              skimTimer = 0.50;
              stats.skimTimer = 0.50;
              skimSurgeTimer = 0.32;
              const skimScale = consumeDiminishingFactor(recentSkimTimes, 6.0);
              const mashSkimMult = mashActive ? 0.25 : 1.0;
              registerAction('precision', !mashActive && skimScale >= 0.45, skimScale * mashSkimMult);
              const pts = Math.round(
                230 * skimScale * mashSkimMult * stats.combo * speedPaceScale() * scoreBoostMult(true)
              );
              addScore(pts);
              const gained =
                !mashActive && skimScale >= 0.45
                  ? addLedgerCoins('skill', Math.max(1, Math.round(4 * skimScale)))
                  : 0;
              addBoostCharge(0.10 * skimScale * mashSkimMult);
              recordMasteryMarker('hydroplane_skim');
              if (!mashActive && skimScale >= 0.45) {
                creditOverdrivePip('sk:' + obs.id);
              }
              if (!mashActive && activeLevel.id === 'rainy-twilight' && skimScale >= 0.45) {
                advanceMedal(1);
              }
              if (!mashActive && skimScale >= 0.45) {
                advanceEndlessContract('rainy', 1);
              }
              emit({
                type: 'hydroplane_skim',
                family: 'precision',
                combo: stats.combo,
                points: pts,
                coins: gained,
                x,
                y: 0.14,
                z: obs.z,
                label: `+${pts} HYDRO SKIM!`
              });
            } else {
              obs.hit = true;
              obs.cleared = true;
              puddleSlowTimer = 0.65;
              emit({
                type: 'puddle_splash',
                x,
                y: 0.05,
                z: obs.z,
                label: 'SPLASH!'
              });
            }
          } else {
            obs.cleared = true;
            clearedObstacleThisJump = true;
            const hopScale = consumeDiminishingFactor(recentCleanHopTimes, 6.0);
            const mashHopMult = mashActive ? 0.25 : 1.0;
            registerAction('precision', !mashActive && hopScale >= 0.45, hopScale * mashHopMult, 3);
            const pts = Math.max(5, Math.round(115 * hopScale * mashHopMult)) * Math.min(stats.combo, 3);
            addScore(pts);
            if (!mashActive && hopScale >= 0.45) addLedgerCoins('skill', Math.max(1, Math.round(3 * hopScale)));
            addBoostCharge(0.08 * hopScale * mashHopMult);
            if (activeLevel.id === 'rainy-twilight' && !mashActive && hopScale >= 0.45) {
              advanceMedal(1);
            }
            emit({
              type: 'clean_hop',
              family: 'precision',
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

      // Solid hazards: crate / barrel / bistro sign / bakery cart
      if (overlapX && overlapZ) {
        // Astra P1.1: Require real vertical contact (< obs.height + 0.25) AND never bash crates underneath an elevated bridge deck!
        const onElevatedDeckAboveObs = supportedBridge !== null && supportY > obs.height + 0.1;
        const verticalOverlap = jumpY < obs.height + 0.25 && !onElevatedDeckAboveObs;
        if (stats.boostActive > 0 && obs.kind !== 'cart' && verticalOverlap) {
          pendingObsCleanHopIds.delete(obs.id);
          obs.hit = true;
          obs.cleared = true;
          obs.hitKind = 'bash';
          obs.hitAge = 0.001;
          obs.hitVz = vz * 1.25;
          obs.hitVx = (obs.x >= x ? 1 : -1) * 3.2;
          obs.hitVy = 4.2;

          bashChain = Math.min(5, bashChain + 1);
          stats.bashChain = bashChain;
          consecutiveEmptyFlatHops = 0;
          if (jumpState === 'airborne') jumpHadCourseInteraction = true;
          const pts = Math.round(80 * bashChain * (mashActive ? 0.25 : 1.0));
          addScore(pts);
          addLedgerCoins('skill', mashActive ? 1 : 2);

          // Escalating hit-stop 33/42/50/58ms capped at 180ms total per boost!
          const rawStop =
            bashChain === 1 ? 0.033 : bashChain === 2 ? 0.042 : bashChain === 3 ? 0.050 : 0.058;
          const availStop = Math.max(0, 0.180 - bashHitStopUsed);
          const appliedStop = Math.min(rawStop, availStop);
          if (appliedStop > 0) {
            bashHitStopUsed += appliedStop;
            hitStopTimer = Math.max(hitStopTimer, appliedStop);
          }

          // Extend active boost +0.12s up to +0.36s max (NO boost charge or Flow credit!)
          if (bashExtendUsed < 0.36) {
            const ext = Math.min(0.12, 0.36 - bashExtendUsed);
            bashExtendUsed += ext;
            stats.boostActive += ext;
          }
          // Drivetrain L2 milestone perk: reduces boostRecovery by 0.10s once per boost!
          bashRecoveryRefundedThisBoost = true;

          emit({
            type: 'boost_bash',
            chain: bashChain,
            points: pts,
            coins: mashActive ? 1 : 2,
            x: obs.x,
            y: obs.height * 0.6,
            z: obs.z,
            label: bashChain > 1 ? `SMASH ×${bashChain}!` : 'SMASH!'
          });
        } else if (jumpY < obs.height * 0.72 && !pendingObsCleanHopIds.has(obs.id)) {
          pendingObsCleanHopIds.delete(obs.id);
          obs.hit = true;
          obs.cleared = true;
          obs.hitKind = 'bonk';
          obs.hitAge = 0.001;
          if (triggerDamage(obs.x, obs.height * 0.6, obs.z, 'BONK!')) {
            triggeredGameOverThisStep = true;
          }
        } else {
          // Opus P1-a: Defer clean_hop until rider passes behind the obstacle (z > obs.z + obs.radiusZ + 0.35)
          // so descending Pogo Bounce can cleanly land on crates & barrels!
          pendingObsCleanHopIds.add(obs.id);
        }
      } else if (pendingObsCleanHopIds.has(obs.id) && z > obs.z + obs.radiusZ + 0.35) {
        pendingObsCleanHopIds.delete(obs.id);
        obs.cleared = true;
        clearedObstacleThisJump = true;
        jumpHadCourseInteraction = true;
        consecutiveEmptyFlatHops = 0;
        const hopScale = consumeDiminishingFactor(recentCleanHopTimes, 6.0);
        const mashHopMult = mashActive ? 0.25 : 1.0;
        registerAction('precision', !mashActive && hopScale >= 0.45, hopScale * mashHopMult, 3);
        const pts = Math.max(5, Math.round(120 * hopScale * mashHopMult)) * Math.min(stats.combo, 3);
        addScore(pts);
        if (!mashActive && hopScale >= 0.45) addLedgerCoins('skill', Math.max(1, Math.round(3 * hopScale)));
        addBoostCharge(0.09 * hopScale * mashHopMult);
        if (activeLevel.id === 'rainy-twilight' && !mashActive && hopScale >= 0.45) {
          advanceMedal(1);
        }
        emit({
          type: 'clean_hop',
          family: 'precision',
          combo: stats.combo,
          points: pts,
          x,
          y: jumpY + 0.65,
          z: obs.z,
          label: `+${pts} CLEAN HOP!`
        });
      } else if (z > obs.z + obs.radiusZ * 0.45 && z < obs.z + obs.radiusZ + 1.8) {
        const latGap = dx - (obs.radiusX + BIKE_HALF_X);
        // Physical lateral near-miss: rider must actually pass beside the obstacle (not flying high over it!)
        // and be actively steering/maneuvering (never passive idle credit!).
        if (
          latGap >= 0 &&
          latGap <= 0.45 &&
          jumpY < obs.height + 0.15 &&
          (timeSinceSteer < 1.6 || Math.abs(vx) > 0.35) &&
          wobbleTimer <= 0 &&
          hitSlowTimer <= 0
        ) {
          const isRazor = latGap < 0.18;
          obs.cleared = true;
          if (isRazor && jumpState === 'airborne') jumpHadCourseInteraction = true;
          const nmScale = consumeDiminishingFactor(recentNearMissTimes, 6.0);
          const mashNmMult = mashActive ? 0.25 : 1.0;
          registerAction('precision', !mashActive && nmScale >= 0.45, nmScale * mashNmMult);
          const basePts = isRazor ? 320 : 160;
          const pts = Math.round(basePts * nmScale * mashNmMult * stats.combo * scoreBoostMult(true));
          addScore(pts);
          const coins = isRazor ? 5 : 3;
          const gained =
            !mashActive && nmScale >= 0.45
              ? addLedgerCoins('skill', Math.max(1, Math.round(coins * nmScale)))
              : 0;
          addBoostCharge((isRazor ? 0.13 : 0.09) * nmScale * mashNmMult);
          if (isRazor) {
            recordMasteryMarker('razor_near_miss');
            if (!mashActive && nmScale >= 0.45) creditOverdrivePip('rz:' + obs.id);
          }
          emit({
            type: 'near_miss',
            family: 'precision',
            isRazor,
            tier: isRazor ? 2 : 1,
            combo: stats.combo,
            points: pts,
            coins: gained,
            x,
            y: jumpY + 0.85,
            z,
            label: isRazor ? `+${pts} RAZOR!` : `+${pts} CLOSE CALL!`
          });
        } else if (z > obs.z + obs.radiusZ + 0.9) {
          obs.cleared = true;
        }
      }
    }

    // 12. Enemies & 3-Phase Baron Bullfrog Pursuit (pre-allocated zero-GC context!)
    enemyStepCtx.dt = dt;
    enemyStepCtx.elapsed = elapsed;
    enemyStepCtx.levelId = activeLevel.id;
    enemyStepCtx.bikeX = x;
    enemyStepCtx.bikeZ = z;
    enemyStepCtx.bikeVz = vz;
    enemyStepCtx.bikeVx = vx;
    enemyStepCtx.jumpY = jumpY;
    enemyStepCtx.jumpVy = jumpVy;
    enemyStepCtx.boostActive = stats.boostActive;
    enemyStepCtx.invulnTimer = stats.invulnTimer;
    enemyStepCtx.goalDistance = activeGoalDistance;
    enemyStepCtx.hasBoss = activeLevel.hasBoss;
    enemyStepCtx.bellWaveRadius = bellWaveActive ? bellWaveRadius : 0;
    enemyStepCtx.bellWaveActive = bellWaveActive;
    enemyStepCtx.bellStunDuration = modifiers.bellStunDuration;
    enemyStepCtx.endlessTour = stats.endlessTour;
    enemyStepCtx.isTouchInput = Boolean(input.isTouchInput);
    enemyStepCtx.bellTier = upgrades.levels.bell;
    enemyStepCtx.bellSerial = bellSerial;
    enemyStepCtx.bellFreshEdge = bellFreshEdgeActive;
    enemyStepCtx.boostFreshEdge = boostFreshEdgeActive;
    enemyStepCtx.perfectBellCooldownRefund = modifiers.perfectBellCooldownRefund;
    enemyStepCtx.perfectBellBonusPulse = modifiers.perfectBellBonusPulse;

    enemyDirector.step(
      enemyStepCtx,
      activeLevel.enabledEnemies,
      stats.distance,
      activeLevel.id === 'endless',
      courseAuthority,
      enemyRng,
      enemyCallbacks
    );

    if (!draftProgressUpdatedThisTick && (stats.draftCharge ?? 0) > 0) {
      stats.draftCharge = Math.max(0, (stats.draftCharge ?? 0) - dt * 2.5);
    }

    if (enemyDirector.boss.defeated && stats.bossOutcome !== 'defeated') {
      stats.bossOutcome = 'defeated';
    }

    pruneOldItems(dt);
    updatePredictedLanding();

    // 13. Expressive game-driven FrogActionState (including Style Hold, Flow Intensity, Deep Carve Lean!)
    const stroke2 = crankAngle * 2;
    const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + 0.3);
    const crouchNorm = jumpState === 'crouch' ? clamp(1 - crouchTimer / CROUCH_DURATION, 0, 1) : 0;

    const bellFlick =
      bellAnimAge < 0.55
        ? Math.max(pulseBellCurve(bellAnimAge, 0.06, 0.075), pulseBellCurve(bellAnimAge, 0.24, 0.075))
        : 0;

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
    const speedNorm = clamp((speed - 5.5) / 11.0, 0, 1);
    const trickPhase =
      activeTrickKind !== 'none' && trickDuration > 0 ? clamp(trickAge / trickDuration, 0, 1) : 0;
    const flowIntensity = !stats.flowActive
      ? 0
      : overdriveActive || stats.combo >= 8
        ? 1.0
        : stats.combo === 7
          ? 0.68
          : 0.35;

    frogAction.bodyBob =
      (grounded ? 0.015 * Math.sin(stroke2 - 0.35) + 0.004 * Math.cos(crankAngle) : 0.004) +
      0.0025 * (breath - 0.5) -
      0.042 * crouchNorm;
    frogAction.bodyPitch =
      0.016 * Math.cos(stroke2) * (grounded ? 1 : 0.2) +
      0.11 * crouchNorm +
      0.12 * boostBlend -
      0.06 * clamp(jumpVy / jumpLaunchVy, -0.5, 1.0) +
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
      clamp(-roll * 0.45, -0.18, 0.18) -
      0.05 * puffAnticipate +
      0.16 * throatPuff -
      0.09 * waveBlend;
    frogAction.blink = clamp(Math.max(baseBlink, hitSquint), 0, 1);
    frogAction.throatPuff = throatPuff;
    frogAction.puffAnticipate = puffAnticipate;
    frogAction.waveBlend = waveBlend;
    frogAction.waveAnticipate = waveAnticipate;
    frogAction.waveOsc = waveOsc;
    frogAction.waveWristOsc = waveWristOsc;
    frogAction.bellFlick = bellFlick;

    // Optional gameplay pose channels for src/frog.ts & src/bike.ts
    frogAction.tuck = clamp(boostBlend * 0.9 + speedNorm * 0.25 + (carveSurgeTimer > 0 ? 0.35 : 0), 0, 1);
    frogAction.trick = activeTrickKind !== 'none' ? 1.0 : 0.0;
    frogAction.trickKind = activeTrickKind;
    frogAction.trickPhase = trickPhase;
    frogAction.brace = clamp(crouchNorm * 0.8 + stats.hitFlash * 0.9 + (squash < -0.12 ? -squash * 2.5 : 0), 0, 1);
    frogAction.cheer = flowIntensity > 0 ? lerp(0.45, 1.0, flowIntensity) : 0;
    frogAction.panic = clamp((wobbleTimer / 0.45) * 0.85 + stats.hitFlash * 0.75, 0, 1);
    frogAction.speedNorm = speedNorm;
    frogAction.jumpVy = jumpVy;
    frogAction.styleHold = styleHoldActive ? 1.0 : 0.0;
    frogAction.flowIntensity = flowIntensity;
    frogAction.carveLeanTier = carveTier;

    // Onboarding determinism: advance Stage 1 contextual prompt inside fixed 120Hz step!
    updateOnboardingPrompt(dt);

    // 14. Check Game Over, Overtime Circuit, and Campaign Victory
    if (triggeredGameOverThisStep) {
      phase = 'gameover';
      commitRunProgress(false);
      emit({
        type: 'gameover',
        points: stats.score,
        x,
        y: jumpY + 0.9,
        z
      });
    } else if (activeGoalDistance > 0 && stats.distance >= activeGoalDistance) {
      if (activeLevel.hasBoss && !enemyDirector.boss.defeated) {
        if (!enemyDirector.boss.overtime) {
          // Trigger Overtime Circuit ONCE (+160m)!
          activeGoalDistance += BOSS_OVERTIME_EXTENSION;
          stats.bossOutcome = 'overtime';
          enemyDirector.triggerBossOvertime(emit);
        } else {
          // Overtime expired without defeating Baron Bullfrog -> escaped! Fail with retryFromBoss!
          enemyDirector.boss.active = false;
          stats.bossOutcome = 'escaped';
          phase = 'gameover';
          commitRunProgress(false);
          emit({
            type: 'gameover',
            points: stats.score,
            x,
            y: jumpY + 0.9,
            z,
            label: 'BARON ESCAPED!'
          });
        }
      } else {
        triggerVictory();
      }
    }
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
      }
    },
    resume() {
      if (phase === 'paused') {
        phase = 'playing';
        prevJumpPressed = false;
        prevBellPressed = false;
        prevBoostPressed = false;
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
        prevBoostPressed = false;
        prevWavePressed = false;
        snapshot.phase = phase;
      }
    },
    restart() {
      resetRunState('playing');
    },
    returnToTitle() {
      garageFocusPart = null;
      resetRunState('title');
      stepTitle(0);
    },
    selectLevel(id: LevelId) {
      activeLevel = getLevelById(id);
      activeGoalDistance = activeLevel.goalDistance;
      copyThemeInto(activeLevel.theme, activeTheme);
      if (phase === 'levels' || phase === 'title' || phase === 'garage') {
        snapshot.level = activeLevel;
        snapshot.finishArchZ = activeGoalDistance > 0 ? activeGoalDistance : null;
        runStartHighScore = upgrades.levelBestScores[activeLevel.id] ?? 0;
        stats.highScore = runStartHighScore;
        stats.bestScore = runStartHighScore;
        stats.levelId = activeLevel.id;
        stats.goalDistance = activeGoalDistance;
        stats.levelClearBonus = computeClearBonus(upgrades, activeLevel.id, activeLevel.clearCoinBonus);
        stats.medalLabel = activeLevel.medalTitle;
        stats.medalTarget = activeLevel.medalTarget;
        syncSnapshotFields();
      } else {
        resetRunState('playing');
      }
    },
    openLevels() {
      garageFocusPart = null;
      clearWorldItems();
      if (phase !== 'levels') {
        resetRunState('levels');
        stepTitle(0);
      }
    },
    openGarage() {
      garageFocusPart = null;
      clearWorldItems();
      resetRunState('garage');
      stepGarage(0);
    },
    setGarageFocus(part: BikeUpgradeKey | 'frame' | null) {
      garageFocusPart = part;
      snapshot.garageFocusPart = garageFocusPart;
      snapshot.shieldVisualMode = computeShieldVisualMode();
    },
    retryFromBoss() {
      if (!activeLevel.hasBoss) {
        activeLevel = getLevelById('carnival-night');
      }
      const savedScore = reachedBossCheckpoint ? checkpointScore : 0;
      const savedApples = reachedBossCheckpoint ? checkpointApples : 0;
      const savedCroissants = reachedBossCheckpoint ? checkpointCroissants : 0;
      const savedPigeons = reachedBossCheckpoint ? checkpointPigeons : 0;
      const savedEnemies = reachedBossCheckpoint ? checkpointEnemies : 0;
      const savedMedal = reachedBossCheckpoint ? checkpointMedalProgress : 0;
      const savedCrashes = reachedBossCheckpoint ? checkpointCrashes : 0;
      const savedShieldBreaks = reachedBossCheckpoint ? checkpointShieldBreaks : 0;
      const savedWhiffs = reachedBossCheckpoint ? checkpointBellWhiffs : 0;
      const savedTrickFails = reachedBossCheckpoint ? checkpointTrickFails : 0;
      const savedGroundWaves = reachedBossCheckpoint ? checkpointGroundWaves : 0;
      const savedEmptyDoubleHops = reachedBossCheckpoint ? checkpointEmptyDoubleHops : 0;
      const savedEmptyGroundHops = reachedBossCheckpoint ? checkpointEmptyGroundHops : 0;
      const savedCurbHugSec = reachedBossCheckpoint ? checkpointCurbHugSec : 0;
      const savedActiveSteerSec = reachedBossCheckpoint ? checkpointActiveSteerSec : 0;
      const savedFullSteerSec = reachedBossCheckpoint ? checkpointFullSteerSec : 0;
      const savedMaxAbsX = reachedBossCheckpoint ? checkpointMaxAbsX : 0;
      const savedPulseBotDetected = reachedBossCheckpoint ? checkpointPulseBotDetected : false;
      const savedMetronomeFlips = reachedBossCheckpoint ? checkpointMetronomeFlips : 0;
      const savedJumpMetronomeCount = reachedBossCheckpoint ? checkpointJumpMetronomeCount : 0;
      const savedCleanBellStuns = reachedBossCheckpoint ? checkpointCleanBellStuns : 0;
      const savedMashViolationSec = reachedBossCheckpoint ? checkpointMashViolationSec : 0;
      const savedRoutes = reachedBossCheckpoint ? checkpointCompletedRouteIds.slice() : [];
      const savedMastery = reachedBossCheckpoint ? checkpointMasteryMarkerIds.slice() : [];
      const savedSplits = reachedBossCheckpoint ? checkpointRunSplits.slice() : [];
      const savedSplitIdx = reachedBossCheckpoint ? checkpointNextSplitIndex : 0;
      const savedPaceClock = reachedBossCheckpoint ? checkpointTrickPaceClock : 0;
      const savedLedger = reachedBossCheckpoint ? { ...checkpointLedger } : null;
      // Astra P0.3: Preserve high-water persisted coin total across retries so checkpoint coins are NEVER duplicated!
      const persistedBeforeRetry = reachedBossCheckpoint
        ? Math.max(checkpointPersistedCoins, alreadyPersistedCoins, savedLedger?.totalAwarded ?? 0)
        : 0;

      resetRunState('playing');
      reachedBossCheckpoint = true;
      alreadyPersistedCoins = persistedBeforeRetry;
      checkpointPersistedCoins = persistedBeforeRetry;
      prevBankedAtRunStart = persistedBeforeRetry;
      lastCommittedNewlyBanked = 0;
      runCrashes = savedCrashes;
      runShieldBreaks = savedShieldBreaks;
      runBellWhiffs = savedWhiffs;
      runTrickFails = savedTrickFails;
      runGroundWaves = savedGroundWaves;
      runEmptyDoubleHops = savedEmptyDoubleHops;
      runEmptyGroundHops = savedEmptyGroundHops;
      runCurbHugSec = savedCurbHugSec;
      runActiveSteerSec = savedActiveSteerSec;
      runFullSteerSec = savedFullSteerSec;
      runMaxAbsX = savedMaxAbsX;
      runPulseBotDetected = savedPulseBotDetected;
      continuousFullSteerSec = 0;
      neutralSteerSec = 0;
      runMetronomeFlips = savedMetronomeFlips;
      runJumpMetronomeCount = savedJumpMetronomeCount;
      runCleanBellStuns = savedCleanBellStuns;
      steerFlipIntervals.fill(0);
      steerFlipCount = 0;
      lastSteerFlipSign = 0;
      lastSteerFlipTime = -1;
      lastSteerFlipX = 0;
      jumpEdgeIntervals.fill(0);
      jumpEdgeCount = 0;
      lastJumpEdgeTime = -1;
      trickEdgeOffsets.fill(0);
      trickEdgeCount = 0;
      trickEdgeRecordedThisPress = false;
      steerOnsetIntervals.fill(0);
      steerOnsetCount = 0;
      lastSteerOnsetTime = -99;
      steerNeutralSecForOnset = 99;
      prevSteerActiveForOnset = false;
      syncJumpSteerStreak = 0;
      jumpSyncedThisPress = false;
      pendingJumpEdgeClock = -1;
      pendingWaveEdgeClock = -1;
      pendingSteerOnsetClock = -1;
      prevSteerSegSign = 0;
      steerSegStartClock = 0;
      lastEndedSegSign = 0;
      lastEndedSegDur = 0;
      identSymmetricSegStreak = 0;
      pendingIdentSegTrigger = false;
      steerPairPhase = 0;
      steerPairFirstDur = 0;
      steerPairFirstSign = 0;
      prevPairSignedDiff = 0;
      prevPairHasSigned = false;
      pairDrift1 = 0;
      pairDrift2 = 0;
      pairDrift3 = 0;
      validPairCount = 0;
      symmetricPairStreak = 0;
      nearSymPairStreak = 0;
      altCancelPairStreak = 0;
      fourPairCancelStreak = 0;
      runMashViolationSec = savedMashViolationSec;
      if (
        runMashViolationSec >= 2.0 ||
        runPulseBotDetected ||
        runJumpMetronomeCount >= 2 ||
        (runJumpMetronomeCount >= 1 && runActiveSteerSec < 2.5)
      ) {
        mashActive = true;
        wastedPressCount = Math.max(wastedPressCount, 5.0);
        enforceMashCap();
      }
      consecutiveEmptyFlatHops = 0;
      lastEmptyFlatHopTime = -99;
      jumpReasonAtPress = false;
      stats.cleanRunEligible = (runCrashes + runShieldBreaks) <= 2;
      for (let i = 0; i < savedRoutes.length; i++) completedRouteIds.add(savedRoutes[i]);
      for (let i = 0; i < savedMastery.length; i++) masteryMarkerIds.add(savedMastery[i]);
      syncMasteryCount();
      for (let i = 0; i < savedSplits.length; i++) runSplits.push(savedSplits[i]);
      nextSplitIndex = savedSplitIdx;
      trickPaceClock = savedPaceClock;
      z = BOSS_RECOVERY_START_Z;
      stats.distance = BOSS_RECOVERY_START_Z;
      stats.score = savedScore;
      stats.apples = savedApples;
      stats.croissants = savedCroissants;
      stats.pigeonsFlushed = savedPigeons;
      stats.enemiesDefeated = savedEnemies;
      stats.medalProgress = savedMedal;
      if (savedLedger) {
        ledger.distanceCoins = savedLedger.distanceCoins;
        ledger.pickupCoins = savedLedger.pickupCoins;
        ledger.skillCoins = savedLedger.skillCoins;
        ledger.bossCoins = savedLedger.bossCoins;
        ledger.clearBonus = 0;
        ledger.totalAwarded =
          ledger.distanceCoins + ledger.pickupCoins + ledger.skillCoins + ledger.bossCoins;
        stats.coinsEarned = ledger.totalAwarded;
      }
      stats.boostCharge = BOOST_MIN_CHARGE;
      stats.stageIntroTimer = 0;
      clearWorldItems();
      courseAuthority.setWaveCursor(BOSS_RECOVERY_START_Z);
      enemyDirector.setSpawnCursor(BOSS_RECOVERY_START_Z + 40.0);
      courseAuthority.ensureCourseAhead(
        z,
        activeLevel.id,
        activeGoalDistance,
        false,
        1,
        courseRng,
        courseSpawner
      );
      syncSnapshotFields();
    },
    skipStageIntro() {
      stats.stageIntroTimer = 0;
    },
    setAutoBoostAccessibility(enabled: boolean) {
      autoBoostAccessibility = Boolean(enabled);
    },
    buyUpgrade(key: BikeUpgradeKey): boolean {
      const ok = applyUpgradePurchase(upgrades, key);
      if (!ok) return false;
      modifiers = computeBikeModifiers(upgrades.levels);
      stats.totalCoins = upgrades.coins;
      stats.maxHearts = modifiers.maxHearts;
      stats.hearts = modifiers.maxHearts;
      stats.shieldMaxCooldown = modifiers.shieldCooldown;
      stats.shieldReady = modifiers.shieldEnabled;
      stats.shieldCooldown = 0;
      stats.boostDuration = modifiers.boostDuration;
      stats.bellMaxCooldown = modifiers.bellCooldown;
      bellWaveTarget = modifiers.bellRadius;
      if (phase === 'garage') {
        bellPulse = 0.85;
        if (key === 'bell') {
          bellWaveActive = true;
          bellWaveAge = 0;
          bellWaveRadius = 0.6;
        } else if (key === 'armor') {
          shieldFlashTimer = 0.6;
        }
      }
      queueEvent({
        type: 'upgrade_buy',
        x,
        y: 1.0,
        z,
        label: key.toUpperCase()
      });
      syncSnapshotFields();
      return true;
    },
    selectPaint(id: BikePaintId): boolean {
      const wasOwned = upgrades.ownedPaints.includes(id);
      const ok = applyPaintPurchase(upgrades, id);
      if (!ok) return false;
      stats.totalCoins = upgrades.coins;
      if (!wasOwned) {
        queueEvent({
          type: 'upgrade_buy',
          x,
          y: 1.0,
          z,
          label: id.toUpperCase()
        });
      }
      syncSnapshotFields();
      return true;
    },
    grantCoins(amount: number) {
      applyGrantCoins(upgrades, amount);
      stats.totalCoins = upgrades.coins + (runCoinsCommitted ? 0 : stats.coinsEarned);
      syncSnapshotFields();
    },
    unlockAllLevels() {
      applyUnlockAllLevels(upgrades);
      syncSnapshotFields();
    },
    spawnTestEnemy(kind: EnemyKind, offsetZ = 15, targetX?: number) {
      if (phase !== 'playing') {
        resetRunState('playing');
      }
      enemyDirector.spawnTestEnemy(kind, x, z, enemyRng, offsetZ, targetX);
      syncSnapshotFields();
    },
    jumpToBoss() {
      if (!activeLevel.hasBoss) {
        activeLevel = getLevelById('carnival-night');
      }
      resetRunState('playing');
      reachedBossCheckpoint = true;
      z = BOSS_START_Z;
      stats.distance = BOSS_START_Z;
      stats.boostCharge = BOOST_MIN_CHARGE;
      stats.stageIntroTimer = 0;
      clearWorldItems();
      courseAuthority.setWaveCursor(BOSS_START_Z + 30);
      enemyDirector.activateBoss(activeGoalDistance, z, (ev) => queueEvent(ev));
      syncSnapshotFields();
    },
    completeLevelNow() {
      if (activeLevel.goalDistance <= 0) return;
      if (phase !== 'playing') {
        resetRunState('playing');
      }
      if (activeLevel.hasBoss) {
        enemyDirector.boss.defeated = true;
        enemyDirector.boss.active = false;
        enemyDirector.boss.hp = 0;
        stats.bossOutcome = 'defeated';
      }
      stats.distance = activeGoalDistance;
      z = activeGoalDistance;
      triggerVictory();
      syncSnapshotFields();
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

      events.length = 0;
      if (pendingEvents.length > 0) {
        for (let i = 0; i < pendingEvents.length; i++) {
          events.push(pendingEvents[i]);
        }
        pendingEvents.length = 0;
      }

      if (phase === 'title' || phase === 'levels') {
        stepTitle(dt);
      } else if (phase === 'garage') {
        stepGarage(dt);
      } else if (phase === 'playing') {
        // Capture rising-edge inputs ONCE per frame BEFORE hit-stop & substeps so presses are NEVER dropped!
        const jumpEdge = input.jumpPressed && !prevJumpPressed;
        const bellEdge = input.bellPressed && !prevBellPressed;
        const boostEdge = input.boostPressed && !prevBoostPressed;
        const waveEdge = input.wavePressed && !prevWavePressed;
        prevJumpPressed = input.jumpPressed;
        prevBellPressed = input.bellPressed;
        prevBoostPressed = input.boostPressed;
        prevWavePressed = input.wavePressed;

        if (jumpEdge) {
          freshJumpEdge = true;
          jumpBufferTimer = INPUT_BUFFER_TIME;
          if (jumpState === 'airborne') {
            pendingAirJumpEdge = true;
            pogoInputBufferTimer = INPUT_BUFFER_TIME;
          }
        }
        if (bellEdge) bellBufferTimer = INPUT_BUFFER_TIME;
        if (boostEdge) {
          freshBoostEdge = true;
          boostBufferTimer = INPUT_BUFFER_TIME;
        }
        if (waveEdge) {
          freshWaveEdge = true;
          trickBufferTimer = INPUT_BUFFER_TIME;
        }

        // Fixed 120Hz Physics Accumulator (max 6 substeps/frame, epsilon-safe across 30/60/120 Hz!)
        physicsAccum = Math.min(physicsAccum + dt, FIXED_DT * MAX_SUBSTEPS);
        let substeps = 0;
        while (physicsAccum + 1e-9 >= FIXED_DT && substeps < MAX_SUBSTEPS && phase === 'playing') {
          physicsAccum = Math.max(0, physicsAccum - FIXED_DT);
          stepPlayingFixed(FIXED_DT, input);
          substeps++;
        }

        // Persist tutorial flags if updated during Stage 1 without excessive writes
        const postPhase = phase as GamePhase;
        if (postPhase === 'gameover' || postPhase === 'victory') {
          updateOnboardingPrompt(0);
          saveUpgradeState(upgrades);
        }
        syncSnapshotFields();
      } else if (phase === 'victory') {
        stepVictory(dt);
      } else if (phase === 'gameover') {
        stepGameOver(dt);
      } else {
        snapshot.phase = phase;
      }

      return snapshot;
    }
  };
}
