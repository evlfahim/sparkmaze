import { describe, expect, it } from 'vitest';
import {
  createMulberry32,
  createRng,
  createXoshiro128ss,
  dailySeedFromISODate,
  hashString,
} from '../src/engine/rng';

function stream(rng: { next(): number }, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(rng.next());
  return out;
}

describe('hashString', () => {
  it('is deterministic and returns a uint32', () => {
    const a = hashString('2025-06-07');
    const b = hashString('2025-06-07');
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(0xffffffff);
  });

  it('produces different hashes for different strings', () => {
    expect(hashString('alpha')).not.toBe(hashString('beta'));
    expect(hashString('')).not.toBe(hashString('sparkmaze'));
  });
});

describe('createRng streams', () => {
  it('produces identical streams for identical string seeds', () => {
    const a = stream(createRng('2025-06-07'), 256);
    const b = stream(createRng('2025-06-07'), 256);
    expect(a).toEqual(b);
  });

  it('produces identical streams for identical numeric seeds', () => {
    const a = stream(createRng(123456), 128);
    const b = stream(createRng(123456), 128);
    expect(a).toEqual(b);
  });

  it('produces different streams across different seeds', () => {
    const a = stream(createRng('2025-06-07'), 64);
    const b = stream(createRng('2025-06-08'), 64);
    expect(a).not.toEqual(b);
    // Not even the first value should collide.
    expect(a[0]).not.toBe(b[0]);
  });

  it('keeps values in [0, 1) and is roughly uniform', () => {
    const rng = createRng('uniformity-check');
    const values = stream(rng, 10_000);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    let below = 0;
    for (const v of values) if (v < 0.5) below++;
    // 10k samples: mean 5000, sd ~50; 4.5 sigma is a safe bound.
    expect(Math.abs(below - 5000)).toBeLessThan(250);
  });

  it('xoshiro128ss and mulberry32 agree per-seed but differ from each other', () => {
    const x = stream(createXoshiro128ss(42), 32);
    const x2 = stream(createXoshiro128ss(42), 32);
    const m = stream(createMulberry32(42), 32);
    expect(x).toEqual(x2);
    expect(x).not.toEqual(m);
  });

  it('mulberry32 is deterministic for identical seeds', () => {
    expect(stream(createMulberry32(7), 64)).toEqual(stream(createMulberry32(7), 64));
  });

  it('createRng selects the requested algorithm', () => {
    expect(stream(createRng('s', 'mulberry32'), 16)).toEqual(
      stream(createMulberry32(hashString('s')), 16),
    );
    expect(stream(createRng('s'), 16)).toEqual(
      stream(createXoshiro128ss(hashString('s')), 16),
    );
  });
});

describe('rng helpers', () => {
  it('nextInt stays in range and covers the range', () => {
    const rng = createRng('int-range');
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = rng.nextInt(6);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(6);
      seen.add(v);
    }
    expect(seen.size).toBe(6);
  });

  it('nextInt rejects invalid bounds', () => {
    const rng = createRng('bad-bounds');
    expect(() => rng.nextInt(0)).toThrow(RangeError);
    expect(() => rng.nextInt(-3)).toThrow(RangeError);
    expect(() => rng.nextInt(2.5)).toThrow(RangeError);
  });

  it('chance respects probability edges', () => {
    const rng = createRng('chance');
    expect(rng.chance(0)).toBe(false);
    expect(rng.chance(1)).toBe(true);
    expect(() => rng.chance(1.5)).toThrow(RangeError);
  });

  it('pick returns only array members and rejects empty arrays', () => {
    const rng = createRng('pick');
    const items = ['a', 'b', 'c'];
    for (let i = 0; i < 100; i++) {
      expect(items).toContain(rng.pick(items));
    }
    expect(() => rng.pick([])).toThrow(RangeError);
  });

  it('shuffle is a permutation and deterministic per seed', () => {
    const base = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = createRng('shuffle').shuffle([...base]);
    const b = createRng('shuffle').shuffle([...base]);
    const c = createRng('other').shuffle([...base]);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(base);
    expect([...c].sort((x, y) => x - y)).toEqual(base);
    expect(a).not.toEqual(c);
  });

  it('fork produces independent but reproducible child streams', () => {
    const parent = createRng('parent-seed');
    const childA1 = parent.fork('maze').fork('fuel');
    const childA2 = createRng('parent-seed').fork('maze').fork('fuel');
    const childB = createRng('parent-seed').fork('wind');
    expect(stream(childA1, 32)).toEqual(stream(childA2, 32));
    expect(stream(childA1, 32)).not.toEqual(stream(childB, 32));
  });
});

describe('dailySeedFromISODate', () => {
  it('derives a stable seed string from a date', () => {
    expect(dailySeedFromISODate('2025-06-07')).toBe('sparkmaze-daily:2025-06-07');
    expect(dailySeedFromISODate('2025-06-07')).toBe(dailySeedFromISODate('2025-06-07'));
  });

  it('different dates yield different seeds and different streams', () => {
    const a = dailySeedFromISODate('2025-06-07');
    const b = dailySeedFromISODate('2025-06-08');
    expect(a).not.toBe(b);
    expect(stream(createRng(a), 32)).not.toEqual(stream(createRng(b), 32));
  });

  it('rejects malformed or impossible dates', () => {
    expect(() => dailySeedFromISODate('2025-6-7')).toThrow(RangeError);
    expect(() => dailySeedFromISODate('2025-13-01')).toThrow(RangeError);
    expect(() => dailySeedFromISODate('2025-02-30')).toThrow(RangeError);
    expect(() => dailySeedFromISODate('not-a-date')).toThrow(RangeError);
  });
});