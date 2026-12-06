/**
 * Balance tests for SparkMaze.
 *
 * Runs the greedy reference solver over a deterministic batch of seeds for
 * each difficulty preset and asserts the win rate stays inside a target band.
 * This makes difficulty tuning data-driven: change a number in
 * src/engine/presets.ts, re-run `npm test -- balance`, and the tests tell you
 * whether the preset stayed in range.
 *
 * Target bands (reference solver, 24 seeds per preset):
 *   easy    >= 0.90   (should be a near-guaranteed win)
 *   normal  >= 0.80   (the standard experience: usually winnable)
 *   hard    0.35..0.75 (the real challenge: winnable but not free)
 *   inferno 0.35..0.75 (brutal fire, but a good solver still wins often)
 */

import { describe, expect, it } from 'vitest';
import {
  PRESETS,
  PRESET_IDS,
  balanceSeeds,
  getPreset,
  isPresetId,
  resolvePresetOptions,
  runBalance,
  type BalanceReport,
} from '../src/engine/index';

/** Seeds per preset in the balance batch. */
const SEEDS_PER_PRESET = 24;

/** Target win-rate bands per preset, asserted below. */
const TARGET_BANDS: Record<string, { min: number; max: number }> = {
  easy: { min: 0.9, max: 1.0 },
  normal: { min: 0.8, max: 1.0 },
  hard: { min: 0.35, max: 0.75 },
  inferno: { min: 0.35, max: 0.75 },
};

/** Run the balance harness once per preset (cached across assertions). */
function reports(): Map<string, BalanceReport> {
  const map = new Map<string, BalanceReport>();
  for (const id of PRESET_IDS) {
    const seeds = balanceSeeds(`balance:${id}`, SEEDS_PER_PRESET);
    map.set(id, runBalance(seeds, PRESETS[id].options));
  }
  return map;
}

describe('presets', () => {
  it('ships the four difficulty presets in display order', () => {
    expect(PRESET_IDS).toEqual(['easy', 'normal', 'hard', 'inferno']);
    for (const id of PRESET_IDS) {
      const preset = PRESETS[id];
      expect(preset.id).toBe(id);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.description.length).toBeGreaterThan(0);
      expect(preset.options).toBeDefined();
    }
  });

  it('looks presets up by id and rejects unknown ids', () => {
    expect(getPreset('normal').id).toBe('normal');
    expect(() => getPreset('nightmare')).toThrow(/unknown difficulty preset/);
    expect(isPresetId('easy')).toBe(true);
    expect(isPresetId('nightmare')).toBe(false);
  });

  it('resolves tuning into session options, defaulting wind to the seed', () => {
    const options = resolvePresetOptions({ width: 9, fuelDensity: 0.2, fuel: 500 });
    expect(options.maze).toEqual({ width: 9, fuelDensity: 0.2 });
    expect(options.player).toEqual({ fuel: 500 });
    // No wind override: the heat options stay empty so the seed derives wind.
    expect(options.heat).toEqual({});

    const fixed = resolvePresetOptions({ wind: { dir: 2, strength: 0.5 } });
    expect(fixed.heat).toEqual({ windDir: 2, windStrength: 0.5 });
  });

  it('orders difficulty monotonically by maze size and fuel density', () => {
    const sizes = PRESET_IDS.map((id) => PRESETS[id].options.maze?.width ?? 0);
    const densities = PRESET_IDS.map((id) => PRESETS[id].options.maze?.fuelDensity ?? 0);
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1] ?? 0);
      expect(densities[i]).toBeGreaterThanOrEqual(densities[i - 1] ?? 0);
    }
  });
});

describe('balance harness', () => {
  it('produces deterministic seed batches from a label', () => {
    const a = balanceSeeds('balance:probe', 5);
    const b = balanceSeeds('balance:probe', 5);
    expect(a).toEqual(b);
    expect(a).toHaveLength(5);
    expect(balanceSeeds('balance:other', 5)).not.toEqual(a);
    expect(() => balanceSeeds('x', 0)).toThrow(/count/);
  });

  it('reports the same win rate when re-run (determinism)', () => {
    const seeds = balanceSeeds('balance:normal', 12);
    const first = runBalance(seeds, PRESETS.normal.options);
    const second = runBalance(seeds, PRESETS.normal.options);
    expect(second.winRate).toBe(first.winRate);
    expect(second.meanSteps).toBe(first.meanSteps);
    expect(second.outcomes).toEqual(first.outcomes);
  });
});

describe('balance targets per preset', () => {
  const all = reports();

  for (const id of PRESET_IDS) {
    const band = TARGET_BANDS[id];
    if (band === undefined) throw new Error(`missing target band for preset '${id}'`);
    it(`${id}: reference solver win rate stays in [${band.min}, ${band.max}]`, () => {
      const report = all.get(id);
      expect(report).toBeDefined();
      if (report === undefined) return;
      expect(report.runs).toBe(SEEDS_PER_PRESET);
      // Surface the actual rate in the failure message for tuning.
      expect(report.winRate, `preset '${id}' win rate ${report.winRate.toFixed(3)} out of band`).toBeGreaterThanOrEqual(band.min);
      expect(report.winRate).toBeLessThanOrEqual(band.max);
    });
  }

  it('difficulty rises monotonically: easier presets never lose more often', () => {
    const easy = all.get('easy');
    const normal = all.get('normal');
    const hard = all.get('hard');
    const inferno = all.get('inferno');
    expect(easy).toBeDefined();
    expect(normal).toBeDefined();
    expect(hard).toBeDefined();
    expect(inferno).toBeDefined();
    if (
      easy === undefined ||
      normal === undefined ||
      hard === undefined ||
      inferno === undefined
    ) {
      return;
    }
    expect(easy.winRate).toBeGreaterThanOrEqual(normal.winRate);
    expect(normal.winRate).toBeGreaterThanOrEqual(hard.winRate);
    expect(hard.winRate).toBeGreaterThanOrEqual(inferno.winRate);
  });

  it('harder presets burn more tiles on average', () => {
    const easy = all.get('easy');
    const inferno = all.get('inferno');
    expect(easy).toBeDefined();
    expect(inferno).toBeDefined();
    if (easy === undefined || inferno === undefined) return;
    expect(inferno.meanTilesBurned).toBeGreaterThan(easy.meanTilesBurned);
  });
});