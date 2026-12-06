import { describe, expect, it } from 'vitest';
import {
  createMaze,
  shortestPath,
  type Maze,
} from '../src/engine/maze';
import {
  createHeatField,
  type HeatField,
} from '../src/engine/heat';
import {
  createSpark,
  type PlayerAction,
} from '../src/engine/player';
import {
  createSession,
  deserializeRun,
  getScore,
  serializeRun,
  sessionFingerprint,
  simulateRun,
  step,
  type Session,
  type SessionConfig,
} from '../src/engine/session';

/** Build a tiny open maze so tests control every tile. */
function makeFlatMaze(width: number, height: number): Maze {
  const maze = createMaze('flat-test', { width, height, braid: 0 });
  maze.walls.fill(0);
  maze.kinds.fill(0);
  maze.fuel.fill(100);
  return maze;
}

/**
 * Build a session whose maze/field/spark come from hand-built pieces, so the
 * fixed-step loop can be tested against a known tick count.
 */
function makeSession(
  maze: Maze,
  field: HeatField,
  overrides: Partial<SessionConfig> = {},
  spark = createSpark(maze, { fuel: 1000 }),
): Session {
  return {
    seed: 'session-test',
    config: {
      maze: {},
      heat: {},
      player: {},
      ticksPerAction: 1,
      maxTicks: 5000,
      ...overrides,
    },
    maze,
    field,
    spark,
    log: [],
    status: 'playing',
    endReason: null,
  };
}

/** Walk the BFS shortest path from start to exit as move actions. */
function pathActions(maze: Maze): PlayerAction[] {
  const path = shortestPath(maze, maze.start, maze.exit);
  if (path === null) throw new Error('unreachable exit in test maze');
  const actions: PlayerAction[] = [];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1];
    const next = path[i];
    if (prev === undefined || next === undefined) continue;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    let dir: 0 | 1 | 2 | 3;
    if (dx === 0 && dy === -1) dir = 0;
    else if (dx === 1 && dy === 0) dir = 1;
    else if (dx === 0 && dy === 1) dir = 2;
    else if (dx === -1 && dy === 0) dir = 3;
    else throw new Error('path steps must be adjacent');
    actions.push({ type: 'move', dir });
  }
  return actions;
}

describe('createSession', () => {
  it('builds a deterministic maze, field, and spark from a seed', () => {
    const a = createSession('2025-06-07');
    const b = createSession('2025-06-07');
    expect(sessionFingerprint(a)).toBe(sessionFingerprint(b));
    expect(a.status).toBe('playing');
    expect(a.endReason).toBeNull();
    expect(a.spark.x).toBe(a.maze.start.x);
    expect(a.spark.y).toBe(a.maze.start.y);
    expect(a.field.tick).toBe(0);
    expect(a.log).toHaveLength(0);
  });

  it('different seeds give different boards', () => {
    const a = createSession('seed-a');
    const b = createSession('seed-b');
    expect(sessionFingerprint(a)).not.toBe(sessionFingerprint(b));
  });

  it('rejects invalid ticksPerAction and maxTicks', () => {
    expect(() => createSession('s', { ticksPerAction: 0 })).toThrow(RangeError);
    expect(() => createSession('s', { ticksPerAction: 1.5 })).toThrow(RangeError);
    expect(() => createSession('s', { maxTicks: 0 })).toThrow(RangeError);
  });
});

describe('step: fixed-step loop', () => {
  it('advances exactly one heat tick per action by default', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'tick-test');
    const session = makeSession(maze, field);
    step(session, { type: 'move', dir: 1 });
    expect(session.field.tick).toBe(1);
    step(session, { type: 'wait' });
    expect(session.field.tick).toBe(2);
  });

  it('honors ticksPerAction > 1', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'tick-test');
    const session = makeSession(maze, field, { ticksPerAction: 3 });
    step(session, { type: 'wait' });
    expect(session.field.tick).toBe(3);
  });

  it('stops ticking once the run is over (win freezes the field)', () => {
    const maze = makeFlatMaze(3, 2);
    // A very high ignition threshold keeps the trail from igniting, so the
    // win test measures tick freezing rather than fire dynamics.
    const field = createHeatField(maze, 'win-test', { ignitionThreshold: 255 });
    const session = makeSession(maze, field, { ticksPerAction: 5 });
    // Walk to the exit (bottom-right corner) in three moves.
    step(session, { type: 'move', dir: 1 });
    step(session, { type: 'move', dir: 1 });
    expect(session.status).toBe('playing');
    const result = step(session, { type: 'move', dir: 2 });
    expect(result.status).toBe('won');
    expect(session.status).toBe('won');
    expect(session.endReason).toBe('reached-exit');
    // The winning move ends the run before its tick, so the field is frozen
    // at the tick count of the previous actions (two actions x 5 ticks).
    expect(session.field.tick).toBe(10);
  });

  it('records every action in the replay log, rejected ones included', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'log-test');
    const session = makeSession(maze, field);
    // Move into a wall: build a walled-off target by moving away first.
    step(session, { type: 'move', dir: 1 });
    step(session, { type: 'move', dir: 0 }); // may hit a wall or not; log either way
    step(session, { type: 'wait' });
    expect(session.log).toHaveLength(3);
    expect(session.log[0]?.index).toBe(0);
    expect(session.log[1]?.index).toBe(1);
    expect(session.log[2]?.index).toBe(2);
    expect(session.log[2]?.action).toEqual({ type: 'wait' });
    expect(session.log[2]?.applied).toBe(true);
    // Every entry carries the tick it was taken on.
    for (const entry of session.log) {
      expect(entry.tick).toBeGreaterThanOrEqual(0);
    }
  });

  it('refuses to step after the run is over', () => {
    const maze = makeFlatMaze(3, 2);
    const field = createHeatField(maze, 'over-test', { ignitionThreshold: 255 });
    const session = makeSession(maze, field);
    step(session, { type: 'move', dir: 1 });
    step(session, { type: 'move', dir: 1 });
    step(session, { type: 'move', dir: 2 }); // reach the exit
    expect(session.status).toBe('won');
    const result = step(session, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('run-over');
    expect(result.status).toBe('won');
    expect(session.log).toHaveLength(3); // rejected post-win steps are not logged
  });

  it('ends with timeout when maxTicks is exceeded', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'timeout-test');
    const session = makeSession(maze, field, { maxTicks: 3 });
    step(session, { type: 'wait' });
    expect(session.status).toBe('playing');
    step(session, { type: 'wait' });
    expect(session.status).toBe('playing');
    step(session, { type: 'wait' });
    expect(session.status).toBe('lost');
    expect(session.endReason).toBe('timeout');
    const result = step(session, { type: 'wait' });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('run-over');
  });

  it('marks the run lost when the spark burns', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'burn-test');
    const session = makeSession(maze, field, { ticksPerAction: 2 });
    let guard = 0;
    while (session.status === 'playing' && guard < 50) {
      step(session, { type: 'vent' });
      guard++;
    }
    expect(session.status).toBe('lost');
    expect(session.endReason).toBe('burned');
  });
});

describe('simulateRun', () => {
  it('plays a full action sequence and stops at the end', () => {
    const session = createSession('sim-test', { maze: { width: 9, height: 9 } });
    const actions = pathActions(session.maze);
    const finished = simulateRun(session.seed, actions, session.config);
    expect(finished.status).toBe('won');
    expect(finished.endReason).toBe('reached-exit');
    expect(finished.spark.steps).toBe(actions.length);
  });
});

describe('getScore', () => {
  it('scores a won run with perfect burn efficiency on the shortest path', () => {
    const session = createSession('score-test', { maze: { width: 9, height: 9 } });
    const actions = pathActions(session.maze);
    for (const action of actions) {
      step(session, action);
      if (session.status !== 'playing') break;
    }
    const score = getScore(session);
    expect(score.won).toBe(true);
    expect(score.steps).toBe(score.shortestPathLength);
    expect(score.burnEfficiency).toBe(1);
    // The winning move ends the run before its tick, so ticks <= steps.
    expect(score.ticks).toBeLessThanOrEqual(score.steps);
    expect(score.endReason).toBe('reached-exit');
  });

  it('scores a lost run with zero efficiency and telemetry', () => {
    const session = createSession('score-lose', {
      maze: { width: 9, height: 9 },
      player: { fuel: 30 },
    });
    // Burn the fuel budget with waits.
    let guard = 0;
    while (session.status === 'playing' && guard < 100) {
      step(session, { type: 'wait' });
      guard++;
    }
    const score = getScore(session);
    expect(score.won).toBe(false);
    expect(score.burnEfficiency).toBe(0);
    expect(score.endReason).toBe('fuel-exhausted');
    expect(score.fuelLeft).toBe(0);
    expect(score.tilesBurned).toBeGreaterThanOrEqual(0);
  });
});

describe('replay log: serialize/deserialize', () => {
  it('replays a logged run to an identical final state', () => {
    const seed = '2025-06-07';
    const session = createSession(seed, { maze: { width: 11, height: 11 } });
    const actions = pathActions(session.maze);
    // Mix in a couple of deliberate actions before walking the path.
    const mixed: PlayerAction[] = [
      { type: 'wait' },
      ...actions,
    ];
    for (const action of mixed) {
      step(session, action);
      if (session.status !== 'playing') break;
    }
    expect(session.status).toBe('won');

    const text = serializeRun(session);
    const replayed = deserializeRun(text);

    expect(replayed.seed).toBe(seed);
    expect(sessionFingerprint(replayed)).toBe(sessionFingerprint(session));
    expect(replayed.spark.x).toBe(session.spark.x);
    expect(replayed.spark.y).toBe(session.spark.y);
    expect(replayed.spark.fuel).toBe(session.spark.fuel);
    expect(replayed.spark.steps).toBe(session.spark.steps);
    expect(replayed.field.tick).toBe(session.field.tick);
    expect(replayed.status).toBe(session.status);
    expect(replayed.endReason).toBe(session.endReason);
    expect(getScore(replayed)).toEqual(getScore(session));
  });

  it('replays a lost run identically too', () => {
    const session = createSession('replay-lose', {
      maze: { width: 9, height: 9 },
      player: { fuel: 120 },
    });
    let guard = 0;
    while (session.status === 'playing' && guard < 100) {
      step(session, { type: 'wait' });
      guard++;
    }
    expect(session.status).toBe('lost');
    const replayed = deserializeRun(serializeRun(session));
    expect(sessionFingerprint(replayed)).toBe(sessionFingerprint(session));
    expect(replayed.endReason).toBe('fuel-exhausted');
  });

  it('serializeRun output is stable JSON containing seed and actions', () => {
    const session = createSession('stable-test');
    step(session, { type: 'move', dir: 1 });
    const first = serializeRun(session);
    const second = serializeRun(session);
    expect(first).toBe(second);
    const parsed = JSON.parse(first) as Record<string, unknown>;
    expect(parsed['v']).toBe(1);
    expect(parsed['seed']).toBe('stable-test');
    expect(Array.isArray(parsed['actions'])).toBe(true);
    expect(typeof parsed['fingerprint']).toBe('number');
  });

  it('rejects malformed logs', () => {
    expect(() => deserializeRun('not json')).toThrow(RangeError);
    expect(() => deserializeRun('{"v":2}')).toThrow(RangeError);
    expect(() => deserializeRun('{"v":1}')).toThrow(RangeError);
    expect(() =>
      deserializeRun(
        JSON.stringify({
          v: 1,
          seed: 'x',
          config: {},
          actions: [{ type: 'fly' }],
          fingerprint: 1,
        }),
      ),
    ).toThrow(RangeError);
    expect(() =>
      deserializeRun(
        JSON.stringify({
          v: 1,
          seed: 'x',
          config: {},
          actions: [],
          fingerprint: 'nope',
        }),
      ),
    ).toThrow(RangeError);
  });

  it('detects a tampered fingerprint', () => {
    const session = createSession('tamper-test');
    step(session, { type: 'wait' });
    const log = JSON.parse(serializeRun(session)) as Record<string, unknown>;
    log['fingerprint'] = (log['fingerprint'] as number) + 1;
    expect(() => deserializeRun(JSON.stringify(log))).toThrow(/diverged/);
  });
});

describe('determinism across sessions', () => {
  it('the same seed + action sequence always yields the same fingerprint', () => {
    const seed = 'daily-2025-06-07';
    const actions: PlayerAction[] = [
      { type: 'move', dir: 1 },
      { type: 'move', dir: 2 },
      { type: 'wait' },
      { type: 'move', dir: 1 },
      { type: 'vent' },
      { type: 'move', dir: 2 },
    ];
    const a = simulateRun(seed, actions);
    const b = simulateRun(seed, actions);
    expect(sessionFingerprint(a)).toBe(sessionFingerprint(b));
    expect(getScore(a)).toEqual(getScore(b));
  });

  it('a fresh spark on the same seed matches a hand-built session', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'cross-check');
    const hand = makeSession(maze, field);
    const built = createSession('cross-check', {
      maze: { width: 5, height: 5 },
    });
    // The hand-built maze is flattened, so only compare the loop mechanics:
    // both tick once per action.
    step(hand, { type: 'wait' });
    step(built, { type: 'wait' });
    expect(hand.field.tick).toBe(built.field.tick);
    expect(hand.spark.steps).toBe(built.spark.steps);
    expect(hand.status).toBe(built.status);
  });
});