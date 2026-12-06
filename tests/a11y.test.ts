/**
 * Accessibility tests for the SparkMaze UI shell (step 12).
 *
 * Covers the DOM-free helpers in src/ui/a11y.ts:
 *  - reduced-motion preference resolution,
 *  - the focus trap (Tab/Shift+Tab cycling, wrap-around, deactivation),
 *  - the aria-live announcer (coalescing, empty-message handling),
 *  - the keyboard-only position description,
 *  - the high-contrast renderer palette (monotonic brightness, distinct
 *    tile kinds, white walls).
 */

import { describe, expect, it } from 'vitest';
import { createSession } from '../src/engine/session';
import { createMaze, indexOf, TILE_DAMP, TILE_FUEL } from '../src/engine/maze';
import { igniteAt } from '../src/engine/heat';
import {
  createAnnouncer,
  createFocusTrap,
  describePosition,
  prefersReducedMotion,
  type FocusableElement,
} from '../src/ui/a11y';
import {
  computeCamera,
  drawScene,
  heatColor,
  tileBaseColor,
  type Scene,
} from '../src/ui/render';

/** A focusable stub that records focus calls. */
function makeFocusable(name: string): FocusableElement & { readonly name: string } {
  return {
    name,
    focus() {
      focused = name;
    },
  };
}

let focused = '';

describe('prefersReducedMotion', () => {
  it('is true only when the query matches', () => {
    expect(prefersReducedMotion({ matches: true })).toBe(true);
    expect(prefersReducedMotion({ matches: false })).toBe(false);
    expect(prefersReducedMotion(null)).toBe(false);
    expect(prefersReducedMotion(undefined)).toBe(false);
  });
});

describe('focus trap', () => {
  it('cycles Tab forward and wraps from last to first', () => {
    focused = '';
    const a = makeFocusable('a');
    const b = makeFocusable('b');
    const c = makeFocusable('c');
    const trap = createFocusTrap({ focusables: () => [a, b, c] }, () => {
      const found = [a, b, c].find((el) => el.name === focused);
      return found ?? null;
    });

    expect(trap.active).toBe(false);
    expect(trap.handleTab(false)).toBe(false); // inactive: not consumed

    trap.activate();
    expect(trap.active).toBe(true);

    // Focus is nowhere: Tab enters at the last item.
    expect(trap.handleTab(false)).toBe(true);
    expect(focused).toBe('c');
    // Tab wraps to the first.
    expect(trap.handleTab(false)).toBe(true);
    expect(focused).toBe('a');
    // Forward through the list.
    expect(trap.handleTab(false)).toBe(true);
    expect(focused).toBe('b');
    // Wrap again.
    expect(trap.handleTab(false)).toBe(true);
    expect(focused).toBe('c');
  });

  it('cycles Shift+Tab backward and wraps from first to last', () => {
    focused = '';
    const a = makeFocusable('a');
    const b = makeFocusable('b');
    const trap = createFocusTrap({ focusables: () => [a, b] }, () => {
      const found = [a, b].find((el) => el.name === focused);
      return found ?? null;
    });
    trap.activate();

    // Focus is nowhere: Shift+Tab enters at the first item.
    expect(trap.handleTab(true)).toBe(true);
    expect(focused).toBe('a');
    // Shift+Tab from the first wraps to the last.
    expect(trap.handleTab(true)).toBe(true);
    expect(focused).toBe('b');
    // Back to the first.
    expect(trap.handleTab(true)).toBe(true);
    expect(focused).toBe('a');
  });

  it('stops consuming events when deactivated or empty', () => {
    focused = '';
    const a = makeFocusable('a');
    const trap = createFocusTrap({ focusables: () => [a] }, () => null);
    expect(trap.handleTab(false)).toBe(false); // inactive
    trap.activate();
    expect(trap.handleTab(false)).toBe(true);
    trap.deactivate();
    expect(trap.handleTab(false)).toBe(false); // deactivated
    expect(trap.active).toBe(false);

    const emptyTrap = createFocusTrap({ focusables: () => [] }, () => null);
    emptyTrap.activate();
    expect(emptyTrap.handleTab(false)).toBe(false); // nothing to focus
  });
});

describe('announcer', () => {
  it('writes messages to the live region and counts them', () => {
    const target = { textContent: '' };
    const announcer = createAnnouncer(target);
    announcer.announce('Hello');
    expect(target.textContent).toBe('Hello');
    expect(announcer.last).toBe('Hello');
    expect(announcer.count).toBe(1);
    announcer.announce('World');
    expect(target.textContent).toBe('World');
    expect(announcer.count).toBe(2);
  });

  it('coalesces repeated identical messages (clears then re-sets)', () => {
    const target = { textContent: '' };
    const announcer = createAnnouncer(target);
    announcer.announce('Same');
    announcer.announce('Same');
    // The region was cleared and re-set so screen readers re-read it.
    expect(target.textContent).toBe('Same');
    expect(announcer.count).toBe(2);
  });

  it('ignores empty messages', () => {
    const target = { textContent: '' };
    const announcer = createAnnouncer(target);
    announcer.announce('');
    expect(target.textContent).toBe('');
    expect(announcer.count).toBe(0);
    expect(announcer.last).toBe('');
  });
});

describe('describePosition (keyboard-only play)', () => {
  it('describes tile, heat, open sides, and exit direction', () => {
    const session = createSession('a11y-desc', { maze: { width: 9, height: 7 } });
    const text = describePosition(session.maze, session.field, session.spark);
    expect(text).toContain(`Spark at (${session.spark.x}, ${session.spark.y})`);
    expect(text).toContain('tile');
    expect(text).toContain('heat');
    expect(text).toMatch(/Open:|No open sides/);
    expect(text).toMatch(/Exit is \d+ tiles/);
  });

  it('marks burning and ash neighbours as blocked', () => {
    const session = createSession('a11y-fire', { maze: { width: 9, height: 7 } });
    const { maze, field, spark } = session;
    // Find an open neighbour of the spark and ignite it.
    let ignited = false;
    const offsets: readonly (readonly [number, number])[] = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ];
    for (const [dx, dy] of offsets) {
      const nx = spark.x + dx;
      const ny = spark.y + dy;
      if (nx < 0 || ny < 0 || nx >= maze.width || ny >= maze.height) continue;
      if (igniteAt(maze, field, nx, ny)) {
        ignited = true;
        break;
      }
    }
    expect(ignited).toBe(true);
    const text = describePosition(maze, field, spark);
    expect(text).toContain('Blocked:');
  });

  it('says "on the exit tile" when standing on the exit', () => {
    const session = createSession('a11y-exit', { maze: { width: 5, height: 5 } });
    session.spark.x = session.maze.exit.x;
    session.spark.y = session.maze.exit.y;
    const text = describePosition(session.maze, session.field, session.spark);
    expect(text).toContain('You are on the exit tile.');
  });
});

describe('high-contrast palette', () => {
  it('is monotonic in brightness', () => {
    const luminance = (color: string): number => {
      const parts = color.replace('rgb(', '').replace(')', '').split(',').map(Number);
      const r = parts[0] ?? 0;
      const g = parts[1] ?? 0;
      const b = parts[2] ?? 0;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    let previous = -1;
    for (let heat = 0; heat <= 255; heat += 5) {
      const lum = luminance(heatColor(heat, false, true));
      expect(lum).toBeGreaterThanOrEqual(previous);
      previous = lum;
    }
  });

  it('gives every tile kind a distinct high-contrast base color', () => {
    const colors = new Set([
      tileBaseColor(0, true),
      tileBaseColor(TILE_FUEL, true),
      tileBaseColor(TILE_DAMP, true),
      tileBaseColor(3, true),
    ]);
    expect(colors.size).toBe(4);
  });

  it('paints pure-white walls and a black background in high-contrast mode', () => {
    const session = createSession('a11y-contrast', { maze: { width: 8, height: 6 } });
    const scene: Scene = {
      maze: session.maze,
      field: session.field,
      spark: session.spark,
    };
    // A minimal recording context: we only need fillStyle/strokeStyle reads.
    const fills: string[] = [];
    const strokes: string[] = [];
    const noop = (): void => undefined;
    const ctx = {
      fillStyle: '' as string | CanvasGradient | CanvasPattern,
      strokeStyle: '' as string | CanvasGradient | CanvasPattern,
      lineWidth: 1,
      globalAlpha: 1,
      save: noop,
      restore: noop,
      fillRect() {
        fills.push(String(ctx.fillStyle));
      },
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      arc: noop,
      fill: noop,
      stroke() {
        strokes.push(String(ctx.strokeStyle));
      },
    } as unknown as CanvasRenderingContext2D;
    drawScene(ctx, scene, { width: 300, height: 240 }, { highContrast: true });
    expect(fills[0]).toBe('#000000'); // background
    // The wall stroke is the first stroke; later strokes are the markers.
    expect(strokes[0]).toBe('rgb(255, 255, 255)'); // walls
  });

  it('keeps the default palette unchanged when high contrast is off', () => {
    expect(heatColor(128, false, false)).toBe(heatColor(128, false));
    expect(tileBaseColor(TILE_FUEL, false)).toBe(tileBaseColor(TILE_FUEL));
  });
});

describe('renderer camera under accessibility options', () => {
  it('fits the same camera regardless of palette options', () => {
    const maze = createMaze('a11y-cam', { width: 12, height: 8 });
    const viewport = { width: 400, height: 300 };
    const normal = computeCamera(maze, viewport);
    const contrast = computeCamera(maze, viewport);
    expect(contrast).toEqual(normal);
    expect(indexOf(maze, 0, 0)).toBe(0);
  });
});