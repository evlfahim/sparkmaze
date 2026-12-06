/**
 * Seeded randomness for SparkMaze.
 *
 * Everything here is deterministic and DOM-free: the same seed string always
 * produces the same number stream, so a daily seed like '2025-06-07' yields
 * an identical maze, fuel layout, and wind for every player.
 *
 * Primary generator: xoshiro128** (fast, good statistical quality).
 * Fallback generator: mulberry32 (tiny, portable, useful for cross-checks).
 */

/** A deterministic pseudo-random number generator with SparkMaze helpers. */
export interface Rng {
  /** Next float in [0, 1). */
  next(): number;
  /** Next integer in [0, maxExclusive). Throws if maxExclusive < 1. */
  nextInt(maxExclusive: number): number;
  /** True with probability p (p in [0, 1]). */
  chance(p: number): boolean;
  /** Pick a uniformly random element. Throws on an empty array. */
  pick<T>(items: readonly T[]): T;
  /** Fisher-Yates shuffle, in place, using this generator. */
  shuffle<T>(items: T[]): T[];
  /** Derive an independent child generator from a label + current state. */
  fork(label: string): Rng;
}

/** Anything that can seed a generator: a string (hashed) or a 32-bit number. */
export type RngSeed = string | number;

/** Which underlying algorithm to use. */
export type RngAlgorithm = 'xoshiro128ss' | 'mulberry32';

/**
 * FNV-1a 32-bit string hash. Deterministic across platforms (pure integer
 * math, no floating point), so any seed string maps to the same uint32.
 */
export function hashString(input: string): number {
  let h = 0x811c9dc5 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    // h *= 16777619 via imul-friendly decomposition: h * 0x01000193
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

/**
 * splitmix32 step used to expand a single uint32 into a well-mixed state.
 * Returns the next state value.
 */
function splitmix32Step(state: { z: number }): number {
  state.z = (state.z + 0x9e3779b9) >>> 0;
  let t = state.z;
  t = (t ^ (t >>> 16)) >>> 0;
  t = Math.imul(t, 0x21f0aaad) >>> 0;
  t = (t ^ (t >>> 15)) >>> 0;
  t = Math.imul(t, 0x735a2d97) >>> 0;
  return (t ^ (t >>> 15)) >>> 0;
}

function rotl32(x: number, k: number): number {
  return (((x << k) | (x >>> (32 - k))) >>> 0);
}

/**
 * xoshiro128** generator seeded from a uint32. The state is expanded with
 * splitmix32 so that nearby seeds (and the all-zero state) are well mixed.
 */
export function createXoshiro128ss(seed: number): Rng {
  const state = { z: seed >>> 0 };
  let s0 = splitmix32Step(state);
  let s1 = splitmix32Step(state);
  let s2 = splitmix32Step(state);
  let s3 = splitmix32Step(state);

  function next(): number {
    // xoshiro128**: result = rotl(s1 * 5, 7) * 9
    const result = Math.imul(rotl32(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;

    s3 = (s3 ^ s0) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s2 = (s2 ^ s3) >>> 0;
    s0 = (s0 ^ s1) >>> 0;
    s3 = (s3 ^ t) >>> 0;
    s2 = (s2 ^ ((s0 << 11) >>> 0)) >>> 0;
    s0 = rotl32(s0, 16);

    return result / 4294967296;
  }

  return buildRng(next, () => [s0, s1, s2, s3]);
}

/** mulberry32 generator: small, fast, and portable. Used as a fallback. */
export function createMulberry32(seed: number): Rng {
  const state = { a: seed >>> 0 };

  function next(): number {
    state.a = (state.a + 0x6d2b79f5) >>> 0;
    let t = state.a;
    t = (Math.imul(t ^ (t >>> 15), t | 1)) >>> 0;
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return buildRng(next, () => [state.a]);
}

/** Shared helpers layered on top of a raw float generator. */
function buildRng(
  next: () => number,
  snapshot: () => number[],
): Rng {
  function nextInt(maxExclusive: number): number {
    if (!Number.isInteger(maxExclusive) || maxExclusive < 1) {
      throw new RangeError(`nextInt requires an integer >= 1, got ${maxExclusive}`);
    }
    return Math.floor(next() * maxExclusive);
  }

  function chance(p: number): boolean {
    if (p < 0 || p > 1) {
      throw new RangeError(`chance requires p in [0, 1], got ${p}`);
    }
    return next() < p;
  }

  function pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new RangeError('pick requires a non-empty array');
    }
    const picked = items[nextInt(items.length)];
    if (picked === undefined) {
      throw new RangeError('pick: unreachable index');
    }
    return picked;
  }

  function shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = nextInt(i + 1);
      const a = items[i];
      const b = items[j];
      if (a === undefined || b === undefined) {
        throw new RangeError('shuffle: unreachable index');
      }
      items[i] = b;
      items[j] = a;
    }
    return items;
  }

  function fork(label: string): Rng {
    // Mix the current snapshot with the label so children are independent
    // but still fully deterministic.
    const snap = snapshot();
    let mixed = hashString(label) >>> 0;
    for (const value of snap) {
      mixed = (Math.imul(mixed ^ (value >>> 0), 0x9e3779b1) ^ (mixed >>> 13)) >>> 0;
    }
    return createRng(mixed);
  }

  return { next, nextInt, chance, pick, shuffle, fork };
}

/**
 * Create a generator from a seed. Strings are hashed with FNV-1a; numbers are
 * used directly (as uint32). Defaults to xoshiro128**; pass 'mulberry32' for
 * the fallback algorithm.
 */
export function createRng(
  seed: RngSeed,
  algorithm: RngAlgorithm = 'xoshiro128ss',
): Rng {
  const numeric = typeof seed === 'string' ? hashString(seed) : seed >>> 0;
  return algorithm === 'mulberry32'
    ? createMulberry32(numeric)
    : createXoshiro128ss(numeric);
}

/**
 * Derive the shared daily seed from an ISO date string (YYYY-MM-DD).
 * Every player who passes the same date gets the same board.
 */
export function dailySeedFromISODate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new RangeError(`expected ISO date YYYY-MM-DD, got '${isoDate}'`);
  }
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== isoDate) {
    throw new RangeError(`invalid calendar date '${isoDate}'`);
  }
  return `sparkmaze-daily:${isoDate}`;
}