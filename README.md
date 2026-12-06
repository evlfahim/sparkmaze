# SparkMaze

A browser maze where you are the spark: your trail ignites corridors, fire spreads and burns your retreat shut — so the maze you are solving is actively rewriting itself, and you must reroute on the fly. One shared daily seed for everyone.

## Status

Step 1 (scaffold) is complete. The engine core (`src/engine`), heat simulation, player rules, CLI simulator, and canvas UI are built in subsequent steps.

## Requirements

- Node 20+ (developed on Node 22)

## Getting started

```bash
npm install
npm run dev      # Vite dev server at http://localhost:5173
```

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

- `src/engine/` — DOM-free game engine (pure TypeScript; no window/document/canvas)
- `src/ui/` — thin canvas/UI adapter (added in later steps)
- `src/main.ts` — browser entry point
- `src/cli.ts` — headless CLI entry point
- `tests/` — Vitest tests (temp files only; nothing persisted)

## Verification

```bash
npm run lint && npm test
```