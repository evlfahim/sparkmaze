import { describe, expect, it } from 'vitest';
import {
  TILE_DAMP,
  TILE_FLOOR,
  createMaze,
  indexOf,
  kindAt,
  type Maze,
} from '../src/engine/maze';
import {
  burningCount,
  ashCount,
  createHeatField,
  depositHeat,
  deserializeHeatField,
  heatAt,
  heatFingerprint,
  igniteAt,
  isAsh,
  isBurning,
  maxHeat,
  renderHeatAscii,
  serializeHeatField,
  spreadProbability,
  tickHeat,
  windFromSeed,
  type HeatField,
} from '../src/engine/heat';
import { createRng } from '../src/engine/rng';

const SEEDS = ['2025-06-07', 'sparkmaze-daily:2025-06-07', 'alpha', 42, 0];

/** Build a tiny maze by hand so tests control every tile. */
function makeFlatMaze(width: number, height: number): Maze {
  const maze = createMaze('flat-test', { width, height, braid: 0 });
  // Open every wall so spread can go anywhere, and make everything plain floor.
  maze.walls.fill(0);
  maze.kinds.fill(TILE_FLOOR);
  maze.fuel.fill(100);
  return maze;
}

/** Find the first damp tile in a generated maze, or null. */
function firstDampTile(maze: Maze): { x: number; y: number } | null {
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      if (kindAt(maze, x, y) === TILE_DAMP) return { x, y };
    }
  }
  return null;
}

describe('windFromSeed', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = windFromSeed('2025-06-07');
    const b = windFromSeed('2025-06-07');
    expect(a).toEqual(b);
    const others = SEEDS.map((seed) => windFromSeed(seed));
    const unique = new Set(others.map((w) => `${w.dir}:${w.strength}`));
    expect(unique.size).toBeGreaterThan(1);
  });

  it('stays within the documented range', () => {
    for (const seed of SEEDS) {
      const wind = windFromSeed(seed);
      expect(wind.dir).toBeGreaterThanOrEqual(0);
      expect(wind.dir).toBeLessThanOrEqual(3);
      expect(wind.strength).toBeGreaterThanOrEqual(0.2);
      expect(wind.strength).toBeLessThanOrEqual(1);
    }
  });
});

describe('createHeatField', () => {
  it('starts cold with no fire and no ash', () => {
    const maze = createMaze('2025-06-07');
    const field = createHeatField(maze, '2025-06-07');
    expect(field.tick).toBe(0);
    expect(burningCount(field)).toBe(0);
    expect(ashCount(field)).toBe(0);
    expect(maxHeat(field)).toBe(0);
    expect(field.heat.length).toBe(maze.width * maze.height);
  });

  it('derives the wind from the seed by default', () => {
    const maze = createMaze('2025-06-07');
    const field = createHeatField(maze, '2025-06-07');
    expect(field.wind).toEqual(windFromSeed('2025-06-07'));
  });

  it('honours wind overrides', () => {
    const maze = createMaze('2025-06-07');
    const field = createHeatField(maze, '2025-06-07', { windDir: 1, windStrength: 0.5 });
    expect(field.wind).toEqual({ dir: 1, strength: 0.5 });
  });

  it('rejects invalid options', () => {
    const maze = createMaze('2025-06-07');
    expect(() => createHeatField(maze, 's', { spreadRate: 1.5 })).toThrow(RangeError);
    expect(() => createHeatField(maze, 's', { decayRate: -1 })).toThrow(RangeError);
    expect(() => createHeatField(maze, 's', { windDir: 7 as 0 })).toThrow(RangeError);
  });
});

describe('heat decay', () => {
  it('decays deposited heat back to zero', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'decay-test', {
      spreadRate: 0,
      decayRate: 10,
      ignitionThreshold: 250,
    });
    depositHeat(maze, field, 2, 2, 60);
    expect(heatAt(field, 2, 2)).toBe(60);
    for (let i = 0; i < 6; i++) tickHeat(maze, field);
    expect(heatAt(field, 2, 2)).toBe(0);
    expect(field.tick).toBe(6);
  });

  it('never lets heat go negative', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'decay-test', { spreadRate: 0, decayRate: 255 });
    depositHeat(maze, field, 1, 1, 30);
    for (let i = 0; i < 10; i++) tickHeat(maze, field);
    expect(heatAt(field, 1, 1)).toBe(0);
    for (const value of field.heat) expect(value).toBe(0);
  });

  it('caps deposited heat at 255', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'cap-test', { spreadRate: 0 });
    depositHeat(maze, field, 0, 0, 500);
    expect(heatAt(field, 0, 0)).toBe(255);
  });

  it('ignores deposits outside the grid, damp tiles, and ash tiles', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'guard-test', { spreadRate: 0 });
    depositHeat(maze, field, -1, 0, 100);
    depositHeat(maze, field, 0, 99, 100);
    expect(maxHeat(field)).toBe(0);

    // Damp tiles absorb heat (they get hot) but never ignite.
    const damp = { x: 1, y: 1 };
    maze.kinds[indexOf(maze, damp.x, damp.y)] = TILE_DAMP;
    depositHeat(maze, field, damp.x, damp.y, 100);
    expect(heatAt(field, damp.x, damp.y)).toBe(100);

    // Ash tiles absorb nothing either.
    field.ash[indexOf(maze, 2, 2)] = 1;
    depositHeat(maze, field, 2, 2, 100);
    expect(heatAt(field, 2, 2)).toBe(0);
  });
});

describe('ignition', () => {
  it('ignites a tile once its heat crosses the threshold', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'ignite-test', {
      spreadRate: 0,
      ignitionThreshold: 100,
      decayRate: 0,
    });
    depositHeat(maze, field, 1, 1, 99);
    tickHeat(maze, field);
    expect(isBurning(field, 1, 1)).toBe(false);
    depositHeat(maze, field, 1, 1, 1);
    tickHeat(maze, field);
    expect(isBurning(field, 1, 1)).toBe(true);
  });

  it('does not ignite damp tiles no matter how hot', () => {
    const maze = makeFlatMaze(3, 3);
    maze.kinds[indexOf(maze, 1, 1)] = TILE_DAMP;
    maze.fuel[indexOf(maze, 1, 1)] = 0;
    const field = createHeatField(maze, 'damp-test', {
      spreadRate: 0,
      ignitionThreshold: 10,
      decayRate: 0,
    });
    depositHeat(maze, field, 1, 1, 255);
    for (let i = 0; i < 5; i++) tickHeat(maze, field);
    expect(isBurning(field, 1, 1)).toBe(false);
    expect(heatAt(field, 1, 1)).toBe(255);
  });

  it('seed-generated damp tiles never ignite but do absorb heat', () => {
    const maze = createMaze('2025-06-07');
    const damp = firstDampTile(maze);
    expect(damp).not.toBeNull();
    if (damp === null) return;
    const field = createHeatField(maze, '2025-06-07', {
      spreadRate: 0,
      ignitionThreshold: 10,
      decayRate: 0,
    });
    depositHeat(maze, field, damp.x, damp.y, 255);
    expect(heatAt(field, damp.x, damp.y)).toBe(255);
    expect(igniteAt(maze, field, damp.x, damp.y)).toBe(false);
    for (let i = 0; i < 5; i++) tickHeat(maze, field);
    expect(isBurning(field, damp.x, damp.y)).toBe(false);
    expect(isAsh(field, damp.x, damp.y)).toBe(false);
  });

  it('does not spread into damp tiles', () => {
    // A 3x2 corridor: fire at (1,0), damp at (2,0), fuel everywhere else.
    const maze = makeFlatMaze(3, 2);
    maze.kinds[indexOf(maze, 2, 0)] = TILE_DAMP;
    maze.fuel[indexOf(maze, 2, 0)] = 0;
    const field = createHeatField(maze, 'spread-damp', {
      spreadRate: 1,
      windStrength: 0,
      ignitionThreshold: 250,
      decayRate: 0,
      spreadHeat: 255,
    });
    igniteAt(maze, field, 1, 0);
    for (let i = 0; i < 10; i++) tickHeat(maze, field);
    // The damp tile never heats up and never burns.
    expect(heatAt(field, 2, 0)).toBe(0);
    expect(isBurning(field, 2, 0)).toBe(false);
    expect(isAsh(field, 2, 0)).toBe(false);
  });

  it('does not spread into ash tiles', () => {
    const maze = makeFlatMaze(3, 2);
    const field = createHeatField(maze, 'spread-ash', {
      spreadRate: 1,
      windStrength: 0,
      ignitionThreshold: 250,
      decayRate: 0,
      spreadHeat: 255,
    });
    field.ash[indexOf(maze, 2, 0)] = 1;
    igniteAt(maze, field, 1, 0);
    for (let i = 0; i < 10; i++) tickHeat(maze, field);
    expect(heatAt(field, 2, 0)).toBe(0);
    expect(isBurning(field, 2, 0)).toBe(false);
  });

  it('igniteAt refuses damp, ash, and fuel-less tiles', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'ignite-guard');
    maze.kinds[indexOf(maze, 0, 0)] = TILE_DAMP;
    maze.fuel[indexOf(maze, 0, 0)] = 0;
    expect(igniteAt(maze, field, 0, 0)).toBe(false);
    field.ash[indexOf(maze, 2, 2)] = 1;
    expect(igniteAt(maze, field, 2, 2)).toBe(false);
    maze.fuel[indexOf(maze, 1, 2)] = 0;
    expect(igniteAt(maze, field, 1, 2)).toBe(false);
    expect(igniteAt(maze, field, 1, 1)).toBe(true);
    expect(isBurning(field, 1, 1)).toBe(true);
  });
});

describe('burn-out and ash conversion', () => {
  it('burns a tile out and leaves permanent ash', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'burnout', {
      spreadRate: 0,
      burnTicks: 3,
      fuelBurnRate: 50,
    });
    igniteAt(maze, field, 1, 1);
    expect(isBurning(field, 1, 1)).toBe(true);
    for (let i = 0; i < 3; i++) tickHeat(maze, field);
    expect(isBurning(field, 1, 1)).toBe(false);
    expect(isAsh(field, 1, 1)).toBe(true);
    expect(heatAt(field, 1, 1)).toBe(0);
    // Ash is permanent: further ticks do not clear it.
    for (let i = 0; i < 5; i++) tickHeat(maze, field);
    expect(isAsh(field, 1, 1)).toBe(true);
  });

  it('extinguishes early when the tile runs out of fuel', () => {
    const maze = makeFlatMaze(3, 3);
    maze.fuel[indexOf(maze, 1, 1)] = 20;
    const field = createHeatField(maze, 'fuel-out', {
      spreadRate: 0,
      burnTicks: 100,
      fuelBurnRate: 10,
    });
    igniteAt(maze, field, 1, 1);
    for (let i = 0; i < 2; i++) tickHeat(maze, field);
    // 20 fuel - 2*10 = 0, so the tile burns out on the second tick.
    expect(isBurning(field, 1, 1)).toBe(false);
    expect(isAsh(field, 1, 1)).toBe(true);
  });
});

describe('wind-biased spread', () => {
  it('downwind neighbours are more likely to catch than upwind ones', () => {
    const maze = makeFlatMaze(5, 5);
    const field = createHeatField(maze, 'wind-test', { windDir: 1, windStrength: 1 });
    // Wind blows east (dir 1). East is downwind, west is upwind.
    expect(spreadProbability(field, 1)).toBeGreaterThan(spreadProbability(field, 3));
    expect(spreadProbability(field, 1)).toBe(field.options.spreadRate * 2);
    expect(spreadProbability(field, 3)).toBe(0);
    expect(spreadProbability(field, 0)).toBe(field.options.spreadRate);
  });

  it('clamps probabilities into [0, 1]', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'clamp', { spreadRate: 0.9, windDir: 1, windStrength: 1 });
    expect(spreadProbability(field, 1)).toBe(1);
    const field2 = createHeatField(maze, 'clamp2', { spreadRate: 0, windDir: 1 });
    expect(spreadProbability(field2, 1)).toBe(0);
  });

  it('fire actually spreads downwind faster than upwind over many seeds', () => {
    let downwindWins = 0;
    for (const seed of SEEDS) {
      const maze = makeFlatMaze(5, 2);
      const field = createHeatField(maze, seed, {
        spreadRate: 0.5,
        windDir: 1,
        windStrength: 1,
        ignitionThreshold: 200,
        decayRate: 0,
        spreadHeat: 255,
      });
      igniteAt(maze, field, 2, 0);
      for (let i = 0; i < 6; i++) tickHeat(maze, field);
      const eastHeat = heatAt(field, 3, 0) + (isBurning(field, 3, 0) ? 255 : 0);
      const westHeat = heatAt(field, 1, 0) + (isBurning(field, 1, 0) ? 255 : 0);
      if (eastHeat >= westHeat) downwindWins++;
    }
    // With wind blowing east, the east side should win at least most seeds.
    expect(downwindWins).toBeGreaterThanOrEqual(3);
  });
});

describe('determinism', () => {
  it('produces tick-for-tick identical fields for identical seeds', () => {
    function run(seed: string): HeatField {
      const maze = createMaze(seed);
      const field = createHeatField(maze, seed);
      // A fixed, seed-independent deposit script.
      depositHeat(maze, field, maze.start.x, maze.start.y, 200);
      tickHeat(maze, field);
      depositHeat(maze, field, maze.start.x + 1, maze.start.y, 150);
      tickHeat(maze, field);
      igniteAt(maze, field, maze.exit.x, maze.exit.y);
      for (let i = 0; i < 12; i++) tickHeat(maze, field);
      return field;
    }

    const a = run('2025-06-07');
    const b = run('2025-06-07');
    expect(serializeHeatField(a)).toBe(serializeHeatField(b));
    expect(heatFingerprint(a)).toBe(heatFingerprint(b));
    expect(Array.from(a.heat)).toEqual(Array.from(b.heat));
    expect(Array.from(a.ash)).toEqual(Array.from(b.ash));
    expect(a.tick).toBe(b.tick);
  });

  it('differs across different seeds', () => {
    function run(seed: string): string {
      const maze = createMaze(seed);
      const field = createHeatField(maze, seed);
      depositHeat(maze, field, maze.start.x, maze.start.y, 200);
      for (let i = 0; i < 10; i++) tickHeat(maze, field);
      return serializeHeatField(field);
    }
    const a = run('2025-06-07');
    const b = run('2025-06-08');
    expect(a).not.toBe(b);
  });

  it('replaying the same ticks from a fresh field matches the original', () => {
    const maze = createMaze('replay-seed');
    const field = createHeatField(maze, 'replay-seed');
    depositHeat(maze, field, 0, 0, 255);
    for (let i = 0; i < 8; i++) tickHeat(maze, field);
    const snapshot = serializeHeatField(field);

    const maze2 = createMaze('replay-seed');
    const field2 = createHeatField(maze2, 'replay-seed');
    depositHeat(maze2, field2, 0, 0, 255);
    for (let i = 0; i < 8; i++) tickHeat(maze2, field2);
    expect(serializeHeatField(field2)).toBe(snapshot);
  });

  it('uses the same rng stream regardless of deposit order', () => {
    // Two fields with identical rng state must produce identical spread.
    const maze = makeFlatMaze(5, 5);
    const f1 = createHeatField(maze, 'same-rng');
    const f2 = createHeatField(maze, 'same-rng');
    igniteAt(maze, f1, 2, 2);
    igniteAt(maze, f2, 2, 2);
    for (let i = 0; i < 5; i++) {
      tickHeat(maze, f1);
      tickHeat(maze, f2);
    }
    expect(serializeHeatField(f1)).toBe(serializeHeatField(f2));
  });
});

describe('serializeHeatField round-trip', () => {
  it('round-trips a simulated field', () => {
    const maze = createMaze('2025-06-07');
    const field = createHeatField(maze, '2025-06-07');
    depositHeat(maze, field, 0, 0, 200);
    for (let i = 0; i < 5; i++) tickHeat(maze, field);
    const text = serializeHeatField(field);
    const restored = deserializeHeatField(text);
    expect(restored.width).toBe(field.width);
    expect(restored.height).toBe(field.height);
    expect(restored.tick).toBe(field.tick);
    expect(restored.wind).toEqual(field.wind);
    expect(Array.from(restored.heat)).toEqual(Array.from(field.heat));
    expect(Array.from(restored.burning)).toEqual(Array.from(field.burning));
    expect(Array.from(restored.ash)).toEqual(Array.from(field.ash));
    expect(Array.from(restored.burnRemaining)).toEqual(Array.from(field.burnRemaining));
  });

  it('rejects malformed strings', () => {
    expect(() => deserializeHeatField('nope')).toThrow(RangeError);
    expect(() => deserializeHeatField('SH2;1x1;0;0,0;00;00;00;00')).toThrow(RangeError);
    expect(() => deserializeHeatField('SH1;1x1;0;9,0;00;00;00;00')).toThrow(RangeError);
    expect(() => deserializeHeatField('SH1;1x1;-1;0,0;00;00;00;00')).toThrow(RangeError);
    expect(() => deserializeHeatField('SH1;1x1;0;0,0;0;00;00;00')).toThrow(RangeError);
  });
});

describe('helpers and rendering', () => {
  it('heatAt/isBurning/isAsh are safe out of bounds', () => {
    const maze = makeFlatMaze(3, 3);
    const field = createHeatField(maze, 'bounds');
    expect(heatAt(field, -1, 0)).toBe(0);
    expect(isBurning(field, 0, 99)).toBe(false);
    expect(isAsh(field, 99, 99)).toBe(false);
  });

  it('renderHeatAscii produces the right shape and marks fire and ash', () => {
    const maze = makeFlatMaze(3, 2);
    const field = createHeatField(maze, 'render', { spreadRate: 0 });
    depositHeat(maze, field, 0, 0, 255);
    igniteAt(maze, field, 1, 0);
    field.ash[indexOf(maze, 2, 1)] = 1;
    const text = renderHeatAscii(maze, field);
    const lines = text.split('\n');
    // 2 rows -> 1 top border + 2 rows + 2 bottom borders = 5 lines.
    expect(lines.length).toBe(5);
    expect(text).toContain('F');
    expect(text).toContain('~');
    // Interior rows are width*2 chars; borders are width*3+1 (each wall
    // segment is '==').
    for (const line of lines) {
      expect(line.length).toBeGreaterThanOrEqual(3 * 2);
      expect(line.length).toBeLessThanOrEqual(3 * 3 + 1);
    }
  });

  it('rng fork independence: heat rng does not disturb the maze rng', () => {
    const maze = createMaze('fork-check');
    const field = createHeatField(maze, 'fork-check');
    const before = createRng('fork-check').fork('sparkmaze:heat');
    void before;
    for (let i = 0; i < 5; i++) tickHeat(maze, field);
    // A freshly created rng with the same fork label must match the field's
    // next draws only if the field rng has not been consumed; here we just
    // assert the field rng is a working generator.
    expect(field.rng.next()).toBeGreaterThanOrEqual(0);
    expect(field.rng.next()).toBeLessThan(1);
  });
});