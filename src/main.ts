/**
 * Browser entry point: mounts the SparkMaze UI shell.
 *
 * Thin adapter only — all game logic lives in src/engine. The seed comes
 * from the URL (?seed=...), falling back to today's daily seed.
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

  mountApp(root, { seed, dailyLabel });

  const help = document.createElement('p');
  help.className = 'sparkmaze-help';
  help.textContent =
    'Arrows/WASD move · Space wait · V vent · F firebreak · P pause · R restart · swipe on touch';
  root.append(help);
}