/**
 * UI shell for SparkMaze.
 *
 * The thin browser adapter: it owns the DOM (HUD, canvas, buttons, banner),
 * translates keyboard/touch input into engine actions, and drives the
 * fixed-step session loop. All game logic lives in src/engine — this file
 * only reads engine state, calls `step`, and paints via src/ui/render.
 *
 * Responsibilities:
 *  - HUD: fuel bar, heat readout, timer (ticks + wall clock), steps, status.
 *  - Input: arrow keys / WASD to move, Space to wait, V to vent, F for
 *    firebreak, P to pause, R to restart; swipe gestures on touch; on-screen
 *    d-pad buttons for mobile.
 *  - Pause / restart controls.
 *  - Daily-seed banner (shows the seed and a share button).
 *  - Share-result encode/decode via src/ui/share.
 *  - Accessibility (src/ui/a11y): reduced-motion preference, polite aria-live
 *    status announcements, a focus trap over the shell, high-contrast palette
 *    option, and a text description of the spark's position for keyboard-only
 *    play (announced after every action).
 *
 * DOM-free by design: everything here is behind `mountApp`, which takes a
 * root element; tests can mount into a stubbed document.
 */

import {
  createSession,
  step,
  getScore,
  type Session,
  type SessionScore,
  type SessionStatus,
} from '../engine/session';
import { maxHeat } from '../engine/heat';
import type { PlayerAction } from '../engine/index';
import { drawScene } from './render';
import { encodeResult, decodeResult, type ShareResult } from './share';
import {
  createAnnouncer,
  createFocusTrap,
  describePosition,
  prefersReducedMotion,
  type Announcer,
  type FocusTrap,
  type MotionQuery,
} from './a11y';

/** How the shell was configured at mount time. */
export interface AppOptions {
  /** The seed to play (string or number). */
  readonly seed: string | number;
  /** Show the daily-seed banner with this label (e.g. "Daily 2025-06-07"). */
  readonly dailyLabel?: string;
  /** Canvas viewport size in CSS pixels. */
  readonly width?: number;
  readonly height?: number;
  /** Use the colorblind-safe heat palette. */
  readonly colorblindSafe?: boolean;
  /** Use the high-contrast palette (pure-white walls, black backgrounds). */
  readonly highContrast?: boolean;
  /**
   * Reduced-motion override. When omitted the shell reads the OS preference
   * from `matchMedia('(prefers-reduced-motion: reduce)')` when available.
   */
  readonly reducedMotion?: boolean;
  /**
   * Media-query surface used to read the OS reduced-motion preference when
   * `reducedMotion` is not set explicitly (tests inject a stub).
   */
  readonly motionQuery?: MotionQuery | null;
}

/** The mounted app handle (returned by `mountApp`). */
export interface App {
  /** The live session. */
  readonly session: Session;
  /** Pause or resume the run. */
  pause(): void;
  /** Resume after a pause. */
  resume(): void;
  /** True while paused. */
  readonly paused: boolean;
  /** Restart the run from the same seed. */
  restart(): void;
  /** Feed one player action into the session (and repaint). */
  act(action: PlayerAction): void;
  /** Tear down listeners and DOM. */
  destroy(): void;
  /** Current score snapshot (for tests / share). */
  score(): SessionScore;
  /** Encode the finished run as a share string. */
  shareString(): string;
  /** True when the shell is running in reduced-motion mode. */
  readonly reducedMotion: boolean;
  /** The live announcer (for tests / diagnostics). */
  readonly announcer: Announcer;
  /** The focus trap guarding the shell. */
  readonly focusTrap: FocusTrap;
}

/** Map keyboard keys to player actions. */
export function keyToAction(key: string): PlayerAction | null {
  switch (key) {
    case 'ArrowUp':
    case 'w':
    case 'W':
      return { type: 'move', dir: 0 };
    case 'ArrowRight':
    case 'd':
    case 'D':
      return { type: 'move', dir: 1 };
    case 'ArrowDown':
    case 's':
    case 'S':
      return { type: 'move', dir: 2 };
    case 'ArrowLeft':
    case 'a':
    case 'A':
      return { type: 'move', dir: 3 };
    case ' ':
      return { type: 'wait' };
    case 'v':
    case 'V':
      return { type: 'vent' };
    case 'f':
    case 'F':
      return { type: 'firebreak' };
    default:
      return null;
  }
}

/**
 * Translate a swipe (start → end pixel) into a move direction, or null when
 * the gesture is too small to be intentional.
 */
export function swipeToAction(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  minDistance = 24,
): PlayerAction | null {
  const dx = endX - startX;
  const dy = endY - startY;
  if (Math.abs(dx) < minDistance && Math.abs(dy) < minDistance) return null;
  if (Math.abs(dx) > Math.abs(dy)) {
    return { type: 'move', dir: dx > 0 ? 1 : 3 };
  }
  return { type: 'move', dir: dy > 0 ? 2 : 0 };
}

/** Format a tick count as MM:SS (one tick ≈ one second of play). */
export function formatTime(ticks: number): string {
  const minutes = Math.floor(ticks / 60);
  const seconds = ticks % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Human-readable status line for the HUD. */
export function statusText(status: SessionStatus, endReason: string | null): string {
  if (status === 'playing') return 'Playing';
  if (status === 'won') return 'Won — reached the exit!';
  switch (endReason) {
    case 'fuel-exhausted':
      return 'Lost — fuel exhausted';
    case 'burned':
      return 'Lost — burned';
    case 'trapped':
      return 'Lost — trapped by fire';
    case 'timeout':
      return 'Lost — the fire won (timeout)';
    default:
      return 'Lost';
  }
}

/** The on-screen d-pad buttons (mobile touch controls). */
const DPAD_BUTTONS: readonly { readonly label: string; readonly action: PlayerAction }[] = [
  { label: '↑ Move north', action: { type: 'move', dir: 0 } },
  { label: '← Move west', action: { type: 'move', dir: 3 } },
  { label: 'Wait', action: { type: 'wait' } },
  { label: '→ Move east', action: { type: 'move', dir: 1 } },
  { label: '↓ Move south', action: { type: 'move', dir: 2 } },
] as const;

/** Build the DOM for the shell. Exported for tests (stubbed document). */
export function buildShell(root: HTMLElement, options: AppOptions): App {
  const width = options.width ?? 640;
  const height = options.height ?? 640;

  // --- Accessibility preferences -------------------------------------------
  const reducedMotion =
    options.reducedMotion ??
    prefersReducedMotion(
      options.motionQuery ??
        (typeof matchMedia === 'function'
          ? matchMedia('(prefers-reduced-motion: reduce)')
          : null),
    );
  const highContrast = options.highContrast ?? false;

  // --- DOM scaffolding -----------------------------------------------------
  const wrap = document.createElement('div');
  wrap.className = 'sparkmaze-shell';
  if (reducedMotion) wrap.classList.add('sparkmaze-reduced-motion');
  if (highContrast) wrap.classList.add('sparkmaze-high-contrast');

  const banner = document.createElement('div');
  banner.className = 'sparkmaze-banner';
  banner.textContent = options.dailyLabel ?? `Seed: ${String(options.seed)}`;

  const hud = document.createElement('div');
  hud.className = 'sparkmaze-hud';
  const fuelEl = document.createElement('span');
  fuelEl.className = 'sparkmaze-fuel';
  const heatEl = document.createElement('span');
  heatEl.className = 'sparkmaze-heat';
  const timerEl = document.createElement('span');
  timerEl.className = 'sparkmaze-timer';
  const stepsEl = document.createElement('span');
  stepsEl.className = 'sparkmaze-steps';
  const statusEl = document.createElement('span');
  statusEl.className = 'sparkmaze-status';
  statusEl.setAttribute('aria-live', 'polite');
  hud.append(fuelEl, heatEl, timerEl, stepsEl, statusEl);

  // A dedicated polite live region for position descriptions (kept separate
  // from the status line so game-state changes and position updates do not
  // fight over one region).
  const liveRegion = document.createElement('div');
  liveRegion.className = 'sparkmaze-live';
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'SparkMaze board');
  canvas.tabIndex = 0;

  const controls = document.createElement('div');
  controls.className = 'sparkmaze-controls';
  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.textContent = 'Pause';
  const restartBtn = document.createElement('button');
  restartBtn.type = 'button';
  restartBtn.textContent = 'Restart';
  const shareBtn = document.createElement('button');
  shareBtn.type = 'button';
  shareBtn.textContent = 'Share result';
  controls.append(pauseBtn, restartBtn, shareBtn);

  // On-screen d-pad for mobile touch play (also keyboard reachable).
  const dpad = document.createElement('div');
  dpad.className = 'sparkmaze-dpad';
  dpad.setAttribute('role', 'group');
  dpad.setAttribute('aria-label', 'Touch controls');
  for (const { label, action } of DPAD_BUTTONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.addEventListener('click', () => act(action));
    dpad.append(btn);
  }

  const shareOut = document.createElement('textarea');
  shareOut.className = 'sparkmaze-share';
  shareOut.readOnly = true;
  shareOut.setAttribute('aria-label', 'Share result string');

  wrap.append(banner, hud, liveRegion, canvas, controls, dpad, shareOut);
  root.append(wrap);

  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('canvas 2d context unavailable');
  }
  const context: CanvasRenderingContext2D = ctx;

  // --- Accessibility wiring -------------------------------------------------
  const announcer = createAnnouncer(liveRegion);
  const focusTrap = createFocusTrap(
    {
      focusables: () => {
        const nodes = wrap.querySelectorAll<HTMLElement>('button, [tabindex]');
        return Array.from(nodes).filter((el) => !el.hasAttribute('disabled'));
      },
    },
    () => {
      const el = document.activeElement;
      return el instanceof HTMLElement ? el : null;
    },
  );
  focusTrap.activate();

  // --- Session state -------------------------------------------------------
  let session = createSession(options.seed);
  let paused = false;
  let destroyed = false;

  function repaint(): void {
    drawScene(
      context,
      session,
      { width, height },
      { colorblindSafe: options.colorblindSafe ?? false, highContrast },
    );
    const score = getScore(session);
    fuelEl.textContent = `Fuel: ${score.fuelLeft}`;
    heatEl.textContent = `Heat: ${maxHeat(session.field)}`;
    timerEl.textContent = `Time: ${formatTime(score.ticks)}`;
    stepsEl.textContent = `Steps: ${score.steps}`;
    statusEl.textContent = paused ? 'Paused' : statusText(session.status, session.endReason);
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    pauseBtn.disabled = session.status !== 'playing';
    shareBtn.disabled = session.status === 'playing';
  }

  /** Announce the run outcome when it changes (win/lose/pause/restart). */
  function announceOutcome(): void {
    if (paused) {
      announcer.announce('Paused.');
      return;
    }
    if (session.status !== 'playing') {
      announcer.announce(statusText(session.status, session.endReason));
    }
  }

  function act(action: PlayerAction): void {
    if (destroyed || paused || session.status !== 'playing') return;
    step(session, action);
    repaint();
    // Keyboard-only play: describe the new surroundings after every action.
    announcer.announce(describePosition(session.maze, session.field, session.spark));
    announceOutcome();
  }

  function pause(): void {
    if (session.status !== 'playing') return;
    paused = true;
    repaint();
    announceOutcome();
  }

  function resume(): void {
    paused = false;
    repaint();
    announcer.announce('Resumed.');
  }

  function restart(): void {
    session = createSession(options.seed);
    paused = false;
    shareOut.value = '';
    repaint();
    announcer.announce('Restarted. ' + describePosition(session.maze, session.field, session.spark));
  }

  function score(): SessionScore {
    return getScore(session);
  }

  function shareString(): string {
    return encodeResult(String(options.seed), getScore(session));
  }

  // --- Input wiring --------------------------------------------------------
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Tab') {
      // Focus trap: keep Tab cycling inside the shell.
      if (focusTrap.handleTab(event.shiftKey)) {
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'p' || event.key === 'P') {
      event.preventDefault();
      if (paused) resume();
      else pause();
      return;
    }
    if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      restart();
      return;
    }
    const action = keyToAction(event.key);
    if (action !== null) {
      event.preventDefault();
      act(action);
    }
  }

  let touchStartX = 0;
  let touchStartY = 0;

  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    if (touch === undefined) return;
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
  }

  function onTouchEnd(event: TouchEvent): void {
    const touch = event.changedTouches[0];
    if (touch === undefined) return;
    const action = swipeToAction(touchStartX, touchStartY, touch.clientX, touch.clientY);
    if (action !== null) act(action);
  }

  pauseBtn.addEventListener('click', () => {
    if (paused) resume();
    else pause();
  });
  restartBtn.addEventListener('click', restart);
  shareBtn.addEventListener('click', () => {
    shareOut.value = shareString();
    shareOut.select();
    announcer.announce('Share string ready in the text box below.');
  });
  document.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchend', onTouchEnd, { passive: true });

  function destroy(): void {
    destroyed = true;
    focusTrap.deactivate();
    document.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('touchstart', onTouchStart);
    canvas.removeEventListener('touchend', onTouchEnd);
    wrap.remove();
  }

  repaint();
  announcer.announce(describePosition(session.maze, session.field, session.spark));

  return {
    session,
    pause,
    resume,
    get paused() {
      return paused;
    },
    restart,
    act,
    destroy,
    score,
    shareString,
    reducedMotion,
    announcer,
    focusTrap,
  };
}

/** Convenience: mount the shell and return the handle. */
export function mountApp(root: HTMLElement, options: AppOptions): App {
  return buildShell(root, options);
}

export { encodeResult, decodeResult };
export type { ShareResult };