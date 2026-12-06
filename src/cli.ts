/**
 * Headless CLI for SparkMaze.
 *
 * Runs a seeded session with no DOM: prints the ASCII maze, executes a greedy
 * reference solver (BFS to the exit, rerouting around fire and ash), then
 * prints the final heat overlay and the score. Everything is deterministic —
 * the same seed and flags always produce byte-identical output, which is what
 * makes the daily-seed mode and the replay logs trustworthy.
 *
 * Usage:
 *   npm run cli -- --seed 2025-06-07 --solve
 *   npm run cli -- --seed daily --solve          (today's shared daily seed)
 *   npm run cli -- --seed 42 --width 20 --height 12
 *
 * DOM-free by design: no window, document, or canvas usage anywhere here.
 */

import { pathToFileURL } from 'node:url';
import {
  createSession,
  dailySeedFromISODate,
  getPreset,
  getScore,
  isPresetId,
  renderAscii,
  renderHeatAscii,
  serializeRun,
  sessionFingerprint,
  solveGreedy,
  type MazeOptions,
  type RngSeed,
  type Session,
  type SessionOptions,
} from './engine/index';

/** Parsed command-line flags. */
export interface CliArgs {
  /** Raw seed string ('daily' resolves to today's shared daily seed). */
  readonly seed: string;
  /** Whether to run the greedy reference solver. */
  readonly solve: boolean;
  /** Difficulty preset id (easy/normal/hard/inferno). */
  readonly preset?: string;
  /** Maze width override. */
  readonly width?: number;
  /** Maze height override. */
  readonly height?: number;
  /** Heat ticks per player action. */
  readonly ticksPerAction?: number;
  /** Hard cap on heat ticks. */
  readonly maxTicks?: number;
  /** Whether --help was requested. */
  readonly help: boolean;
}

const USAGE = `SparkMaze CLI

Usage: npm run cli -- [options]

Options:
  --seed <seed>          Seed string, a number, or 'daily' for today's shared
                         daily seed (YYYY-MM-DD). Default: 2025-06-07.
  --solve                Run the greedy reference solver and print the score.
  --preset <id>          Difficulty preset (easy, normal, hard, inferno).
  --width <n>            Maze width in cells (>= 2). Default: 15.
  --height <n>           Maze height in cells (>= 2). Default: 15.
  --ticks-per-action <n> Heat ticks advanced per player action. Default: 1.
  --max-ticks <n>        Hard cap on heat ticks. Default: 5000.
  --help                 Show this help.
`;

/** Parse argv into CLI args. Throws on unknown flags or bad values. */
export function parseArgs(argv: readonly string[]): CliArgs {
  let seed = '2025-06-07';
  let solve = false;
  let preset: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let ticksPerAction: number | undefined;
  let maxTicks: number | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--seed':
        seed = next();
        break;
      case '--solve':
        solve = true;
        break;
      case '--preset':
        preset = next();
        break;
      case '--width':
        width = Number(next());
        break;
      case '--height':
        height = Number(next());
        break;
      case '--ticks-per-action':
        ticksPerAction = Number(next());
        break;
      case '--max-ticks':
        maxTicks = Number(next());
        break;
      case '--help':
      case '-h':
        help = true;
        break;
      default:
        throw new Error(`unknown flag '${arg}'`);
    }
  }

  if (preset !== undefined && !isPresetId(preset)) {
    throw new Error(`unknown preset '${preset}' (expected easy, normal, hard, or inferno)`);
  }
  if (width !== undefined && (!Number.isInteger(width) || width < 2)) {
    throw new Error(`--width must be an integer >= 2, got ${width}`);
  }
  if (height !== undefined && (!Number.isInteger(height) || height < 2)) {
    throw new Error(`--height must be an integer >= 2, got ${height}`);
  }
  if (ticksPerAction !== undefined && (!Number.isInteger(ticksPerAction) || ticksPerAction < 1)) {
    throw new Error(`--ticks-per-action must be an integer >= 1, got ${ticksPerAction}`);
  }
  if (maxTicks !== undefined && (!Number.isInteger(maxTicks) || maxTicks < 1)) {
    throw new Error(`--max-ticks must be an integer >= 1, got ${maxTicks}`);
  }

  return {
    seed,
    solve,
    ...(preset !== undefined ? { preset } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(ticksPerAction !== undefined ? { ticksPerAction } : {}),
    ...(maxTicks !== undefined ? { maxTicks } : {}),
    help,
  };
}

/** Resolve the CLI seed string to an engine seed ('daily' -> today's seed). */
export function resolveSeed(raw: string, today: string): RngSeed {
  if (raw === 'daily') return dailySeedFromISODate(today);
  const numeric = Number(raw);
  if (raw !== '' && Number.isFinite(numeric) && Number.isInteger(numeric)) {
    return numeric >>> 0;
  }
  return raw;
}

/** Build session options from parsed CLI args. */
export function sessionOptionsFromArgs(args: CliArgs): SessionOptions {
  const presetOptions = args.preset !== undefined ? getPreset(args.preset).options : {};
  const maze: MazeOptions = {
    ...(presetOptions.maze ?? {}),
    ...(args.width !== undefined ? { width: args.width } : {}),
    ...(args.height !== undefined ? { height: args.height } : {}),
  };
  return {
    ...presetOptions,
    maze,
    ...(args.ticksPerAction !== undefined ? { ticksPerAction: args.ticksPerAction } : {}),
    ...(args.maxTicks !== undefined ? { maxTicks: args.maxTicks } : {}),
  };
}

/** Format the score block for printing. */
export function formatScore(session: Session): string {
  const score = getScore(session);
  const lines = [
    'score:',
    `  won:                 ${score.won}`,
    `  endReason:           ${score.endReason ?? '(none)'}`,
    `  steps:               ${score.steps}`,
    `  ticks:               ${score.ticks}`,
    `  tilesBurned:         ${score.tilesBurned}`,
    `  firebreaksUsed:      ${score.firebreaksUsed}`,
    `  ventsUsed:           ${score.ventsUsed}`,
    `  fuelLeft:            ${score.fuelLeft}`,
    `  shortestPathLength:  ${score.shortestPathLength}`,
    `  burnEfficiency:      ${score.burnEfficiency.toFixed(3)}`,
  ];
  return lines.join('\n');
}

/** Run the CLI. Returns the process exit code. */
export function runCli(argv: readonly string[], today: string): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  const seed = resolveSeed(args.seed, today);
  const options = sessionOptionsFromArgs(args);
  const session = createSession(seed, options);

  console.log('SparkMaze CLI');
  console.log(`seed: ${args.seed}${seed !== args.seed ? ` -> ${String(seed)}` : ''}`);
  if (args.preset !== undefined) {
    console.log(`preset: ${args.preset} (${getPreset(args.preset).label})`);
  }
  console.log(
    `maze: ${session.maze.width}x${session.maze.height}  ` +
      `wind: ${['N', 'E', 'S', 'W'][session.field.wind.dir] ?? '?'} ` +
      `${session.field.wind.strength.toFixed(2)}`,
  );
  console.log();
  console.log('maze:');
  console.log(renderAscii(session.maze));

  if (args.solve) {
    solveGreedy(session);
    console.log();
    console.log('final state (heat overlay):');
    console.log(renderHeatAscii(session.maze, session.field));
    console.log();
    console.log(formatScore(session));
    console.log();
    console.log(`fingerprint: ${sessionFingerprint(session)}`);
    console.log(`replay: ${serializeRun(session)}`);
  } else {
    console.log();
    console.log('(pass --solve to run the greedy reference solver)');
  }
  return 0;
}

// Only run when executed directly (tsx src/cli.ts), not when imported by tests.
const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const today = new Date().toISOString().slice(0, 10);
  process.exitCode = runCli(process.argv.slice(2), today);
}