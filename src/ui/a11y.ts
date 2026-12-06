/**
 * Accessibility helpers for the SparkMaze UI shell.
 *
 * DOM-free by design: every function here takes injected surfaces (a
 * `MotionQuery`, a `FocusableScope`, an `Announcer`) so the same logic runs
 * in the browser and in tests with stubs. The shell (`src/ui/app.ts`) wires
 * the real DOM to these helpers; nothing in this file touches
 * `window`/`document` directly.
 *
 * Responsibilities:
 *  - `prefersReducedMotion` — resolve the OS-level reduced-motion preference
 *    from an injected media-query surface.
 *  - `createFocusTrap` — keep Tab/Shift+Tab cycling inside a scope while it
 *    is active (the shell is a self-contained game widget).
 *  - `createAnnouncer` — polite aria-live announcements, coalescing repeated
 *    identical messages so screen readers are not spammed.
 *  - `describePosition` — a text description of the spark's surroundings for
 *    keyboard-only players (walls, fire, ash, heat, exit distance).
 */

import {
  TILE_KIND_NAMES,
  indexOf,
  isOpen,
  neighbour,
  type Direction,
  type Maze,
} from '../engine/maze';
import { heatAt, isAsh, isBurning, type HeatField } from '../engine/heat';
import type { SparkState } from '../engine/player';

/** The media-query surface we need: "does the user prefer reduced motion". */
export interface MotionQuery {
  matches: boolean;
}

/**
 * Resolve the reduced-motion preference. `query` is the DOM
 * `matchMedia('(prefers-reduced-motion: reduce)')` result in the browser;
 * tests pass a plain `{ matches: boolean }`.
 */
export function prefersReducedMotion(query: MotionQuery | null | undefined): boolean {
  return query !== null && query !== undefined && query.matches === true;
}

/** One focusable element surface (matches the DOM HTMLElement focus bits). */
export interface FocusableElement {
  focus(options?: { preventScroll?: boolean }): void;
}

/** The scope a focus trap cycles through. */
export interface FocusableScope {
  /** Every focusable element inside the scope, in DOM order. */
  focusables(): FocusableElement[];
}

/** A live focus trap handle. */
export interface FocusTrap {
  /** Activate the trap (Tab/Shift+Tab cycle inside the scope). */
  activate(): void;
  /** Deactivate the trap (keyboard behaviour returns to normal). */
  deactivate(): void;
  /** True while the trap is active. */
  readonly active: boolean;
  /**
   * Handle a Tab keydown: returns true when the event was consumed (the trap
   * moved focus itself). `shift` is true for Shift+Tab.
   */
  handleTab(shift: boolean): boolean;
}

/**
 * Create a focus trap over a scope. While active, Tab from the last focusable
 * wraps to the first and Shift+Tab from the first wraps to the last; focus is
 * moved programmatically so the browser's native order never escapes.
 *
 * `getActive` returns the currently focused element (the shell injects
 * `() => document.activeElement`); tests inject a stub.
 */
export function createFocusTrap(
  scope: FocusableScope,
  getActive: () => FocusableElement | null = () => null,
): FocusTrap {
  let active = false;

  function focusables(): FocusableElement[] {
    return scope.focusables().filter((el) => el !== null && el !== undefined);
  }

  return {
    activate() {
      active = true;
    },
    deactivate() {
      active = false;
    },
    get active() {
      return active;
    },
    handleTab(shift: boolean): boolean {
      if (!active) return false;
      const items = focusables();
      if (items.length === 0) return false;
      const current = getActive();
      let index = current === null ? -1 : items.indexOf(current);
      if (index === -1) {
        // Focus is outside the scope (or nowhere): enter at the right end.
        index = shift ? 0 : items.length - 1;
      } else if (shift) {
        index = (index - 1 + items.length) % items.length;
      } else {
        index = (index + 1) % items.length;
      }
      const next = items[index];
      if (next === undefined) return false;
      next.focus({ preventScroll: true });
      return true;
    },
  };
}

/** The surface an announcer writes to (matches an aria-live region). */
export interface AnnouncerTarget {
  textContent: string;
}

/** A live announcer handle. */
export interface Announcer {
  /** Announce a message (identical consecutive messages are coalesced). */
  announce(message: string): void;
  /** The last message announced (empty string before the first). */
  readonly last: string;
  /** How many announcements have been made. */
  readonly count: number;
}

/**
 * Create an announcer over a live region target. Repeated identical messages
 * are coalesced (the region is cleared and re-set so screen readers re-read
 * it), and empty messages are ignored.
 */
export function createAnnouncer(target: AnnouncerTarget): Announcer {
  let last = '';
  let count = 0;
  return {
    announce(message: string) {
      if (message.length === 0) return;
      if (message === last) {
        // Coalesce: clear first so the region change is re-announced.
        target.textContent = '';
      }
      target.textContent = message;
      last = message;
      count += 1;
    },
    get last() {
      return last;
    },
    get count() {
      return count;
    },
  };
}

/** Direction names in engine order (0=N, 1=E, 2=S, 3=W). */
const DIR_NAMES: readonly string[] = ['north', 'east', 'south', 'west'] as const;

/**
 * Describe the spark's surroundings as one sentence for keyboard-only play:
 * tile kind, which sides are open, whether anything is burning or ashen
 * nearby, the local heat level, and the exit direction.
 */
export function describePosition(maze: Maze, field: HeatField, spark: SparkState): string {
  const index = indexOf(maze, spark.x, spark.y);
  const kind = TILE_KIND_NAMES[maze.kinds[index] ?? 0] ?? 'floor';
  const open: string[] = [];
  const blocked: string[] = [];
  for (let dir = 0; dir < 4; dir++) {
    const name = DIR_NAMES[dir] ?? '?';
    if (isOpen(maze, spark.x, spark.y, dir as Direction)) {
      const next = neighbour(maze, spark.x, spark.y, dir as Direction);
      if (next !== null && (isBurning(field, next.x, next.y) || isAsh(field, next.x, next.y))) {
        blocked.push(name);
      } else {
        open.push(name);
      }
    } else {
      blocked.push(name);
    }
  }
  const heat = heatAt(field, spark.x, spark.y);
  const exitDx = maze.exit.x - spark.x;
  const exitDy = maze.exit.y - spark.y;
  let exitHint: string;
  if (exitDx === 0 && exitDy === 0) {
    exitHint = 'You are on the exit tile.';
  } else {
    const vertical = exitDy < 0 ? 'north' : 'south';
    const horizontal = exitDx > 0 ? 'east' : 'west';
    const manhattan = Math.abs(exitDx) + Math.abs(exitDy);
    exitHint = `Exit is ${manhattan} tiles ${vertical}${exitDx !== 0 ? ` and ${horizontal}` : ''}.`;
  }
  const openText = open.length > 0 ? `Open: ${open.join(', ')}.` : 'No open sides.';
  const blockedText = blocked.length > 0 ? ` Blocked: ${blocked.join(', ')}.` : '';
  return (
    `Spark at (${spark.x}, ${spark.y}) on ${kind} tile, heat ${heat}. ` +
    `${openText}${blockedText} ${exitHint}`
  );
}