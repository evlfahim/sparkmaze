/**
 * Daily-mode tests (step 10).
 *
 * Fakes the clock across three dates and verifies:
 *  - date-derived seeds are stable and shared (same date -> same seed),
 *  - one board per day: records persist per date, replays are idempotent,
 *  - localStorage streaks: consecutive wins extend, gaps reset, losses break,
 *  - offline share strings round-trip (and reject malformed input),
 *  - the embedded result always carries the same date's shared seed.
 */

import { describe, expect, it } from 'vitest';
import type { SessionScore } from '../src/engine/session';
import {
  DailyTracker,
  createMemoryStorage,
  fakeClock,
  isoDateFromClock,
  todayISO,
  verifyDailyShare,
} from '../src/ui/daily';
import { encodeResult } from '../src/ui/share';

function fakeScore(overrides: Partial<SessionScore> = {}): SessionScore {
  return {
    steps: 42,
    ticks: 137,
    tilesBurned: 9,
    firebreaksUsed: 2,
    ventsUsed: 1,
    fuelLeft: 640,
    shortestPathLength: 30,
    burnEfficiency: 0.7142857142857143,
    won: true,
    endReason: 'reached-exit',
    ...overrides,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2025, 5, 7, 12, 0, 0); // 2025-06-07T12:00:00Z

describe('daily clock', () => {
  it('derives ISO dates from a faked clock', () => {
    expect(isoDateFromClock(fakeClock(BASE))).toBe('2025-06-07');
    expect(isoDateFromClock(fakeClock(BASE + DAY_MS))).toBe('2025-06-08');
    expect(isoDateFromClock(fakeClock(BASE + 2 * DAY_MS))).toBe('2025-06-09');
  });

  it('todayISO defaults to the system clock and accepts an injected one', () => {
    expect(todayISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(todayISO(fakeClock(BASE))).toBe('2025-06-07');
  });

  it('fakeClock rejects non-finite values', () => {
    expect(() => fakeClock(Number.NaN)).toThrow(RangeError);
  });
});

describe('daily seeds across three dates', () => {
  it('produces a stable, shared seed per date', () => {
    const storage = createMemoryStorage();
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    const day1 = tracker.todaySeed();
    expect(tracker.today()).toBe('2025-06-07');
    expect(day1).toBe('sparkmaze-daily:2025-06-07');

    // Same date, fresh tracker + storage: identical seed (one board per day).
    const again = new DailyTracker(createMemoryStorage(), fakeClock(BASE));
    expect(again.todaySeed()).toBe(day1);

    // Next day: a different board.
    const day2Tracker = new DailyTracker(storage, fakeClock(BASE + DAY_MS));
    expect(day2Tracker.today()).toBe('2025-06-08');
    expect(day2Tracker.todaySeed()).toBe('sparkmaze-daily:2025-06-08');
    expect(day2Tracker.todaySeed()).not.toBe(day1);

    // Third date.
    const day3Tracker = new DailyTracker(storage, fakeClock(BASE + 2 * DAY_MS));
    expect(day3Tracker.today()).toBe('2025-06-09');
    expect(day3Tracker.todaySeed()).toBe('sparkmaze-daily:2025-06-09');
  });

  it('seedForDate matches todaySeed on the current day', () => {
    const tracker = new DailyTracker(createMemoryStorage(), fakeClock(BASE));
    expect(tracker.seedForDate('2025-06-07')).toBe(tracker.todaySeed());
  });
});

describe('one board per day: records', () => {
  it('stores a record per date and reports whether today was played', () => {
    const storage = createMemoryStorage();
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    expect(tracker.hasPlayedToday()).toBe(false);

    tracker.recordToday(fakeScore());
    expect(tracker.hasPlayedToday()).toBe(true);

    const record = tracker.getRecord('2025-06-07');
    expect(record).not.toBeNull();
    expect(record?.won).toBe(true);
    expect(record?.steps).toBe(42);
    expect(record?.ticks).toBe(137);

    // The next day has no record yet.
    const nextDay = new DailyTracker(storage, fakeClock(BASE + DAY_MS));
    expect(nextDay.hasPlayedToday()).toBe(false);
    expect(nextDay.getRecord('2025-06-08')).toBeNull();
    // Yesterday's record survives.
    expect(nextDay.getRecord('2025-06-07')?.won).toBe(true);
  });

  it('re-recording the same date overwrites the record without double-counting the streak', () => {
    const storage = createMemoryStorage();
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    tracker.recordToday(fakeScore({ won: true }));
    const streak = tracker.recordToday(fakeScore({ won: true, steps: 50 }));
    expect(streak.streak).toBe(1);
    expect(tracker.getRecord('2025-06-07')?.steps).toBe(50);
  });

  it('rejects corrupt stored records instead of silently resetting', () => {
    const storage = createMemoryStorage();
    storage.setItem('sparkmaze.daily.result.2025-06-07', '{not json');
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    expect(() => tracker.getRecord('2025-06-07')).toThrow(RangeError);
  });
});

describe('localStorage streak across three dates', () => {
  it('extends on consecutive wins, resets on a gap, breaks on a loss', () => {
    const storage = createMemoryStorage();

    // Day 1 (2025-06-07): win -> streak 1.
    const day1 = new DailyTracker(storage, fakeClock(BASE));
    let streak = day1.recordToday(fakeScore({ won: true }));
    expect(streak).toEqual({ lastWinDate: '2025-06-07', streak: 1, bestStreak: 1 });

    // Day 2 (2025-06-08): win -> streak 2.
    const day2 = new DailyTracker(storage, fakeClock(BASE + DAY_MS));
    streak = day2.recordToday(fakeScore({ won: true }));
    expect(streak).toEqual({ lastWinDate: '2025-06-08', streak: 2, bestStreak: 2 });

    // Day 3 (2025-06-10): win after a one-day gap -> streak resets to 1,
    // best stays 2.
    const day3 = new DailyTracker(storage, fakeClock(BASE + 3 * DAY_MS));
    expect(day3.today()).toBe('2025-06-10');
    streak = day3.recordToday(fakeScore({ won: true }));
    expect(streak).toEqual({ lastWinDate: '2025-06-10', streak: 1, bestStreak: 2 });

    // A loss breaks the streak to zero but never lowers the best.
    const day4 = new DailyTracker(storage, fakeClock(BASE + 4 * DAY_MS));
    streak = day4.recordToday(fakeScore({ won: false, endReason: 'burned' }));
    expect(streak).toEqual({ lastWinDate: '2025-06-10', streak: 0, bestStreak: 2 });
    expect(day4.getStreak().bestStreak).toBe(2);
  });

  it('starts from zeros when nothing is stored', () => {
    const tracker = new DailyTracker(createMemoryStorage(), fakeClock(BASE));
    expect(tracker.getStreak()).toEqual({ lastWinDate: null, streak: 0, bestStreak: 0 });
  });

  it('persists the streak through the storage (survives a new tracker)', () => {
    const storage = createMemoryStorage();
    const day1 = new DailyTracker(storage, fakeClock(BASE));
    day1.recordToday(fakeScore({ won: true }));
    const day2 = new DailyTracker(storage, fakeClock(BASE + DAY_MS));
    expect(day2.getStreak()).toEqual({
      lastWinDate: '2025-06-07',
      streak: 1,
      bestStreak: 1,
    });
  });

  it('rejects a non-ISO date', () => {
    const tracker = new DailyTracker(createMemoryStorage(), fakeClock(BASE));
    expect(() => tracker.recordResult('07-06-2025', fakeScore())).toThrow(RangeError);
  });
});

describe('offline daily share strings', () => {
  it('round-trips date, streak, and result', () => {
    const storage = createMemoryStorage();
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    const score = fakeScore();
    const streak = tracker.recordToday(score);
    const text = tracker.buildShareString(score, streak);
    expect(text.startsWith('DAILY1.')).toBe(true);

    const decoded = DailyTracker.decodeShare(text);
    expect(decoded.date).toBe('2025-06-07');
    expect(decoded.streak).toBe(1);
    expect(decoded.bestStreak).toBe(1);
    expect(decoded.result.seed).toBe('sparkmaze-daily:2025-06-07');
    expect(decoded.result.won).toBe(true);
    expect(decoded.result.steps).toBe(42);
    expect(decoded.result.ticks).toBe(137);
    expect(decoded.result.burnEfficiency).toBeCloseTo(0.7142857142857143, 10);
  });

  it('verifyDailyShare confirms the embedded seed matches the date', () => {
    const storage = createMemoryStorage();
    const tracker = new DailyTracker(storage, fakeClock(BASE));
    const score = fakeScore();
    const streak = tracker.recordToday(score);
    const decoded = verifyDailyShare(tracker.buildShareString(score, streak));
    expect(decoded.date).toBe('2025-06-07');
    expect(decoded.result.seed).toBe('sparkmaze-daily:2025-06-07');
  });

  it('verifyDailyShare rejects a result whose seed does not match the date', () => {
    // Build a share string with a mismatched inner seed by hand.
    const bad = `DAILY1.${JSON.stringify({
      v: 1,
      d: '2025-06-07',
      s: 1,
      b: 1,
      r: encodeResult('sparkmaze-daily:2099-01-01', fakeScore()),
    })}`;
    expect(() => verifyDailyShare(bad)).toThrow(RangeError);
  });

  it('rejects malformed daily share strings', () => {
    expect(() => DailyTracker.decodeShare('nope')).toThrow(RangeError);
    expect(() => DailyTracker.decodeShare('DAILY1.{bad')).toThrow(RangeError);
    expect(() =>
      DailyTracker.decodeShare('DAILY1.{"v":2,"d":"2025-06-07","s":1,"b":1,"r":"x"}'),
    ).toThrow(RangeError);
    expect(() =>
      DailyTracker.decodeShare('DAILY1.{"v":1,"d":"07-06-2025","s":1,"b":1,"r":"x"}'),
    ).toThrow(RangeError);
  });
});