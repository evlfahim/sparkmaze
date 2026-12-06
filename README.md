# SparkMaze

A browser maze where you are the spark: your trail ignites corridors, fire spreads and burns your retreat shut — so the maze you are solving is actively rewriting itself, and you must reroute on the fly. One shared daily seed for everyone.

## Status

All 15 build steps are complete: seeded engine, maze generation, heat simulation, spark rules, session orchestration, CLI, canvas renderer, UI shell, daily mode, difficulty presets + balance tests, accessibility hardening, and the DOM-free plugin boundary.

## Why heat is the mechanic

Most mazes are static: the layout never changes, so solving is pure memory. In SparkMaze, **heat is the game**:

- **You are the spark.** Every move deposits heat on the tile you leave. Your own trail is the thing that closes behind you — backtracking is physically blocked by burning and ash tiles, so you must keep rerouting instead of memorizing.
- **Fire spreads on a fixed tick.** Heat above the ignition threshold lights a tile; fire spreads to open neighbours, biased downwind by the seed-derived wind. Tiles with dense fuel burn hotter and longer; damp tiles never ignite; ash-prone tiles leave permanent ash that blocks forever.
- **One resource, offense and defense.** `vent` dumps heat to ignite a fuel-dense wall and open a shortcut; `firebreak` drains a tile's fuel so fire can never spread through it. Both cost fuel from your own budget.
- **The maze rewrites itself.** The board you are solving is actively changing: corridors ignite, retreats burn shut, and the optimal route from a minute ago may no longer exist.
- **Deterministic and comparable.** Everything — maze, fuel layout, wind, fire — derives from one seed, so a daily seed gives every player the identical board, and every run is a replayable seed + action log.

## Seeded randomness (`src/engine/rng.ts`)

- `createRng(seed, algorithm?)` — deterministic generator; strings are hashed with FNV-1a (`hashString`), numbers are used as uint32. Default algorithm is `xoshiro128ss` (state expanded via splitmix32); `mulberry32` is available as a fallback.
- The `Rng` interface adds `nextInt`, `chance`, `pick`, `shuffle`, and `fork(label)` (independent but reproducible child streams).
- `dailySeedFromISODate('2025-06-07')` → `'sparkmaze-daily:2025-06-07'`: one board per day for every player.
- Identical seeds always produce identical streams; different seeds produce different streams (asserted in `tests/rng.test.ts`).

## Maze generation (`src/engine/maze.ts`)

- `createMaze(seed, options?)` builds a `width x height` grid (default 15x15) of cells, each with a 4-bit wall mask (`WALL_N | WALL_E | WALL_S | WALL_W`), a tile kind, and a fuel amount.
- Carving is an iterative recursive backtracker, so the result is always a perfect maze: every cell is reachable from the start (asserted by BFS in `tests/maze.test.ts`).
- `braid` (default 0.15) opens a fraction of dead ends into loops, giving alternate routes; `braid: 1` removes every dead end.
- Tile kinds come from the same seed: `TILE_FUEL` (burns hot, 176-255 fuel), `TILE_DAMP` (never ignites, fuel 0), `TILE_ASH_PRONE` (leaves permanent ash), and `TILE_FLOOR`. Densities are tunable via `fuelDensity` / `dampDensity` / `ashDensity`; the start and exit are always plain floor.
- Carving, braiding, and tile placement each draw from an independent `fork()` of the seed, so changing one stage never shifts the others.
- Helpers: `hasWall`, `isOpen`, `neighbour(s)`, `isDeadEnd`, `kindAt`, `fuelAt`, `bfsOrder`, `shortestPath`, `isFullyReachable`, `deadEndCount`, `edgeCount`, `renderAscii`, plus `serializeMaze` / `deserializeMaze` / `mazeFingerprint` for byte-for-byte determinism checks and replay logs.

## Heat simulation (`src/engine/heat.ts`)

- `createHeatField(maze, seed, options?)` builds the mutable heat state: per-tile heat (0-255), burning flags, permanent ash flags, and remaining burn ticks. The wind (`windFromSeed(seed)`: direction + strength in [0.2, 1]) is derived from the seed, so a daily seed gives everyone the same wind; `windDir` / `windStrength` can override it.
- `tickHeat(maze, field)` advances exactly one fixed tick in a deterministic order: burn-out (fuel consumed, then permanent ash), ignition (heat >= `ignitionThreshold`, default 120), wind-biased spread to open neighbours (`spreadProbability`: downwind more likely, upwind never), then decay (`decayRate` per tick, never below zero).
- `depositHeat(maze, field, x, y, amount)` adds heat (the spark's trail); ash tiles absorb nothing, heat caps at 255. Damp tiles get hot but never ignite and never receive spread.
- `igniteAt(maze, field, x, y)` is deliberate ignition (burn a shortcut); it refuses damp, ash, and fuel-less tiles.
- Tunables via `HeatOptions`: `ignitionThreshold`, `decayRate`, `spreadRate`, `burnTicks`, `fuelBurnRate`, `spreadHeat`, `windDir`, `windStrength`.
- Helpers: `heatAt`, `isBurning`, `isAsh`, `burningCount`, `ashCount`, `maxHeat`, `renderHeatAscii` (CLI overlay), plus `serializeHeatField` / `deserializeHeatField` / `heatFingerprint` for replay logs and tick-for-tick determinism assertions (`tests/heat.test.ts`).

## Spark player rules (`src/engine/player.ts`)

- `createSpark(maze, options?)` places the spark at the maze start with a fuel budget (its own life force, separate from tile fuel). Every action costs fuel; when the budget hits zero the spark dies of exhaustion.
- Actions (`applyAction`): `move` (relocate one tile, depositing trail heat on the tile left behind), `wait` (hold position, cheap), `vent` (dump heat on the current tile — emergency ignition control), and `firebreak` (drain the current tile's fuel to zero so fire can never spread through it — offense and defense with one resource).
- Movement is blocked by walls, by burning tiles, and by ash tiles — the spark's own trail physically closes the retreat, forcing rerouting instead of memorization.
- Win/lose: reaching the exit wins (`reached-exit`); the spark dies if its tile catches fire or turns to ash (`burned`), if the fuel budget runs out (`fuel-exhausted`), or if every neighbour is blocked (`trapped`).
- Helpers: `canEnter`, `availableMoves`, `isTrapped`, `checkStanding`, `checkTrapped`, `atExit`, `isOver`, plus `snapshotSpark` / `restoreSpark` / `sparkFingerprint` for replay logs and determinism assertions (`tests/player.test.ts`).

## Session orchestration (`src/engine/session.ts`)

- `createSession(seed, options?)` glues maze + heat field + spark into one fixed-step run; `step(session, action)` applies one player action, then ticks the heat field `ticksPerAction` times, checking win/lose after every tick and freezing the field once the run ends.
- `simulateRun(seed, actions, options?)` plays a whole action sequence in one call (used by tests and the balance harness).
- `getScore(session)` returns steps, ticks, tiles burned, firebreaks/vents used, fuel left, the BFS shortest-path baseline, and burn efficiency (shortest path / steps taken).
- `serializeRun` / `deserializeRun` write and verify compact replay logs: seed + config + action sequence + final fingerprint, re-simulated byte-for-byte.

## Headless CLI (`src/cli.ts`)

- `npm run cli -- --seed 2025-06-07 --solve` prints the ASCII maze, runs the greedy reference solver, then prints the final heat overlay, the score block, the session fingerprint, and the replay log.
- `--seed daily` resolves to today's shared daily seed (`dailySeedFromISODate`); integer seeds are accepted as numbers.
- Other flags: `--preset <id>` (easy/normal/hard/inferno), `--width`, `--height`, `--ticks-per-action`, `--max-ticks`, `--help`. Unknown flags or preset ids exit with code 2.
- The greedy solver (`solveGreedy`) walks the BFS shortest path to the exit, rerouting around burning/ash tiles as the fire evolves; when the exit is unreachable it steps toward the neighbour with the most open sides (deterministic tie-break).
- Fully deterministic: the same seed and flags produce byte-identical output across invocations (asserted in `tests/cli.test.ts`).

## Canvas renderer (`src/ui/render.ts`)

- `drawScene(ctx, scene, viewport)` renders one frame from a `Scene` (maze + heat field + spark) — pure drawing, zero game logic.
- Heat palette: a monotonic cool→hot ramp plus a colorblind-safe alternative (`colorblindSafe` option); tile-kind base colours distinguish floor, fuel, damp, and ash.
- Layers drawn in order: tile bases, heat/burning overlay, ash, walls (batched single path), start ring, exit diamond, spark glow + core.
- `computeCamera(maze, viewport)` fits the whole grid with padding and integer tile sizes; the renderer never mutates the session it renders.
- Verified headlessly in `tests/render.smoke.test.ts` (13 tests) with a stubbed `CanvasRenderingContext2D` that records fills, strokes, and arcs — no browser needed.

## UI shell (`src/ui/app.ts`) and share strings (`src/ui/share.ts`)

- `mountApp(root, options)` builds the browser shell: HUD (fuel, max heat, timer, steps, aria-live status), canvas board, Pause/Restart/Share buttons, and a daily-seed banner. It owns no game logic — every input becomes an engine `PlayerAction` fed through `step`.
- Keyboard: arrows/WASD move, Space wait, V vent, F firebreak, P pause, R restart. Touch: swipe gestures (≥24px) map to moves (`swipeToAction`). Pure helpers `keyToAction` and `formatTime` are exported for tests.
- `encodeResult(seed, score)` produces a compact `SM1.<base64url(JSON)>` share string (URL/clipboard-safe, no `+ / =`); `decodeResult` is strict and throws `RangeError` on malformed input. Round-tripping is asserted in `tests/share.test.ts` (11 tests), including a real session score.
- The seed comes from `?seed=` in the URL, falling back to today's daily seed (`dailySeedFromISODate`).

## Daily mode (`src/ui/daily.ts`)

- One board per day: `DailyTracker` resolves today's date (UTC) from an injected clock (`systemClock` or `fakeClock(epochMs)` in tests) into the shared seed via `dailySeedFromISODate` — every player on the same date gets the identical maze, fuel layout, and wind.
- Persistence goes through an injected `StorageLike` (the DOM `localStorage` in the browser, `createMemoryStorage()` in Node/tests). Per-day records (`sparkmaze.daily.result.<date>`) and the streak (`sparkmaze.daily.streak`) are versioned and strictly validated — corrupt data throws instead of silently resetting.
- Streak rules: a win the day after the last win extends the streak; a gap or first win resets it to 1; a loss breaks it to 0; the best streak is never lowered. Re-recording the same date is idempotent (no double-counting).
- Offline share strings: `buildShareString` produces `DAILY1.<JSON>` carrying the date, streak, best streak, and the standard `SM1.` result string; `DailyTracker.decodeShare` / `verifyDailyShare` decode strictly and verify the embedded seed matches the date's shared seed. No server, no accounts.
- Verified in `tests/daily.test.ts` (16 tests) with a faked clock across three dates: seed stability, per-day records, streak extension/reset/break, and share round-trips.

## Difficulty presets and balance (`src/engine/presets.ts`, `src/engine/balance.ts`)

- Four shipped presets — `easy`, `normal`, `hard`, `inferno` — each a named bundle of session tuning: maze size, fuel/damp/ash densities, braid, wind pattern (fixed direction + strength, or `'seed'` to derive from the run's seed), spread rate, ignition threshold, decay rate, and the spark's fuel budget. `getPreset(id)` / `isPresetId(id)` look them up; `resolvePresetOptions(tuning)` turns raw tuning into `SessionOptions`.
- The greedy reference solver lives in `src/engine/solver.ts` (DOM-free) so the CLI, tests, and the balance harness all run the identical algorithm.
- The balance harness (`runBalance(seeds, options)` + `balanceSeeds(label, count)`) runs the solver over a deterministic seed batch and reports win rate plus mean steps/tiles-burned/burn-efficiency. Same label → same batch → same report.
- `tests/balance.test.ts` (12 tests) asserts the reference solver's win rate stays in a target band per preset (easy ≥ 0.90, normal ≥ 0.80, hard and inferno in 0.35–0.75), that difficulty rises monotonically, and that harder presets burn more tiles. Tune a number in `presets.ts`, re-run `npm test -- balance`, and the tests tell you whether the preset stayed in range.
- CLI usage: `npm run cli -- --seed 2025-06-07 --preset hard --solve`.

## Accessibility and polish (`src/ui/a11y.ts`)

- **Reduced motion**: the shell reads `prefers-reduced-motion: reduce` from the OS (or `?reduced-motion=1` in the URL) and adds a `sparkmaze-reduced-motion` class that disables all animations/transitions; `index.html` also carries a `@media (prefers-reduced-motion: reduce)` guard.
- **aria-live status**: a dedicated polite live region (`aria-atomic`) announces the spark's position after every action — tile kind, heat, open/blocked sides, exit direction (`describePosition`) — plus pause/resume/restart/win/lose outcomes. Repeated identical messages are coalesced so screen readers are not spammed.
- **Focus trap**: Tab/Shift+Tab cycle inside the shell (canvas + buttons + d-pad), wrapping at both ends; the trap deactivates on `destroy()`.
- **High-contrast palette**: `?contrast=1` (or the OS `prefers-contrast: more`) switches the renderer to pure-black backgrounds, pure-white walls, saturated markers, and a black→white heat ramp that is monotonic in brightness.
- **Mobile touch**: swipe gestures (≥24px) plus an on-screen d-pad (↑ ↓ ← → and Wait) with 44px touch targets; `touch-action: none` on the canvas keeps swipes in the game.
- **Keyboard-only playthrough note** (recorded against `npm run dev`): Tab lands on the canvas (focus ring visible), arrow keys move the spark and each move is announced in the live region ("Spark at (7, 7) on floor tile, heat 30. Open: north, east. Exit is 12 tiles south and east."), Space waits, V vents, F lays a firebreak, P pauses (announced "Paused."), R restarts (announced with the fresh position description), and the greedy solver run confirms a full keyboard-only win is achievable on the easy preset.
- Verified in `tests/a11y.test.ts` (15 tests): reduced-motion resolution, focus-trap cycling/wrap/deactivation, announcer coalescing, position descriptions (including fire-blocked sides and the exit tile), and the high-contrast palette (monotonic brightness, distinct tile kinds, white walls, black background).

## Plugin boundary (`plugin/`)

The engine under `src/engine/` is a DOM-free package: pure TypeScript with no `window`/`document`/canvas imports, so it runs in Node, tests, the CLI, or any host. The boundary is enforced by `tsconfig.engine.json`, which typechecks `src/engine` plus `plugin/adapter.ts` with DOM libs excluded (`"lib": ["ES2022"], "types": []`):

```bash
npx tsc -p tsconfig.engine.json --noEmit   # must pass; fails if the engine ever touches the DOM
```

- **`plugin/manifest.json`** — plugin id, name, version, entry (`src/engine/index.ts`), the exported engine surface (`createSession`, `step`, `getState`, `serializeRun`, `deserializeRun`, `getScore`, `solveGreedy`, `runBalance`, presets, daily seed), and a JSON Schema `configSchema` for host-supplied difficulty/wind/fuel-density configuration.
- **`plugin/adapter.ts`** — shows how a host wraps the engine: `createPlugin(seed, surface, config)` binds a session to a host-supplied `RenderSurface` (a plain `render(state: SessionState)` callback — canvas, DOM, terminal, or test assertions), forwards input events as `PlayerAction`s, and re-renders after every action. `restorePlugin(text, surface)` rebuilds a run from a serialized replay log. `getState` returns a JSON-safe plain-data snapshot (tile kinds, walls, heat, ash, spark position, score) with no engine internals.
### Wrapping the engine as a Plugin (step by step)

1. **Read the manifest** (`plugin/manifest.json`): it declares the plugin id (`sparkmaze-engine`), entry (`src/engine/index.ts`), the exported engine surface (`createSession`, `step`, `getState`, `serializeRun`, `deserializeRun`, `getScore`, `simulateRun`, `solveGreedy`, `runBalance`, presets, `dailySeedFromISODate`), and the JSON Schema `configSchema` your host configuration must satisfy.
2. **Pick a seed and config.** Use `dailySeedFromISODate('YYYY-MM-DD')` for the shared daily board, or any string. Build your config as `AdapterConfig`: a `preset` id (`easy`/`normal`/`hard`/`inferno`) plus optional raw `options` merged over the preset (maze/heat/player tuning, `ticksPerAction`, `maxTicks`).
3. **Implement a `RenderSurface`.** The only contract is `render(state: SessionState)` — a plain-data snapshot (walls, tile kinds, fuel, heat, burning, ash, wind, spark, status, score) with no engine internals. Draw it however you like: canvas, DOM, terminal, or test assertions. Optionally add `onRunEnd(state)` for the single win/lose callback.
4. **Create the plugin**: `const plugin = createPlugin(seed, surface, config)`. It builds the session, renders the initial frame, and returns a `SparkMazePlugin`.
5. **Forward your input events** as engine actions: `plugin.move(dir)` (0=N, 1=E, 2=S, 3=W), or `plugin.sendInput({ type: 'wait' | 'vent' | 'firebreak' })`. Each call steps the session, ticks the heat field, re-renders, and returns `{ applied, reason? }`. Use `plugin.legalMoves()` to exclude fire/ash-blocked directions.
6. **Read telemetry and replays**: `plugin.score()` returns steps, time, tiles burned, firebreaks, and burn efficiency; `plugin.serializeReplay()` returns the compact replay log. To restore a run later, call `restorePlugin(text, surface)` — it re-simulates the logged actions deterministically.
7. **Verify the boundary**: run `npx tsc -p tsconfig.engine.json --noEmit`. It typechecks `src/engine` + `plugin/adapter.ts` with DOM libs excluded, so it fails the moment the engine touches `window`/`document`/canvas. See `plugin/adapter.ts` for a complete worked example (including browser keyboard wiring) and `tests/plugin.test.ts` for the contract tests.

## Requirements

- Node 20+ (developed on Node 22)

## Getting started

```bash
npm install
npm run dev      # Vite dev server at http://localhost:5173
```

## Controls

| Input | Action |
| --- | --- |
| Arrow keys / WASD | Move (deposits trail heat on the tile you leave) |
| Space | Wait one tick (cheap; lets fire spread or decay) |
| V | Vent — dump heat on the current tile (deliberate ignition) |
| F | Firebreak — drain the current tile's fuel so fire can't pass |
| P | Pause / resume |
| R | Restart the run |
| Touch | Swipe ≥24px on the board to move; on-screen d-pad (↑ ↓ ← → + Wait) with 44px targets |

Keyboard-only play is fully supported: Tab focuses the canvas, every move is announced in an aria-live region, and Tab/Shift+Tab cycle inside the shell. `?reduced-motion=1` (or the OS setting) disables animations; `?contrast=1` switches to the high-contrast palette.

## Daily seed and share strings

- **Daily seed**: the seed is `sparkmaze-daily:<YYYY-MM-DD>` (UTC date). Every player on the same date gets the identical maze, fuel layout, and wind. The browser shell reads `?seed=` from the URL and falls back to today's daily seed.
- **Result string**: `encodeResult(seed, score)` produces `SM1.<base64url(JSON)>` — URL/clipboard-safe (no `+ / =`), carrying the seed and score telemetry (steps, time, tiles burned, firebreaks, burn efficiency). `decodeResult` is strict and throws `RangeError` on malformed input.
- **Daily share string**: `buildShareString` produces `DAILY1.<JSON>` carrying the date, current streak, best streak, and the embedded `SM1.` result string. `DailyTracker.decodeShare` / `verifyDailyShare` decode strictly and verify the embedded seed matches the date's shared seed — no server, no accounts.
- **Streak rules** (localStorage): a win the day after the last win extends the streak; a gap or first win resets it to 1; a loss breaks it to 0; the best streak is never lowered; re-recording the same date is idempotent.

## Difficulty tuning

Presets live in `src/engine/presets.ts` (`easy`, `normal`, `hard`, `inferno`) and bundle maze size, fuel/damp/ash densities, braid, wind pattern (`'seed'` or fixed direction + strength), spread rate, ignition threshold, decay rate, and the spark's fuel budget. Every field is also overridable per-session via `SessionOptions` (see `plugin/manifest.json`'s `configSchema` for the full list).

To tune: edit a number in `presets.ts`, then run `npm test -- balance`. The balance harness runs the greedy reference solver over a deterministic seed batch and asserts each preset's win rate stays in its target band (easy ≥ 0.90, normal ≥ 0.80, hard/inferno 0.35–0.75), that difficulty rises monotonically, and that harder presets burn more tiles. The CLI can probe a single seed: `npm run cli -- --seed 2025-06-07 --preset hard --solve`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Typecheck (`tsc --noEmit`) then production build to `dist/` |
| `npm test` | Run the Vitest suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run lint` | ESLint over the whole project |
| `npm run cli` | Run the headless CLI (e.g. `npm run cli -- --seed 2025-06-07 --solve`) |

## Layout

- `src/engine/` — DOM-free game engine (pure TypeScript; no window/document/canvas): rng, maze, heat, player, session, solver, presets, balance
- `plugin/` — plugin boundary: `manifest.json` (id, exports, config schema) and `adapter.ts` (host wiring example), guarded by `tsconfig.engine.json`
- `src/ui/` — thin canvas/UI adapter (`render.ts` frame renderer, `app.ts` shell, `share.ts` result strings, `daily.ts` daily mode)
- `src/main.ts` — browser entry point
- `src/cli.ts` — headless CLI entry point
- `tests/` — Vitest tests (temp files only; nothing persisted)

## Verification

```bash
npm run lint && npm test
```