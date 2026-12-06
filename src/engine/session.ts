/**
 * Session orchestrator for SparkMaze.
 *
 * A session glues the maze, the heat field, and the spark together into one
 * fixed-step run: every `step` applies one player action and then advances the
 * heat simulation by a fixed number of ticks, checking the win/lose conditions
 * after each tick. Because the whole pipeline is deterministic (seeded maze,
 * seeded wind, seeded spread rolls), a run is fully described by its seed,
 * its config, and the sequence of actions — that is the replay log.
 *
 * `serializeRun` writes that log to a compact JSON string; `deserializeRun`
 * replays it from scratch and verifies the final fingerprint byte-for-byte.
 *
 * DOM-free by design: no window, document, or canvas usage anywhere here.
 */

import { hashString, type RngSeed } from './rng';
import {
  createMaze,
  serializeMaze,
  shortestPath,
  type Maze,
  type MazeOptions,
  type Point,
} from './maze';
import {
  ashCount,
  createHeatField,
  tickHeat,
  type HeatField,
  type HeatOptions,
  type Wind,
} from './heat';
import {
  applyAction,
  checkStanding,
  checkTrapped,
  createSpark,
  snapshotSpark,
  type EndReason,
  type PlayerAction,
  type PlayerOptions,
  type SparkState,
} from './player';

/** Whether a run is still going, won, or lost. */
export type SessionStatus = 'playing' | 'won' | 'lost';

/** Why a run ended: the player end reasons plus a simulation timeout. */
export type SessionEndReason = EndReason | 'timeout';

/** Tunable knobs for a whole session. */
export interface SessionOptions {
  /** Maze generation options. */
  readonly maze?: MazeOptions;
  /** Heat simulation options. */
  readonly heat?: HeatOptions;
  /** Spark options (fuel budget, costs, heat deposits). */
  readonly player?: PlayerOptions;
  /** Heat ticks advanced per player action. Default 1. */
  readonly ticksPerAction?: number;
  /** Hard cap on heat ticks; the run is lost with 'timeout' past it. Default 5000. */
  readonly maxTicks?: number;
}

/** Resolved session configuration (plain data, safe to JSON-serialize). */
export interface SessionConfig {
  readonly maze: MazeOptions;
  readonly heat: HeatOptions;
  readonly player: PlayerOptions;
  readonly ticksPerAction: number;
  readonly maxTicks: number;
}

/** One entry of the replay log. */
export interface ReplayEntry {
  /** Zero-based action index. */
  readonly index: number;
  /** Heat-field tick the action was taken on. */
  readonly tick: number;
  readonly action: PlayerAction;
  /** Whether the action was legal and applied. */
  readonly applied: boolean;
  /** Why the action was rejected (only when `applied` is false). */
  readonly reason?: string;
}

/** The result of stepping a session. */
export interface StepResult {
  readonly applied: boolean;
  readonly reason?: string;
  readonly status: SessionStatus;
}

/** Scoring telemetry for a run. */
export interface SessionScore {
  /** Actions taken by the spark. */
  readonly steps: number;
  /** Heat ticks simulated. */
  readonly ticks: number;
  /** Tiles that have burned down to permanent ash. */
  readonly tilesBurned: number;
  readonly firebreaksUsed: number;
  readonly ventsUsed: number;
  /** Remaining spark fuel budget. */
  readonly fuelLeft: number;
  /** Length of the BFS shortest path (in moves) from start to exit. */
  readonly shortestPathLength: number;
  /**
   * Burn efficiency: shortest path length over steps actually taken, clamped
   * to [0, 1]. 1 means the spark walked the optimal route; lower means it
   * wandered (or was forced to reroute by fire).
   */
  readonly burnEfficiency: number;
  readonly won: boolean;
  readonly endReason: SessionEndReason | null;
}

/** A live SparkMaze run. */
export interface Session {
  /** The seed the maze, wind, and spread rolls were derived from. */
  readonly seed: RngSeed;
  /** Resolved configuration (also what the replay log stores). */
  readonly config: SessionConfig;
  readonly maze: Maze;
  readonly field: HeatField;
  readonly spark: SparkState;
  /** The replay log: every action attempted, in order. */
  readonly log: ReplayEntry[];
  status: SessionStatus;
  endReason: SessionEndReason | null;
}

const DEFAULTS = {
  ticksPerAction: 1,
  maxTicks: 5000,
} as const;

function resolveConfig(options: SessionOptions): SessionConfig {
  const ticksPerAction = options.ticksPerAction ?? DEFAULTS.ticksPerAction;
  const maxTicks = options.maxTicks ?? DEFAULTS.maxTicks;
  if (!Number.isInteger(ticksPerAction) || ticksPerAction < 1) {
    throw new RangeError(`ticksPerAction must be an integer >= 1, got ${ticksPerAction}`);
  }
  if (!Number.isInteger(maxTicks) || maxTicks < 1) {
    throw new RangeError(`maxTicks must be an integer >= 1, got ${maxTicks}`);
  }
  return {
    maze: options.maze ?? {},
    heat: options.heat ?? {},
    player: options.player ?? {},
    ticksPerAction,
    maxTicks,
  };
}

/**
 * Create a fresh session: generate the maze from the seed, build a cold heat
 * field (wind derived from the same seed), and spawn the spark at the start.
 */
export function createSession(seed: RngSeed, options: SessionOptions = {}): Session {
  const config = resolveConfig(options);
  const maze = createMaze(seed, config.maze);
  const field = createHeatField(maze, seed, config.heat);
  const spark = createSpark(maze, config.player);
  return {
    seed,
    config,
    maze,
    field,
    spark,
    log: [],
    status: 'playing',
    endReason: null,
  };
}

/** Sync the session status/endReason from the spark state and tick cap. */
function syncStatus(session: Session): void {
  if (session.status !== 'playing') return;
  const reason = session.spark.endReason;
  if (reason === 'reached-exit') {
    session.status = 'won';
    session.endReason = reason;
    return;
  }
  if (reason !== null) {
    session.status = 'lost';
    session.endReason = reason;
    return;
  }
  if (session.field.tick >= session.config.maxTicks) {
    session.status = 'lost';
    session.endReason = 'timeout';
  }
}

/**
 * Advance the run by one player action: apply the action, then tick the heat
 * simulation `ticksPerAction` times, checking the standing and trapped
 * conditions after every tick. The action is always recorded in the replay
 * log, even when it was rejected (walls, fire, ash, insufficient fuel).
 */
export function step(session: Session, action: PlayerAction): StepResult {
  if (session.status !== 'playing') {
    return { applied: false, reason: 'run-over', status: session.status };
  }
  const result = applyAction(session.maze, session.field, session.spark, action);

  // Fixed-step loop: the fire keeps burning while the spark acts. Ticks are
  // skipped once the run is over (win or lose) so the final state is frozen.
  for (let t = 0; t < session.config.ticksPerAction; t++) {
    if (session.spark.endReason !== null) break;
    tickHeat(session.maze, session.field);
    checkStanding(session.spark, session.field);
    if (session.spark.endReason === null) {
      checkTrapped(session.maze, session.field, session.spark);
    }
    syncStatus(session);
    if (session.status !== 'playing') break;
  }

  session.log.push({
    index: session.log.length,
    tick: session.field.tick,
    action,
    applied: result.applied,
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
  });

  syncStatus(session);
  return {
    applied: result.applied,
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
    status: session.status,
  };
}

/**
 * Create a session and immediately play a full action sequence through it.
 * Convenience wrapper used by the CLI, tests, and the balance harness.
 */
export function simulateRun(
  seed: RngSeed,
  actions: readonly PlayerAction[],
  options: SessionOptions = {},
): Session {
  const session = createSession(seed, options);
  for (const action of actions) {
    step(session, action);
    if (session.status !== 'playing') break;
  }
  return session;
}

/** Compute the scoring telemetry for a session (pure, no side effects). */
export function getScore(session: Session): SessionScore {
  const path = shortestPath(session.maze, session.maze.start, session.maze.exit);
  const shortestPathLength = path === null ? 0 : path.length - 1;
  const steps = session.spark.steps;
  const won = session.status === 'won';
  let burnEfficiency = 0;
  if (won) {
    if (steps <= 0) {
      burnEfficiency = 1;
    } else {
      burnEfficiency = Math.min(1, shortestPathLength / steps);
    }
  }
  return {
    steps,
    ticks: session.field.tick,
    tilesBurned: ashCount(session.field),
    firebreaksUsed: session.spark.firebreaksUsed,
    ventsUsed: session.spark.ventsUsed,
    fuelLeft: session.spark.fuel,
    shortestPathLength,
    burnEfficiency,
    won,
    endReason: session.endReason,
  };
}

/**
 * A plain-data snapshot of everything a host needs to render one frame.
 *
 * This is the read surface for plugin hosts: it contains no engine internals
 * (no RNG, no resolved options), only the tile data, heat arrays, spark
 * position, and run status. Safe to JSON-serialize and to pass across a
 * plugin boundary.
 */
export interface SessionState {
  readonly seed: RngSeed;
  readonly width: number;
  readonly height: number;
  /** Per-cell wall bitmask (WALL_N | WALL_E | WALL_S | WALL_W). */
  readonly walls: number[];
  /** Per-cell tile kind (TILE_* constants). */
  readonly kinds: number[];
  /** Per-cell fuel amount, 0..255. */
  readonly fuel: number[];
  readonly start: Point;
  readonly exit: Point;
  /** Per-tile heat, 0..255. */
  readonly heat: number[];
  /** Per-tile burning flag (0 or 1). */
  readonly burning: number[];
  /** Per-tile permanent ash flag (0 or 1). */
  readonly ash: number[];
  readonly tick: number;
  readonly wind: Wind;
  readonly spark: { x: number; y: number; fuel: number; steps: number };
  readonly status: SessionStatus;
  readonly endReason: SessionEndReason | null;
  readonly score: SessionScore;
}

/** Take a plain-data snapshot of a session for rendering or telemetry. */
export function getState(session: Session): SessionState {
  const { maze, field, spark } = session;
  return {
    seed: session.seed,
    width: maze.width,
    height: maze.height,
    walls: Array.from(maze.walls),
    kinds: Array.from(maze.kinds),
    fuel: Array.from(maze.fuel),
    start: { ...maze.start },
    exit: { ...maze.exit },
    heat: Array.from(field.heat),
    burning: Array.from(field.burning),
    ash: Array.from(field.ash),
    tick: field.tick,
    wind: { ...field.wind },
    spark: { x: spark.x, y: spark.y, fuel: spark.fuel, steps: spark.steps },
    status: session.status,
    endReason: session.endReason,
    score: getScore(session),
  };
}

/** Stable 32-bit fingerprint of a whole session (maze + field + spark + score). */
export function sessionFingerprint(session: Session): number {
  const score = getScore(session);
  const text = [
    serializeMaze(session.maze),
    JSON.stringify(snapshotSpark(session.spark)),
    `${session.status}:${session.endReason ?? ''}`,
    `${score.steps},${score.ticks},${score.tilesBurned},${score.firebreaksUsed},${score.ventsUsed},${score.fuelLeft}`,
  ].join('|');
  return hashString(text);
}

/** The on-disk replay log format. */
export interface RunLog {
  readonly v: 1;
  readonly seed: RngSeed;
  readonly config: SessionConfig;
  /** Every action attempted, in order (rejected actions included). */
  readonly actions: PlayerAction[];
  /** Fingerprint of the final state, for byte-for-byte verification. */
  readonly fingerprint: number;
}

/**
 * Serialize a run to a compact JSON replay log: seed + config + action
 * sequence + final fingerprint. No maze or heat bytes are stored — the log is
 * a pure input sequence that re-simulates to the identical final state.
 */
export function serializeRun(session: Session): string {
  const log: RunLog = {
    v: 1,
    seed: session.seed,
    config: session.config,
    actions: session.log.map((entry) => entry.action),
    fingerprint: sessionFingerprint(session),
  };
  return JSON.stringify(log);
}

function isPlayerAction(value: unknown): value is PlayerAction {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  switch (record['type']) {
    case 'move':
      return (
        typeof record['dir'] === 'number' &&
        Number.isInteger(record['dir']) &&
        record['dir'] >= 0 &&
        record['dir'] <= 3
      );
    case 'wait':
    case 'vent':
    case 'firebreak':
      return true;
    default:
      return false;
  }
}

function parseRunLog(text: string): RunLog {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RangeError('not a SparkMaze run log (invalid JSON)');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RangeError('not a SparkMaze run log');
  }
  const record = parsed as Record<string, unknown>;
  if (record['v'] !== 1) {
    throw new RangeError(`unsupported run log version '${String(record['v'])}'`);
  }
  const seed = record['seed'];
  if (
    seed === undefined ||
    (typeof seed !== 'string' && !(typeof seed === 'number' && Number.isFinite(seed)))
  ) {
    throw new RangeError('run log has no valid seed');
  }
  const config = record['config'];
  if (typeof config !== 'object' || config === null) {
    throw new RangeError('run log has no config');
  }
  const actions = record['actions'];
  if (!Array.isArray(actions) || !actions.every(isPlayerAction)) {
    throw new RangeError('run log has an invalid action sequence');
  }
  const fingerprint = record['fingerprint'];
  if (typeof fingerprint !== 'number' || !Number.isInteger(fingerprint)) {
    throw new RangeError('run log has no valid fingerprint');
  }
  return {
    v: 1,
    seed: seed as RngSeed,
    config: config as SessionConfig,
    actions: actions as PlayerAction[],
    fingerprint,
  };
}

/**
 * Deserialize a replay log by re-simulating it from the seed: build the same
 * session, replay every action, and verify the final fingerprint matches the
 * recorded one byte-for-byte. Throws when the log is malformed or the replay
 * diverges from the recorded run.
 */
export function deserializeRun(text: string): Session {
  const log = parseRunLog(text);
  const session = createSession(log.seed, log.config);
  for (const action of log.actions) {
    step(session, action);
    if (session.status !== 'playing') break;
  }
  const replayed = sessionFingerprint(session);
  if (replayed !== log.fingerprint) {
    throw new RangeError(
      `replay diverged: recorded fingerprint ${log.fingerprint}, replayed ${replayed}`,
    );
  }
  return session;
}