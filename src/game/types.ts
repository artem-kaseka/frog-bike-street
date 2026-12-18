import type { BikeKinematics, FrogActionState } from '../timeline.ts';

/**
 * Shared game-state contracts for "Ribbit Ride" (Frog Bike Street).
 *
 * Coordinate convention (matching src/timeline.ts & src/street.ts):
 *   +Z = forward down the European cobblestone street
 *   +Y = up
 *   +X = rider's LEFT  (-X = rider's RIGHT)
 *   Cobblestone road spans x in [-2.95, +2.95]; drivable lane is x in [-2.35, +2.35].
 */

export const GAME_LANE_HALF_WIDTH = 2.35;
export const BOOST_MIN_CHARGE = 0.35;
export const MAX_HEARTS = 3;
export const MAX_COMBO = 8;
export const COMBO_DURATION = 4.2;

export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';

export type GameCameraMode = 'chase' | 'hero' | 'wheel';

export interface GameInput {
  steerLeft: boolean;
  steerRight: boolean;
  /** Analog steering axis in [-1, +1]: -1 steers LEFT (toward +X), +1 steers RIGHT (toward -X). */
  steerAxis: number;
  /** Edge-triggered or held press for bunny-hop jump (consumed with input buffering). */
  jumpPressed: boolean;
  /** Edge-triggered press to ring the brass bell and startle street pigeons ahead. */
  bellPressed: boolean;
  /** Edge-triggered or held press to activate Turbo Boost when boostCharge >= BOOST_MIN_CHARGE. */
  boostPressed: boolean;
  /** Edge-triggered press to perform the joyful Ribbit Wave trick. */
  wavePressed: boolean;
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
  | 'gameover';

interface GameEventPayload {
  combo?: number;
  points?: number;
  x?: number;
  y?: number;
  z?: number;
  label?: string;
}

export type GameEvent =
  | ({ type: 'start' } & GameEventPayload)
  | ({ type: 'jump' } & GameEventPayload)
  | ({ type: 'land' } & GameEventPayload)
  | ({ type: 'bell' } & GameEventPayload)
  | ({ type: 'wave' } & GameEventPayload)
  | ({ type: 'boost' } & GameEventPayload)
  | ({ type: 'apple' } & GameEventPayload)
  | ({ type: 'croissant'; healed?: boolean } & GameEventPayload)
  | ({ type: 'pigeon_flush' } & GameEventPayload)
  | ({ type: 'clean_hop' } & GameEventPayload)
  | ({ type: 'near_miss' } & GameEventPayload)
  | ({ type: 'puddle_splash' } & GameEventPayload)
  | ({ type: 'ramp_launch' } & GameEventPayload)
  | ({ type: 'spring_bounce' } & GameEventPayload)
  | ({ type: 'speed_pad' } & GameEventPayload)
  | ({ type: 'ring_through' } & GameEventPayload)
  | ({ type: 'bridge_ride' } & GameEventPayload)
  | ({ type: 'hit' } & GameEventPayload)
  | ({ type: 'gameover' } & GameEventPayload);

export interface GameStats {
  score: number;
  highScore: number;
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
  /** Turbo Boost meter [0..1]; ready to fire at >= BOOST_MIN_CHARGE (0.35). */
  boostCharge: number;
  /** Remaining active Turbo Boost time in seconds (0 when inactive). */
  boostActive: number;
  /** Remaining post-hit invulnerability time in seconds. */
  invulnTimer: number;
  /** Transient [0..1] red/warm impact flash intensity that decays rapidly after hitting an obstacle. */
  hitFlash: number;
  /** True when the current run has surpassed the previous stored high score. */
  isNewBest?: boolean;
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
  stats: GameStats;
  obstacles: readonly ObstacleItem[];
  collectibles: readonly CollectibleItem[];
  pigeons: readonly PigeonFlockItem[];
  events: readonly GameEvent[];
  cameraMode: GameCameraMode;
  /** Decaying [0..1] visual/audio pulse triggered when the brass bell rings. */
  bellPulse: number;
}

export interface GameEngine {
  start(): void;
  pause(): void;
  resume(): void;
  togglePause(): void;
  restart(): void;
  returnToTitle(): void;
  cycleCameraMode(): GameCameraMode;
  setCameraMode(mode: GameCameraMode): void;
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
