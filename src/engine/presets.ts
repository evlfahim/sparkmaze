/**
 * Difficulty presets for SparkMaze.
 *
 * A preset is a named bundle of session tuning: maze shape, fuel/damp/ash
 * densities, wind pattern, heat spread rate, and the spark's fuel budget.
 * The presets are plain data (no DOM, no side effects) so the UI, the CLI,
 * and the balance harness can all resolve the same configuration.
 *
 * The reference solver's win rate per preset is asserted by tests/balance.test.ts,
 * so tuning is data-driven: change a number here, re-run the harness, and the
 * tests tell you whether the difficulty stayed in its target band.
 */

import type { Direction } from './maze';
import type { SessionOptions } from './session';

/** The difficulty presets shipped with the game. */
export type PresetId = 'easy' | 'normal' | 'hard' | 'inferno';

/** A named difficulty preset: id, label, and the session options it resolves to. */
export interface DifficultyPreset {
  readonly id: PresetId;
  /** Human-readable label for the UI. */
  readonly label: string;
  /** One-line description of what makes this preset hard or easy. */
  readonly description: string;
  /** Session options the preset resolves to. */
  readonly options: SessionOptions;
}

/**
 * Wind patterns: a fixed direction + strength, or 'seed' to derive the wind
 * from the run's seed (the daily-seed default).
 */
export type WindPattern = { readonly dir: Direction; readonly strength: number } | 'seed';

/**
 * The tunable knobs a preset exposes. Every field is optional; omitted fields
 * fall back to the engine defaults.
 */
export interface PresetTuning {
  /** Maze width in cells. */
  readonly width?: number;
  /** Maze height in cells. */
  readonly height?: number;
  /** Share of cells that become fuel-dense, 0..1. */
  readonly fuelDensity?: number;
  /** Share of cells that become damp, 0..1. */
  readonly dampDensity?: number;
  /** Share of cells that become ash-prone, 0..1. */
  readonly ashDensity?: number;
  /** Probability that each dead end is opened into a loop, 0..1. */
  readonly braid?: number;
  /** Wind pattern: fixed direction+strength, or 'seed' to derive from the seed. */
  readonly wind?: WindPattern;
  /** Base probability of fire spreading to an open neighbour per tick, 0..1. */
  readonly spreadRate?: number;
  /** Heat level at which a tile ignites. */
  readonly ignitionThreshold?: number;
  /** Heat lost per tile per tick. */
  readonly decayRate?: number;
  /** Starting fuel budget for the spark. */
  readonly fuel?: number;
  /** Fuel spent per move. */
  readonly moveCost?: number;
}

/** Resolve a preset's tuning into concrete session options. */
export function resolvePresetOptions(tuning: PresetTuning): SessionOptions {
  const wind = tuning.wind ?? 'seed';
  const heat: Record<string, unknown> = {};
  if (tuning.spreadRate !== undefined) heat['spreadRate'] = tuning.spreadRate;
  if (tuning.ignitionThreshold !== undefined) heat['ignitionThreshold'] = tuning.ignitionThreshold;
  if (tuning.decayRate !== undefined) heat['decayRate'] = tuning.decayRate;
  if (wind !== 'seed') {
    heat['windDir'] = wind.dir;
    heat['windStrength'] = wind.strength;
  }
  const maze: Record<string, unknown> = {};
  if (tuning.width !== undefined) maze['width'] = tuning.width;
  if (tuning.height !== undefined) maze['height'] = tuning.height;
  if (tuning.fuelDensity !== undefined) maze['fuelDensity'] = tuning.fuelDensity;
  if (tuning.dampDensity !== undefined) maze['dampDensity'] = tuning.dampDensity;
  if (tuning.ashDensity !== undefined) maze['ashDensity'] = tuning.ashDensity;
  if (tuning.braid !== undefined) maze['braid'] = tuning.braid;
  const player: Record<string, unknown> = {};
  if (tuning.fuel !== undefined) player['fuel'] = tuning.fuel;
  if (tuning.moveCost !== undefined) player['moveCost'] = tuning.moveCost;
  return {
    maze: (maze as NonNullable<SessionOptions['maze']>),
    heat: (heat as NonNullable<SessionOptions['heat']>),
    player: (player as NonNullable<SessionOptions['player']>),
  };
}

/**
 * The shipped presets. Target win rates for the reference solver (asserted by
 * the balance harness) are recorded in tests/balance.test.ts.
 */
export const PRESETS: Readonly<Record<PresetId, DifficultyPreset>> = {
  easy: {
    id: 'easy',
    label: 'Easy',
    description: 'Small maze, gentle fire, generous fuel. Learn the trail mechanic.',
    options: resolvePresetOptions({
      width: 11,
      height: 11,
      fuelDensity: 0.08,
      dampDensity: 0.12,
      ashDensity: 0.04,
      braid: 0.25,
      wind: { dir: 1, strength: 0.3 },
      spreadRate: 0.2,
      ignitionThreshold: 150,
      decayRate: 8,
      fuel: 1400,
    }),
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    description: 'Standard maze, seed-derived wind, balanced fire spread.',
    options: resolvePresetOptions({
      width: 15,
      height: 15,
      fuelDensity: 0.12,
      dampDensity: 0.08,
      ashDensity: 0.06,
      braid: 0.15,
      wind: 'seed',
      spreadRate: 0.35,
      fuel: 1000,
    }),
  },
  hard: {
    id: 'hard',
    label: 'Hard',
    description: 'Dense fuel, strong wind, fast spread. The maze fights back.',
    options: resolvePresetOptions({
      width: 17,
      height: 17,
      fuelDensity: 0.2,
      dampDensity: 0.05,
      ashDensity: 0.1,
      braid: 0.08,
      wind: { dir: 2, strength: 0.7 },
      spreadRate: 0.5,
      ignitionThreshold: 100,
      decayRate: 4,
      fuel: 900,
    }),
  },
  inferno: {
    id: 'inferno',
    label: 'Inferno',
    description: 'Everything burns. Tiny fuel budget, maximum spread, no mercy.',
    options: resolvePresetOptions({
      width: 19,
      height: 19,
      fuelDensity: 0.24,
      dampDensity: 0.05,
      ashDensity: 0.1,
      braid: 0.08,
      wind: { dir: 0, strength: 0.9 },
      spreadRate: 0.65,
      ignitionThreshold: 80,
      decayRate: 3,
      fuel: 1300,
    }),
  },
};

/** All preset ids in display order. */
export const PRESET_IDS: readonly PresetId[] = ['easy', 'normal', 'hard', 'inferno'] as const;

/** Look up a preset by id. Throws on unknown ids. */
export function getPreset(id: string): DifficultyPreset {
  const preset = PRESETS[id as PresetId];
  if (preset === undefined) {
    throw new RangeError(`unknown difficulty preset '${id}'`);
  }
  return preset;
}

/** True when the string names a shipped preset. */
export function isPresetId(value: string): value is PresetId {
  return Object.hasOwn(PRESETS, value);
}