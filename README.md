# Scorebook — Digital Baseball Scorecard

An offline-first baseball scorecard that runs in any modern browser on macOS, iOS,
Android, Windows, and Linux. Games are created, scored, saved, and restored entirely
on-device. The card mirrors a traditional paper scorecard — a batting-order × innings
grid with diamond cells — and keeps live per-player and per-inning statistics.

## Architecture

The app is a small **TypeScript** project built with **Vite** and tested with **Vitest**.
It has no runtime dependencies — the shipped bundle is plain HTML/CSS/JS with no network
calls. Internally it is organized into three layers with a strict one-way dependency order
(**Data → Engine → Presentation**), and it is **event-sourced**: the only thing persisted
is an append-only stream of game events; all displayed state is a pure projection derived by
replaying that stream.

```
src/
├── types.ts         Shared types: the GameEvent union, derived GameState, stats, UI state
├── game-data.ts     Constructors, (de)serialization, and v1→v2 migration
├── game-engine.ts   Pure scoring: event replay, the baserunning force model, stats
├── storage.ts       localStorage adapter over GameRecord
├── render.ts        Pure DOM rendering from AppState (no event handlers, no persistence)
├── app.ts           App state, the dispatch loop, and all event wiring (delegation)
└── index.html       Shell that loads app.ts as an ES module; all markup and styling
```

Dependency rule (enforced by imports): nothing in the engine or data layer imports from
`app.ts`, `render.ts`, or `storage.ts`. The engine is pure — no DOM, no `localStorage`, no
global state, no mutation of its inputs — so it is fully unit-testable in isolation.

The full design rationale, including the paper-scorecard notation analysis that informed the
data model, is in [`docs/specs/separate-game-data/`](docs/specs/separate-game-data/).

## Quick start

Requires Node.js 18+.

```
npm install
npm run dev          # start the Vite dev server, then open the printed URL (default http://localhost:5173/)
```

Build and preview a production bundle:

```
npm run build        # outputs dist/
npm run preview       # serve the built app
```

> The app loads TypeScript as an ES module, so it must be served by Vite (`npm run dev`)
> or built (`npm run build`). Opening `src/index.html` directly, or via the legacy
> `npm start` / `npm run serve` static servers, will not work — the browser cannot execute
> the `.ts` modules without Vite's transform.

## Development

```
npm run typecheck    # tsc --noEmit (strict mode: noUncheckedIndexedAccess, exactOptionalPropertyTypes, …)
npm run test         # run the Vitest suite once
npm run test:watch    # watch mode
```

The engine, data, and storage layers are covered by unit tests
(`src/*.test.ts`). Because the engine is pure, its baserunning rules — forced advances,
chain-break cases, double/triple plays, grand slams, and the void-correction semantics — are
tested directly against event streams.

## Features

- **Cross-platform & fully offline.** Runs in Safari, Chrome, Edge, and Firefox on every
  major desktop and mobile OS. No network calls anywhere in the app.
- **Event-sourced persistence.** Every action appends an event to the game's stream, which
  auto-saves to `localStorage`. Because state is a replay of that stream, corrections stay
  consistent (re-record a cell, void an event, or slot a late-recorded at-bat by batting
  order). A Games menu lists saved games to reopen or delete, with JSON Export/Import for
  backup and transfer.
- **Automatic v1 migration.** Games saved by the previous single-file version are migrated to
  the new event-stream format on load.
- **Live roster entry.** Player number, name, and position are entered inline in the grid or
  via the Lineups sheet, and can be added or edited as the game progresses. The data model and
  engine also support the designated hitter rule.
- **Traditional scorecard look.** Ink-on-cream styling, diamond at-bat cells whose base paths
  fill in as runners advance (untraversed legs dotted, traversed legs solid), a batting-order
  grid, a line score, and a scoreboard strip.
- **In-game stats.** Per batter: AB, H, R, RBI, BB, K, AVG. Per inning: runs, hits, walks,
  errors, LOB. Plus team totals and a full line score, all updating live.
- **Automatic baserunning.** Forced advances are resolved automatically using a base-by-base
  model (see [`docs/SCORING_RULES.md`](docs/SCORING_RULES.md)). Ambiguous outcomes — unforced
  runners, runners taking extra bases, and double/triple plays — trigger a guided per-runner
  prompt with sensible pre-selected defaults.

## How to score a play

1. Tap any at-bat box in the grid.
2. Choose the result (1B–HR, K, GO, BB, DP, TP, etc.).
3. Tap **Save**. If any runner's fate is ambiguous, a "What about the runners?" step appears,
   asking about each runner lead-first with a likely default pre-selected. Confirm or adjust,
   then save.
4. Tap the "Inning" pill to advance the half-inning. (When a play records the third out of the
   live half-inning, the card advances automatically.)

## Data model

The persisted unit is a `GameRecord` — a version tag, an id, and an append-only array of
events. Nothing else is stored:

```ts
type GameRecord = {
  version: 2
  id: string
  events: GameEvent[]   // append-only; the sole source of truth
}
```

Events describe intent: `GAME_CREATED`, `BATTING_SLOT_SET`, `TEAM_RENAMED`,
`AT_BAT_RECORDED`, `AT_BAT_CLEARED`, `INNING_CHANGED`, `VOID_EVENT`, and others. Replaying the
stream produces the derived `GameState` (teams, innings, per-at-bat results with computed
bases/runs/RBI). Derived values are **never** stored — they are recomputed on every replay, so
edits and corrections always stay consistent.

An at-bat's intent captures what the scorer entered (result code, the batter's earned/placed
base, an optional manual RBI, and explicit runner outcomes); the engine derives the rest via
the force model. See `src/types.ts` for the exact types and
[`docs/specs/separate-game-data/spec.md`](docs/specs/separate-game-data/spec.md) for the full
model.

Persistence keys in `localStorage`: `sb_games_index`, `sb_game_<id>`, `sb_current` (unchanged
from v1, so existing saves are found and migrated).

## Repository layout

```
scorebook/
├── README.md
├── package.json                Vite / TypeScript / Vitest scripts and dev dependencies
├── tsconfig.json               Strict TypeScript configuration
├── vite.config.ts              Dev server (root: src) and build configuration
├── src/                        Application source (see Architecture above)
└── docs/
    ├── SCORING_RULES.md        The baserunning / force-advance rules, with examples
    ├── CONVERSATION_SUMMARY.md Development log of the original prototype
    └── specs/
        └── separate-game-data/ Architecture spec and paper-scorecard notation analysis
```

## Roadmap

The engine extraction, type-safe rewrite, and test suite from the original roadmap are done.
Remaining directions toward a packaged product:

- **PWA.** Add a web app manifest and a service worker so it installs to the home screen and
  caches itself for true offline use.
- **Storage upgrade.** Move from `localStorage` to IndexedDB for larger histories and
  structured queries; keep JSON export/import for portability.
- **Pitching & fielding stats.** The model centers on batting/baserunning; the event stream
  already reserves pitch and between-pitch events to build on. Add pitch counts, pitching
  lines, and fielding/error tracking.
- **Box score & sharing.** Generate a printable box score and a shareable game file or link.

## License

Add a license of your choice (e.g. MIT) before distributing.
