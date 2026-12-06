/**
 * Deterministic maze generation for SparkMaze.
 *
 * A maze is a rectangular grid of cells. Every cell stores a 4-bit wall mask
 * (N|E|S|W) where a set bit means "a wall is present on that side", plus a
 * tile kind and a fuel amount. Generation is a seeded recursive backtracker
 * (guarantees a spanning tree, so every cell is reachable), optionally
 * braided (dead ends opened into loops), then tiles are classified into
 * floor / fuel / damp / ash-prone from the same seed.
 *
 * DOM-free by design: no window, document, or canvas usage anywhere here.
 */

import { createRng, hashString, type Rng, type RngSeed } from './rng';

/** Wall bit for the north side (dy = -1). */
export const WALL_N = 1;
/** Wall bit for the east side (dx = +1). */
export const WALL_E = 2;
/** Wall bit for the south side (dy = +1). */
export const WALL_S = 4;
/** Wall bit for the west side (dx = -1). */
export const WALL_W = 8;
/** A cell fully enclosed by walls. */
export const WALL_ALL = WALL_N | WALL_E | WALL_S | WALL_W;

/** Direction indices, ordered N, E, S, W. */
export type Direction = 0 | 1 | 2 | 3;

interface DirInfo {
  dx: number;
  dy: number;
  /** Wall bit on the current cell for this direction. */
  bit: number;
  /** Wall bit on the neighbour cell for the reverse direction. */
  oppositeBit: number;
}

const DIRS: readonly DirInfo[] = [
  { dx: 0, dy: -1, bit: WALL_N, oppositeBit: WALL_S },
  { dx: 1, dy: 0, bit: WALL_E, oppositeBit: WALL_W },
  { dx: 0, dy: 1, bit: WALL_S, oppositeBit: WALL_N },
  { dx: -1, dy: 0, bit: WALL_W, oppositeBit: WALL_E },
] as const;

/** Tile classification, stored as small integers so mazes serialize cheaply. */
export const TILE_FLOOR = 0;
/** Fuel-dense tile: ignites easily and burns hot (a wall you can burn through). */
export const TILE_FUEL = 1;
/** Damp tile: will not ignite; the natural firebreak material. */
export const TILE_DAMP = 2;
/** Ash-prone tile: leaves permanent ash behind after it burns. */
export const TILE_ASH_PRONE = 3;

export type TileKind =
  | typeof TILE_FLOOR
  | typeof TILE_FUEL
  | typeof TILE_DAMP
  | typeof TILE_ASH_PRONE;

/** Human-readable tile name (for the CLI and UI). */
export const TILE_KIND_NAMES: readonly string[] = [
  'floor',
  'fuel',
  'damp',
  'ash-prone',
] as const;

/** A grid coordinate. */
export interface Point {
  x: number;
  y: number;
}

/** A generated maze. All arrays are row-major with length width * height. */
export interface Maze {
  readonly width: number;
  readonly height: number;
  /** Per-cell wall bitmask (WALL_N | WALL_E | WALL_S | WALL_W). */
  readonly walls: Uint8Array;
  /** Per-cell tile kind (TILE_* constants). */
  readonly kinds: Uint8Array;
  /** Per-cell fuel amount, 0..255. Damp tiles are always 0. */
  readonly fuel: Uint8Array;
  /** Spark spawn cell. */
  readonly start: Point;
  /** Goal cell. */
  readonly exit: Point;
}

/** Tunable knobs for maze generation. */
export interface MazeOptions {
  /** Grid width in cells (>= 2). Default 15. */
  readonly width?: number;
  /** Grid height in cells (>= 2). Default 15. */
  readonly height?: number;
  /** Probability that each dead end is opened into a loop, 0..1. Default 0.15. */
  readonly braid?: number;
  /** Share of cells that become fuel-dense, 0..1. Default 0.12. */
  readonly fuelDensity?: number;
  /** Share of cells that become damp, 0..1. Default 0.08. */
  readonly dampDensity?: number;
  /** Share of cells that become ash-prone, 0..1. Default 0.06. */
  readonly ashDensity?: number;
  /** Which PRNG to use. Default 'xoshiro128ss'. */
  readonly algorithm?: 'xoshiro128ss' | 'mulberry32';
}

/** Resolved options after validation. */
interface ResolvedOptions {
  width: number;
  height: number;
  braid: number;
  fuelDensity: number;
  dampDensity: number;
  ashDensity: number;
  algorithm: 'xoshiro128ss' | 'mulberry32';
}

const DEFAULTS: ResolvedOptions = {
  width: 15,
  height: 15,
  braid: 0.15,
  fuelDensity: 0.12,
  dampDensity: 0.08,
  ashDensity: 0.06,
  algorithm: 'xoshiro128ss',
};

function resolveOptions(options: MazeOptions): ResolvedOptions {
  const width = options.width ?? DEFAULTS.width;
  const height = options.height ?? DEFAULTS.height;
  for (const [name, value] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (!Number.isInteger(value) || value < 2) {
      throw new RangeError(`${name} must be an integer >= 2, got ${value}`);
    }
  }
  const resolved: ResolvedOptions = {
    width,
    height,
    braid: options.braid ?? DEFAULTS.braid,
    fuelDensity: options.fuelDensity ?? DEFAULTS.fuelDensity,
    dampDensity: options.dampDensity ?? DEFAULTS.dampDensity,
    ashDensity: options.ashDensity ?? DEFAULTS.ashDensity,
    algorithm: options.algorithm ?? DEFAULTS.algorithm,
  };
  for (const [name, value] of [
    ['braid', resolved.braid],
    ['fuelDensity', resolved.fuelDensity],
    ['dampDensity', resolved.dampDensity],
    ['ashDensity', resolved.ashDensity],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(`${name} must be in [0, 1], got ${value}`);
    }
  }
  return resolved;
}

/** Flat index of a cell. */
export function indexOf(maze: Pick<Maze, 'width'>, x: number, y: number): number {
  return y * maze.width + x;
}

/** True when the coordinate is inside the grid. */
export function inBounds(maze: Pick<Maze, 'width' | 'height'>, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < maze.width && y < maze.height;
}

/** Wall bitmask of a cell (0 when out of bounds). */
export function wallsAt(maze: Maze, x: number, y: number): number {
  if (!inBounds(maze, x, y)) return 0;
  return maze.walls[indexOf(maze, x, y)] ?? 0;
}

/** True when a wall exists between (x, y) and the neighbour in `dir`. */
export function hasWall(maze: Maze, x: number, y: number, dir: Direction): boolean {
  const info = DIRS[dir];
  if (info === undefined) throw new RangeError(`direction must be 0..3, got ${dir}`);
  return (wallsAt(maze, x, y) & info.bit) !== 0;
}

/** True when the spark can walk from (x, y) to the neighbour in `dir`. */
export function isOpen(maze: Maze, x: number, y: number, dir: Direction): boolean {
  return !hasWall(maze, x, y, dir);
}

/** Neighbour coordinate for a direction, or null when out of bounds. */
export function neighbour(maze: Pick<Maze, 'width' | 'height'>, x: number, y: number, dir: Direction): Point | null {
  const info = DIRS[dir];
  if (info === undefined) throw new RangeError(`direction must be 0..3, got ${dir}`);
  const nx = x + info.dx;
  const ny = y + info.dy;
  return inBounds(maze, nx, ny) ? { x: nx, y: ny } : null;
}

/** All in-bounds neighbours with their direction, walls ignored. */
export function neighbours(maze: Maze, x: number, y: number): { dir: Direction; point: Point }[] {
  const out: { dir: Direction; point: Point }[] = [];
  for (let dir = 0; dir < 4; dir++) {
    const point = neighbour(maze, x, y, dir as Direction);
    if (point !== null) out.push({ dir: dir as Direction, point });
  }
  return out;
}

/** Count of open (walkable) sides of a cell. */
export function openSideCount(maze: Maze, x: number, y: number): number {
  let count = 0;
  for (let dir = 0; dir < 4; dir++) {
    if (neighbour(maze, x, y, dir as Direction) !== null && isOpen(maze, x, y, dir as Direction)) {
      count++;
    }
  }
  return count;
}

/** True when the cell is a dead end (exactly one open side). */
export function isDeadEnd(maze: Maze, x: number, y: number): boolean {
  return openSideCount(maze, x, y) === 1;
}

/** Tile kind of a cell (TILE_FLOOR when out of bounds). */
export function kindAt(maze: Maze, x: number, y: number): TileKind {
  if (!inBounds(maze, x, y)) return TILE_FLOOR;
  return (maze.kinds[indexOf(maze, x, y)] ?? TILE_FLOOR) as TileKind;
}

/** Fuel amount of a cell (0 when out of bounds). */
export function fuelAt(maze: Maze, x: number, y: number): number {
  if (!inBounds(maze, x, y)) return 0;
  return maze.fuel[indexOf(maze, x, y)] ?? 0;
}

/** Remove the wall between two adjacent cells (no-op when not adjacent). */
function carveBetween(maze: Maze, ax: number, ay: number, bx: number, by: number): void {
  const dx = bx - ax;
  const dy = by - ay;
  for (let dir = 0; dir < 4; dir++) {
    const info = DIRS[dir];
    if (info === undefined) continue;
    if (info.dx === dx && info.dy === dy) {
      const a = indexOf(maze, ax, ay);
      const b = indexOf(maze, bx, by);
      const wa = maze.walls[a] ?? 0;
      const wb = maze.walls[b] ?? 0;
      maze.walls[a] = (wa & ~info.bit) as number;
      maze.walls[b] = (wb & ~info.oppositeBit) as number;
      return;
    }
  }
}

/**
 * Recursive backtracker, iteratively (explicit stack so big mazes are safe).
 * Produces a perfect maze: a spanning tree over every cell.
 */
function carvePerfectMaze(maze: Maze, rng: Rng): void {
  const { width, height } = maze;
  const visited = new Uint8Array(width * height);
  const startIdx = indexOf(maze, maze.start.x, maze.start.y);
  const stack: number[] = [startIdx];
  visited[startIdx] = 1;

  while (stack.length > 0) {
    const current = stack[stack.length - 1];
    if (current === undefined) break;
    const cx = current % width;
    const cy = Math.floor(current / width);

    const candidates: { dir: Direction; nx: number; ny: number }[] = [];
    for (let dir = 0; dir < 4; dir++) {
      const info = DIRS[dir];
      if (info === undefined) continue;
      const nx = cx + info.dx;
      const ny = cy + info.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if ((visited[ny * width + nx] ?? 0) === 1) continue;
      candidates.push({ dir: dir as Direction, nx, ny });
    }

    if (candidates.length === 0) {
      stack.pop();
      continue;
    }

    const order = rng.shuffle(candidates.map((_, i) => i));
    const chosenIndex = order[0] ?? 0;
    const chosen = candidates[chosenIndex];
    if (chosen === undefined) {
      stack.pop();
      continue;
    }
    carveBetween(maze, cx, cy, chosen.nx, chosen.ny);
    const nextIdx = chosen.ny * width + chosen.nx;
    visited[nextIdx] = 1;
    stack.push(nextIdx);
  }
}

/** Open a fraction of dead ends into loops so the maze has alternate routes. */
function braidMaze(maze: Maze, rng: Rng, probability: number): void {
  if (probability <= 0) return;
  const deadEnds: Point[] = [];
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      if (isDeadEnd(maze, x, y)) deadEnds.push({ x, y });
    }
  }
  const order = rng.shuffle(deadEnds);
  for (const point of order) {
    if (!rng.chance(probability)) continue;
    // Closed sides that lead somewhere: pick one and open it.
    const closed: Direction[] = [];
    for (let dir = 0; dir < 4; dir++) {
      if (neighbour(maze, point.x, point.y, dir as Direction) === null) continue;
      if (hasWall(maze, point.x, point.y, dir as Direction)) closed.push(dir as Direction);
    }
    if (closed.length === 0) continue;
    const shuffled = rng.shuffle(closed);
    const dir = shuffled[0];
    if (dir === undefined) continue;
    const target = neighbour(maze, point.x, point.y, dir);
    if (target === null) continue;
    carveBetween(maze, point.x, point.y, target.x, target.y);
  }
}

/** Fuel range per tile kind. Damp tiles never carry fuel. */
const FUEL_RANGE: Record<TileKind, readonly [number, number]> = {
  [TILE_FLOOR]: [24, 64],
  [TILE_FUEL]: [176, 255],
  [TILE_DAMP]: [0, 0],
  [TILE_ASH_PRONE]: [48, 96],
};

/** Classify tiles from the seed. Start and exit are always plain floor. */
function placeTiles(maze: Maze, rng: Rng, options: ResolvedOptions): void {
  const total = maze.width * maze.height;
  const fuelCut = options.fuelDensity;
  const dampCut = fuelCut + options.dampDensity;
  const ashCut = dampCut + options.ashDensity;

  for (let i = 0; i < total; i++) {
    const roll = rng.next();
    let kind: TileKind;
    if (roll < fuelCut) kind = TILE_FUEL;
    else if (roll < dampCut) kind = TILE_DAMP;
    else if (roll < ashCut) kind = TILE_ASH_PRONE;
    else kind = TILE_FLOOR;
    maze.kinds[i] = kind;

    const range = FUEL_RANGE[kind];
    const [lo, hi] = range;
    const span = hi - lo;
    maze.fuel[i] = span <= 0 ? 0 : lo + rng.nextInt(span + 1);
  }

  // Keep the spawn and the goal clean so the run always starts fairly.
  for (const point of [maze.start, maze.exit]) {
    const i = indexOf(maze, point.x, point.y);
    maze.kinds[i] = TILE_FLOOR;
    const [lo, hi] = FUEL_RANGE[TILE_FLOOR];
    maze.fuel[i] = Math.floor((lo + hi) / 2);
  }
}

/**
 * Generate a maze deterministically from a seed.
 *
 * The same seed plus the same options always yields a byte-identical maze:
 * carving, braiding, and tile placement each draw from an independent fork of
 * the seed's generator, so changing one stage never shifts the others.
 */
export function createMaze(seed: RngSeed, options: MazeOptions = {}): Maze {
  const resolved = resolveOptions(options);
  const { width, height } = resolved;

  const maze: Maze = {
    width,
    height,
    walls: new Uint8Array(width * height).fill(WALL_ALL),
    kinds: new Uint8Array(width * height),
    fuel: new Uint8Array(width * height),
    start: { x: 0, y: 0 },
    exit: { x: width - 1, y: height - 1 },
  };

  const base = createRng(seed, resolved.algorithm);
  carvePerfectMaze(maze, base.fork('sparkmaze:carve'));
  braidMaze(maze, base.fork('sparkmaze:braid'), resolved.braid);
  placeTiles(maze, base.fork('sparkmaze:tiles'), resolved);

  return maze;
}

/** Cells reachable from `from`, in BFS order. */
export function bfsOrder(maze: Maze, from: Point): Point[] {
  if (!inBounds(maze, from.x, from.y)) return [];
  const seen = new Uint8Array(maze.width * maze.height);
  const startIdx = indexOf(maze, from.x, from.y);
  seen[startIdx] = 1;
  const queue: Point[] = [from];
  const order: Point[] = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    order.push(current);
    for (let dir = 0; dir < 4; dir++) {
      if (!isOpen(maze, current.x, current.y, dir as Direction)) continue;
      const next = neighbour(maze, current.x, current.y, dir as Direction);
      if (next === null) continue;
      const idx = indexOf(maze, next.x, next.y);
      if ((seen[idx] ?? 0) === 1) continue;
      seen[idx] = 1;
      queue.push(next);
    }
  }
  return order;
}

/** Number of cells reachable from `from`. */
export function reachableCount(maze: Maze, from: Point): number {
  return bfsOrder(maze, from).length;
}

/** True when every cell of the maze is reachable from `from`. */
export function isFullyReachable(maze: Maze, from: Point): boolean {
  return reachableCount(maze, from) === maze.width * maze.height;
}

/**
 * Shortest walkable path between two cells (BFS, so it is the fewest steps).
 * Returns null when the goal is unreachable. The path includes both ends.
 */
export function shortestPath(maze: Maze, from: Point, to: Point): Point[] | null {
  if (!inBounds(maze, from.x, from.y) || !inBounds(maze, to.x, to.y)) return null;
  const total = maze.width * maze.height;
  const prev = new Int32Array(total).fill(-1);
  const seen = new Uint8Array(total);
  const startIdx = indexOf(maze, from.x, from.y);
  const goalIdx = indexOf(maze, to.x, to.y);
  seen[startIdx] = 1;
  const queue: Point[] = [from];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    const currentIdx = indexOf(maze, current.x, current.y);
    if (currentIdx === goalIdx) {
      const path: Point[] = [];
      let cursor = goalIdx;
      while (cursor !== -1) {
        path.push({ x: cursor % maze.width, y: Math.floor(cursor / maze.width) });
        cursor = prev[cursor] ?? -1;
      }
      return path.reverse();
    }
    for (let dir = 0; dir < 4; dir++) {
      if (!isOpen(maze, current.x, current.y, dir as Direction)) continue;
      const next = neighbour(maze, current.x, current.y, dir as Direction);
      if (next === null) continue;
      const idx = indexOf(maze, next.x, next.y);
      if ((seen[idx] ?? 0) === 1) continue;
      seen[idx] = 1;
      prev[idx] = currentIdx;
      queue.push(next);
    }
  }
  return null;
}

/** Number of dead ends in the maze. */
export function deadEndCount(maze: Maze): number {
  let count = 0;
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      if (isDeadEnd(maze, x, y)) count++;
    }
  }
  return count;
}

/** Number of open interior connections (edges) in the maze. */
export function edgeCount(maze: Maze): number {
  let edges = 0;
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      if (x + 1 < maze.width && isOpen(maze, x, y, 1)) edges++;
      if (y + 1 < maze.height && isOpen(maze, x, y, 2)) edges++;
    }
  }
  return edges;
}

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += HEX[(byte >> 4) & 0xf] ?? '';
    out += HEX[byte & 0xf] ?? '';
  }
  return out;
}

function fromHex(text: string, expectedLength: number, label: string): Uint8Array {
  if (text.length !== expectedLength * 2) {
    throw new RangeError(`${label}: expected ${expectedLength * 2} hex chars, got ${text.length}`);
  }
  const out = new Uint8Array(expectedLength);
  for (let i = 0; i < expectedLength; i++) {
    const high = HEX.indexOf(text[i * 2] ?? '');
    const low = HEX.indexOf(text[i * 2 + 1] ?? '');
    if (high < 0 || low < 0) {
      throw new RangeError(`${label}: invalid hex at byte ${i}`);
    }
    out[i] = (high << 4) | low;
  }
  return out;
}

/**
 * Serialize a maze to a compact, DOM-free hex string. Used by the replay log
 * and by tests that need to compare two mazes byte-for-byte.
 */
export function serializeMaze(maze: Maze): string {
  const total = maze.width * maze.height;
  return [
    'SM1',
    `${maze.width}x${maze.height}`,
    `${maze.start.x},${maze.start.y}`,
    `${maze.exit.x},${maze.exit.y}`,
    toHex(maze.walls.subarray(0, total)),
    toHex(maze.kinds.subarray(0, total)),
    toHex(maze.fuel.subarray(0, total)),
  ].join(';');
}

/** Inverse of {@link serializeMaze}. Throws on malformed input. */
export function deserializeMaze(text: string): Maze {
  const parts = text.split(';');
  if (parts.length !== 7 || parts[0] !== 'SM1') {
    throw new RangeError('not a SparkMaze maze string');
  }
  const dims = parts[1]?.split('x') ?? [];
  const width = Number(dims[0]);
  const height = Number(dims[1]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new RangeError(`bad maze dimensions '${parts[1] ?? ''}'`);
  }
  const total = width * height;
  const startParts = (parts[2] ?? '').split(',').map(Number);
  const exitParts = (parts[3] ?? '').split(',').map(Number);
  const sx = startParts[0];
  const sy = startParts[1];
  const ex = exitParts[0];
  const ey = exitParts[1];
  if (
    sx === undefined ||
    sy === undefined ||
    ex === undefined ||
    ey === undefined ||
    !Number.isInteger(sx) ||
    !Number.isInteger(sy) ||
    !Number.isInteger(ex) ||
    !Number.isInteger(ey)
  ) {
    throw new RangeError('start/exit must be two integers');
  }
  const start = { x: sx, y: sy };
  const exit = { x: ex, y: ey };
  for (const point of [start, exit]) {
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
      throw new RangeError('start/exit outside the maze');
    }
  }
  const maze: Maze = {
    width,
    height,
    walls: fromHex(parts[4] ?? '', total, 'walls'),
    kinds: fromHex(parts[5] ?? '', total, 'kinds'),
    fuel: fromHex(parts[6] ?? '', total, 'fuel'),
    start,
    exit,
  };
  return maze;
}

/** Stable 32-bit fingerprint of a maze (handy for determinism assertions). */
export function mazeFingerprint(maze: Maze): number {
  return hashString(serializeMaze(maze));
}

/** Render the maze as ASCII lines (walls as '#', corridors as '.'). */
export function renderAscii(maze: Maze): string {
  const { width, height } = maze;
  const cellW = 2;
  const lines: string[] = [];
  // Top border.
  let top = '+';
  for (let x = 0; x < width; x++) {
    top += (hasWall(maze, x, 0, 0) ? '==' : '  ') + '+';
  }
  lines.push(top);
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      const east = hasWall(maze, x, y, 1) ? '|' : ' ';
      row += ' '.repeat(cellW - 1) + '.' + east;
    }
    lines.push(row);
    let border = '+';
    for (let x = 0; x < width; x++) {
      border += (hasWall(maze, x, y, 2) ? '==' : '  ') + '+';
    }
    lines.push(border);
  }
  return lines.join('\n');
}