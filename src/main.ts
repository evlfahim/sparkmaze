/**
 * Browser entry point: mounts the SparkMaze UI shell.
 *
 * Thin adapter only — all game logic lives in src/engine. The seed comes
 * from the URL (?seed=...), falling back to today's daily seed. Accessibility
 * preferences (reduced motion, high contrast, colorblind-safe palette) are
 * read from the URL query string and the OS media queries, then passed to
 * the shell.
 */
import { dailySeedFromISODate } from './engine/index';
import { mountApp } from './ui/app';

const root = document.querySelector<HTMLDivElement>('#app');

if (root) {
  const params = new URLSearchParams(window.location.search);
  const seedParam = params.get('seed');
  const today = new Date().toISOString().slice(0, 10);
  const seed = seedParam ?? dailySeedFromISODate(today);
  const dailyLabel = seedParam === null ? `Daily seed: ${today}` : `Seed: ${seedParam}`;

  const heading = document.createElement('h1');
  heading.textContent = 'SparkMaze';
  root.append(heading);

  // Accessibility preferences: URL flags win, then OS media queries.
  const motionQuery =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const contrastQuery =
    typeof matchMedia === 'function' ? matchMedia('(prefers-contrast: more)') : null;

  const reducedMotion = params.has('reduced-motion')
    ? params.get('reduced-motion') !== '0'
    : motionQuery?.matches === true;
  const highContrast =
    params.get('contrast') === '1' || contrastQuery?.matches === true;
  const colorblindSafe = params.get('colorblind') === '1';

  mountApp(root, {
    seed,
    dailyLabel,
    reducedMotion,
    highContrast,
    colorblindSafe,
    motionQuery,
  });

  const help = document.createElement('p');
  help.className = 'sparkmaze-help';
  help.textContent =
    'Arrows/WASD move · Space wait · V vent · F firebreak · P pause · R restart · swipe or d-pad on touch';
  root.append(help);
}