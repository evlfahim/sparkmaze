import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createPlugin, restorePlugin, type RenderSurface, type SessionState } from '../plugin/adapter';
import { getState, createSession, step } from '../src/engine/index';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

/** Collect every frame a surface renders. */
function recordingSurface(): RenderSurface & { frames: SessionState[]; ended: SessionState[] } {
  const frames: SessionState[] = [];
  const ended: SessionState[] = [];
  return {
    frames,
    ended,
    render(state) {
      frames.push(state);
    },
    onRunEnd(state) {
      ended.push(state);
    },
  };
}

describe('plugin boundary', () => {
  it('manifest.json is valid JSON with the required plugin fields', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'plugin/manifest.json'), 'utf8')) as {
      id: string;
      name: string;
      version: string;
      entry: string;
      configSchema: { type: string; properties: Record<string, unknown> };
    };
    expect(manifest.id).toBe('sparkmaze-engine');
    expect(manifest.name).toBe('SparkMaze Engine');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.entry).toContain('src/engine/index');
    expect(manifest.configSchema.type).toBe('object');
    expect(Object.keys(manifest.configSchema.properties)).toEqual(
      expect.arrayContaining(['preset', 'maze', 'heat', 'player']),
    );
  });

  it('getState returns a plain-data snapshot with no engine internals', () => {
    const session = createSession('2025-06-07');
    const state = getState(session);
    // Round-trips through JSON untouched.
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    // Contains the render data, not the live objects.
    expect(state.width).toBe(session.maze.width);
    expect(state.heat).toHaveLength(session.maze.width * session.maze.height);
    expect(state.walls).toHaveLength(session.maze.width * session.maze.height);
    expect(state.spark).toEqual({ x: session.spark.x, y: session.spark.y, fuel: session.spark.fuel, steps: 0 });
    expect(state.status).toBe('playing');
    expect(state.score.steps).toBe(0);
    // No RNG or resolved-options internals leak into the snapshot.
    expect(state).not.toHaveProperty('field');
    expect(state).not.toHaveProperty('maze');
  });

  it('createPlugin renders the initial frame and forwards inputs', () => {
    const surface = recordingSurface();
    const plugin = createPlugin('2025-06-07', surface, { preset: 'easy' });
    expect(surface.frames).toHaveLength(1);
    expect(surface.frames[0]?.status).toBe('playing');

    const legal = plugin.legalMoves();
    expect(legal.length).toBeGreaterThan(0);
    const result = plugin.move(legal[0] ?? 0);
    expect(result.applied).toBe(true);
    expect(surface.frames).toHaveLength(2);
    expect(surface.frames[1]?.spark.steps).toBe(1);
    expect(plugin.score().steps).toBe(1);
  });

  it('createPlugin rejects unknown presets', () => {
    expect(() => createPlugin('x', recordingSurface(), { preset: 'nightmare' })).toThrow(RangeError);
  });

  it('createPlugin and a raw session with the same seed agree', () => {
    const surface = recordingSurface();
    const plugin = createPlugin('daily-check', surface);
    const session = createSession('daily-check');
    for (let i = 0; i < 5; i++) {
      const dir = plugin.legalMoves()[0];
      if (dir === undefined) break;
      plugin.move(dir);
      step(session, { type: 'move', dir });
    }
    expect(getState(plugin.session)).toEqual(getState(session));
  });

  it('restorePlugin rebuilds a session from a serialized replay log', () => {
    const surface = recordingSurface();
    const plugin = createPlugin('replay-me', surface);
    for (const dir of plugin.legalMoves().slice(0, 3)) {
      plugin.move(dir);
    }
    const log = plugin.serializeReplay();

    const restored = restorePlugin(log, recordingSurface());
    expect(getState(restored.session)).toEqual(getState(plugin.session));
    expect(restored.score()).toEqual(plugin.score());
  });

  it('onRunEnd fires exactly once when the run ends', () => {
    const surface = recordingSurface();
    const plugin = createPlugin('end-check', surface, {
      options: { player: { fuel: 0 } },
    });
    // Fuel is exhausted immediately; any action ends the run.
    const before = surface.ended.length;
    plugin.sendInput({ type: 'wait' });
    plugin.sendInput({ type: 'wait' });
    expect(surface.ended.length).toBe(before + 1);
    expect(surface.ended[0]?.status).not.toBe('playing');
  });
});