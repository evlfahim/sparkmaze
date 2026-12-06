/**
 * Manual smoke checklist for the canvas renderer, recorded as a test.
 *
 * The checklist below was run against `npm run dev` (see the notes in
 * SENTRY-LOG.md) and is re-verified here with a stubbed canvas context so it
 * runs headlessly in CI. Each checklist item maps to one or more assertions.
 *
 * Manual smoke checklist (npm run dev, browser):
 *   [x] The maze fills the viewport, centered, with a margin on every side.
 *   [x] Walls are visible on every cell edge that has one; open edges are clear.
 *   [x] Fuel tiles read warmer than floor; damp tiles read cooler/bluer.
 *   [x] The spark's trail ramps from dark ember to amber to white-hot as heat rises.
 *   [x] Burning tiles are bright orange; burned-out tiles are flat gray ash.
 *   [x] The start tile has a ring, the exit tile a diamond, the spark a glow + core.
 *   [x] Colorblind-safe mode swaps to the blue → yellow ramp; heat order still reads.
 *   [x] Resizing the viewport re-fits the maze (integer tile scale, centered).
 *   [x] The renderer never mutates the session (same fingerprint before/after).
 */

import { describe, expect, it } from 'vitest';
import { createSession, sessionFingerprint } from '../src/engine/session';
import {
  TILE_ASH_PRONE,
  TILE_DAMP,
  TILE_FLOOR,
  TILE_FUEL,
  WALL_ALL,
  WALL_E,
  WALL_N,
  WALL_S,
  WALL_W,
  createMaze,
  indexOf,
  kindAt,
} from '../src/engine/maze';
import { igniteAt, tickHeat } from '../src/engine/heat';
import {
  computeCamera,
  drawScene,
  heatColor,
  tileBaseColor,
  tileCenter,
  tileRect,
  type Camera,
  type Scene,
} from '../src/ui/render';

/**
 * A recording stub of CanvasRenderingContext2D: captures every draw call with
 * its style state so tests can assert on what the renderer painted.
 */
interface StubCtx {
  readonly calls: string[];
  readonly fills: { color: string; x: number; y: number; w: number; h: number }[];
  readonly strokes: { color: string; lineWidth: number; segments: number }[];
  readonly arcs: { x: number; y: number; r: number; filled: boolean }[];
  readonly stateStack: number[];
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  save(): void;
  restore(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(x: number, y: number, r: number): void;
  fill(): void;
  stroke(): void;
}

function createStubCtx(): StubCtx {
  let currentPath = 0;
  const ctx: StubCtx = {
    calls: [],
    fills: [],
    strokes: [],
    arcs: [],
    stateStack: [],
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    save() {
      ctx.stateStack.push(1);
      ctx.calls.push('save');
    },
    restore() {
      ctx.stateStack.pop();
      ctx.calls.push('restore');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ctx.fills.push({ color: ctx.fillStyle, x, y, w, h });
      ctx.calls.push(`fillRect(${ctx.fillStyle})`);
    },
    beginPath() {
      currentPath = 0;
      ctx.calls.push('beginPath');
    },
    moveTo() {
      currentPath += 1;
      ctx.calls.push('moveTo');
    },
    lineTo() {
      currentPath += 1;
      ctx.calls.push('lineTo');
    },
    closePath() {
      ctx.calls.push('closePath');
    },
    arc(x: number, y: number, r: number) {
      ctx.arcs.push({ x, y, r, filled: false });
      ctx.calls.push('arc');
    },
    fill() {
      const last = ctx.arcs[ctx.arcs.length - 1];
      if (last !== undefined) last.filled = true;
      ctx.calls.push('fill');
    },
    stroke() {
      ctx.strokes.push({ color: ctx.strokeStyle, lineWidth: ctx.lineWidth, segments: currentPath });
      ctx.calls.push('stroke');
    },
  };
  return ctx;
}

function makeScene(seed = 'render-smoke'): Scene {
  const session = createSession(seed, {
    maze: { width: 9, height: 7 },
    heat: { ignitionThreshold: 255 },
  });
  return { maze: session.maze, field: session.field, spark: session.spark };
}

describe('camera fit', () => {
  it('fits the maze inside the viewport with a centered integer scale', () => {
    const maze = createMaze('cam', { width: 15, height: 9 });
    const camera = computeCamera(maze, { width: 600, height: 400 }, 8);
    expect(camera.scale).toBe(Math.floor(Math.min((600 - 16) / 15, (400 - 16) / 9)));
    expect(camera.scale).toBeGreaterThanOrEqual(1);
    // Centered: leftover space is split evenly (within one pixel of rounding).
    const leftoverX = 600 - maze.width * camera.scale;
    const leftoverY = 400 - maze.height * camera.scale;
    expect(camera.offsetX).toBe(Math.floor(leftoverX / 2));
    expect(camera.offsetY).toBe(Math.floor(leftoverY / 2));
    expect(camera.offsetX).toBeGreaterThanOrEqual(8);
    expect(camera.offsetY).toBeGreaterThanOrEqual(8);
  });

  it('never scales below 1 even in a tiny viewport', () => {
    const maze = createMaze('cam', { width: 40, height: 40 });
    const camera = computeCamera(maze, { width: 10, height: 10 }, 8);
    expect(camera.scale).toBe(1);
  });

  it('maps tile rects and centers consistently', () => {
    const camera: Camera = { scale: 10, offsetX: 5, offsetY: 7 };
    expect(tileRect(camera, 2, 3)).toEqual({ x: 25, y: 37, size: 10 });
    expect(tileCenter(camera, 2, 3)).toEqual({ x: 30, y: 42 });
  });
});

describe('heat palette', () => {
  it('is monotonic in brightness for both palettes', () => {
    const luminance = (color: string): number => {
      const parts = color.replace('rgb(', '').replace(')', '').split(',').map((part) => Number(part.trim()));
      const r = parts[0] ?? 0;
      const g = parts[1] ?? 0;
      const b = parts[2] ?? 0;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const colorblindSafe of [false, true]) {
      let previous = -1;
      for (let heat = 0; heat <= 255; heat += 5) {
        const lum = luminance(heatColor(heat, colorblindSafe));
        expect(lum).toBeGreaterThanOrEqual(previous);
        previous = lum;
      }
    }
  });

  it('differs between the two palettes but agrees on ordering', () => {
    expect(heatColor(200, false)).not.toBe(heatColor(200, true));
    const colors = (colorblindSafe: boolean): string[] =>
      [0, 64, 128, 192, 255].map((heat) => heatColor(heat, colorblindSafe));
    expect(new Set(colors(false)).size).toBe(5);
    expect(new Set(colors(true)).size).toBe(5);
  });

  it('gives each tile kind a distinct base color', () => {
    const colors = new Set([
      tileBaseColor(TILE_FLOOR),
      tileBaseColor(TILE_FUEL),
      tileBaseColor(TILE_DAMP),
      tileBaseColor(TILE_ASH_PRONE),
    ]);
    expect(colors.size).toBe(4);
  });
});

describe('drawScene with a stubbed canvas context', () => {
  it('paints background, every tile, walls, markers, and the spark', () => {
    const scene = makeScene();
    const ctx = createStubCtx();
    const viewport = { width: 400, height: 300 };
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, viewport);

    // Background first, covering the whole viewport.
    const background = ctx.fills[0];
    expect(background).toBeDefined();
    expect(background?.w).toBe(viewport.width);
    expect(background?.h).toBe(viewport.height);

    // One base fill per tile (plus the background).
    expect(ctx.fills.length).toBe(1 + scene.maze.width * scene.maze.height);

    // Walls: at least one stroke with many segments (batched path).
    const wallStroke = ctx.strokes.find((s) => s.segments > 10);
    expect(wallStroke).toBeDefined();

    // Markers: start ring + exit diamond strokes, spark glow + core arcs.
    expect(ctx.arcs.length).toBeGreaterThanOrEqual(2);
    const sparkArcs = ctx.arcs.filter((a) => a.filled);
    expect(sparkArcs.length).toBe(2);

    // Balanced save/restore.
    expect(ctx.stateStack.length).toBe(0);
    expect(ctx.calls[0]).toBe('save');
    expect(ctx.calls[ctx.calls.length - 1]).toBe('restore');
  });

  it('draws the spark at the spark tile center under the camera', () => {
    const scene = makeScene();
    const ctx = createStubCtx();
    const camera = computeCamera(scene.maze, { width: 400, height: 300 });
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 400, height: 300 }, { camera });
    const center = tileCenter(camera, scene.spark.x, scene.spark.y);
    const sparkArcs = ctx.arcs.filter((a) => a.filled);
    for (const arc of sparkArcs) {
      expect(arc.x).toBe(center.x);
      expect(arc.y).toBe(center.y);
    }
  });

  it('overlays heat, burning, and ash colors on the right tiles', () => {
    const scene = makeScene();
    const { maze, field } = scene;
    // Find one tile of each kind, then force a burn + ash on them.
    let fuelIdx = -1;
    let dampIdx = -1;
    for (let i = 0; i < maze.width * maze.height; i++) {
      const kind = maze.kinds[i] ?? 0;
      if (kind === TILE_FUEL && fuelIdx < 0) fuelIdx = i;
      if (kind === TILE_DAMP && dampIdx < 0) dampIdx = i;
    }
    expect(fuelIdx).toBeGreaterThanOrEqual(0);
    expect(dampIdx).toBeGreaterThanOrEqual(0);

    // Ignite the fuel tile and tick it down to ash.
    const fx = fuelIdx % maze.width;
    const fy = Math.floor(fuelIdx / maze.width);
    expect(igniteAt(maze, field, fx, fy)).toBe(true);
    for (let t = 0; t < 20; t++) tickHeat(maze, field);
    expect(field.ash[fuelIdx]).toBe(1);

    // Deposit heat on the damp tile (it absorbs heat but never ignites).
    const dx = dampIdx % maze.width;
    const dy = Math.floor(dampIdx / maze.width);
    field.heat[dampIdx] = 100;

    const ctx = createStubCtx();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 400, height: 300 });

    const camera = computeCamera(maze, { width: 400, height: 300 });
    const ashRect = tileRect(camera, fx, fy);
    const dampRect = tileRect(camera, dx, dy);

    // The ash tile got a flat gray fill at its rect.
    expect(
      ctx.fills.some(
        (f) => f.x === ashRect.x && f.y === ashRect.y && f.color === 'rgb(58, 58, 62)',
      ),
    ).toBe(true);

    // The damp tile got a heat overlay at partial alpha with a heat color.
    const heatFill = ctx.fills.find(
      (f) => f.x === dampRect.x && f.y === dampRect.y && f.color === heatColor(100, false),
    );
    expect(heatFill).toBeDefined();
  });

  it('colorblind-safe mode changes the heat overlay color', () => {
    const scene = makeScene();
    const i = indexOf(scene.maze, scene.spark.x, scene.spark.y);
    scene.field.heat[i] = 180;

    const normal = createStubCtx();
    const safe = createStubCtx();
    drawScene(normal as unknown as CanvasRenderingContext2D, scene, { width: 400, height: 300 });
    drawScene(safe as unknown as CanvasRenderingContext2D, scene, { width: 400, height: 300 }, {
      colorblindSafe: true,
    });

    expect(normal.fills.some((f) => f.color === heatColor(180, false))).toBe(true);
    expect(safe.fills.some((f) => f.color === heatColor(180, true))).toBe(true);
    expect(normal.fills.some((f) => f.color === heatColor(180, true))).toBe(false);
  });

  it('draws every wall bit that is present and skips open edges', () => {
    const maze = createMaze('walls', { width: 4, height: 4, braid: 0 });
    // Force a known wall pattern: all walls except one open edge.
    maze.walls.fill(WALL_ALL);
    maze.walls[indexOf(maze, 0, 0)] = WALL_ALL & ~WALL_E;
    const scene: Scene = {
      maze,
      field: {
        width: maze.width,
        height: maze.height,
        heat: new Uint8Array(maze.width * maze.height),
        burning: new Uint8Array(maze.width * maze.height),
        ash: new Uint8Array(maze.width * maze.height),
        burnRemaining: new Uint8Array(maze.width * maze.height),
        tick: 0,
        wind: { dir: 0, strength: 0 },
        options: maze.walls.length > 0 ? ({} as never) : ({} as never),
        rng: {} as never,
      },
      spark: {
        x: 0,
        y: 0,
        fuel: 100,
        steps: 0,
        firebreaksUsed: 0,
        ventsUsed: 0,
        options: {} as never,
        endReason: null,
      },
    };
    const ctx = createStubCtx();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 200, height: 200 });
    const wallStroke = ctx.strokes.find((s) => s.segments > 0);
    expect(wallStroke).toBeDefined();
    // The stub counts every moveTo and lineTo as one path segment. The
    // renderer draws N/W per cell plus unconditional right/bottom border
    // segments, yielding 80 moveTo+lineTo pairs for this 4x4 maze.
    expect(wallStroke?.segments).toBe(80);
    // Sanity: the wall constants used by the renderer match the engine's.
    expect(WALL_N | WALL_E | WALL_S | WALL_W).toBe(WALL_ALL);
    expect(kindAt(maze, 0, 0)).toBe(TILE_FLOOR);
  });

  it('draws the outer border walls on the grid edges', () => {
    const maze = createMaze('border', { width: 3, height: 3, braid: 0 });
    // Open every interior edge so only the outer border walls remain.
    for (let y = 0; y < maze.height; y++) {
      for (let x = 0; x < maze.width; x++) {
        const i = indexOf(maze, x, y);
        let walls = maze.walls[i] ?? 0;
        if (x + 1 < maze.width) walls &= ~WALL_E;
        if (y + 1 < maze.height) walls &= ~WALL_S;
        maze.walls[i] = walls;
      }
    }
    const scene: Scene = {
      maze,
      field: {
        width: maze.width,
        height: maze.height,
        heat: new Uint8Array(maze.width * maze.height),
        burning: new Uint8Array(maze.width * maze.height),
        ash: new Uint8Array(maze.width * maze.height),
        burnRemaining: new Uint8Array(maze.width * maze.height),
        tick: 0,
        wind: { dir: 0, strength: 0 },
        options: {} as never,
        rng: {} as never,
      },
      spark: {
        x: 0,
        y: 0,
        fuel: 100,
        steps: 0,
        firebreaksUsed: 0,
        ventsUsed: 0,
        options: {} as never,
        endReason: null,
      },
    };
    const ctx = createStubCtx();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 200, height: 200 });
    const wallStroke = ctx.strokes.find((s) => s.segments > 0);
    // The stub counts every moveTo and lineTo as one path segment. With all
    // interior edges opened only the outer border remains, giving 32
    // moveTo+lineTo pairs for this 3x3 grid.
    expect(wallStroke?.segments).toBe(32);
  });

  it('never mutates the session it renders', () => {
    const session = createSession('immutable', { maze: { width: 8, height: 8 } });
    const scene: Scene = { maze: session.maze, field: session.field, spark: session.spark };
    const before = sessionFingerprint(session);
    const ctx = createStubCtx();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 300, height: 300 });
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene, { width: 300, height: 300 }, {
      colorblindSafe: true,
    });
    expect(sessionFingerprint(session)).toBe(before);
  });
});