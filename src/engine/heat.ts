/**
 * Heat-field simulation for SparkMaze.
 *
 * The maze is a grid of tiles that carry heat. A spark deposits heat as it
 * moves; when a tile's heat crosses the ignition threshold it catches fire,
 * burns its fuel, and — when exhausted — leaves permanent ash behind. Fire
 * spreads to open neighbours each tick with a probability biased by the wind,
 * while heat decays every tick. Damp tiles never ignite; ash tiles never
 * re-ignite.
 *
 * Everything is fixed-step and deterministic: the same maze, seed, deposits,
 * and tick count always produce a byte-identical heat field. The wind is
 * derived from the seed, so a daily seed gives everyone the same wind too.
 *
 * DOM-free by design: no window, document, or canvas usage anywhere here.
 */

import {
  TILE_ASH_PRONE,
  TILE_DAMP,
  indexOf,
  inBounds,
  isOpen,
  kindAt,
  type Direction,
  type Maze,
} from './maze';
import { createRng, hashString, type Rng, type RngSeed } from './rng';

/** The wind blowing across the maze: a direction plus a strength in [0, 1]. */
export interface Wind {
  /** Direction the wind blows toward (0=N, 1=E, 2=S, 3=W). */
  readonly dir: Direction;
  /** Strength in [0, 1]; 0 means no wind bias at all. */
  readonly strength: number;
}

/** Tunable knobs for the heat simulation. */
export interface HeatOptions {
  /** Heat level at which a tile ignites. Default 120. */
  readonly ignitionThreshold?: number;
  /** Heat lost per tile per tick. Default 6. */
  readonly decayRate?: number;
  /** Base probability of spreading to an open neighbour per tick. Default 0.35. */
  readonly spreadRate?: number;
  /** Wind strength override in [0, 1]. Default: derived from the seed. */
  readonly windStrength?: number;
  /** Wind direction override (0..3). Default: derived from the seed. */
  readonly windDir?: Direction;
  /** Ticks a tile burns before it burns out. Default 8. */
  readonly burnTicks?: number;
  /** Fuel consumed per burning tile per tick. Default 16. */
  readonly fuelBurnRate?: number;
  /** Heat deposited on a neighbour when fire spreads to it. Default 96. */
  readonly spreadHeat?: number;
}

/** Resolved options after validation. */
interface ResolvedHeatOptions {
  ignitionThreshold: number;
  decayRate: number;
  spreadRate: number;
  windStrength: number;
  windDir: Direction;
  burnTicks: number;
  fuelBurnRate: number;
  spreadHeat: number;
}

const DEFAULTS = {
  ignitionThreshold: 120,
  decayRate: 6,
  spreadRate: 0.35,
  burnTicks: 8,
  fuelBurnRate: 16,
  spreadHeat: 96,
} as const;

/** The mutable heat state of a maze. All arrays are row-major, length w*h. */
export interface HeatField {
  readonly width: number;
  readonly height: number;
  /** Per-tile heat, 0..255. */
  readonly heat: Uint8Array;
  /** Per-tile burning flag (0 or 1). */
  readonly burning: Uint8Array;
  /** Per-tile permanent ash flag (0 or 1). */
  readonly ash: Uint8Array;
  /** Per-tile remaining burn ticks for burning tiles. */
  readonly burnRemaining: Uint8Array;
  /** Number of ticks simulated so far. */
  tick: number;
  /** The wind blowing across this field. */
  readonly wind: Wind;
  /** Resolved simulation options. */
  readonly options: ResolvedHeatOptions;
  /** Deterministic generator used for spread rolls. */
  readonly rng: Rng;
}

function resolveOptions(options: HeatOptions, seedWind: Wind): ResolvedHeatOptions {
  const resolved: ResolvedHeatOptions = {
    ignitionThreshold: options.ignitionThreshold ?? DEFAULTS.ignitionThreshold,
    decayRate: options.decayRate ?? DEFAULTS.decayRate,
    spreadRate: options.spreadRate ?? DEFAULTS.spreadRate,
    windStrength: options.windStrength ?? seedWind.strength,
    windDir: options.windDir ?? seedWind.dir,
    burnTicks: options.burnTicks ?? DEFAULTS.burnTicks,
    fuelBurnRate: options.fuelBurnRate ?? DEFAULTS.fuelBurnRate,
    spreadHeat: options.spreadHeat ?? DEFAULTS.spreadHeat,
  };
  for (const [name, value] of [
    ['ignitionThreshold', resolved.ignitionThreshold],
    ['decayRate', resolved.decayRate],
    ['spreadRate', resolved.spreadRate],
    ['windStrength', resolved.windStrength],
    ['burnTicks', resolved.burnTicks],
    ['fuelBurnRate', resolved.fuelBurnRate],
    ['spreadHeat', resolved.spreadHeat],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be a finite number >= 0, got ${value}`);
    }
  }
  if (resolved.spreadRate > 1) {
    throw new RangeError(`spreadRate must be <= 1, got ${resolved.spreadRate}`);
  }
  if (resolved.windStrength > 1) {
    throw new RangeError(`windStrength must be <= 1, got ${resolved.windStrength}`);
  }
  if (
    !Number.isInteger(resolved.windDir) ||
    resolved.windDir < 0 ||
    resolved.windDir > 3
  ) {
    throw new RangeError(`windDir must be 0..3, got ${resolved.windDir}`);
  }
  return resolved;
}

/**
 * Derive the wind from a seed: a fixed direction and a strength in [0.2, 1].
 * The same seed always yields the same wind, so daily seeds share it.
 */
export function windFromSeed(seed: RngSeed): Wind {
  const rng = createRng(seed).fork('sparkmaze:wind');
  const dir = rng.nextInt(4) as Direction;
  // Strength in [0.2, 1.0] with two decimal places of granularity.
  const strength = 0.2 + rng.nextInt(81) / 100;
  return { dir, strength };
}

/**
 * Create a fresh (cold) heat field for a maze. The wind comes from the seed
 * unless overridden in `options`.
 */
export function createHeatField(
  maze: Maze,
  seed: RngSeed,
  options: HeatOptions = {},
): HeatField {
  const seedWind = windFromSeed(seed);
  const resolved = resolveOptions(options, seedWind);
  const total = maze.width * maze.height;
  return {
    width: maze.width,
    height: maze.height,
    heat: new Uint8Array(total),
    burning: new Uint8Array(total),
    ash: new Uint8Array(total),
    burnRemaining: new Uint8Array(total),
    tick: 0,
    wind: { dir: resolved.windDir, strength: resolved.windStrength },
    options: resolved,
    rng: createRng(seed).fork('sparkmaze:heat'),
  };
}

/** True when the tile can catch fire at all (not damp, not ash, has fuel). */
function canIgnite(maze: Maze, field: HeatField, index: number): boolean {
  if ((field.ash[index] ?? 0) === 1) return false;
  if ((field.burning[index] ?? 0) === 1) return false;
  const x = index % field.width;
  const y = Math.floor(index / field.width);
  if (kindAt(maze, x, y) === TILE_DAMP) return false;
  return (maze.fuel[index] ?? 0) > 0;
}

/**
 * Deposit heat on a tile (the spark's trail, spread, or an explosion).
 * Ash tiles absorb nothing; heat is capped at 255. Damp tiles do absorb heat
 * (they get hot) but the ignition pass never lets them catch fire.
 */
export function depositHeat(
  maze: Maze,
  field: HeatField,
  x: number,
  y: number,
  amount: number,
): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  if (!inBounds(field, x, y)) return;
  const index = indexOf(field, x, y);
  if ((field.ash[index] ?? 0) === 1) return;
  void maze;
  const current = field.heat[index] ?? 0;
  field.heat[index] = Math.min(255, current + Math.floor(amount)) as number;
}

/**
 * Force-ignite a tile (deliberate ignition by the player). Returns false when
 * the tile cannot burn (damp, ash, already burning, or out of fuel).
 */
export function igniteAt(maze: Maze, field: HeatField, x: number, y: number): boolean {
  if (!inBounds(field, x, y)) return false;
  const index = indexOf(field, x, y);
  if (!canIgnite(maze, field, index)) return false;
  field.burning[index] = 1;
  field.heat[index] = 255;
  const kind = kindAt(maze, x, y);
  const ticks = kind === TILE_ASH_PRONE
    ? Math.max(1, Math.floor(field.options.burnTicks / 2))
    : field.options.burnTicks;
  field.burnRemaining[index] = Math.min(255, ticks);
  return true;
}

/** Wind alignment of a direction: 1 downwind, -1 upwind, 0 crosswind. */
function windAlignment(field: HeatField, dir: Direction): number {
  const wind = field.wind;
  if (dir === wind.dir) return 1;
  if ((dir + 2) % 4 === wind.dir) return -1;
  return 0;
}

/**
 * Spread probability from a burning tile to an open neighbour in `dir`.
 * Downwind tiles are more likely to catch, upwind tiles less.
 */
export function spreadProbability(field: HeatField, dir: Direction): number {
  const p = field.options.spreadRate * (1 + field.wind.strength * windAlignment(field, dir));
  return Math.max(0, Math.min(1, p));
}

/**
 * Advance the simulation by exactly one fixed tick, in a deterministic order:
 *
 *  1. Burn-out: burning tiles consume fuel and burn ticks; when either runs
 *     out the tile extinguishes and leaves permanent ash.
 *  2. Ignition: tiles whose heat crossed the threshold catch fire.
 *  3. Spread: each burning tile rolls against each open neighbour, biased by
 *     the wind, depositing heat on the neighbour.
 *  4. Decay: every tile loses `decayRate` heat (never below zero).
 */
export function tickHeat(maze: Maze, field: HeatField): void {
  const total = field.width * field.height;
  const opts = field.options;

  // 1. Burn-out pass.
  for (let i = 0; i < total; i++) {
    if ((field.burning[i] ?? 0) !== 1) continue;
    const remaining = (field.burnRemaining[i] ?? 0) - 1;
    const fuel = Math.max(0, (maze.fuel[i] ?? 0) - opts.fuelBurnRate);
    maze.fuel[i] = fuel;
    field.heat[i] = 255;
    if (fuel <= 0 || remaining < 0) {
      // Burned out: permanent ash closes this tile for good.
      field.burning[i] = 0;
      field.burnRemaining[i] = 0;
      field.ash[i] = 1;
      field.heat[i] = 0;
    } else {
      field.burnRemaining[i] = remaining;
    }
  }

  // 2. Ignition pass (row-major, deterministic).
  for (let i = 0; i < total; i++) {
    if ((field.burning[i] ?? 0) === 1) continue;
    if ((field.heat[i] ?? 0) < opts.ignitionThreshold) continue;
    if (!canIgnite(maze, field, i)) continue;
    const x = i % field.width;
    const y = Math.floor(i / field.width);
    const kind = kindAt(maze, x, y);
    field.burning[i] = 1;
    field.heat[i] = 255;
    const ticks = kind === TILE_ASH_PRONE
      ? Math.max(1, Math.floor(opts.burnTicks / 2))
      : opts.burnTicks;
    field.burnRemaining[i] = Math.min(255, ticks);
  }

  // 3. Spread pass: burning tiles heat their open neighbours, wind-biased.
  for (let i = 0; i < total; i++) {
    if ((field.burning[i] ?? 0) !== 1) continue;
    const x = i % field.width;
    const y = Math.floor(i / field.width);
    for (let dir = 0; dir < 4; dir++) {
      if (!isOpen(maze, x, y, dir as Direction)) continue;
      const nx = x + (dir === 1 ? 1 : dir === 3 ? -1 : 0);
      const ny = y + (dir === 2 ? 1 : dir === 0 ? -1 : 0);
      if (!inBounds(field, nx, ny)) continue;
      const nIdx = indexOf(field, nx, ny);
      if ((field.burning[nIdx] ?? 0) === 1) continue;
      if ((field.ash[nIdx] ?? 0) === 1) continue;
      if (kindAt(maze, nx, ny) === TILE_DAMP) continue;
      if ((maze.fuel[nIdx] ?? 0) <= 0) continue;
      const p = spreadProbability(field, dir as Direction);
      if (p <= 0 || !field.rng.chance(p)) continue;
      const current = field.heat[nIdx] ?? 0;
      field.heat[nIdx] = Math.min(255, current + opts.spreadHeat) as number;
    }
  }

  // 4. Decay pass.
  for (let i = 0; i < total; i++) {
    if ((field.burning[i] ?? 0) === 1) continue;
    const current = field.heat[i] ?? 0;
    field.heat[i] = Math.max(0, current - opts.decayRate) as number;
  }

  field.tick += 1;
}

/** Heat of a tile (0 when out of bounds). */
export function heatAt(field: HeatField, x: number, y: number): number {
  if (!inBounds(field, x, y)) return 0;
  return field.heat[indexOf(field, x, y)] ?? 0;
}

/** True when the tile is currently on fire. */
export function isBurning(field: HeatField, x: number, y: number): boolean {
  if (!inBounds(field, x, y)) return false;
  return (field.burning[indexOf(field, x, y)] ?? 0) === 1;
}

/** True when the tile has burned down to permanent ash. */
export function isAsh(field: HeatField, x: number, y: number): boolean {
  if (!inBounds(field, x, y)) return false;
  return (field.ash[indexOf(field, x, y)] ?? 0) === 1;
}

/** Number of tiles currently on fire. */
export function burningCount(field: HeatField): number {
  let count = 0;
  for (const value of field.burning) if (value === 1) count++;
  return count;
}

/** Number of tiles that have burned to ash. */
export function ashCount(field: HeatField): number {
  let count = 0;
  for (const value of field.ash) if (value === 1) count++;
  return count;
}

/** Highest heat value anywhere in the field. */
export function maxHeat(field: HeatField): number {
  let max = 0;
  for (const value of field.heat) if (value > max) max = value;
  return max;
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
 * Serialize a heat field to a compact hex string (replay logs, determinism
 * checks). The maze itself is serialized separately via serializeMaze.
 */
export function serializeHeatField(field: HeatField): string {
  return [
    'SH1',
    `${field.width}x${field.height}`,
    `${field.tick}`,
    `${field.wind.dir},${field.wind.strength}`,
    toHex(field.heat),
    toHex(field.burning),
    toHex(field.ash),
    toHex(field.burnRemaining),
  ].join(';');
}

/** Inverse of {@link serializeHeatField}. Throws on malformed input. */
export function deserializeHeatField(text: string): HeatField {
  const parts = text.split(';');
  if (parts.length !== 8 || parts[0] !== 'SH1') {
    throw new RangeError('not a SparkMaze heat-field string');
  }
  const dims = parts[1]?.split('x') ?? [];
  const width = Number(dims[0]);
  const height = Number(dims[1]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`bad heat-field dimensions '${parts[1] ?? ''}'`);
  }
  const tick = Number(parts[2]);
  if (!Number.isInteger(tick) || tick < 0) {
    throw new RangeError(`bad tick count '${parts[2] ?? ''}'`);
  }
  const windParts = (parts[3] ?? '').split(',').map(Number);
  const windDir = windParts[0];
  const windStrength = windParts[1];
  if (
    windDir === undefined ||
    windStrength === undefined ||
    !Number.isInteger(windDir) ||
    windDir < 0 ||
    windDir > 3 ||
    !Number.isFinite(windStrength) ||
    windStrength < 0 ||
    windStrength > 1
  ) {
    throw new RangeError(`bad wind '${parts[3] ?? ''}'`);
  }
  const total = width * height;
  const field: HeatField = {
    width,
    height,
    heat: fromHex(parts[4] ?? '', total, 'heat'),
    burning: fromHex(parts[5] ?? '', total, 'burning'),
    ash: fromHex(parts[6] ?? '', total, 'ash'),
    burnRemaining: fromHex(parts[7] ?? '', total, 'burnRemaining'),
    tick,
    wind: { dir: windDir as Direction, strength: windStrength },
    options: {
      ignitionThreshold: DEFAULTS.ignitionThreshold,
      decayRate: DEFAULTS.decayRate,
      spreadRate: DEFAULTS.spreadRate,
      windStrength,
      windDir: windDir as Direction,
      burnTicks: DEFAULTS.burnTicks,
      fuelBurnRate: DEFAULTS.fuelBurnRate,
      spreadHeat: DEFAULTS.spreadHeat,
    },
    rng: createRng(0),
  };
  return field;
}

/** Stable 32-bit fingerprint of a heat field (determinism assertions). */
export function heatFingerprint(field: HeatField): number {
  return hashString(serializeHeatField(field));
}

/** Heat level to an ASCII glyph, hottest last. */
const HEAT_GLYPHS = ' .:-=+*#%@';

/**
 * Render the heat field as ASCII lines overlaid on the maze walls, for the
 * CLI. Walls are '#', cold floor is '.', heat ramps through the glyph scale,
 * burning tiles are 'F', and ash is '~'.
 */
export function renderHeatAscii(maze: Maze, field: HeatField): string {
  const { width, height } = field;
  const lines: string[] = [];
  let top = '+';
  for (let x = 0; x < width; x++) {
    const hasNorth = (maze.walls[indexOf(maze, x, 0)] ?? 0) & 1;
    top += (hasNorth ? '==' : '  ') + '+';
  }
  lines.push(top);
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      const i = indexOf(field, x, y);
      let glyph: string;
      if ((field.burning[i] ?? 0) === 1) glyph = 'F';
      else if ((field.ash[i] ?? 0) === 1) glyph = '~';
      else {
        const heat = field.heat[i] ?? 0;
        const level = Math.min(
          HEAT_GLYPHS.length - 1,
          Math.floor((heat / 255) * (HEAT_GLYPHS.length - 1)),
        );
        glyph = HEAT_GLYPHS[level] ?? '.';
      }
      const east = ((maze.walls[i] ?? 0) & 2) !== 0 ? '|' : ' ';
      row += glyph + east;
    }
    lines.push(row);
    let border = '+';
    for (let x = 0; x < width; x++) {
      const hasSouth = ((maze.walls[indexOf(maze, x, y)] ?? 0) & 4) !== 0;
      border += (hasSouth ? '==' : '  ') + '+';
    }
    lines.push(border);
  }
  return lines.join('\n');
}