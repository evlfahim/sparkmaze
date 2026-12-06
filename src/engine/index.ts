/**
 * SparkMaze engine entry point.
 *
 * The engine is DOM-free by design: everything under src/engine must be
 * pure TypeScript with no window/document/canvas imports so it can run in
 * Node, tests, the CLI, or wrapped as a plugin.
 */

export const ENGINE_VERSION = '0.1.0';

export {
  createRng,
  createXoshiro128ss,
  createMulberry32,
  hashString,
  dailySeedFromISODate,
} from './rng';
export type { Rng, RngSeed, RngAlgorithm } from './rng';

export {
  WALL_N,
  WALL_E,
  WALL_S,
  WALL_W,
  WALL_ALL,
  TILE_FLOOR,
  TILE_FUEL,
  TILE_DAMP,
  TILE_ASH_PRONE,
  TILE_KIND_NAMES,
  createMaze,
  indexOf,
  inBounds,
  wallsAt,
  hasWall,
  isOpen,
  neighbour,
  neighbours,
  openSideCount,
  isDeadEnd,
  kindAt,
  fuelAt,
  bfsOrder,
  reachableCount,
  isFullyReachable,
  shortestPath,
  deadEndCount,
  edgeCount,
  serializeMaze,
  deserializeMaze,
  mazeFingerprint,
  renderAscii,
} from './maze';
export type { Maze, MazeOptions, Point, TileKind, Direction } from './maze';

export {
  createHeatField,
  tickHeat,
  depositHeat,
  igniteAt,
  spreadProbability,
  windFromSeed,
  heatAt,
  isBurning,
  isAsh,
  burningCount,
  ashCount,
  maxHeat,
  serializeHeatField,
  deserializeHeatField,
  heatFingerprint,
  renderHeatAscii,
} from './heat';
export type { HeatField, HeatOptions, Wind } from './heat';

export {
  createSpark,
  applyAction,
  isOver,
  atExit,
  canEnter,
  availableMoves,
  isTrapped,
  checkStanding,
  checkTrapped,
  snapshotSpark,
  restoreSpark,
  sparkFingerprint,
  renderSparkAscii,
} from './player';
export type {
  PlayerAction,
  PlayerOptions,
  SparkState,
  SparkSnapshot,
  ActionResult,
  EndReason,
} from './player';

export {
  createSession,
  step,
  simulateRun,
  getScore,
  getState,
  sessionFingerprint,
  serializeRun,
  deserializeRun,
} from './session';
export type {
  Session,
  SessionOptions,
  SessionConfig,
  SessionStatus,
  SessionEndReason,
  SessionScore,
  SessionState,
  StepResult,
  ReplayEntry,
  RunLog,
} from './session';

export {
  directionBetween,
  bfsPathAroundFire,
  solveGreedy,
} from './solver';

export {
  PRESETS,
  PRESET_IDS,
  getPreset,
  isPresetId,
  resolvePresetOptions,
} from './presets';
export type { PresetId, DifficultyPreset, PresetTuning, WindPattern } from './presets';

export { runBalance, balanceSeeds } from './balance';
export type { RunOutcome, BalanceReport } from './balance';

/**
 * Placeholder session factory. Replaced by the real session orchestrator
 * in a later step (src/engine/session.ts).
 */
export function engineInfo(): { name: string; version: string } {
  return { name: 'sparkmaze-engine', version: ENGINE_VERSION };
}