# SparkMaze

**A browser maze where you are the spark: your trail ignites corridors, fire spreads and burns your retreat shut — so the maze you are solving is actively rewriting itself, and you must reroute on the fly. One shared daily seed for everyone.**

| Desktop | Mobile |
| --- | --- |
| ![SparkMaze on desktop](docs/screenshots/desktop.png) | ![SparkMaze on mobile](docs/screenshots/mobile.png) |

## Why SparkMaze?

| Alternative | What's missing | SparkMaze |
| --- | --- | --- |
| Static paper/web mazes | Layout never changes; solving is pure memory | Your own trail ignites and closes behind you — backtracking is physically blocked, so you must reroute on the fly |
| Procedural maze generators | A grid with no mechanic or pressure | Heat is the mechanic: fuel, damp, ash, wind-biased fire spread, and a fuel budget that makes every move a trade-off |
| Fire-spread sandboxes | Eye candy without a goal | A real win state, scoring (steps, tiles burned, burn efficiency vs. a BFS baseline), and lose conditions (burned, fuel-exhausted, trapped) |
| Wordle-style daily games | Shared seed but no spatial/real-time dimension | Daily seed (`sparkmaze-daily:<date>`) gives everyone the identical maze, fuel layout, and wind — plus local streaks and offline share strings |
| Roguelike mazes | Randomness is unreplayable, so runs can't be compared | Everything is deterministic: every run is a seed + action log that re-simulates byte-for-byte |

## Features

- **Deterministic seeded engine** — xoshiro128ss/mulberry32 PRNG + string hashing; seed `2025-06-07` produces an identical maze, fuel layout, and wind for every player
- **Heat-field simulation** — per-tile heat, ignition threshold, wind-biased directional spread, decay, and permanent ash tiles on a fixed tick
- **Spark player with a fuel budget** — moving deposits heat, so your own path becomes the thing that closes behind you
- **Deliberate ignition** — `vent` burns a fuel-dense wall to open a shortcut; `firebreak` lays a firebreak on damp tiles to stop spread — offense and defense with one resource
- **Daily seed mode** — date-derived seed, one board per day, local streak tracking, and a compact shareable result string (no server, no accounts)
- **Scoring and telemetry** — steps, time, tiles burned, firebreaks used, and burn efficiency vs. a BFS shortest-path baseline
- **Headless replay logs** — every run is a seed + input sequence, re-simulated and verified byte-for-byte
- **CLI simulator** — run a greedy reference solver headlessly to tune difficulty and prove determinism
- **Balance tests** — a reference solver's win rate is asserted per difficulty preset, so tuning is data-driven, not vibes
- **Accessible** — colorblind-safe heat palette, keyboard-only play, reduced-motion mode, high-contrast mode, aria-live status announcements
- **DOM-free engine core** — pure TypeScript with a thin canvas/UI adapter; the same engine runs in Node, tests, the CLI, or any host

## Install and run

Requires Node 20+ (developed on Node 22). Zero runtime dependencies.

```bash
npm install
npm run dev      # Vite dev server at http://localhost:5173
npm run build    # typecheck + production build to dist/
```

Open the dev server URL, pick a seed via `?seed=`, or play today's shared daily board.

### Controls

| Input | Action |
| --- | --- |
| Arrow keys / WASD | Move (deposits trail heat on the tile you leave) |
| Space | Wait one tick (lets fire spread or decay) |
| V | Vent — dump heat on the current tile (deliberate ignition) |
| F | Firebreak — drain the current tile's fuel so fire can't pass |
| P | Pause / resume |
| R | Restart the run |
| Touch | Swipe ≥24px on the board to move; on-screen d-pad with 44px targets |

Keyboard-only play is fully supported: Tab focuses the canvas, every move is announced in an aria-live region, and `?reduced-motion=1` / `?contrast=1` (or the OS settings) switch accessibility modes.

### CLI

```bash
npm run cli -- --seed 2025-06-07 --solve   # ASCII maze, greedy solver, heat overlay, score, replay log
npm run cli -- --seed daily --solve        # today's shared daily seed
npm run cli -- --seed 2025-06-07 --preset hard --solve
```

The same seed and flags produce byte-identical output across invocations.

## Tests

```bash
npm test          # full Vitest suite (207 tests)
npm run lint      # ESLint over the whole project
```

The suite covers RNG determinism, maze reachability and reproducibility, heat-simulation decay/spread/determinism, player rules, replay-log round-trips, share-string round-trips, daily-mode streaks with a faked clock, renderer smoke tests with a stubbed canvas context, and per-preset balance bands. The engine's DOM-free boundary is guarded by:

```bash
npx tsc -p tsconfig.engine.json --noEmit   # fails if the engine ever touches the DOM
```

## Use it as a plugin

Yes — the engine under `src/engine/` is a DOM-free package (pure TypeScript, no `window`/`document`/canvas), so any host can embed it:

1. **Read the manifest** — `plugin/manifest.json` declares the plugin id (`sparkmaze-engine`), entry (`src/engine/index.ts`), the exported engine surface (`createSession`, `step`, `getState`, `serializeRun`, `deserializeRun`, `getScore`, `simulateRun`, `solveGreedy`, `runBalance`, presets, `dailySeedFromISODate`), and a JSON Schema `configSchema` for host configuration (difficulty/wind/fuel density).
2. **Pick a seed and config** — `dailySeedFromISODate('YYYY-MM-DD')` for the shared daily board or any string; a `preset` id plus optional raw tuning options.
3. **Implement a `RenderSurface`** — the only contract is `render(state: SessionState)`: a plain-data snapshot (walls, tile kinds, heat, burning, ash, wind, spark, status, score) with no engine internals. Draw it on canvas, DOM, terminal, or test assertions.
4. **Create the plugin** — `createPlugin(seed, surface, config)` builds the session, renders the initial frame, and returns a `SparkMazePlugin`.
5. **Forward input events** — `plugin.move(dir)` (0=N, 1=E, 2=S, 3=W) or `plugin.sendInput({ type: 'wait' | 'vent' | 'firebreak' })`; each call steps the session, ticks the heat field, and re-renders.
6. **Read telemetry and replays** — `plugin.score()` and `plugin.serializeReplay()`; restore a run later with `restorePlugin(text, surface)`, which re-simulates deterministically.
7. **Verify the boundary** — `npx tsc -p tsconfig.engine.json --noEmit` typechecks the engine + adapter with DOM libs excluded.

See `plugin/adapter.ts` for a complete worked example (including browser keyboard wiring) and `tests/plugin.test.ts` for the contract tests.

## Project layout

- `src/engine/` — DOM-free game engine: rng, maze, heat, player, session, solver, presets, balance
- `plugin/` — plugin boundary: `manifest.json` and `adapter.ts`, guarded by `tsconfig.engine.json`
- `src/ui/` — thin canvas/UI adapter: `render.ts`, `app.ts`, `share.ts`, `daily.ts`, `a11y.ts`
- `src/cli.ts` — headless CLI entry point
- `tests/` — Vitest tests (temp files only; nothing persisted)

## License

Private project — all rights reserved.