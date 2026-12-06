/**
 * Share-string round-trip tests for the UI shell (step 9).
 *
 * Verifies that encodeResult/decodeResult round-trip a finished run's score
 * byte-for-byte, that the encoding is strict about malformed input, and that
 * the pure helpers (keyToAction, swipeToAction, formatTime, statusText)
 * behave as the HUD expects.
 */

import { describe, expect, it } from 'vitest';
import { createSession, getScore, step } from '../src/engine/session';
import type { SessionScore } from '../src/engine/session';
import {
  decodeResult,
  encodeResult,
  roundTripResult,
} from '../src/ui/share';
import {
  formatTime,
  keyToAction,
  statusText,
  swipeToAction,
} from '../src/ui/app';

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

describe('share string round-trip', () => {
  it('round-trips a won run', () => {
    const score = fakeScore();
    const text = encodeResult('sparkmaze-daily:2025-06-07', score);
    const decoded = decodeResult(text);
    expect(decoded.seed).toBe('sparkmaze-daily:2025-06-07');
    expect(decoded.won).toBe(true);
    expect(decoded.endReason).toBe('reached-exit');
    expect(decoded.steps).toBe(42);
    expect(decoded.ticks).toBe(137);
    expect(decoded.tilesBurned).toBe(9);
    expect(decoded.firebreaksUsed).toBe(2);
    expect(decoded.ventsUsed).toBe(1);
    expect(decoded.fuelLeft).toBe(640);
    expect(decoded.burnEfficiency).toBeCloseTo(0.7142857142857143, 10);
  });

  it('round-trips a lost run with every end reason', () => {
    const reasons = ['fuel-exhausted', 'burned', 'trapped', 'timeout'] as const;
    for (const reason of reasons) {
      const score = fakeScore({ won: false, endReason: reason, burnEfficiency: 0 });
      const decoded = roundTripResult('seed-42', score);
      expect(decoded.won).toBe(false);
      expect(decoded.endReason).toBe(reason);
      expect(decoded.burnEfficiency).toBe(0);
    }
  });

  it('round-trips a real session score', () => {
    const session = createSession('2025-06-07');
    // Play a few moves so the score has real telemetry.
    for (let i = 0; i < 5; i++) {
      step(session, { type: 'move', dir: 1 });
      if (session.status !== 'playing') break;
    }
    const score = getScore(session);
    const decoded = roundTripResult('2025-06-07', score);
    expect(decoded.steps).toBe(score.steps);
    expect(decoded.ticks).toBe(score.ticks);
    expect(decoded.fuelLeft).toBe(score.fuelLeft);
    expect(decoded.won).toBe(score.won);
  });

  it('produces URL-safe output (no +, /, or = padding)', () => {
    const text = encodeResult('sparkmaze-daily:2025-06-07', fakeScore());
    expect(text.startsWith('SM1.')).toBe(true);
    expect(text).not.toMatch(/[+/=]/);
  });

  it('is deterministic: same inputs produce the same string', () => {
    const a = encodeResult('daily', fakeScore());
    const b = encodeResult('daily', fakeScore());
    expect(a).toBe(b);
  });

  it('rejects malformed strings', () => {
    expect(() => decodeResult('nope')).toThrow(RangeError);
    expect(() => decodeResult('SM1.!!!not-base64!!!')).toThrow(RangeError);
    expect(() => decodeResult('SM1.' + Buffer.from('{}').toString('base64url'))).toThrow(RangeError);
    expect(() =>
      decodeResult(
        'SM1.' +
          Buffer.from(JSON.stringify({ s: 'x', w: 'yes', r: null, st: 1, t: 1, b: 0, f: 0, v: 0, fl: 0, e: 0.5 })).toString('base64url'),
      ),
    ).toThrow(RangeError);
    expect(() =>
      decodeResult(
        'SM1.' +
          Buffer.from(JSON.stringify({ s: 'x', w: true, r: 'exploded', st: 1, t: 1, b: 0, f: 0, v: 0, fl: 0, e: 0.5 })).toString('base64url'),
      ),
    ).toThrow(RangeError);
  });

  it('rejects an empty seed at encode time', () => {
    expect(() => encodeResult('', fakeScore())).toThrow(RangeError);
  });
});

describe('HUD helpers', () => {
  it('maps keys to actions', () => {
    expect(keyToAction('ArrowUp')).toEqual({ type: 'move', dir: 0 });
    expect(keyToAction('d')).toEqual({ type: 'move', dir: 1 });
    expect(keyToAction('ArrowDown')).toEqual({ type: 'move', dir: 2 });
    expect(keyToAction('A')).toEqual({ type: 'move', dir: 3 });
    expect(keyToAction(' ')).toEqual({ type: 'wait' });
    expect(keyToAction('v')).toEqual({ type: 'vent' });
    expect(keyToAction('F')).toEqual({ type: 'firebreak' });
    expect(keyToAction('q')).toBeNull();
  });

  it('maps swipes to directions and ignores tiny gestures', () => {
    expect(swipeToAction(0, 0, 100, 10)).toEqual({ type: 'move', dir: 1 });
    expect(swipeToAction(0, 0, -100, -10)).toEqual({ type: 'move', dir: 3 });
    expect(swipeToAction(0, 0, 10, 100)).toEqual({ type: 'move', dir: 2 });
    expect(swipeToAction(0, 0, -10, -100)).toEqual({ type: 'move', dir: 0 });
    expect(swipeToAction(0, 0, 5, 5)).toBeNull();
  });

  it('formats time as MM:SS', () => {
    expect(formatTime(0)).toBe('00:00');
    expect(formatTime(65)).toBe('01:05');
    expect(formatTime(3599)).toBe('59:59');
  });

  it('describes status lines', () => {
    expect(statusText('playing', null)).toBe('Playing');
    expect(statusText('won', 'reached-exit')).toContain('Won');
    expect(statusText('lost', 'fuel-exhausted')).toContain('fuel');
    expect(statusText('lost', 'trapped')).toContain('trapped');
    expect(statusText('lost', 'timeout')).toContain('timeout');
  });
});