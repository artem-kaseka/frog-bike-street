/**
 * Centralized pool capacity budgets shared across gameplay simulation
 * (state.ts, enemies.ts) and 3D visual pools (props.ts, enemyMeshes.ts).
 *
 * Keeping simulation active caps <= these budgets guarantees zero runtime
 * visual pool overflow and zero steady-state allocations.
 */

export const POOL_BUDGETS = {
  APPLES: 48,
  CROISSANTS: 12,
  CRATES: 24,
  BARRELS: 16,
  SIGNS: 12,
  PUDDLES: 16,
  RAMPS: 8,
  SPRINGS: 8,
  BRIDGES: 4,
  BOOST_PADS: 8,
  RINGS: 8,
  CARTS: 6,
  PIGEON_FLOCKS: 16,
  CATS: 6,
  GULLS: 6,
  SCOOTERS: 6,
  CHEESE: 8,
  DOGS: 4
} as const;

export type PoolBudgetKey = keyof typeof POOL_BUDGETS;
