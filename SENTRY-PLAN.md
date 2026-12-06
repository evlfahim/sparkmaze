# SparkMaze

> A browser maze where you are the spark: your trail ignites corridors, fire spreads and burns your retreat shut, so the maze you are solving is actively rewriting itself and you must reroute on the fly — with one shared daily seed for everyone.

Task: SparkMaze: browser maze where sparks ignite paths and force rerouting; better than generic mazes by making heat/spark the mechanic and adding daily seeds #game #web _(idea from Jarvis)_

## Why it is better than what exists
- Static paper/web mazes where the layout never changes and solving is pure memory
- Procedural maze generators that produce a grid but add no mechanic or pressure
- Fire-spread sandboxes with heat as eye candy but no goal, scoring, or win state
- Daily games (Wordle-style) that share a seed but have no spatial/real-time dimension
- Roguelike maze games whose randomness is unreplayable, so no one can compare runs

## Features
- Deterministic seeded engine: mulberry32/xoshiro PRNG + string hash, so seed '2025-06-07' produces an identical maze, fuel layout, and wind for every player
- Heat-field simulation on a fixed tick: per-tile heat, ignition threshold, directional spread biased by wind, decay, and permanent ash tiles
- Spark player with a fuel budget: moving deposits heat, so your own path becomes the thing that closes behind you
- Deliberate ignition: burn a fuel-dense wall to open a shortcut, or lay a firebreak on damp tiles to stop spread — offense and defense with one resource
- Rerouting pressure as the core loop: backtracking is physically blocked by fire/ash, so the solver must keep finding new routes instead of memorizing
- Daily seed mode: date-derived seed, one board per day, local streak tracking, and a compact shareable result string (no server, no accounts)
- Scoring and telemetry: steps, time, tiles burned, firebreaks used, and 'burn efficiency' compared against a BFS shortest-path baseline
- Headless replay log: every run is a seed + input sequence that can be re-simulated and verified byte-for-byte
- CLI simulator: run AI/greedy solvers headlessly to tune difficulty and prove determinism
- Balance test: asserts a reference solver wins within a target rate per difficulty preset, so tuning is data-driven not vibes
- Colorblind-safe heat palette, keyboard-only play, reduced-motion mode, and aria-live status announcements
- DOM-free engine core with a thin canvas/UI adapter, so the same engine can be wrapped as a plugin or run in Node/CLI/tests

## Stack
TypeScript + Node 20, Vite for dev/build, Vitest for tests, ESLint + strict tsconfig, HTML5 Canvas for rendering, localStorage for daily results. Zero runtime dependencies, no server, no paid services.

## Becoming a plugin
Engine lives in src/engine with zero DOM/window/canvas imports (pure TS, typed inputs/outputs only); the UI in src/ui is a thin adapter that calls engine.createSession(seed, config) and engine.step(input). To wrap as a plugin: publish the engine surface (createSession, step, getState, serializeRun) behind plugin/manifest.json (id, name, version, entry, config schema for difficulty/wind/fuel density) plus plugin/adapter.ts showing how a host supplies its own render surface and input events. A typecheck with DOM libs excluded (tsc -p tsconfig.engine.json --types node) is the guard that keeps the boundary honest.

## Steps
- [x] 1. Scaffold the project: package.json (npm scripts: dev, build, test, lint, cli), strict tsconfig, Vite config, Vitest, ESLint, src/ and tests/ folders, plus one smoke test — verify with `npm run lint && npm test`.
- [x] 2. Implement seeded randomness in src/engine/rng.ts (xoshiro128ss, string hash, mulberry32 fallback, dailySeedFromISODate) — verify with `npm test -- rng` asserting identical streams for identical seeds and different streams across seeds.
- [x] 3. Build maze generation in src/engine/maze.ts (grid + wall bitmask, recursive-backtracker carve, braiding, fuel/damp/ash-prone tile placement from the seed) — verify with `npm test -- maze` asserting full BFS reachability and seed reproducibility.
- [ ] 4. Implement the heat simulation in src/engine/heat.ts (fixed tick, heat deposit, ignition threshold, wind-biased spread, decay, ash conversion) — verify with `npm test -- heat` asserting decay-to-zero, no spread into damp tiles, and tick-for-tick determinism.
- [ ] 5. Add spark player rules in src/engine/player.ts (move, trail deposit, fuel budget, vent/firebreak action, win/lose conditions) — verify with `npm test -- player` covering fuel exhaustion, fire-blocking-retreat, and win detection.
- [ ] 6. Write the session orchestrator in src/engine/session.ts (fixed-step loop, run state, scoring, serialize/deserialize replay log) — verify with `npm test -- session` replaying a logged run and asserting identical final state.
- [ ] 7. Add the headless CLI in src/cli.ts (run a seed, print ASCII maze + heat overlay, execute a greedy reference solver, print score) — verify with `npm run cli -- --seed 2025-06-07 --solve` producing stable output across two invocations.
- [ ] 8. Build the canvas renderer in src/ui/render.ts (heat palette, colorblind-safe mode, wall/fuel/ash layers, camera fit, no game logic) — verify with `npm run dev` and a manual smoke checklist recorded in tests/render.smoke.test.ts using a stubbed canvas context.
- [ ] 9. Build the UI shell in src/ui/app.ts (HUD for fuel/heat/timer, keyboard + touch input, pause, restart, daily-seed banner, share-result encode/decode) — verify with `npm run build` and `npm test -- share` round-tripping the result string.
- [ ] 10. Implement daily mode in src/ui/daily.ts (date-derived seed, one board per day, localStorage streak, offline share string) — verify with `npm test -- daily` faking the clock across three dates.
- [ ] 11. Add difficulty presets and tuning (fuel density, wind patterns, spread rate) plus a balance test asserting the reference solver's win rate stays in target range per preset — verify with `npm test -- balance`.
- [ ] 12. Harden accessibility and polish (reduced-motion, aria-live status, focus trap, high-contrast palette, mobile touch) — verify with `npm run lint && npm test` and a recorded keyboard-only playthrough note.
- [ ] 13. Enforce the plugin boundary: split src/engine into a DOM-free package, add tsconfig.engine.json excluding DOM libs, write plugin/manifest.json and plugin/adapter.ts — verify with `npx tsc -p tsconfig.engine.json --noEmit`.
- [ ] 14. Run the full gate: `npm run lint && npm test && npm run build && npm run cli -- --seed daily --solve`, delete scratch/probe files, and confirm no file is truncated or half-edited; commit the verified state.
- [ ] 15. Write README.md: what makes heat the mechanic, how to run dev/build/test/cli, controls, daily-seed and share-string rules, difficulty tuning, and step-by-step instructions for wrapping the engine as a plugin via plugin/manifest.json — verify with `wc -l README.md && grep -c 'Plugin' README.md`.
