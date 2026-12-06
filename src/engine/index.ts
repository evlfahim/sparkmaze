/**
 * SparkMaze engine entry point.
 *
 * The engine is DOM-free by design: everything under src/engine must be
 * pure TypeScript with no window/document/canvas imports so it can run in
 * Node, tests, the CLI, or wrapped as a plugin.
 */

export const ENGINE_VERSION = '0.1.0';

export {
  createRng,
  createXoshiro128ss,
  createMulberry32,
  hashString,
  dailySeedFromISODate,
} from './rng';
export type { Rng, RngSeed, RngAlgorithm } from './rng';

/**
 * Placeholder session factory. Replaced by the real session orchestrator
 * in a later step (src/engine/session.ts).
 */
export function engineInfo(): { name: string; version: string } {
  return { name: 'sparkmaze-engine', version: ENGINE_VERSION };
}