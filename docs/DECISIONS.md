# Architecture decisions

## Layering

- `packages/core` is pure TypeScript with no DOM, Electron or PixiJS dependency. It turns a list
  of agents into an `Office` plus `CharacterState`s. Everything visual is derived from that data.
- The renderer's `OfficeCanvas` is the only code that touches PixiJS objects. It is driven through
  `setScene` and `setSelected`, so future integrations can only influence the game by changing
  normalized state, never by reaching into the scene.
- The renderer reaches persistence through `PersistenceBridge` (`renderer/src/bridge.ts`). In
  Electron it calls the preload API; in a plain browser (Vite without Electron) it falls back to
  `localStorage`, which exists only to make UI work possible without the shell.

## Workspace packages are consumed as TypeScript source

Packages export their `index.ts` directly. Vite, Vitest and esbuild all compile them on the fly,
so there is no per-package build step or stale build output.

## SQLite through Node's built-in `node:sqlite`

Native SQLite modules must be rebuilt against Electron's ABI, which is fragile on Windows. Node
22 and current Electron ship `node:sqlite`, so the store uses it and needs no native dependency.
It is loaded with `process.getBuiltinModule` so bundlers never try to resolve it. The module is
still marked experimental by Node; `OfficeStore` is the only file that depends on it.

If the database cannot be opened, the app keeps running and tells the user that changes are not
being saved.

## Office model extends the specification

The specified `Room` and `Office` types have no doors, desks or furniture, which generation,
collision and rendering all need. Added:

- `Room.door`, `Room.locked`
- `Office.desks` (with the seat tile and the assigned agent) and `Office.furniture`

## Office generation

- One room per role category that has agents, plus one meeting room. Room ids are stable
  (`room-development`), so a room keeps its identity across regenerations.
- Work rooms are built from 3x3-tile desk stations (aisle row, seat row, desk row). This makes
  every seat reachable by construction and leaves the row at the door clear. Each room is built
  with at least one spare desk so a new agent usually fits without any layout change.
- A fresh layout places rooms on a near-square grid with a two-tile corridor between all rooms
  and around the office. All floor outside rooms is corridor, so the corridor network is always
  connected.
- An incremental update (add, remove or edit an agent) keeps every room that still has enough
  desks exactly as it is, including who sits where. A room that must grow tries to stay at its
  origin; otherwise, and for new rooms, the first free position is taken (top-to-bottom,
  left-to-right scan). Priority when space is contested: locked rooms, unchanged rooms, resized
  rooms, new rooms.
- "Regenerate office" lays everything out again but keeps locked rooms in place.
- `validateOffice` re-checks every generated layout (overlap, bounds, one desk per agent, flood
  fill reachability of all doors and seats). The generator returns any findings as issues.

## Agents without observations are `unknown`

An imported agent has status `unknown` rather than `idle`: nothing has been observed about it, and
observed and inferred state must stay distinguishable.

## Artwork is behind `SpriteAtlas`

The game asks an atlas for sprites by meaning (floor of a category, furniture of a type and size,
character by id and direction). `createPlaceholderAtlas` draws temporary pixel art in code.
Real sprite sheets can replace it by implementing the same interface; the engine does not change.

## Security

- The window runs with `contextIsolation`, `sandbox` and no Node integration. The preload script
  exposes two functions (load and save state).
- The main process validates every saved snapshot with Zod and only accepts IPC from its own
  window.
- The packaged renderer has a strict Content Security Policy without `unsafe-eval`; PixiJS runs
  with its `pixi.js/unsafe-eval` shim for that reason. The dev server omits the policy because
  hot reload needs inline scripts.

## Known gaps between the specification's sections

- Section 8.1 maps Claude Code hooks to `turn.completed` and `task.created`, which are not in the
  event type list of section 5.5. The schema follows 5.5; this needs a decision in Phase 3.
- Section 7.2 lists a "Waiting" character action that is not in the `AgentAction` list of 5.3.
  This needs a decision in Phase 2.
