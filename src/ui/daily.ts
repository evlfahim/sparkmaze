/**
 * Daily mode for SparkMaze.
 *
 * One board per day: the date (YYYY-MM-DD) is hashed into the shared daily
 * seed via `dailySeedFromISODate`, so every player who opens the game on the
 * same day gets the identical maze, fuel layout, and wind. This module adds
 * the persistence layer on top:
 *
 *  - `todayISO` / `isoDateFromClock` — clock abstraction (fakeable in tests).
 *  - `createMemoryStorage` — DOM-free Storage fallback (Node, tests, CLI).
 *  - `DailyTracker` — localStorage-backed streak + per-day result records.
 *  - `encodeDailyShare` / `decodeDailyShare` — offline share strings that
 *    carry the date, the streak, and the run score, so a result can be
 *    pasted into a chat with no server involved.
 *
 * The module never touches `window`/`document` directly: it receives a
 * `Storage`-like object and a clock, so tests can fake both.
 */

import { dailySeedFromISODate } from '../engine/rng';
import type { SessionScore } from '../engine/session';
import { decodeResult, encodeResult, type ShareResult } from './share';

/** A minimal Storage surface (matches the DOM Storage API). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The clock surface daily mode needs: "what day is it right now". */
export interface DailyClock {
  /** Current time as epoch milliseconds. */
  now(): number;
}

/** The system clock (real wall time). */
export const systemClock: DailyClock = {
  now: () => Date.now(),
};

/** A fake clock for tests: frozen at a fixed epoch millisecond value. */
export function fakeClock(epochMs: number): DailyClock {
  if (!Number.isFinite(epochMs)) {
    throw new RangeError('fakeClock requires a finite epoch millisecond value');
  }
  return { now: () => epochMs };
}

/** Format an epoch millisecond value as a UTC ISO date (YYYY-MM-DD). */
export function isoDateFromClock(clock: DailyClock): string {
  return new Date(clock.now()).toISOString().slice(0, 10);
}

/** Today's date (UTC) according to the given clock. */
export function todayISO(clock: DailyClock = systemClock): string {
  return isoDateFromClock(clock);
}

/**
 * An in-memory Storage implementation: DOM-free, used by tests and any
 * environment without localStorage. Behaves like the DOM Storage API.
 */
export function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/** The persisted record for one day's daily run. */
export interface DailyRecord {
  /** Whether the run was won. */
  readonly won: boolean;
  /** Why the run ended. */
  readonly endReason: string | null;
  /** Actions taken. */
  readonly steps: number;
  /** Heat ticks simulated. */
  readonly ticks: number;
  /** Burn efficiency in [0, 1]. */
  readonly burnEfficiency: number;
}

/** The persisted streak state. */
export interface DailyStreak {
  /** The date of the most recent recorded win (YYYY-MM-DD), or null. */
  readonly lastWinDate: string | null;
  /** Current consecutive-win streak. */
  readonly streak: number;
  /** Longest streak ever recorded. */
  readonly bestStreak: number;
}

const RECORD_PREFIX = 'sparkmaze.daily.result.';
const STREAK_KEY = 'sparkmaze.daily.streak';
const STORAGE_VERSION = 1;

function isISODate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

/** Strictly parse a stored daily record; throws RangeError on garbage. */
function parseRecord(text: string): DailyRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RangeError('corrupt daily record (invalid JSON)');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RangeError('corrupt daily record (not an object)');
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record['w'] !== 'boolean') {
    throw new RangeError('corrupt daily record (bad won flag)');
  }
  if (
    record['r'] !== null &&
    typeof record['r'] !== 'string'
  ) {
    throw new RangeError('corrupt daily record (bad endReason)');
  }
  if (
    !isNonNegativeInt(record['st']) ||
    !isNonNegativeInt(record['t']) ||
    !isFiniteNumber(record['e']) ||
    record['e'] < 0 ||
    record['e'] > 1
  ) {
    throw new RangeError('corrupt daily record (bad telemetry)');
  }
  return {
    won: record['w'],
    endReason: record['r'] as string | null,
    steps: record['st'],
    ticks: record['t'],
    burnEfficiency: record['e'],
  };
}

function parseStreak(text: string): DailyStreak {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RangeError('corrupt daily streak (invalid JSON)');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RangeError('corrupt daily streak (not an object)');
  }
  const record = parsed as Record<string, unknown>;
  if (record['v'] !== STORAGE_VERSION) {
    throw new RangeError(`unsupported streak version '${String(record['v'])}'`);
  }
  if (record['d'] !== null && !isISODate(record['d'])) {
    throw new RangeError('corrupt daily streak (bad lastWinDate)');
  }
  if (!isNonNegativeInt(record['s']) || !isNonNegativeInt(record['b'])) {
    throw new RangeError('corrupt daily streak (bad counters)');
  }
  return {
    lastWinDate: record['d'] as string | null,
    streak: record['s'],
    bestStreak: record['b'],
  };
}

/** Add one day to an ISO date string (calendar arithmetic via UTC). */
function addDaysISO(isoDate: string, days: number): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`invalid ISO date '${isoDate}'`);
  }
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * The daily-mode tracker: reads/writes the streak and per-day records through
 * an injected Storage, and resolves the shared daily seed from an injected
 * clock. All persistence is versioned and strictly validated — corrupt data
 * throws rather than silently resetting.
 */
export class DailyTracker {
  private readonly storage: StorageLike;
  private readonly clock: DailyClock;

  constructor(storage: StorageLike, clock: DailyClock = systemClock) {
    this.storage = storage;
    this.clock = clock;
  }

  /** Today's date (UTC) per the injected clock. */
  today(): string {
    return isoDateFromClock(this.clock);
  }

  /** The shared daily seed for today. */
  todaySeed(): string {
    return dailySeedFromISODate(this.today());
  }

  /** The shared daily seed for an explicit date. */
  seedForDate(isoDate: string): string {
    return dailySeedFromISODate(isoDate);
  }

  /** The stored record for a date, or null when the day has no result. */
  getRecord(isoDate: string): DailyRecord | null {
    const raw = this.storage.getItem(RECORD_PREFIX + isoDate);
    return raw === null ? null : parseRecord(raw);
  }

  /** Whether today's board has already been completed (won or lost). */
  hasPlayedToday(): boolean {
    return this.getRecord(this.today()) !== null;
  }

  /** The stored streak state (zeros when nothing is stored yet). */
  getStreak(): DailyStreak {
    const raw = this.storage.getItem(STREAK_KEY);
    if (raw === null) {
      return { lastWinDate: null, streak: 0, bestStreak: 0 };
    }
    return parseStreak(raw);
  }

  /**
   * Record a finished daily run for a date and update the streak.
   *
   * Rules:
   *  - A win on a date whose previous win was yesterday extends the streak by
   *    one; a win after a gap (or the first win) resets it to one.
   *  - A loss breaks the streak to zero but never lowers the best.
   *  - Re-recording the same date is idempotent for the streak (the stored
   *    record is overwritten, the streak is recomputed from the stored
   *    lastWinDate, so a double win on one day does not double-count).
   */
  recordResult(isoDate: string, score: SessionScore): DailyStreak {
    if (!isISODate(isoDate)) {
      throw new RangeError(`expected ISO date YYYY-MM-DD, got '${isoDate}'`);
    }
    const record: DailyRecord = {
      won: score.won,
      endReason: score.endReason,
      steps: score.steps,
      ticks: score.ticks,
      burnEfficiency: score.burnEfficiency,
    };
    this.storage.setItem(
      RECORD_PREFIX + isoDate,
      JSON.stringify({
        w: record.won,
        r: record.endReason,
        st: record.steps,
        t: record.ticks,
        e: record.burnEfficiency,
      }),
    );

    const previous = this.getStreak();
    let streak = previous.streak;
    let lastWinDate = previous.lastWinDate;
    if (score.won) {
      if (lastWinDate !== null && addDaysISO(lastWinDate, 1) === isoDate) {
        streak = previous.streak + 1;
      } else {
        streak = 1;
      }
      lastWinDate = isoDate;
    } else {
      streak = 0;
    }
    const next: DailyStreak = {
      lastWinDate,
      streak,
      bestStreak: Math.max(previous.bestStreak, streak),
    };
    this.storage.setItem(
      STREAK_KEY,
      JSON.stringify({
        v: STORAGE_VERSION,
        d: next.lastWinDate,
        s: next.streak,
        b: next.bestStreak,
      }),
    );
    return next;
  }

  /**
   * Record today's finished run (convenience wrapper around recordResult).
   * Returns the updated streak.
   */
  recordToday(score: SessionScore): DailyStreak {
    return this.recordResult(this.today(), score);
  }

  /**
   * Build the offline share string for today's finished run: the date, the
   * streak after recording, and the standard SM1 result string. Pure — it
   * does not persist anything.
   */
  buildShareString(score: SessionScore, streakAfter: DailyStreak): string {
    const date = this.today();
    const payload = {
      v: STORAGE_VERSION,
      d: date,
      s: streakAfter.streak,
      b: streakAfter.bestStreak,
      r: encodeResult(this.todaySeed(), score),
    };
    return `DAILY1.${JSON.stringify(payload)}`;
  }

  /** The decoded daily share payload. */
  static decodeShare(text: string): {
    date: string;
    streak: number;
    bestStreak: number;
    result: ShareResult;
  } {
    if (typeof text !== 'string' || !text.startsWith('DAILY1.')) {
      throw new RangeError('not a SparkMaze daily share string (missing DAILY1. prefix)');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.slice('DAILY1.'.length));
    } catch {
      throw new RangeError('not a SparkMaze daily share string (invalid payload)');
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new RangeError('not a SparkMaze daily share string (payload is not an object)');
    }
    const record = parsed as Record<string, unknown>;
    if (record['v'] !== STORAGE_VERSION) {
      throw new RangeError(`unsupported daily share version '${String(record['v'])}'`);
    }
    if (!isISODate(record['d'])) {
      throw new RangeError('daily share string has no valid date');
    }
    if (!isNonNegativeInt(record['s']) || !isNonNegativeInt(record['b'])) {
      throw new RangeError('daily share string has invalid streak counters');
    }
    if (typeof record['r'] !== 'string') {
      throw new RangeError('daily share string has no result string');
    }
    const result = decodeResult(record['r']);
    return {
      date: record['d'],
      streak: record['s'],
      bestStreak: record['b'],
      result,
    };
  }
}

/**
 * Decode a daily share string and verify its embedded result carries the
 * same date's seed — the offline "same board for everyone" guarantee.
 */
export function verifyDailyShare(text: string): {
  date: string;
  streak: number;
  bestStreak: number;
  result: ShareResult;
} {
  const decoded = DailyTracker.decodeShare(text);
  const expectedSeed = dailySeedFromISODate(decoded.date);
  if (decoded.result.seed !== expectedSeed) {
    throw new RangeError(
      `daily share seed mismatch: expected '${expectedSeed}', got '${decoded.result.seed}'`,
    );
  }
  return decoded;
}