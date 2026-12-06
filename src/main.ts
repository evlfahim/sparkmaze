/**
 * Browser entry point. Thin adapter only — all game logic lives in
 * src/engine. The real UI shell (src/ui/app.ts) is built in a later step.
 */
import { engineInfo } from './engine/index';

const root = document.querySelector<HTMLDivElement>('#app');

if (root) {
  const info = engineInfo();
  const heading = document.createElement('h1');
  heading.textContent = 'SparkMaze';
  const note = document.createElement('p');
  note.textContent = `${info.name} v${info.version} — UI coming soon.`;
  root.append(heading, note);
}