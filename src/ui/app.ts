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
 *    firebreak, P to pause, R to restart; swipe gestures on touch.
 *  - Pause / restart controls.
 *  - Daily-seed banner (shows the seed and a share button).
 *  - Share-result encode/decode via src/ui/share.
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

/** Build the DOM for the shell. Exported for tests (stubbed document). */
export function buildShell(root: HTMLElement, options: AppOptions): App {
  const width = options.width ?? 640;
  const height = options.height ?? 640;

  // --- DOM scaffolding -----------------------------------------------------
  const wrap = document.createElement('div');
  wrap.className = 'sparkmaze-shell';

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

  const shareOut = document.createElement('textarea');
  shareOut.className = 'sparkmaze-share';
  shareOut.readOnly = true;
  shareOut.setAttribute('aria-label', 'Share result string');

  wrap.append(banner, hud, canvas, controls, shareOut);
  root.append(wrap);

  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('canvas 2d context unavailable');
  }
  const context: CanvasRenderingContext2D = ctx;

  // --- Session state -------------------------------------------------------
  let session = createSession(options.seed);
  let paused = false;
  let destroyed = false;

  function repaint(): void {
    drawScene(context, session, { width, height }, { colorblindSafe: options.colorblindSafe ?? false });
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

  function act(action: PlayerAction): void {
    if (destroyed || paused || session.status !== 'playing') return;
    step(session, action);
    repaint();
  }

  function pause(): void {
    if (session.status !== 'playing') return;
    paused = true;
    repaint();
  }

  function resume(): void {
    paused = false;
    repaint();
  }

  function restart(): void {
    session = createSession(options.seed);
    paused = false;
    shareOut.value = '';
    repaint();
  }

  function score(): SessionScore {
    return getScore(session);
  }

  function shareString(): string {
    return encodeResult(String(options.seed), getScore(session));
  }

  // --- Input wiring --------------------------------------------------------
  function onKeyDown(event: KeyboardEvent): void {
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
  });
  document.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchend', onTouchEnd, { passive: true });

  function destroy(): void {
    destroyed = true;
    document.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('touchstart', onTouchStart);
    canvas.removeEventListener('touchend', onTouchEnd);
    wrap.remove();
  }

  repaint();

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
  };
}

/** Convenience: mount the shell and return the handle. */
export function mountApp(root: HTMLElement, options: AppOptions): App {
  return buildShell(root, options);
}

export { encodeResult, decodeResult };
export type { ShareResult };