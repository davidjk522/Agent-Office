# Architecture decisions

## Layering

```
external system -> adapter -> EventGateway -> OfficeEngine -> (IPC) -> store -> Simulation -> PixiJS
```

- **Adapters** (`packages/adapters`) turn one source's payloads into the common `AgentEvent`.
  They depend only on `packages/shared` and not on each other.
- **EventGateway** (`packages/core/events/gateway.ts`) picks the adapter, drops duplicates and
  hands events to the engine. It never throws, so a broken integration cannot crash the app.
- **OfficeEngine** (`packages/core/engine.ts`) is the authoritative model: agents, office layout,
  sessions, tasks, runtime connections. It runs in the Electron main process, next to the event
  server and the database. Team edits reach it as validated commands.
- **Simulation** (`packages/core/behavior`) turns events into character behavior. It is pure
  logic and runs in the renderer, where it is advanced once per frame.
- **OfficeCanvas** is the only code that touches PixiJS objects. It is given character views and
  layout data; integrations can only influence the game by producing events.

`packages/core` has no DOM, Electron, PixiJS or Node dependency, so the same engine and
simulation run in unit tests.

## Workspace packages are consumed as TypeScript source

Packages export their `index.ts` directly. Vite, Vitest and esbuild compile them on the fly, so
there is no per-package build step or stale build output.

## The engine lives in the main process

The event server must accept events whether or not a window is open, and discovered agents
change the office, so the model cannot live in the renderer. The renderer mirrors the engine's
state: the main process pushes state and events in batches every 30 ms (state first, so a new
agent is known before its events arrive) and only includes the office when the layout changed.

## Deviations from the specification's data model

- `AgentEventType` adds `turn.completed` and `task.created`. Section 8.1 maps Claude Code's
  `Stop` and `TaskCreated` hooks to them, but section 5.5 does not list them.
- `AgentAction` adds `waiting`, which section 7.2 uses but section 5.3 does not list.
- `Room` adds `door` and `locked`; `Office` adds `desks` and `furniture`. Generation, collision
  and rendering need them.
- `Agent` adds `discovered` for agents registered from observed activity instead of by the user.
- `AgentConnection` adds `interactionCount`. `reports_to` is never stored: the hierarchy is
  configuration (`parentAgentId`), and stored connections are only what was observed at runtime.
- `Task` and `Settings` are new types.
- `packages/storage` and `services/mcp-server` are not in the specified directory tree.

## Office generation

- One room per role category that has agents, plus one meeting room. A work room holds at most
  eight desks; a larger group is split into `room-<category>`, `room-<category>-2`, and so on.
- Work rooms are built from 3x3-tile desk stations (aisle row, seat row, desk row), which makes
  every seat reachable by construction. Each room has a spare desk until it reaches eight.
- A fresh layout places rooms on a near-square grid with a two-tile corridor between all rooms
  and around the office. All floor outside rooms is corridor, so the corridors are connected.
- An incremental update keeps every room that still has enough desks exactly as it is, including
  who sits where. Agents stay in their room; newcomers take free desks, then rooms that can
  still grow, then a new room. Priority when space is contested: locked rooms, unchanged rooms,
  resized rooms, new rooms.
- "Regenerate office" lays everything out again but keeps locked rooms. Dragging a room in edit
  mode locks it.
- `validateOffice` re-checks every layout (overlap, bounds, one desk per agent, reachability of
  all doors and seats). Manual moves that fail it are refused.

## Agents

- An imported agent has status `unknown` rather than `idle`: nothing has been observed about it.
  After a restart every status is reset the same way, because the last run's state is stale.
- An event for an unknown agent id registers a **discovered** agent. Discovered agents survive a
  re-import of the configured team and are removed after they have been offline for a while
  (two minutes by default), so finished sessions and subagents do not pile up.
- Every Claude Code session is its own agent (`claude-<session id prefix>`); a subagent is a
  report of its session's agent. Sessions are never merged.

## Behavior

- Each character has a queue of activities with a priority, a minimum and a maximum duration.
  A running animation is never cut short before its minimum. Repeats of the same routine action
  extend the running one instead of queueing. A failure or completion discards queued routine
  animations so it is shown promptly, and is itself never dropped.
- The state machine (`behavior/fsm.ts`) follows the specified diagram, with `talking` added for
  visits and meetings. Reading, typing, searching and running a command are actions inside
  `working`, not states.
- When no activity is running, what a character does follows its agent's status (a waiting
  agent keeps waiting). The engine and the simulation use the same status reducer.
- Movement is A* on the office's walk grid. A character waits briefly for an occupied tile, then
  passes, so two characters can never deadlock. Without a route a character appears at its
  goal rather than getting stuck.
- A message to several agents is a meeting: everyone walks to the meeting room and the meeting
  starts when all have arrived.
- Mock events go through the same gateway as real ones and are marked `simulated`.

## Local event server

- Listens on `127.0.0.1` only. Every request needs the per-launch token; requests whose Host
  header is not the loopback address are refused, which blocks DNS rebinding from a web page.
- Request bodies are limited to 64 KB and must be JSON. Errors never include internal details.
- The token and port are written to `~/.agent-office/connection.json`, which the hook script,
  the VS Code extension and the MCP server read on every request. A restart of Agent Office
  therefore needs no reconfiguration anywhere.
- `/stream` replays stored events from `?since=` so a reconnecting client can catch up.

## Claude Code integration

- Hook names and input fields were checked against https://code.claude.com/docs/en/hooks.
  The adapter treats every field except the event name and session id as optional.
- The hook is registered as a shell-form command (`node "<script>"`) with `async: true` and a
  five-second timeout. Shell form works on every Claude Code version; exec form (`args`) is used
  only for paths a shell would reinterpret.
- The hook script reduces the input to a whitelist of fields before it leaves the Claude Code
  process, so prompts, tool output and file contents never reach Agent Office at all.
- `prompt_id` is used as the task id of a turn, which ties `UserPromptSubmit`, the turn's tool
  calls and `Stop` together without inventing an id.
- `StopFailure` is mapped to `task.failed` in addition to the hooks listed in the specification.
- Deliveries are deduplicated by `tool_use_id` where there is one; hooks that can legitimately
  repeat are only deduplicated for 1.5 seconds.

## VS Code and Copilot

- Only stable VS Code APIs are used. The proposed chat-session APIs are not.
- Workspace events carry no agent and are labelled `unattributed`. The adapter discards an agent
  id on such a report even if one is supplied.
- Attributed events come only from the MCP reporting tools, where an agent names itself. They are
  labelled `reported`.
- The MCP server implements the stdio transport directly (about 200 lines, no dependencies), so
  it can be shipped as a single script inside the extension.

## Persistence

- SQLite through Node's built-in `node:sqlite`. Native SQLite modules must be rebuilt against
  Electron's ABI, which is fragile on Windows. The module is loaded with
  `process.getBuiltinModule` so bundlers never try to resolve it.
- Events are appended as they arrive. The team, office, sessions, tasks and connections are
  written on structural changes and otherwise every two seconds while something changed.
- If the database cannot be opened, the app runs on in-memory storage and says so.
- The schema is migrated in place (`discovered` column added to databases from the first
  release).

## Privacy

- Payloads are sanitized in the engine, whatever the source: only flat values are kept, strings
  are shortened and redacted (API keys, tokens, passwords in assignments and flags, bearer
  headers, URL credentials, private keys).
- With "Store event details" off, only structural fields (tool name, agent ids, event kind) are
  stored.

## Artwork is behind `SpriteAtlas`

The game asks an atlas for sprites by meaning. `createPlaceholderAtlas` draws temporary pixel
art in code. Real sprite sheets can replace it by implementing the same interface.

## Security of the desktop shell

- The window runs with `contextIsolation`, `sandbox` and no Node integration. The preload script
  exposes a small typed API; the main process validates every command with Zod and only accepts
  IPC from its own window.
- The packaged renderer has a strict Content Security Policy without `unsafe-eval`; PixiJS runs
  with its `pixi.js/unsafe-eval` shim for that reason. The dev server omits the policy because
  hot reload needs inline scripts.

## Measured against the performance targets

Measured by the end-to-end tests on the development machine:

| Target | Measured |
| --- | --- |
| 30 concurrent characters | 60 FPS with 30 characters and mock activity running |
| Event-to-display under 300 ms | 45 to 92 ms from HTTP request to the simulation applying the event |
| Office generation under 1 second | Asserted in unit tests for 30 agents |
| Restore under 3 seconds | About 1.9 s from window creation to all 30 characters on screen |
