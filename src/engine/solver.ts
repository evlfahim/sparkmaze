/**
 * Reference solver for SparkMaze (DOM-free).
 *
 * The greedy reference solver walks the BFS shortest path to the exit,
 * rerouting around fire and ash as the heat field evolves. When the exit is
 * unreachable it steps toward the open neighbour with the most open sides
 * (deterministic tie-break by direction order) so the spark keeps exploring
 * instead of stalling.
 *
 * This is the same algorithm the CLI uses; it lives here so the balance
 * harness and tests can run it without importing the CLI module.
 */

import {
  availableMoves,
  indexOf,
  isOpen,
  neighbour,
  type Direction,
  type Maze,
  type Point,
  type PlayerAction,
  type Session,
  step,
} from './index';

/** Direction (0=N, 1=E, 2=S, 3=W) from one tile to an adjacent tile. */
export function directionBetween(from: Point, to: Point): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === -1) return 0;
  if (dx === 1 && dy === 0) return 1;
  if (dx === 0 && dy === 1) return 2;
  if (dx === -1 && dy === 0) return 3;
  throw new RangeError(`tiles (${from.x},${from.y}) and (${to.x},${to.y}) are not adjacent`);
}

/**
 * BFS from `from` to the maze exit, treating burning and ash tiles as walls.
 * Returns the shortest walkable path (including both ends), or null when the
 * exit is currently unreachable.
 */
export function bfsPathAroundFire(maze: Maze, session: Session, from: Point): Point[] | null {
  const field = session.field;
  const total = maze.width * maze.height;
  const prev = new Int32Array(total).fill(-1);
  const seen = new Uint8Array(total);
  const startIdx = indexOf(maze, from.x, from.y);
  const goalIdx = indexOf(maze, maze.exit.x, maze.exit.y);
  seen[startIdx] = 1;
  const queue: Point[] = [from];

  const blocked = (x: number, y: number): boolean => {
    const i = indexOf(maze, x, y);
    return (field.burning[i] ?? 0) === 1 || (field.ash[i] ?? 0) === 1;
  };

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    const currentIdx = indexOf(maze, current.x, current.y);
    if (currentIdx === goalIdx) {
      const path: Point[] = [];
      let cursor = goalIdx;
      while (cursor !== -1) {
        path.push({ x: cursor % maze.width, y: Math.floor(cursor / maze.width) });
        cursor = prev[cursor] ?? -1;
      }
      return path.reverse();
    }
    for (let dir = 0; dir < 4; dir++) {
      if (!isOpen(maze, current.x, current.y, dir as Direction)) continue;
      const next = neighbour(maze, current.x, current.y, dir as Direction);
      if (next === null || blocked(next.x, next.y)) continue;
      const idx = indexOf(maze, next.x, next.y);
      if ((seen[idx] ?? 0) === 1) continue;
      seen[idx] = 1;
      prev[idx] = currentIdx;
      queue.push(next);
    }
  }
  return null;
}

/**
 * Greedy reference solver: walk the BFS shortest path to the exit, rerouting
 * around fire and ash as the heat field evolves. When the exit is unreachable,
 * step toward the open neighbour with the most open sides (deterministic
 * tie-break by direction order) so the spark keeps exploring instead of
 * stalling. Runs until the session ends or `maxActions` actions are taken.
 */
export function solveGreedy(session: Session, maxActions = 2000): void {
  let actions = 0;
  while (session.status === 'playing' && actions < maxActions) {
    const here: Point = { x: session.spark.x, y: session.spark.y };
    const path = bfsPathAroundFire(session.maze, session, here);
    let action: PlayerAction | null = null;
    if (path !== null && path.length >= 2) {
      const first = path[1];
      if (first !== undefined) {
        action = { type: 'move', dir: directionBetween(here, first) };
      }
    }
    if (action === null) {
      // Reroute: prefer the neighbour with the most open sides, then the
      // lowest direction index for a deterministic tie-break.
      const moves = availableMoves(session.maze, session.field, session.spark);
      let bestDir: Direction | null = null;
      let bestScore = -1;
      for (const dir of moves) {
        const next = neighbour(session.maze, session.spark.x, session.spark.y, dir);
        if (next === null) continue;
        let score = 0;
        for (let d = 0; d < 4; d++) {
          if (isOpen(session.maze, next.x, next.y, d as Direction)) score++;
        }
        if (score > bestScore) {
          bestScore = score;
          bestDir = dir;
        }
      }
      action = bestDir !== null ? { type: 'move', dir: bestDir } : { type: 'wait' };
    }
    const result = step(session, action);
    actions += 1;
    if (!result.applied && result.reason !== undefined && result.reason !== 'run-over') {
      // A rejected move (e.g. fuel exhausted) means the run is effectively
      // over; stop instead of spinning on the same rejected action.
      if (session.status === 'playing') break;
    }
  }
}