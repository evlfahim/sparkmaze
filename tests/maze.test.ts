import { describe, expect, it } from 'vitest';
import {
  WALL_E,
  WALL_N,
  WALL_S,
  WALL_W,
  TILE_DAMP,
  TILE_FLOOR,
  TILE_FUEL,
  deserializeMaze,
  deadEndCount,
  edgeCount,
  fuelAt,
  hasWall,
  indexOf,
  isDeadEnd,
  isFullyReachable,
  isOpen,
  kindAt,
  mazeFingerprint,
  neighbour,
  neighbours,
  reachableCount,
  renderAscii,
  serializeMaze,
  shortestPath,
  createMaze,
  type Maze,
} from '../src/engine/maze';
import { createRng } from '../src/engine/rng';

const SEEDS = [
  '2025-06-07',
  'sparkmaze-daily:2025-06-07',
  'alpha',
  'beta',
  '42',
  123456,
  0,
  0xffffffff,
];

function allSeeds(): (string | number)[] {
  return SEEDS;
}

function fingerprint(maze: Maze): string {
  return serializeMaze(maze);
}

describe('createMaze structure', () => {
  it('defaults to a 15x15 grid with a corner start and exit', () => {
    const maze = createMaze('2025-06-07');
    expect(maze.width).toBe(15);
    expect(maze.height).toBe(15);
    expect(maze.walls.length).toBe(225);
    expect(maze.kinds.length).toBe(225);
    expect(maze.fuel.length).toBe(225);
    expect(maze.start).toEqual({ x: 0, y: 0 });
    expect(maze.exit).toEqual({ x: 14, y: 14 });
  });

  it('honours custom dimensions', () => {
    const maze = createMaze('dims', { width: 7, height: 11 });
    expect(maze.width).toBe(7);
    expect(maze.height).toBe(11);
    expect(maze.walls.length).toBe(77);
    expect(maze.exit).toEqual({ x: 6, y: 10 });
  });

  it('rejects invalid dimensions and densities', () => {
    expect(() => createMaze('bad', { width: 1 })).toThrow(RangeError);
    expect(() => createMaze('bad', { height: 0 })).toThrow(RangeError);
    expect(() => createMaze('bad', { width: 3.5 })).toThrow(RangeError);
    expect(() => createMaze('bad', { braid: 1.5 })).toThrow(RangeError);
    expect(() => createMaze('bad', { fuelDensity: -0.1 })).toThrow(RangeError);
  });

  it('starts from fully walled cells and carves every interior wall pair consistently', () => {
    const maze = createMaze('walls', { width: 9, height: 9 });
    // Wall bits are symmetric: if A has no wall east, B has no wall west.
    for (let y = 0; y < maze.height; y++) {
      for (let x = 0; x < maze.width; x++) {
        const w = maze.walls[indexOf(maze, x, y)] ?? 0;
        expect(w & 0b1111_0000).toBe(0); // only the four low bits are used
        if (x + 1 < maze.width) {
          const east = maze.walls[indexOf(maze, x + 1, y)] ?? 0;
          expect((w & WALL_E) === 0).toBe((east & WALL_W) === 0);
        }
        if (y + 1 < maze.height) {
          const south = maze.walls[indexOf(maze, x, y + 1)] ?? 0;
          expect((w & WALL_S) === 0).toBe((south & WALL_N) === 0);
        }
      }
    }
  });

  it('has no wall between the start and its only neighbour direction', () => {
    const maze = createMaze('start-open', { width: 5, height: 5 });
    const openSides = neighbours(maze, maze.start.x, maze.start.y).filter((n) =>
      isOpen(maze, maze.start.x, maze.start.y, n.dir),
    );
    expect(openSides.length).toBeGreaterThanOrEqual(1);
  });
});

describe('reachability', () => {
  it('every cell is reachable from the start for many seeds and sizes', () => {
    for (const seed of allSeeds()) {
      for (const size of [2, 3, 5, 9, 15, 23]) {
        const maze = createMaze(seed, { width: size, height: size });
        expect(isFullyReachable(maze, maze.start)).toBe(true);
        expect(reachableCount(maze, maze.start)).toBe(size * size);
      }
    }
  });

  it('the exit is reachable from the start', () => {
    for (const seed of allSeeds()) {
      const maze = createMaze(seed);
      const path = shortestPath(maze, maze.start, maze.exit);
      expect(path).not.toBeNull();
      expect(path?.[0]).toEqual(maze.start);
      expect(path?.[path.length - 1]).toEqual(maze.exit);
    }
  });

  it('shortest paths only step through open walls and stay in bounds', () => {
    const maze = createMaze('path-check', { width: 13, height: 13 });
    const path = shortestPath(maze, maze.start, maze.exit);
    expect(path).not.toBeNull();
    const points = path ?? [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a === undefined || b === undefined) continue;
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1);
      const dir = a.x === b.x ? (a.y < b.y ? 2 : 0) : a.x < b.x ? 1 : 3;
      expect(isOpen(maze, a.x, a.y, dir as 0 | 1 | 2 | 3)).toBe(true);
    }
  });

  it('braiding adds loops: more edges and fewer dead ends than a perfect maze', () => {
    const perfect = createMaze('braid', { width: 15, height: 15, braid: 0 });
    const braided = createMaze('braid', { width: 15, height: 15, braid: 0.6 });
    expect(edgeCount(braided)).toBeGreaterThan(edgeCount(perfect));
    expect(deadEndCount(braided)).toBeLessThan(deadEndCount(perfect));
    // A perfect maze on n cells has exactly n - 1 edges.
    expect(edgeCount(perfect)).toBe(15 * 15 - 1);
    expect(isFullyReachable(braided, braided.start)).toBe(true);
  });

  it('braid = 1 removes every dead end', () => {
    const maze = createMaze('full-braid', { width: 11, height: 11, braid: 1 });
    expect(deadEndCount(maze)).toBe(0);
    expect(isFullyReachable(maze, maze.start)).toBe(true);
  });
});

describe('seed reproducibility', () => {
  it('identical seeds produce byte-identical mazes', () => {
    for (const seed of allSeeds()) {
      const a = createMaze(seed, { width: 11, height: 13 });
      const b = createMaze(seed, { width: 11, height: 13 });
      expect(fingerprint(a)).toBe(fingerprint(b));
      expect(mazeFingerprint(a)).toBe(mazeFingerprint(b));
    }
  });

  it('different seeds produce different mazes', () => {
    const a = createMaze('2025-06-07');
    const b = createMaze('2025-06-08');
    expect(fingerprint(a)).not.toBe(fingerprint(b));
  });

  it('the mulberry32 algorithm is reproducible and differs from xoshiro', () => {
    const a = createMaze('algo', { algorithm: 'mulberry32' });
    const b = createMaze('algo', { algorithm: 'mulberry32' });
    const c = createMaze('algo', { algorithm: 'xoshiro128ss' });
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).not.toBe(fingerprint(c));
  });

  it('serialization round-trips exactly', () => {
    const maze = createMaze('round-trip', { width: 9, height: 7 });
    const text = serializeMaze(maze);
    const restored = deserializeMaze(text);
    expect(restored.width).toBe(maze.width);
    expect(restored.height).toBe(maze.height);
    expect(restored.start).toEqual(maze.start);
    expect(restored.exit).toEqual(maze.exit);
    expect(Array.from(restored.walls)).toEqual(Array.from(maze.walls));
    expect(Array.from(restored.kinds)).toEqual(Array.from(maze.kinds));
    expect(Array.from(restored.fuel)).toEqual(Array.from(maze.fuel));
    expect(mazeFingerprint(restored)).toBe(mazeFingerprint(maze));
  });

  it('deserializeMaze rejects malformed strings', () => {
    expect(() => deserializeMaze('nope')).toThrow(RangeError);
    expect(() => deserializeMaze('SM1;3x3;0,0;2,2;00')).toThrow(RangeError);
    expect(() => deserializeMaze('SM1;1x1;0,0;0,0;zz')).toThrow(RangeError);
  });
});

describe('tile placement', () => {
  it('places fuel, damp, and ash-prone tiles from the seed', () => {
    const maze = createMaze('tiles', { width: 25, height: 25 });
    const counts = { fuel: 0, damp: 0, ash: 0, floor: 0 };
    for (let y = 0; y < maze.height; y++) {
      for (let x = 0; x < maze.width; x++) {
        switch (kindAt(maze, x, y)) {
          case TILE_FUEL:
            counts.fuel++;
            break;
          case TILE_DAMP:
            counts.damp++;
            break;
          case 3:
            counts.ash++;
            break;
          default:
            counts.floor++;
        }
      }
    }
    // Densities: fuel 0.12, damp 0.08, ash 0.06 over 625 cells.
    expect(counts.fuel).toBeGreaterThan(0);
    expect(counts.damp).toBeGreaterThan(0);
    expect(counts.ash).toBeGreaterThan(0);
    expect(counts.floor).toBeGreaterThan(0);
    expect(counts.fuel).toBeLessThan(625 * 0.25);
    expect(counts.fuel + counts.damp + counts.ash + counts.floor).toBe(625);
  });

  it('zero densities produce an all-floor maze', () => {
    const maze = createMaze('no-tiles', {
      width: 9,
      height: 9,
      fuelDensity: 0,
      dampDensity: 0,
      ashDensity: 0,
    });
    for (let i = 0; i < maze.kinds.length; i++) {
      expect(maze.kinds[i]).toBe(TILE_FLOOR);
      expect(maze.fuel[i]).toBeGreaterThan(0);
    }
  });

  it('damp tiles carry no fuel and fuel tiles burn hot', () => {
    const maze = createMaze('fuel-values', { width: 21, height: 21 });
    let sawFuel = false;
    let sawDamp = false;
    for (let y = 0; y < maze.height; y++) {
      for (let x = 0; x < maze.width; x++) {
        const kind = kindAt(maze, x, y);
        const fuel = fuelAt(maze, x, y);
        expect(fuel).toBeGreaterThanOrEqual(0);
        expect(fuel).toBeLessThanOrEqual(255);
        if (kind === TILE_DAMP) {
          sawDamp = true;
          expect(fuel).toBe(0);
        }
        if (kind === TILE_FUEL) {
          sawFuel = true;
          expect(fuel).toBeGreaterThanOrEqual(128);
        }
      }
    }
    expect(sawFuel).toBe(true);
    expect(sawDamp).toBe(true);
  });

  it('start and exit are always plain floor', () => {
    for (const seed of allSeeds()) {
      const maze = createMaze(seed, { width: 13, height: 13 });
      expect(kindAt(maze, maze.start.x, maze.start.y)).toBe(TILE_FLOOR);
      expect(kindAt(maze, maze.exit.x, maze.exit.y)).toBe(TILE_FLOOR);
    }
  });

  it('tile layout is reproducible and independent of braid setting', () => {
    const a = createMaze('layout', { width: 11, height: 11, braid: 0 });
    const b = createMaze('layout', { width: 11, height: 11, braid: 0 });
    const c = createMaze('layout', { width: 11, height: 11, braid: 0.5 });
    expect(Array.from(a.kinds)).toEqual(Array.from(b.kinds));
    expect(Array.from(a.fuel)).toEqual(Array.from(b.fuel));
    // Braiding changes walls only, never the tile classification.
    expect(Array.from(a.kinds)).toEqual(Array.from(c.kinds));
    expect(Array.from(a.fuel)).toEqual(Array.from(c.fuel));
  });
});

describe('maze helpers', () => {
  it('dead ends have exactly one open side', () => {
    const maze = createMaze('dead-ends', { width: 15, height: 15 });
    for (let y = 0; y < maze.height; y++) {
      for (let x = 0; x < maze.width; x++) {
        const open = neighbours(maze, x, y).filter((n) =>
          isOpen(maze, x, y, n.dir),
        ).length;
        expect(isDeadEnd(maze, x, y)).toBe(open === 1);
      }
    }
  });

  it('out-of-bounds queries are safe', () => {
    const maze = createMaze('bounds', { width: 5, height: 5 });
    expect(hasWall(maze, -1, 0, 0)).toBe(false);
    expect(hasWall(maze, 99, 99, 2)).toBe(false);
    expect(neighbour(maze, 0, 0, 0)).toBeNull();
    expect(neighbour(maze, 4, 4, 1)).toBeNull();
    expect(kindAt(maze, 99, 99)).toBe(TILE_FLOOR);
    expect(fuelAt(maze, 99, 99)).toBe(0);
    expect(neighbours(maze, 0, 0).length).toBe(2);
    expect(shortestPath(maze, { x: -1, y: 0 }, maze.exit)).toBeNull();
  });

  it('hasWall rejects invalid directions', () => {
    const maze = createMaze('dir', { width: 5, height: 5 });
    expect(() => hasWall(maze, 0, 0, 9 as 0)).toThrow(RangeError);
  });

  it('renderAscii draws a bordered grid of the right size', () => {
    const maze = createMaze('ascii', { width: 5, height: 4 });
    const lines = renderAscii(maze).split('\n');
    // 1 top border + height * (row + border)
    expect(lines.length).toBe(1 + 4 * 2);
    expect(lines[0]?.length).toBe(5 * 3 + 1);
    expect(lines[1]?.length).toBe(5 * 3);
    expect(lines[0]?.startsWith('+')).toBe(true);
  });

  it('a hand-built maze behaves as expected', () => {
    // 3x1 corridor: cells (0,0)-(1,0)-(2,0), all other walls intact.
    const maze: Maze = {
      width: 3,
      height: 1,
      walls: new Uint8Array([
        WALL_N | WALL_S | WALL_W, // (0,0): open east only
        WALL_N | WALL_S, // (1,0): open west and east
        WALL_N | WALL_S | WALL_E, // (2,0): open west only
      ]),
      kinds: new Uint8Array([TILE_FLOOR, TILE_FUEL, TILE_DAMP]),
      fuel: new Uint8Array([40, 200, 0]),
      start: { x: 0, y: 0 },
      exit: { x: 2, y: 0 },
    };
    expect(isFullyReachable(maze, maze.start)).toBe(true);
    expect(shortestPath(maze, maze.start, maze.exit)).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);
    expect(deadEndCount(maze)).toBe(2);
    expect(edgeCount(maze)).toBe(2);
    expect(kindAt(maze, 1, 0)).toBe(TILE_FUEL);
    expect(kindAt(maze, 2, 0)).toBe(TILE_DAMP);
    expect(fuelAt(maze, 1, 0)).toBe(200);
  });

  it('generation does not consume the caller rng stream', () => {
    const rng = createRng('caller');
    const before = rng.next();
    createMaze('caller', { width: 9, height: 9 });
    const after = createRng('caller');
    expect(after.next()).toBe(before);
  });
});