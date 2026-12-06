# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions follow semantic versioning.

## [0.1.0] - 2026-12-07

Initial release: a complete, deterministic, heat-as-mechanic maze game with daily seeds, a headless CLI, and a DOM-free plugin boundary.

### Added

- **Seeded randomness engine** (`src/engine/rng.ts`) — xoshiro128ss (with mulberry32 fallback) PRNG, FNV-1a string hashing, `fork()` child streams, and `dailySeedFromISODate` producing the shared `sparkmaze-daily:<date>` seed.
- **Maze generation** (`src/engine/maze.ts`) — grid with 4-bit wall masks, iterative recursive-backtracker carving (always fully reachable), braiding for alternate routes, and seed-derived fuel / damp / ash-prone tile placement with serialization and fingerprint helpers.
- **Heat-field simulation** (`src/engine/heat.ts`) — fixed-tick per-tile heat, ignition threshold, wind-biased directional spread, decay, fuel burn-out, permanent ash conversion, deliberate ignition (`igniteAt`), and tick-for-tick deterministic serialization.
- **Spark player rules** (`src/engine/player.ts`) — fuel budget, move/wait/vent/firebreak actions, trail heat deposit, movement blocked by walls/fire/ash, and win/lose conditions (`reached-exit`, `burned`, `fuel-exhausted`, `trapped`).
- **Session orchestration** (`src/engine/session.ts`) — fixed-step loop, run state, scoring (steps, time, tiles burned, firebreaks, burn efficiency vs. BFS baseline), and compact replay logs that re-simulate byte-for-byte (`serializeRun` / `deserializeRun`).
- **Headless CLI** (`src/cli.ts`) — ASCII maze + heat overlay rendering, greedy reference solver, score block, replay log, `--seed daily`, preset/size/tick flags, and byte-identical output across invocations.
- **Canvas renderer** (`src/ui/render.ts`) — monotonic cool→hot heat palette with a colorblind-safe alternative, tile-kind layers, batched walls, camera fit, and zero game logic; headlessly verified with a stubbed canvas context.
- **UI shell** (`src/ui/app.ts`) — HUD (fuel, max heat, timer, steps), keyboard + touch input, pause/restart, daily-seed banner, and strict `SM1.` share-string encode/decode.
- **Daily mode** (`src/ui/daily.ts`) — date-derived shared seed, per-day result records, streak tracking with strict validation, and offline `DAILY1.` share strings — no server, no accounts.
- **Difficulty presets and balance** (`src/engine/presets.ts`, `src/engine/balance.ts`) — `easy` / `normal` / `hard` / `inferno` presets, a deterministic balance harness, and tests asserting the reference solver's win rate stays in target bands per preset.
- **Accessibility** (`src/ui/a11y.ts`) — reduced-motion support, aria-live position/status announcements with coalescing, focus trap, high-contrast palette, and mobile touch (swipes + 44px d-pad).
- **Plugin boundary** (`plugin/manifest.json`, `plugin/adapter.ts`, `tsconfig.engine.json`) — DOM-free engine surface with a JSON Schema config, a worked host-adapter example, and a typecheck guard that fails if the engine ever touches the DOM.
- **Test suite** — 207 Vitest tests covering RNG, maze, heat, player, session, CLI, renderer, share strings, daily mode, balance, accessibility, and the plugin contract.