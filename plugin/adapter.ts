/**
 * SparkMaze plugin adapter.
 *
 * Shows how a host application wraps the DOM-free SparkMaze engine:
 *
 *   1. The host creates a plugin with `createPlugin(seed, surface, config)`
 *      (config validated against plugin/manifest.json's configSchema).
 *   2. The host forwards its own input events (key presses, taps, gamepad)
 *      as `PlayerAction`s via `sendInput` / `move`.
 *   3. After every action the adapter takes a plain-data snapshot with
 *      `getState` and hands it to the host-supplied `RenderSurface`.
 *
 * The adapter itself is DOM-free: it never touches window/document/canvas.
 * A host running in a browser implements RenderSurface with its own canvas
 * or DOM; a host in Node can implement it with console output or tests.
 *
 * This file is typechecked by `npx tsc -p tsconfig.engine.json --noEmit`,
 * which excludes DOM libs — the guard that keeps the plugin boundary honest.
 */

import {
  createSession,
  deserializeRun,
  getState,
  getScore,
  availableMoves,
  step,
  serializeRun,
  PRESETS,
  PRESET_IDS,
  isPresetId,
  type Direction,
  type PlayerAction,
  type Session,
  type SessionOptions,
  type SessionScore,
  type SessionState,
} from '../src/engine/index';

/**
 * The render surface a host must supply. The adapter only ever calls
 * `render` with a plain-data snapshot; the host decides how to draw it
 * (canvas, DOM, terminal, test assertions).
 */
export interface RenderSurface {
  /** Draw (or print, or assert) one frame of the game. */
  render(state: SessionState): void;
  /** Called once when the run ends (won or lost). */
  onRunEnd?(state: SessionState): void;
}

/** Host configuration: which difficulty preset (or raw options) to run. */
export interface AdapterConfig {
  /** Difficulty preset id; defaults to 'normal'. */
  readonly preset?: string;
  /** Raw session options; merged over the preset's resolved options. */
  readonly options?: SessionOptions;
}

/** The result of sending one input. */
export interface InputResult {
  readonly applied: boolean;
  readonly reason?: string;
}

/**
 * The plugin instance a host receives. It owns the session and translates
 * host input events into engine actions.
 */
export interface SparkMazePlugin {
  /** The live engine session (read-only from the host's perspective). */
  readonly session: Session;
  /** Send a player action; renders the new state and returns the step result. */
  sendInput(action: PlayerAction): InputResult;
  /** Convenience: move in a compass direction (0=N, 1=E, 2=S, 3=W). */
  move(dir: Direction): InputResult;
  /** Directions the spark can currently move in (fire/ash-blocked ones excluded). */
  legalMoves(): Direction[];
  /** Final score telemetry (steps, time, tiles burned, burn efficiency). */
  score(): SessionScore;
  /** Serialize the full replay log (seed + config + action sequence). */
  serializeReplay(): string;
}

/** Resolve host config into engine session options (preset + overrides). */
function resolveOptions(config: AdapterConfig): SessionOptions {
  const presetId = config.preset ?? 'normal';
  if (!isPresetId(presetId)) {
    throw new RangeError(`Unknown preset '${presetId}'; expected one of ${PRESET_IDS.join(', ')}`);
  }
  const presetOptions = PRESETS[presetId].options;
  const overrides = config.options ?? {};
  return {
    ...presetOptions,
    ...overrides,
    maze: { ...presetOptions.maze, ...overrides.maze },
    heat: { ...presetOptions.heat, ...overrides.heat },
    player: { ...presetOptions.player, ...overrides.player },
  };
}

/** Build a plugin instance around an existing session. */
function bind(session: Session, surface: RenderSurface): SparkMazePlugin {
  let ended = false;

  function renderAndCheckEnd(): void {
    const state = getState(session);
    surface.render(state);
    if (!ended && session.status !== 'playing') {
      ended = true;
      surface.onRunEnd?.(state);
    }
  }

  function sendInput(action: PlayerAction): InputResult {
    const result = step(session, action);
    renderAndCheckEnd();
    return result.applied
      ? { applied: true }
      : result.reason !== undefined
        ? { applied: false, reason: result.reason }
        : { applied: false };
  }

  const plugin: SparkMazePlugin = {
    session,
    sendInput,
    move(dir: Direction): InputResult {
      return sendInput({ type: 'move', dir });
    },
    legalMoves(): Direction[] {
      return availableMoves(session.maze, session.field, session.spark);
    },
    score(): SessionScore {
      return getScore(session);
    },
    serializeReplay(): string {
      return serializeRun(session);
    },
  };

  // Draw the initial frame so the host sees the board before the first input.
  renderAndCheckEnd();
  return plugin;
}

/**
 * Create a plugin instance bound to a render surface.
 *
 * @param seed    Deterministic seed; the same seed always produces the same
 *                maze, fuel layout, and wind (e.g. '2025-06-07' for daily).
 * @param surface Host-supplied render surface.
 * @param config  Optional preset/options configuration.
 */
export function createPlugin(seed: string, surface: RenderSurface, config: AdapterConfig = {}): SparkMazePlugin {
  return bind(createSession(seed, resolveOptions(config)), surface);
}

/**
 * Rebuild a plugin instance from a serialized replay log (see
 * `serializeRun` / `deserializeRun` in the engine). The restored session
 * replays the logged action sequence deterministically.
 */
export function restorePlugin(text: string, surface: RenderSurface): SparkMazePlugin {
  return bind(deserializeRun(text), surface);
}

/**
 * Example host wiring (browser): map keyboard events to actions.
 *
 *   const plugin = createPlugin('2025-06-07', myCanvasSurface);
 *   window.addEventListener('keydown', (e) => {
 *     switch (e.key) {
 *       case 'ArrowUp': plugin.move(0); break;
 *       case 'ArrowRight': plugin.move(1); break;
 *       case 'ArrowDown': plugin.move(2); break;
 *       case 'ArrowLeft': plugin.move(3); break;
 *       case ' ': plugin.sendInput({ type: 'wait' }); break;
 *       case 'v': plugin.sendInput({ type: 'vent' }); break;
 *       case 'f': plugin.sendInput({ type: 'firebreak' }); break;
 *     }
 *   });
 */
export type { SessionState };