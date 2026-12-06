/**
 * Canvas renderer for SparkMaze.
 *
 * A thin drawing layer only: it reads a session's maze, heat field, and spark
 * and paints them. It contains zero game logic — no state mutation, no rules,
 * no input handling — so the same engine state can be wrapped by any host
 * render surface (see plugin/adapter.ts in a later step).
 *
 * Layers, back to front:
 *   1. background
 *   2. tile base fill by kind (floor / fuel / damp / ash-prone)
 *   3. heat overlay (alpha ramps with heat, palette is colorblind-safe optional)
 *   4. burning tiles (bright) and ash tiles (flat gray)
 *   5. walls (batched line segments)
 *   6. start ring, exit diamond, and the spark itself
 *
 * The context type is the DOM CanvasRenderingContext2D, but nothing here
 * touches window/document, so tests can pass a stubbed context.
 */

import {
  TILE_ASH_PRONE,
  TILE_DAMP,
  TILE_FUEL,
  WALL_E,
  WALL_N,
  WALL_S,
  WALL_W,
  indexOf,
  kindAt,
  type Maze,
} from '../engine/maze';
import type { HeatField } from '../engine/heat';
import type { SparkState } from '../engine/player';

/** A drawing viewport in CSS pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** The minimal scene the renderer needs. Pure data, no behaviour. */
export interface Scene {
  readonly maze: Maze;
  readonly field: HeatField;
  readonly spark: SparkState;
}

/** Camera: how the maze grid maps onto the viewport. */
export interface Camera {
  /** Pixel size of one tile (integer, >= 1). */
  readonly scale: number;
  /** Pixel offset of the grid's top-left corner (centers the maze). */
  readonly offsetX: number;
  readonly offsetY: number;
}

/** Knobs for one draw call. */
export interface RenderOptions {
  /** Use the colorblind-safe (blue → yellow → white) heat palette. */
  readonly colorblindSafe?: boolean;
  /** Use the high-contrast palette (pure-white walls, black backgrounds). */
  readonly highContrast?: boolean;
  /** Margin in pixels around the fitted maze. Default 8. */
  readonly padding?: number;
  /** Background color. Default '#0a0806'. */
  readonly background?: string;
  /** Precomputed camera; computed from the viewport when omitted. */
  readonly camera?: Camera;
}

type Rgb = readonly [number, number, number];

/**
 * Heat ramps as lists of RGB stops, interpolated linearly.
 *
 * The default palette runs ember-dark → orange → amber → white-hot. The
 * colorblind-safe palette stays inside the blue → yellow axis (the hue pair
 * that survives both deuteranopia and protanopia) and ramps luminance
 * monotonically, so heat level is readable by brightness alone.
 */
const HEAT_STOPS_DEFAULT: readonly Rgb[] = [
  [26, 18, 8], // cold ember
  [122, 45, 0], // smoldering
  [217, 79, 0], // orange
  [255, 179, 0], // amber
  [255, 247, 214], // white-hot
];

const HEAT_STOPS_COLORBLIND: readonly Rgb[] = [
  [11, 19, 43], // cold navy
  [58, 134, 255], // blue
  [144, 191, 255], // light blue
  [255, 200, 40], // yellow
  [255, 255, 255], // white
];

/**
 * High-contrast palette: near-black backgrounds, pure-white walls, and a
 * heat ramp that jumps straight to maximum luminance so every heat level is
 * readable against the dark tiles even at the smallest tile sizes. Used when
 * the user asks for high contrast (or the OS forces it).
 */
const HEAT_STOPS_HIGH_CONTRAST: readonly Rgb[] = [
  [0, 0, 0], // pure black (cold)
  [255, 255, 255], // pure white (any heat above zero reads instantly)
];

const TILE_COLORS: Record<number, Rgb> = {
  0: [20, 16, 12], // floor
  [TILE_FUEL]: [36, 21, 5], // fuel: warm, ready to catch
  [TILE_DAMP]: [12, 26, 34], // damp: cool and wet
  [TILE_ASH_PRONE]: [28, 20, 32], // ash-prone: ashen violet
};

/** High-contrast tile bases: maximum separation between the four kinds. */
const TILE_COLORS_HIGH_CONTRAST: Record<number, Rgb> = {
  0: [0, 0, 0], // floor: pure black
  [TILE_FUEL]: [64, 32, 0], // fuel: dark amber
  [TILE_DAMP]: [0, 32, 64], // damp: dark blue
  [TILE_ASH_PRONE]: [48, 0, 64], // ash-prone: dark violet
};

const COLOR_BURNING: Rgb = [255, 106, 0];
const COLOR_ASH: Rgb = [58, 58, 62];
const COLOR_WALL: Rgb = [201, 189, 163];
const COLOR_START: Rgb = [120, 220, 160];
const COLOR_EXIT: Rgb = [140, 255, 140];
const COLOR_SPARK_CORE: Rgb = [255, 251, 235];
const COLOR_SPARK_GLOW: Rgb = [255, 200, 90];

/** High-contrast marker colours: pure white walls, saturated markers. */
const COLOR_WALL_HIGH_CONTRAST: Rgb = [255, 255, 255];
const COLOR_ASH_HIGH_CONTRAST: Rgb = [128, 128, 128];
const COLOR_START_HIGH_CONTRAST: Rgb = [0, 255, 128];
const COLOR_EXIT_HIGH_CONTRAST: Rgb = [0, 255, 255];

function rgb(color: Rgb): string {
  return `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rampColor(stops: readonly Rgb[], t: number): Rgb {
  const clamped = Math.max(0, Math.min(1, t));
  const span = stops.length - 1;
  const scaled = clamped * span;
  const index = Math.min(span - 1, Math.floor(scaled));
  const local = scaled - index;
  const from = stops[index] ?? stops[0] ?? [0, 0, 0];
  const to = stops[index + 1] ?? from;
  return [
    Math.round(lerp(from[0], to[0], local)),
    Math.round(lerp(from[1], to[1], local)),
    Math.round(lerp(from[2], to[2], local)),
  ];
}

/**
 * Heat level (0..255) to a color string. Monotonic in brightness for every
 * palette, so heat ordering survives any color vision.
 */
export function heatColor(heat: number, colorblindSafe = false, highContrast = false): string {
  const stops = highContrast
    ? HEAT_STOPS_HIGH_CONTRAST
    : colorblindSafe
      ? HEAT_STOPS_COLORBLIND
      : HEAT_STOPS_DEFAULT;
  return rgb(rampColor(stops, heat / 255));
}

/** Base fill color of a tile kind (before heat/burning/ash overlays). */
export function tileBaseColor(kind: number, highContrast = false): string {
  const table = highContrast ? TILE_COLORS_HIGH_CONTRAST : TILE_COLORS;
  return rgb(table[kind] ?? table[0] ?? [20, 16, 12]);
}

/**
 * Fit the maze grid inside the viewport: integer tile scale, centered, with a
 * minimum scale of 1 so tiny viewports still draw something.
 */
export function computeCamera(
  maze: Pick<Maze, 'width' | 'height'>,
  viewport: Size,
  padding = 8,
): Camera {
  const availW = viewport.width - padding * 2;
  const availH = viewport.height - padding * 2;
  const scale = Math.max(1, Math.floor(Math.min(availW / maze.width, availH / maze.height)));
  const offsetX = Math.floor((viewport.width - maze.width * scale) / 2);
  const offsetY = Math.floor((viewport.height - maze.height * scale) / 2);
  return { scale, offsetX, offsetY };
}

/** Pixel rectangle of one tile under a camera. */
export function tileRect(camera: Camera, x: number, y: number): { x: number; y: number; size: number } {
  return {
    x: camera.offsetX + x * camera.scale,
    y: camera.offsetY + y * camera.scale,
    size: camera.scale,
  };
}

/** Center pixel of a tile (where the spark sits). */
export function tileCenter(camera: Camera, x: number, y: number): { x: number; y: number } {
  return {
    x: camera.offsetX + (x + 0.5) * camera.scale,
    y: camera.offsetY + (y + 0.5) * camera.scale,
  };
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  center: { x: number; y: number },
  radius: number,
  color: string,
  lineWidth: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.stroke();
}

function drawDiamond(
  ctx: CanvasRenderingContext2D,
  center: { x: number; y: number },
  radius: number,
  color: string,
  lineWidth: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(center.x, center.y - radius);
  ctx.lineTo(center.x + radius, center.y);
  ctx.lineTo(center.x, center.y + radius);
  ctx.lineTo(center.x - radius, center.y);
  ctx.closePath();
  ctx.stroke();
}

/**
 * Paint one frame of the scene. Reads maze/field/spark, writes only to the
 * context. Deterministic: the same inputs always produce the same draw calls.
 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  viewport: Size,
  options: RenderOptions = {},
): void {
  const { maze, field, spark } = scene;
  const padding = options.padding ?? 8;
  const camera = options.camera ?? computeCamera(maze, viewport, padding);
  const colorblindSafe = options.colorblindSafe ?? false;
  const highContrast = options.highContrast ?? false;
  const lineWidth = Math.max(1, Math.floor(camera.scale / 6));

  ctx.save();

  // 1. Background.
  ctx.fillStyle = options.background ?? (highContrast ? '#000000' : '#0a0806');
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // 2–4. Tile layers: base kind, heat overlay, burning, ash.
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      const rect = tileRect(camera, x, y);
      const i = indexOf(maze, x, y);
      const kind = kindAt(maze, x, y);

      ctx.fillStyle = tileBaseColor(kind, highContrast);
      ctx.fillRect(rect.x, rect.y, rect.size, rect.size);

      const burning = (field.burning[i] ?? 0) === 1;
      const ash = (field.ash[i] ?? 0) === 1;
      const heat = field.heat[i] ?? 0;

      if (!burning && !ash && heat > 0) {
        ctx.globalAlpha = Math.min(1, (heat / 255) * 0.9);
        ctx.fillStyle = heatColor(heat, colorblindSafe, highContrast);
        ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
        ctx.globalAlpha = 1;
      }
      if (burning) {
        ctx.fillStyle = rgb(COLOR_BURNING);
        ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
      }
      if (ash) {
        ctx.fillStyle = rgb(highContrast ? COLOR_ASH_HIGH_CONTRAST : COLOR_ASH);
        ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
      }
    }
  }

  // 5. Walls, batched into a single path.
  ctx.strokeStyle = rgb(highContrast ? COLOR_WALL_HIGH_CONTRAST : COLOR_WALL);
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      const walls = maze.walls[indexOf(maze, x, y)] ?? 0;
      const rect = tileRect(camera, x, y);
      if ((walls & WALL_N) !== 0) {
        ctx.moveTo(rect.x, rect.y);
        ctx.lineTo(rect.x + rect.size, rect.y);
      }
      if ((walls & WALL_W) !== 0) {
        ctx.moveTo(rect.x, rect.y);
        ctx.lineTo(rect.x, rect.y + rect.size);
      }
      // Right and bottom borders of the grid.
      if (x === maze.width - 1 && (walls & WALL_E) !== 0) {
        ctx.moveTo(rect.x + rect.size, rect.y);
        ctx.lineTo(rect.x + rect.size, rect.y + rect.size);
      }
      if (y === maze.height - 1 && (walls & WALL_S) !== 0) {
        ctx.moveTo(rect.x, rect.y + rect.size);
        ctx.lineTo(rect.x + rect.size, rect.y + rect.size);
      }
    }
  }
  ctx.stroke();

  // 6. Markers and the spark.
  const startCenter = tileCenter(camera, maze.start.x, maze.start.y);
  const exitCenter = tileCenter(camera, maze.exit.x, maze.exit.y);
  const sparkCenter = tileCenter(camera, spark.x, spark.y);
  const markerRadius = Math.max(2, Math.floor(camera.scale * 0.3));

  drawRing(
    ctx,
    startCenter,
    markerRadius,
    rgb(highContrast ? COLOR_START_HIGH_CONTRAST : COLOR_START),
    lineWidth,
  );
  drawDiamond(
    ctx,
    exitCenter,
    markerRadius,
    rgb(highContrast ? COLOR_EXIT_HIGH_CONTRAST : COLOR_EXIT),
    lineWidth,
  );

  // Spark: soft glow disc plus a bright core.
  const glowRadius = Math.max(2, camera.scale * 0.45);
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = rgb(COLOR_SPARK_GLOW);
  ctx.beginPath();
  ctx.arc(sparkCenter.x, sparkCenter.y, glowRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = rgb(COLOR_SPARK_CORE);
  ctx.beginPath();
  ctx.arc(sparkCenter.x, sparkCenter.y, Math.max(1, camera.scale * 0.22), 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}