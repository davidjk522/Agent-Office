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

## The working floor (locks, checks, reviews, interior)

- `packages/core/workfloor.ts` holds pure reducers shared by the engine and the replay: file
  locks and the last build/test run are derived from the same tool events as everything else,
  read before the payload is redacted, so they also work with event details off (the paths
  and the command then exist in memory only and are left out of snapshots).
- A lock lasts from an edit tool's start to its end, as specified; the tape lingers 1.5 s in
  the renderer so that a millisecond edit can be seen. The engine derives
  `file.lock.contended` and `file.lock.released` itself and delivers them after the event that
  caused them. Nothing is emitted for an uncontended edit: one event per edit would only
  double the feed. A lock whose end is never reported expires after ten minutes.
- Holding an edit back is only possible where a permission request exists to hold: Claude Code
  sessions the app runs, in ask mode. The request is simply not surfaced until the file is free.
  Observed sessions and "edit without asking" sessions are shown, not stopped.
- A reviewer's verdict is inferred only from a finished check run by an agent whose role
  classifies as review or testing, and is stored with `confidence: "inferred"`. The author is
  whoever last handed work to that agent; without a handoff there is no author and no guess.
- Counts on the conveyor are line counts of pass/fail markers in the run's output. Hooks send
  the two integers, not the output. Without output the conveyor still shows running, passed or
  failed from the exit status, with zero boxes.
- "Run again here" spawns the stored command through a shell in the connected project (or the
  worktree of the agent that ran it). It refuses when no project is connected, and the command
  sent by the window must equal the one in the engine, so only what the user was shown can run.
- The interior is a scan, not events: `surveyProject` looks for known build files and counts
  `TODO`/`FIXME` as whole words with `git grep` over tracked files (no repository, no count,
  cleanliness "NORMAL"). It reruns when HEAD or a build file's modification time changes.
  Props and dirt are drawn as an overlay, not furniture, so they never touch the saved layout.

## GitHub mailbox

- Mail exists only because `gh` listed it, and assigning records only "given to agent X". The
  brief is always shown and editable before sending, and the dialog states the delivery route;
  if the agent's capability changes in between, the send is refused rather than rerouted.
- GitHub text is treated as untrusted: secrets are redacted, hidden HTML comments removed, and
  `@word` wrapped in a code span so `CLAUDE.md` cannot import a file from it.
- Read and assigned state is kept for the connected project only. With event details off, only
  ids and that state are saved, not the mail's text.

## Custom looks from a photo

- Custom looks are parameters, not images. `appearance.custom` (skin, hair, hair style, shirt,
  trousers) feeds the same procedural painter as the eight built-in looks, so a custom character
  has the same size, directions and walk frames, and textures are cached per distinct look.
- There is no face detection: the user marks the face and colors are measured at fixed places
  around it, each as the dominant cluster of its region. A part that cannot be measured is
  reported and left unchanged rather than guessed. The photo never leaves the renderer.
- SQLite schema version 6 adds `agents.custom_look`.

## Floors (one per project)

- There is one engine. A floor is a record inside it holding what belongs to one project:
  office layout, characters, worktrees, interior, last check, rack. Agents, signals, locks and
  bugs stay global, with a map from agent to floor, so nothing about an agent is lost when it
  changes floors and commands, approvals and statistics work across the building.
- `getState()` returns the floor on show plus `floor`, `floors` and `agentFloors`; the renderer
  gives the simulation and the canvas only that floor's agents. Events are stamped with
  `floorNumber` (omitted on floor 1, so existing data reads as floor 1) and the renderer acts
  out only the events of the floor on show.
- An agent is placed by its workspace folder: the deepest matching project root or worktree
  wins. `engine.view(n)` is a facade bound to one floor, and `Building` gives every floor its
  own `ProjectBridge`, `Mailbox` and `BriefingService` on that facade with cache keys prefixed
  `floor<n>:`. Those services therefore did not have to learn about floors.
- Floor 1 is still the office saved in the snapshot tables; the other floors' layouts are
  kept in the cache entry `floors`. Offices are regenerated only when somebody changed floors
  or a floor has no layout yet, so a restart does not move the layout version.
- The alarm is derived, not stored: an approval waiting, a worktree in conflict or an agent in
  the error state on that floor. The elevator shows it only for floors that are not on show.
- SQLite schema version 7 adds `floor_number` to `agent_events` and `office_snapshots`, and the
  `daily_briefings` table.

## Rack, onboarding, bugs and briefing

- All four are pure reducers over the same events (`rack.ts`, `onboarding.ts`, `bugs.ts`) or a
  report built from stored events and Git (`electron/briefing.ts`); the replay runs the same
  reducers over stored events.
- Progress is parsed where the output already is (the hook, the app's own Claude runner, the
  office-run check). Only a percentage and a label built from a fixed vocabulary of metric
  names cross that boundary, and the engine re-parses any label it is sent, so a source cannot
  use it to pass free text into the event log.
- Hardware is measured by the desktop app (`os.cpus()` deltas, `nvidia-smi`) and is the same
  on every floor. While nothing runs, changes under five points are not pushed to the window.
- Onboarding judges only sessions whose start was seen and that are not resumed, and counts a
  document when its read succeeded. The spec's warning is a sign and a Feed line; nothing is
  blocked.
- A bug's identity is agent plus normalized first error line; it is resolved by a successful
  run of the same command, never by an unrelated success. Simulated events create none. The
  helper for a bug that came back three times is a reviewer, else a manager, on the same floor.
- The briefing's working time is the engine's observed time per day, kept in a small ledger so
  that agents removed before the report still appear. Nothing in it is estimated; what was not
  observed is written as not observed. The "report on the user's desk" of the spec is a sheet
  at the time clock, since the user has no desk in the office.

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

## Claude Code sessions run by the app

- `ClaudeRunner` (main process) starts the installed CLI with `-p --input-format stream-json
  --output-format stream-json`, one process per character, in a folder chosen through the
  native dialog. The app does not bundle Claude Code or handle credentials: the CLI uses the
  account it is signed in to. The message shapes were captured from Claude Code 2.1.314.
- What the CLI prints becomes ordinary events under the character's own id (source
  `claude-code`), so every existing view works unchanged. A `Task` call gets a temporary
  character reporting to it.
- Control goes the other way through the existing command queue: the runner polls it like any
  external agent, which is also how the character gains its capabilities. So a command is
  still only `completed` when Claude Code's own result says so, and the lounge animation still
  waits for the process to be suspended. `adapterFor` lets a session the app runs take
  commands even when the character's source is `claude-code`.
- One message is given to the CLI at a time; the rest wait in the runner by priority. That
  keeps one result per request, which the CLI does not guarantee for messages sent mid-turn.
- Permission requests (`--permission-prompt-tool stdio`) become `approval.required` with a real
  answer. A rejected or interrupted tool call is closed as `skipped`, not as a failure: the
  user saying no is not an error. Tool calls of these sessions are marked `gated`, so they do
  not also raise the observe-only risk warning.
- The session's hooks would report it a second time as a discovered stranger. They are skipped
  through `AGENT_OFFICE_MANAGED` in the hook script and, for an older installed script, by
  session id in the host.
- The conversation is held in memory in the main process and pushed to the window; it is not
  written to the database. Pause uses the same child-only suspend as the terminal launcher.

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
- With "Store event details" off, new event payloads retain structural fields and numeric
  telemetry, not command text, stack traces or messages. Connected project paths and office
  configuration are separate local state. With details enabled, project snapshots deliberately
  include unredacted `CLAUDE.md` and bounded, filtered diffs. Disconnecting is not deletion.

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
| Event-to-display under 300 ms | 41 to 119 ms from HTTP request to the simulation applying the event |
| Office generation under 1 second | Asserted in unit tests for 30 agents |
| Restore under 3 seconds | 1.9 to 2.2 s from window creation to all 30 characters on screen; 3.3 to 4.3 s when the machine was busy with other work |

## Direct character control

A move order lives only in the simulation. It is an activity like any other, marked as the
user's, so it uses the same pathfinding and collision rules, and it ends when the agent's next
event arrives or after 45 seconds. The engine never hears about it, which is what keeps a
character's position separate from its agent's state.

## Construction

- Edits are pure functions in `office/editOffice.ts`. Build mode previews an edit by running the
  same function the engine will apply, so a green preview is always accepted.
- Every edit is checked by `validateOffice`, which is what stops furniture from cutting a desk
  or a doorway off.
- The specification's `LayoutMetadata` is derived rather than stored three times: a room has
  `locked` and `userModified`, a piece of furniture has `userPlaced`, and `layoutMetadata()`
  turns either into `{ generated, userModified, locked }`.
- Any edit in a room locks it. A locked room is never rebuilt by the generator: it keeps its
  position, size and contents, and a team that outgrows it gets another room instead. This is
  stricter than before, when a lock only kept the position.
- A desk is a workstation (desk, chair and seat). Placing one adds real capacity that the
  generator fills; one that an agent sits at cannot be removed.
- Changing a room's kind gives it a new id, because ids encode the kind; the agents in it are
  recorded in `Office.assignments` so the generator does not move them back by role.
- Furniture has to be inside a room. Free-standing corridor furniture would need its own
  ownership rules for regeneration.

## Agent commands

- `AgentControlAdapter` is the contract; each source has one. Claude Code's reports every
  capability as false, because hooks are one-way and the first specification forbids
  intercepting or changing what Claude Code does.
- For custom and MCP agents, commands wait in a queue the agent polls. Polling doubles as the
  capability declaration, so an agent that never asks has no capabilities and the UI disables
  the commands with that reason. A listener that stops polling for 90 seconds stops counting.
- A command's status only moves on what the agent reports. It is `requested` when sent, fails if
  not picked up within a minute, and nothing in Agent Office sets `accepted` or `completed`.
- Assigning a task does not animate anything. The character reacts when the agent's own events
  arrive, which is the same path as any other activity.
- Priority can be changed and a task withdrawn only before the agent has picked it up; after
  that Agent Office has no way to enforce either.
- An observed tool warning never authorizes a command. An explicit approval request needs an
  active listener and a matching request ID. Superseded decisions are withdrawn before pickup.
  Only completed acknowledgments generate the corresponding approval or pause/resume transition.
  The managed launcher owns its direct child, not an arbitrary PID received in an event.

## Project bridge, history and widgets

- The native folder picker is the boundary for shared context and local Git inspection. It is
  independent of per-character instruction links. Both editors use the same guarded temporary
  file replacement. Git is invoked without a shell. Worktree lookup uses the longest matching
  directory, retaining Windows path aliases. Only a workspace match supplies an agent's HEAD.
- SQLite schema v5 extends `agent_events` instead of duplicating the event log. `office_snapshots`
  stores engine state and optional instruction text, hash and diff. Commit markers retrieve the
  latest matching snapshot at or before the event; simulation and telemetry replay independently
  of incoming live updates. Animation positions are reconstructed, not screen recordings.
- Context and spending come from reports, not workload. The daily meter adds deltas per source,
  session and agent. Neither visual power saving nor character movement can stop execution.
- The ambient BrowserWindow gets a display-only projection, not a second engine or command
  connection. Widget clicks return to live mode in the main window. Web Audio is opt-in;
  Windows quiet detection uses local indicators only and does not record audio.

## Workload

- Computed in the engine by `WorkloadTracker` from start and end events: tasks and tool calls
  that have started and not ended. Time is not an input, so a long task does not look heavier.
- `confidence` is `unknown` until an agent's first event, `estimated` once something had to be
  assumed (an event without an id, a tool call whose end never arrived and timed out), and
  `observed` otherwise.
- History is sampled when the value changes (at most every 15 seconds) and otherwise every five
  minutes, and pruned with the events.

## Environment

- `ClockService` is the only code that reads the time for the environment; lighting, the HUD and
  the renderer get a clock from it. It can be given a time and a timezone, which is how the
  tests cover timezone changes and how other times of day are previewed.
- Lighting is a pure function of the clock and the weather. Each phase begins at a keyframe and
  blends into the next, so values never jump; a test checks every boundary and midnight.
- The renderer draws lighting with flat overlays (ground color, window tint, a darkness layer
  with the lit rooms cut out, lamp and monitor glow), redrawn only when the state changes.
  Weather particles are drawn outside the building only.
- Weather is fetched in the main process on a timer, never from the render loop. It is off until
  the user sets a place, because it is the one thing that leaves the machine. Failures keep the
  cached result and are shown; with nothing cached the weather is `unknown`, not a guess.
- Office activity and time metrics are computed from agent status and workload. The clock is not
  an input to either, and nothing in the environment code can write to the engine. A weekend
  only affects whether the lamps of an empty office are on.
- `AGENT_OFFICE_WEATHER_URL` redirects weather requests; the end-to-end tests use it to run
  against a local stand-in.
- Layers drawn above the characters have `eventMode = "none"`. Under an interactive stage,
  PixiJS lets any object on top take a click, and the darkness layer covers the whole office at
  night; this was found by running the tests at night.

## Character concepts

- A concept changes only what the atlas draws for a `characterId`. Agents store nothing new, so
  switching back is lossless and every agent, discovered ones included, has a character in each.
- Concepts live in `character-concepts.json`, not in the engine settings: settings are copied into
  every state push and every stored snapshot, and sprites would bloat both.
- Characters from a picture are made locally with plain image processing (background flood fill
  from the edge, connected figures, reduced colors), not by a model: it is free, works offline and
  keeps pictures on the machine. The cost is that other views are derived from the front.
- Sprites are indexed pixels in text, so they can be validated strictly and drawn synchronously
  by the same paint function as the rest of the art. They are 32x48, twice the office's density,
  because faces are not recognizable at 16x24.
