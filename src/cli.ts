/**
 * Headless CLI entry point. The full simulator (ASCII maze rendering,
 * heat overlay, greedy solver) is implemented in a later step; this
 * placeholder keeps `npm run cli` working from the scaffold onward.
 */
import { engineInfo } from './engine/index';

function main(argv: string[]): void {
  const info = engineInfo();
  const args = argv.filter((a) => a !== '--seed' && !a.startsWith('--'));
  console.log(`${info.name} v${info.version}`);
  console.log(`args: ${args.length > 0 ? args.join(' ') : '(none)'}`);
}

main(process.argv.slice(2));