/**
 * Spark player rules for SparkMaze.
 *
 * The spark is the player: a single tile of light that walks the maze,
 * depositing heat on every tile it touches. Its own trail is the thing that
 * closes behind it — enough heat ignites, fire burns the fuel out, and the
 * burned tiles turn to permanent ash that can never be crossed again. So the
 * solver must keep rerouting instead of memorizing.
 *
 * The spark carries a fuel budget (its own life force, separate from tile
 * fuel). Every action costs fuel; when the budget runs out the spark dies.
 * The spark can also spend fuel on deliberate actions:
 *
 *  - `vent`    — dump heat on the current tile (emergency ignition control),
 *  - `firebreak` — scorch the current tile so it can never ignite again,
 *    stopping fire from ever spreading through it.
 *
 * Movement is blocked by walls, by burning tiles, and by ash tiles. Reaching
 * the exit wins; burning out or being trapped with no legal move loses.
 *
 * Everything is fixed-step and deterministic: the same maze, heat field,
 * and action sequence always produce the same spark state. DOM-free by
 * design: no window, document, or canvas usage anywhere here.
 */

import {
  indexOf,
  inBounds,
  isOpen,
  neighbour,
  type Direction,
  type Maze,
} from './maze';
import { depositHeat, isAsh, isBurning, type HeatField } from './heat';

/** The actions a spark can take on a tick. */
export type PlayerAction =
  | { type: 'move'; dir: Direction }
  | { type: 'wait' }
  | { type: 'vent' }
  | { type: 'firebreak' };

/** Why a run ended. */
export type EndReason =
  | 'reached-exit'
  | 'fuel-exhausted'
  | 'burned'
  | 'trapped';

/** Tunable knobs for the spark. */
export interface PlayerOptions {
  /** Starting fuel budget. Default 1000. */
  readonly fuel?: number;
  /** Fuel spent per move. Default 10. */
  readonly moveCost?: number;
  /** Fuel spent per wait. Default 2. */
  readonly waitCost?: number;
  /** Fuel spent per vent. Default 15. */
  readonly ventCost?: number;
  /** Fuel spent per firebreak. Default 40. */
  readonly firebreakCost?: number;
  /** Heat deposited on the tile the spark leaves. Default 140. */
  readonly trailHeat?: number;
  /** Heat deposited on the tile the spark stands on. Default 30. */
  readonly ambientHeat?: number;
  /** Heat dumped by a vent. Default 200. */
  readonly ventHeat?: number;
  /** Heat scorched by a firebreak (caps the tile below ignition). Default 255. */
  readonly firebreakHeat?: number;
}

/** Resolved options after validation. */
interface ResolvedPlayerOptions {
  fuel: number;
  moveCost: number;
  waitCost: number;
  ventCost: number;
  firebreakCost: number;
  trailHeat: number;
  ambientHeat: number;
  ventHeat: number;
  firebreakHeat: number;
}

const DEFAULTS = {
  fuel: 1000,
  moveCost: 10,
  waitCost: 2,
  ventCost: 15,
  firebreakCost: 40,
  trailHeat: 140,
  ambientHeat: 30,
  ventHeat: 200,
  firebreakHeat: 255,
} as const;

function resolveOptions(options: PlayerOptions): ResolvedPlayerOptions {
  const resolved: ResolvedPlayerOptions = {
    fuel: options.fuel ?? DEFAULTS.fuel,
    moveCost: options.moveCost ?? DEFAULTS.moveCost,
    waitCost: options.waitCost ?? DEFAULTS.waitCost,
    ventCost: options.ventCost ?? DEFAULTS.ventCost,
    firebreakCost: options.firebreakCost ?? DEFAULTS.firebreakCost,
    trailHeat: options.trailHeat ?? DEFAULTS.trailHeat,
    ambientHeat: options.ambientHeat ?? DEFAULTS.ambientHeat,
    ventHeat: options.ventHeat ?? DEFAULTS.ventHeat,
    firebreakHeat: options.firebreakHeat ?? DEFAULTS.firebreakHeat,
  };
  for (const [name, value] of Object.entries(resolved) as [keyof ResolvedPlayerOptions, number][]) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be a finite number >= 0, got ${value}`);
    }
  }
  if (resolved.firebreakHeat > 255) {
    throw new RangeError(`firebreakHeat must be <= 255, got ${resolved.firebreakHeat}`);
  }
  return resolved;
}

/** The mutable state of one spark run. */
export interface SparkState {
  /** Current tile. */
  x: number;
  y: number;
  /** Remaining fuel budget. */
  fuel: number;
  /** Number of actions taken so far. */
  steps: number;
  /** Number of tiles the spark has scorched with firebreaks. */
  firebreaksUsed: number;
  /** Number of vents used. */
  ventsUsed: number;
  /** Resolved options. */
  readonly options: ResolvedPlayerOptions;
  /** How the run ended, or null while still playing. */
  endReason: EndReason | null;
}

/** The result of applying one action. */
export interface ActionResult {
  /** The action that was applied (echoed back for the replay log). */
  readonly action: PlayerAction;
  /** True when the action was legal and applied. */
  readonly applied: boolean;
  /** Why the action was rejected (only when `applied` is false). */
  readonly reason?: string;
  /** The spark state after the action. */
  readonly state: SparkState;
}

/**
 * Create a spark at the maze's start tile with a full fuel budget.
 * Throws when the maze has no valid start.
 */
export function createSpark(maze: Maze, options: PlayerOptions = {}): SparkState {
  const resolved = resolveOptions(options);
  if (!inBounds(maze, maze.start.x, maze.start.y)) {
    throw new RangeError('maze start is out of bounds');
  }
  return {
    x: maze.start.x,
    y: maze.start.y,
    fuel: resolved.fuel,
    steps: 0,
    firebreaksUsed: 0,
    ventsUsed: 0,
    options: resolved,
    endReason: null,
  };
}

/** True when the run is over (won or lost). */
export function isOver(state: SparkState): boolean {
  return state.endReason !== null;
}

/** True when the spark is standing on the exit tile. */
export function atExit(maze: Maze, state: SparkState): boolean {
  return state.x === maze.exit.x && state.y === maze.exit.y;
}

/**
 * True when the spark may enter the tile at (x, y): in bounds, no wall
 * between the current tile and the target, and the target is neither burning
 * nor ash. Burning and ash tiles physically block retreat — this is the
 * rerouting pressure at the heart of the game.
 */
export function canEnter(maze: Maze, field: HeatField, state: SparkState, x: number, y: number): boolean {
  if (!inBounds(maze, x, y)) return false;
  if (isBurning(field, state.x, state.y) || isAsh(field, state.x, state.y)) return false;
  const dx = x - state.x;
  const dy = y - state.y;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return false;
  let dir: Direction;
  if (dx === 0 && dy === -1) dir = 0;
  else if (dx === 1 && dy === 0) dir = 1;
  else if (dx === 0 && dy === 1) dir = 2;
  else if (dx === -1 && dy === 0) dir = 3;
  else return false;
  if (!isOpen(maze, state.x, state.y, dir)) return false;
  if (isBurning(field, x, y)) return false;
  if (isAsh(field, x, y)) return false;
  return true;
}

/** Directions the spark can currently move in (walls, fire, and ash excluded). */
export function availableMoves(maze: Maze, field: HeatField, state: SparkState): Direction[] {
  const dirs: Direction[] = [];
  for (let dir = 0; dir < 4; dir++) {
    const next = neighbour(maze, state.x, state.y, dir as Direction);
    if (next === null) continue;
    if (canEnter(maze, field, state, next.x, next.y)) dirs.push(dir as Direction);
  }
  return dirs;
}

/** True when the spark has no legal move and the run is not over. */
export function isTrapped(maze: Maze, field: HeatField, state: SparkState): boolean {
  return !isOver(state) && availableMoves(maze, field, state).length === 0;
}

/**
 * Check the lose conditions that apply while standing still: the spark dies
 * when its tile catches fire or turns to ash, and when the fuel budget hits
 * zero. Called after every action and after every heat tick by the session.
 */
export function checkStanding(state: SparkState, field: HeatField): void {
  if (isOver(state)) return;
  if (isBurning(field, state.x, state.y)) {
    state.endReason = 'burned';
    state.fuel = 0;
    return;
  }
  if (isAsh(field, state.x, state.y)) {
    state.endReason = 'burned';
    state.fuel = 0;
    return;
  }
  if (state.fuel <= 0) {
    state.fuel = 0;
    state.endReason = 'fuel-exhausted';
  }
}

/** Spend fuel; when the budget hits zero the spark dies of exhaustion. */
function spendFuel(state: SparkState, amount: number): boolean {
  if (state.fuel < amount) return false;
  state.fuel -= amount;
  if (state.fuel <= 0) {
    state.fuel = 0;
    state.endReason = 'fuel-exhausted';
  }
  return true;
}

/** Deposit the trail heat on the tile the spark leaves, plus ambient heat. */
function depositTrail(maze: Maze, field: HeatField, state: SparkState): void {
  const opts = state.options;
  if (opts.trailHeat > 0) {
    depositHeat(maze, field, state.x, state.y, opts.trailHeat);
  }
  if (opts.ambientHeat > 0) {
    depositHeat(maze, field, state.x, state.y, opts.ambientHeat);
  }
}

/** Apply a move: validate, spend fuel, deposit the trail, relocate, check win. */
function applyMove(
  maze: Maze,
  field: HeatField,
  state: SparkState,
  dir: Direction,
): ActionResult {
  const opts = state.options;
  const next = neighbour(maze, state.x, state.y, dir);
  if (next === null) {
    return { action: { type: 'move', dir }, applied: false, reason: 'out-of-bounds', state };
  }
  if (!isOpen(maze, state.x, state.y, dir)) {
    return { action: { type: 'move', dir }, applied: false, reason: 'wall', state };
  }
  if (isBurning(field, next.x, next.y)) {
    return { action: { type: 'move', dir }, applied: false, reason: 'burning', state };
  }
  if (isAsh(field, next.x, next.y)) {
    return { action: { type: 'move', dir }, applied: false, reason: 'ash', state };
  }
  if (!spendFuel(state, opts.moveCost)) {
    return { action: { type: 'move', dir }, applied: false, reason: 'fuel', state };
  }
  depositTrail(maze, field, state);
  state.x = next.x;
  state.y = next.y;
  state.steps += 1;
  if (atExit(maze, state)) {
    state.endReason = 'reached-exit';
    return { action: { type: 'move', dir }, applied: true, state };
  }
  checkStanding(state, field);
  return { action: { type: 'move', dir }, applied: true, state };
}

/** Apply a wait: the spark holds position and lets the fire field tick. */
function applyWait(maze: Maze, field: HeatField, state: SparkState): ActionResult {
  void maze;
  void field;
  const action: PlayerAction = { type: 'wait' };
  if (!spendFuel(state, state.options.waitCost)) {
    return { action, applied: false, reason: 'fuel', state };
  }
  state.steps += 1;
  return { action, applied: true, state };
}

/** Apply a vent: dump heat on the current tile (emergency ignition control). */
function applyVent(maze: Maze, field: HeatField, state: SparkState): ActionResult {
  const action: PlayerAction = { type: 'vent' };
  if (isAsh(field, state.x, state.y)) {
    return { action, applied: false, reason: 'ash', state };
  }
  if (!spendFuel(state, state.options.ventCost)) {
    return { action, applied: false, reason: 'fuel', state };
  }
  depositHeat(maze, field, state.x, state.y, state.options.ventHeat);
  state.steps += 1;
  state.ventsUsed += 1;
  checkStanding(state, field);
  return { action, applied: true, state };
}

/**
 * Apply a firebreak: scorch the current tile so fire can never spread through
 * it again. The tile's fuel is drained to zero, which makes the heat
 * simulation's spread pass skip it (spread only targets tiles that still
 * carry fuel), and its heat is pinned at `firebreakHeat` so any fire already
 * touching it is fed. The spark keeps standing on the tile — draining fuel
 * does not block movement, only ignition and spread.
 */
function applyFirebreak(maze: Maze, field: HeatField, state: SparkState): ActionResult {
  const action: PlayerAction = { type: 'firebreak' };
  if (isAsh(field, state.x, state.y)) {
    return { action, applied: false, reason: 'ash', state };
  }
  if (!spendFuel(state, state.options.firebreakCost)) {
    return { action, applied: false, reason: 'fuel', state };
  }
  const index = indexOf(maze, state.x, state.y);
  maze.fuel[index] = 0;
  field.heat[index] = Math.min(255, state.options.firebreakHeat) as number;
  state.steps += 1;
  state.firebreaksUsed += 1;
  checkStanding(state, field);
  return { action, applied: true, state };
}

/**
 * Apply one action to the spark. The action is always legal to *attempt*;
 * the result says whether it was applied and why not otherwise. Illegal
 * actions (walls, fire, ash, insufficient fuel) leave the state untouched
 * except for the echoed result.
 */
export function applyAction(
  maze: Maze,
  field: HeatField,
  state: SparkState,
  action: PlayerAction,
): ActionResult {
  if (isOver(state)) {
    return { action, applied: false, reason: 'run-over', state };
  }
  switch (action.type) {
    case 'move':
      return applyMove(maze, field, state, action.dir);
    case 'wait':
      return applyWait(maze, field, state);
    case 'vent':
      return applyVent(maze, field, state);
    case 'firebreak':
      return applyFirebreak(maze, field, state);
    default: {
      const exhaustive: never = action;
      throw new RangeError(`unknown player action ${JSON.stringify(exhaustive)}`);
    }
  }
}

/**
 * Check the trapped condition after the heat field has ticked: if the spark
 * is still alive but every neighbour is blocked by walls, fire, or ash, the
 * run ends. The session calls this after each tick.
 */
export function checkTrapped(maze: Maze, field: HeatField, state: SparkState): void {
  if (isOver(state)) return;
  if (isTrapped(maze, field, state)) {
    state.endReason = 'trapped';
  }
}

/** Compact snapshot of the spark state (for replay logs and the UI). */
export interface SparkSnapshot {
  x: number;
  y: number;
  fuel: number;
  steps: number;
  firebreaksUsed: number;
  ventsUsed: number;
  endReason: EndReason | null;
}

/** Serialize a spark state to a plain snapshot. */
export function snapshotSpark(state: SparkState): SparkSnapshot {
  return {
    x: state.x,
    y: state.y,
    fuel: state.fuel,
    steps: state.steps,
    firebreaksUsed: state.firebreaksUsed,
    ventsUsed: state.ventsUsed,
    endReason: state.endReason,
  };
}

/** Restore a spark state from a snapshot (options must match the run). */
export function restoreSpark(state: SparkState, snapshot: SparkSnapshot): void {
  state.x = snapshot.x;
  state.y = snapshot.y;
  state.fuel = snapshot.fuel;
  state.steps = snapshot.steps;
  state.firebreaksUsed = snapshot.firebreaksUsed;
  state.ventsUsed = snapshot.ventsUsed;
  state.endReason = snapshot.endReason;
}

/** Stable 32-bit fingerprint of a spark state (determinism assertions). */
export function sparkFingerprint(state: SparkState): number {
  let h = 0x811c9dc5 >>> 0;
  const text = JSON.stringify(snapshotSpark(state));
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

/**
 * Render a small window around the spark as ASCII: walls '#', cold floor '.',
 * heat glyphs, fire 'F', ash '~', the spark '@', and the exit 'X'.
 */
export function renderSparkAscii(maze: Maze, field: HeatField, state: SparkState, radius = 4): string {
  const HEAT_GLYPHS = ' .:-=+*#%@';
  const minX = Math.max(0, state.x - radius);
  const maxX = Math.min(maze.width - 1, state.x + radius);
  const minY = Math.max(0, state.y - radius);
  const maxY = Math.min(maze.height - 1, state.y + radius);
  const lines: string[] = [];
  for (let y = minY; y <= maxY; y++) {
    let row = '';
    for (let x = minX; x <= maxX; x++) {
      let glyph: string;
      if (x === state.x && y === state.y) glyph = '@';
      else if (x === maze.exit.x && y === maze.exit.y) glyph = 'X';
      else if (isBurning(field, x, y)) glyph = 'F';
      else if (isAsh(field, x, y)) glyph = '~';
      else if (!isOpen(maze, x, y, 0) && !isOpen(maze, x, y, 1)) glyph = '#';
      else {
        const heat = field.heat[indexOf(field, x, y)] ?? 0;
        const level = Math.min(
          HEAT_GLYPHS.length - 1,
          Math.floor((heat / 255) * (HEAT_GLYPHS.length - 1)),
        );
        glyph = HEAT_GLYPHS[level] ?? '.';
      }
      row += glyph;
    }
    lines.push(row);
  }
  return lines.join('\n');
}