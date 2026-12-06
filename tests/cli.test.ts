/**
 * CLI tests: argument parsing, seed resolution, and the greedy reference
 * solver. The solver assertions run the real engine headlessly, so they also
 * double as determinism checks for the CLI pipeline.
 */

import { describe, expect, it } from 'vitest';
import {
  parseArgs,
  resolveSeed,
  runCli,
  sessionOptionsFromArgs,
} from '../src/cli';
import { solveGreedy } from '../src/engine/index';
import { createSession, dailySeedFromISODate, getScore } from '../src/engine/index';

describe('parseArgs', () => {
  it('uses defaults when no flags are given', () => {
    const args = parseArgs([]);
    expect(args.seed).toBe('2025-06-07');
    expect(args.solve).toBe(false);
    expect(args.help).toBe(false);
    expect(args.width).toBeUndefined();
  });

  it('parses seed, solve, and numeric overrides', () => {
    const args = parseArgs([
      '--seed',
      '42',
      '--solve',
      '--width',
      '20',
      '--height',
      '12',
      '--ticks-per-action',
      '2',
      '--max-ticks',
      '900',
    ]);
    expect(args.seed).toBe('42');
    expect(args.solve).toBe(true);
    expect(args.width).toBe(20);
    expect(args.height).toBe(12);
    expect(args.ticksPerAction).toBe(2);
    expect(args.maxTicks).toBe(900);
  });

  it('rejects unknown flags and bad values', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/unknown flag/);
    expect(() => parseArgs(['--width', '1'])).toThrow(/--width/);
    expect(() => parseArgs(['--ticks-per-action', '0'])).toThrow(/--ticks-per-action/);
    expect(() => parseArgs(['--seed'])).toThrow(/missing value/);
  });

  it('maps options onto session options', () => {
    const args = parseArgs(['--width', '9', '--height', '7', '--max-ticks', '500']);
    const options = sessionOptionsFromArgs(args);
    expect(options.maze).toEqual({ width: 9, height: 7 });
    expect(options.maxTicks).toBe(500);
    expect(options.ticksPerAction).toBeUndefined();
  });
});

describe('resolveSeed', () => {
  it('resolves "daily" to the shared daily seed', () => {
    expect(resolveSeed('daily', '2025-06-07')).toBe(dailySeedFromISODate('2025-06-07'));
  });

  it('keeps integer strings as numeric seeds and other strings as-is', () => {
    expect(resolveSeed('42', '2025-06-07')).toBe(42);
    expect(resolveSeed('hello', '2025-06-07')).toBe('hello');
  });
});

describe('solveGreedy', () => {
  it('wins the default daily-style seed deterministically', () => {
    const session = createSession('2025-06-07');
    solveGreedy(session);
    const score = getScore(session);
    expect(score.won).toBe(true);
    expect(score.steps).toBeGreaterThan(0);

    // Same seed, same solver, same score: the CLI pipeline is deterministic.
    const again = createSession('2025-06-07');
    solveGreedy(again);
    const score2 = getScore(again);
    expect(score2.steps).toBe(score.steps);
    expect(score2.tilesBurned).toBe(score.tilesBurned);
    expect(score2.endReason).toBe(score.endReason);
  });

  it('terminates on a small maze with a tight tick cap', () => {
    const session = createSession('tight', {
      maze: { width: 5, height: 5 },
      maxTicks: 20,
    });
    solveGreedy(session);
    expect(session.status).not.toBe('playing');
  });
});

describe('runCli', () => {
  it('prints stable output for the same seed across invocations', () => {
    const lines1: string[] = [];
    const lines2: string[] = [];
    const origLog = console.log;
    try {
      console.log = (...parts: unknown[]) => {
        lines1.push(parts.map(String).join(' '));
      };
      expect(runCli(['--seed', '2025-06-07', '--solve'], '2025-06-07')).toBe(0);
      console.log = (...parts: unknown[]) => {
        lines2.push(parts.map(String).join(' '));
      };
      expect(runCli(['--seed', '2025-06-07', '--solve'], '2025-06-07')).toBe(0);
    } finally {
      console.log = origLog;
    }
    expect(lines1.length).toBeGreaterThan(10);
    expect(lines1).toEqual(lines2);
    expect(lines1.join('\n')).toContain('won:                 true');
  });

  it('returns 2 for unknown flags', () => {
    const origError = console.error;
    try {
      console.error = () => {
        // Suppress expected error output for this assertion.
      };
      expect(runCli(['--bogus'], '2025-06-07')).toBe(2);
    } finally {
      console.error = origError;
    }
  });
});