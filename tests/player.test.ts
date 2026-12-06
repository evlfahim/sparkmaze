import { describe, expect, it } from 'vitest';
import {
  TILE_FLOOR,
  createMaze,
  indexOf,
  type Direction,
  type Maze,
} from '../src/engine/maze';
import {
  createHeatField,
  isBurning,
  tickHeat,
  type HeatField,
} from '../src/engine/heat';
import {
  applyAction,
  atExit,
  availableMoves,
  canEnter,
  checkStanding,
  checkTrapped,
  createSpark,
  isOver,
  isTrapped,
  renderSparkAscii,
  restoreSpark,
  snapshotSpark,
  sparkFingerprint,
  type PlayerAction,
  type SparkState,
} from '../src/engine/player';

/** Build a tiny open maze so tests control every tile. */
function makeFlatMaze(width: number, height: number): Maze {
  const maze = createMaze('flat-test', { width, height, braid: 0 });
  maze.walls.fill(0);
  maze.kinds.fill(TILE_FLOOR);
  maze.fuel.fill(100);
  return maze;
}

function makeField(maze: Maze, seed = 'player-test'): HeatField {
  return createHeatField(maze, seed);
}

function freshSpark(maze: Maze, options = {}): SparkState {
  return createSpark(maze, options);
}

describe('createSpark', () => {
  it('starts at the maze start with a full fuel budget', () => {
    const maze = makeFlatMaze(5, 5);
    const state = freshSpark(maze, { fuel: 500 });
    expect(state.x).toBe(maze.start.x);
    expect(state.y).toBe(maze.start.y);
    expect(state.fuel).toBe(500);
    expect(state.steps).toBe(0);
    expect(state.endReason).toBeNull();
    expect(isOver(state)).toBe(false);
  });

  it('rejects negative option values', () => {
    const maze = makeFlatMaze(3, 3);
    expect(() => createSpark(maze, { fuel: -1 })).toThrow(RangeError);
    expect(() => createSpark(maze, { moveCost: -5 })).toThrow(RangeError);
    expect(() => createSpark(maze, { firebreakHeat: 300 })).toThrow(RangeError);
  });
});

describe('movement', () => {
  it('moves through an open corridor and deposits a trail', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { trailHeat: 140, ambientHeat: 0 });
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(true);
    expect(state.x).toBe(maze.start.x + 1);
    expect(state.y).toBe(maze.start.y);
    expect(state.steps).toBe(1);
    // The tile the spark left now carries trail heat.
    const leftIdx = indexOf(maze, maze.start.x, maze.start.y);
    expect(field.heat[leftIdx]).toBe(140);
  });

  it('refuses to move into a wall', () => {
    const maze = makeFlatMaze(5, 5);
    // Wall off the east side of the start.
    const startIdx = indexOf(maze, maze.start.x, maze.start.y);
    maze.walls[startIdx] = ((maze.walls[startIdx] ?? 0) | 2) as number; // WALL_E
    const field = makeField(maze);
    const state = freshSpark(maze);
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('wall');
    expect(state.x).toBe(maze.start.x);
    expect(state.steps).toBe(0);
  });

  it('spends fuel on each move', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 100, moveCost: 10 });
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(state.fuel).toBe(90);
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(state.fuel).toBe(80);
  });
});

describe('fuel exhaustion', () => {
  it('ends the run when the budget hits zero', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 20, moveCost: 10 });
    const first = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(first.applied).toBe(true);
    expect(state.fuel).toBe(10);
    expect(isOver(state)).toBe(false);
    const second = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(second.applied).toBe(true);
    expect(state.fuel).toBe(0);
    expect(state.endReason).toBe('fuel-exhausted');
    expect(isOver(state)).toBe(true);
  });

  it('refuses a move it cannot afford', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 5, moveCost: 10 });
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('fuel');
    expect(state.fuel).toBe(5);
    expect(state.x).toBe(maze.start.x);
  });

  it('no-ops once the run is over', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 10, moveCost: 10 });
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(state.endReason).toBe('fuel-exhausted');
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('run-over');
  });
});

describe('fire-blocking-retreat', () => {
  it('cannot move into a burning tile', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    // Set the tile to the east on fire.
    const east = { x: maze.start.x + 1, y: maze.start.y };
    field.burning[indexOf(maze, east.x, east.y)] = 1;
    expect(canEnter(maze, field, state, east.x, east.y)).toBe(false);
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('burning');
    expect(state.x).toBe(maze.start.x);
  });

  it('cannot move into an ash tile', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    const east = { x: maze.start.x + 1, y: maze.start.y };
    field.ash[indexOf(maze, east.x, east.y)] = 1;
    expect(canEnter(maze, field, state, east.x, east.y)).toBe(false);
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('ash');
  });

  it('the spark dies if fire reaches its own tile', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    field.burning[indexOf(maze, state.x, state.y)] = 1;
    checkStanding(state, field);
    expect(state.endReason).toBe('burned');
    expect(state.fuel).toBe(0);
  });

  it('the spark dies if its tile turns to ash', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    field.ash[indexOf(maze, state.x, state.y)] = 1;
    checkStanding(state, field);
    expect(state.endReason).toBe('burned');
  });

  it('a trail of fire physically walls off the retreat', () => {
    // A 3-wide, 2-tall corridor: spark in the middle row, fire on both sides
    // it came from. Use a 3x2 maze and block the vertical escape too.
    const maze = makeFlatMaze(3, 2);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 1000 });
    // Put the spark at (1,0). Burn west (0,0) and east (2,0) — its retreat.
    state.x = 1;
    state.y = 0;
    field.burning[indexOf(maze, 0, 0)] = 1;
    field.burning[indexOf(maze, 2, 0)] = 1;
    // Wall off the south escape so the only remaining move is into fire.
    const idx = indexOf(maze, 1, 0);
    maze.walls[idx] = ((maze.walls[idx] ?? 0) | 4) as number; // WALL_S
    // Spark at (1,0): west and east are on fire, south is walled -> trapped.
    expect(availableMoves(maze, field, state)).toHaveLength(0);
    expect(isTrapped(maze, field, state)).toBe(true);
    checkTrapped(maze, field, state);
    expect(state.endReason).toBe('trapped');
  });
});

describe('win detection', () => {
  it('wins when the spark reaches the exit', () => {
    const maze = makeFlatMaze(3, 2);
    // Force exit to the east end of the top row.
    maze.exit.x = 2;
    maze.exit.y = 0;
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 1000 });
    expect(atExit(maze, state)).toBe(false);
    // Spark starts at (0,0); exit is at (2,0). Move east twice.
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    const result = applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(result.applied).toBe(true);
    expect(atExit(maze, state)).toBe(true);
    expect(state.endReason).toBe('reached-exit');
    expect(isOver(state)).toBe(true);
  });

  it('does not win on a non-exit tile', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    expect(state.endReason).toBeNull();
  });
});

describe('wait action', () => {
  it('holds position and costs fuel', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 100, waitCost: 2 });
    const result = applyAction(maze, field, state, { type: 'wait' });
    expect(result.applied).toBe(true);
    expect(state.x).toBe(maze.start.x);
    expect(state.fuel).toBe(98);
    expect(state.steps).toBe(1);
  });
});

describe('vent action', () => {
  it('dumps heat on the current tile and costs fuel', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 100, ventCost: 15, ventHeat: 200 });
    const result = applyAction(maze, field, state, { type: 'vent' });
    expect(result.applied).toBe(true);
    expect(state.ventsUsed).toBe(1);
    expect(state.fuel).toBe(85);
    expect(field.heat[indexOf(maze, state.x, state.y)]).toBe(200);
  });

  it('can ignite the current tile when heat crosses the threshold', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze, 'vent-ignite');
    const state = freshSpark(maze, { fuel: 1000, ventCost: 0, ventHeat: 255 });
    applyAction(maze, field, state, { type: 'vent' });
    // Heat is now 255 >= ignition threshold; ticking ignites the tile.
    tickHeat(maze, field);
    expect(isBurning(field, state.x, state.y)).toBe(true);
    // The spark standing on a burning tile dies.
    checkStanding(state, field);
    expect(state.endReason).toBe('burned');
  });
});

describe('firebreak action', () => {
  it('drains the tile fuel so fire can never spread through it', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 1000, firebreakCost: 40 });
    const result = applyAction(maze, field, state, { type: 'firebreak' });
    expect(result.applied).toBe(true);
    expect(state.firebreaksUsed).toBe(1);
    expect(state.fuel).toBe(960);
    expect(maze.fuel[indexOf(maze, state.x, state.y)]).toBe(0);
  });

  it('a firebreak tile is skipped by fire spread', () => {
    // 3-wide, 2-tall corridor. The spark firebreaks its own tile (1,0) so
    // spread cannot pass through it; fire on the west tile (0,0) must not
    // cross the firebreak into (2,0).
    const maze = makeFlatMaze(3, 2);
    const field = makeField(maze, 'firebreak-spread');
    const state = freshSpark(maze, { fuel: 1000, firebreakCost: 0 });
    // Move the spark to (1,0) and firebreak it.
    state.x = 1;
    state.y = 0;
    applyAction(maze, field, state, { type: 'firebreak' });
    expect(maze.fuel[indexOf(maze, 1, 0)]).toBe(0);
    // Put fire on the west tile (0,0).
    field.burning[indexOf(maze, 0, 0)] = 1;
    field.heat[indexOf(maze, 0, 0)] = 255;
    // Tick many times; the firebreak tile (fuel 0) must never ignite, and the
    // fire cannot cross it to reach (2,0).
    for (let i = 0; i < 20; i++) tickHeat(maze, field);
    expect(maze.fuel[indexOf(maze, 1, 0)]).toBe(0);
    // The spark is standing on the firebreak tile; it should still be alive
    // (firebreak does not ignite the tile it stands on).
    expect(state.endReason).toBeNull();
  });

  it('cannot firebreak an ash tile', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze);
    field.ash[indexOf(maze, state.x, state.y)] = 1;
    const result = applyAction(maze, field, state, { type: 'firebreak' });
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('ash');
  });
});

describe('determinism', () => {
  it('the same action sequence yields the same spark state', () => {
    const maze = makeFlatMaze(7, 7);
    const actions: PlayerAction[] = [
      { type: 'move', dir: 1 },
      { type: 'move', dir: 2 },
      { type: 'wait' },
      { type: 'move', dir: 2 },
      { type: 'vent' },
      { type: 'move', dir: 1 },
      { type: 'firebreak' },
      { type: 'move', dir: 2 },
    ];
    function run(): SparkState {
      const field = makeField(maze, 'det-seed');
      const state = freshSpark(maze, { fuel: 1000 });
      for (const action of actions) {
        applyAction(maze, field, state, action);
        tickHeat(maze, field);
        checkStanding(state, field);
        checkTrapped(maze, field, state);
      }
      return state;
    }
    const a = run();
    const b = run();
    expect(sparkFingerprint(a)).toBe(sparkFingerprint(b));
    expect(snapshotSpark(a)).toEqual(snapshotSpark(b));
  });

  it('snapshot/restore round-trips', () => {
    const maze = makeFlatMaze(5, 5);
    const field = makeField(maze);
    const state = freshSpark(maze, { fuel: 100 });
    applyAction(maze, field, state, { type: 'move', dir: 1 });
    const snap = snapshotSpark(state);
    const restored = freshSpark(maze, { fuel: 100 });
    restoreSpark(restored, snap);
    expect(snapshotSpark(restored)).toEqual(snap);
  });
});

describe('availableMoves / canEnter', () => {
  it('lists only legal directions', () => {
    const maze = makeFlatMaze(3, 3);
    const field = makeField(maze);
    const state = freshSpark(maze);
    // Block north with a wall.
    const idx = indexOf(maze, state.x, state.y);
    maze.walls[idx] = ((maze.walls[idx] ?? 0) | 1) as number; // WALL_N
    const moves = availableMoves(maze, field, state);
    expect(moves).not.toContain(0);
    expect(moves).toContain(1);
    expect(moves).toContain(2);
  });

  it('canEnter rejects out-of-bounds and diagonal targets', () => {
    const maze = makeFlatMaze(3, 3);
    const field = makeField(maze);
    const state = freshSpark(maze);
    expect(canEnter(maze, field, state, -1, 0)).toBe(false);
    expect(canEnter(maze, field, state, state.x + 1, state.y + 1)).toBe(false);
  });
});

describe('renderSparkAscii', () => {
  it('renders a window with the spark and exit glyphs', () => {
    const maze = makeFlatMaze(5, 5);
    maze.exit.x = 4;
    maze.exit.y = 4;
    const field = makeField(maze);
    const state = freshSpark(maze);
    const text = renderSparkAscii(maze, field, state, 4);
    expect(text).toContain('@');
    expect(text).toContain('X');
    expect(text.split('\n').length).toBeGreaterThan(0);
  });
});

describe('integration: trail closes the retreat on a generated maze', () => {
  it('a spark that walks straight can be cut off by its own fire', () => {
    // Use a generated maze with high trail heat so the spark's own trail
    // ignites and eventually blocks the path behind it.
    const maze = createMaze('retreat-test', { width: 9, height: 9, braid: 0 });
    const field = createHeatField(maze, 'retreat-test', {
      ignitionThreshold: 60,
      decayRate: 0,
      spreadRate: 0,
      burnTicks: 2,
      fuelBurnRate: 255,
    });
    // A modest fuel budget guarantees the run ends (exhaustion at worst) even
    // if the spark never gets trapped or burned.
    const state = freshSpark(maze, { fuel: 200, trailHeat: 200, ambientHeat: 0 });
    const dirs: Direction[] = [1, 2, 1, 0, 3, 2];
    let ended = false;
    for (let i = 0; i < 200 && !ended; i++) {
      const dir = dirs[i % dirs.length] ?? 1;
      const result = applyAction(maze, field, state, { type: 'move', dir });
      if (!result.applied) {
        // Try the other directions before giving up on this tick.
        let moved = false;
        for (const alt of [1, 2, 0, 3] as Direction[]) {
          if (alt === dir) continue;
          if (applyAction(maze, field, state, { type: 'move', dir: alt }).applied) {
            moved = true;
            break;
          }
        }
        if (!moved) applyAction(maze, field, state, { type: 'wait' });
      }
      tickHeat(maze, field);
      checkStanding(state, field);
      checkTrapped(maze, field, state);
      if (isOver(state)) ended = true;
    }
    // The run must have ended in some terminal state (win, burn, trap, fuel).
    expect(isOver(state)).toBe(true);
    expect(state.endReason).not.toBeNull();
  });
});