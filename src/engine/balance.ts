/**
 * Balance harness for SparkMaze (DOM-free).
 *
 * Runs the greedy reference solver over a batch of seeds for a given session
 * configuration and reports the win rate plus supporting telemetry. The
 * balance test (tests/balance.test.ts) asserts the win rate stays inside a
 * target band per difficulty preset, so tuning is data-driven: change a
 * number in src/engine/presets.ts, re-run the harness, and the tests tell you
 * whether the difficulty stayed in range.
 */

import { createSession, getScore, type RngSeed, type SessionOptions } from './index';
import { solveGreedy } from './solver';

/** Telemetry for one solver run. */
export interface RunOutcome {
  readonly seed: RngSeed;
  readonly won: boolean;
  readonly endReason: string | null;
  readonly steps: number;
  readonly tilesBurned: number;
  readonly fuelLeft: number;
  readonly burnEfficiency: number;
}

/** Aggregate balance report for a batch of seeds. */
export interface BalanceReport {
  /** Number of seeds run. */
  readonly runs: number;
  /** Number of wins. */
  readonly wins: number;
  /** Win rate in [0, 1]. */
  readonly winRate: number;
  /** Mean steps per run (wins and losses alike). */
  readonly meanSteps: number;
  /** Mean tiles burned per run. */
  readonly meanTilesBurned: number;
  /** Mean burn efficiency across winning runs (0 when no wins). */
  readonly meanBurnEfficiency: number;
  /** Per-seed outcomes, in seed order. */
  readonly outcomes: readonly RunOutcome[];
}

/**
 * Run the greedy reference solver over `seeds` with the given session options
 * and aggregate the results. Deterministic: the same seeds and options always
 * produce the same report.
 */
export function runBalance(
  seeds: readonly RngSeed[],
  options: SessionOptions = {},
): BalanceReport {
  const outcomes: RunOutcome[] = [];
  let wins = 0;
  let stepsSum = 0;
  let burnedSum = 0;
  let efficiencySum = 0;

  for (const seed of seeds) {
    const session = createSession(seed, options);
    solveGreedy(session);
    const score = getScore(session);
    if (score.won) {
      wins += 1;
      efficiencySum += score.burnEfficiency;
    }
    stepsSum += score.steps;
    burnedSum += score.tilesBurned;
    outcomes.push({
      seed,
      won: score.won,
      endReason: score.endReason,
      steps: score.steps,
      tilesBurned: score.tilesBurned,
      fuelLeft: score.fuelLeft,
      burnEfficiency: score.burnEfficiency,
    });
  }

  const runs = seeds.length;
  return {
    runs,
    wins,
    winRate: runs === 0 ? 0 : wins / runs,
    meanSteps: runs === 0 ? 0 : stepsSum / runs,
    meanTilesBurned: runs === 0 ? 0 : burnedSum / runs,
    meanBurnEfficiency: wins === 0 ? 0 : efficiencySum / wins,
    outcomes,
  };
}

/**
 * Deterministic seed batch for the balance harness: `count` seeds derived from
 * a base label, e.g. 'balance:easy'. The same label always yields the same
 * batch, so balance runs are reproducible without storing seed lists.
 */
export function balanceSeeds(label: string, count: number): RngSeed[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`count must be an integer >= 1, got ${count}`);
  }
  const seeds: RngSeed[] = [];
  for (let i = 0; i < count; i++) {
    seeds.push(`${label}#${i}`);
  }
  return seeds;
}