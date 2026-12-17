# Agent Office

A desktop app that turns an AI agent team into an automatically generated 2D pixel-art office and
shows what the agents are doing. Every agent is a character with its own desk; rooms are created
from the agents' roles; events from real agent runs make the characters type, read, run
commands, walk over to each other, debug and celebrate.

Everything runs and stays on your computer.

## Run it

Requires Node.js 22.13 or newer.

```sh
npm install
npm run dev        # Vite dev server + Electron, with hot reload
```

To run the production build instead:

```sh
npm run build
npm start
```

In the app, use **Create character**, **Team > Sample team**, or import your own JSON (`examples/sample-team.json`
shows the format). Drag to pan, scroll to zoom, click a character to inspect it. To see the
office move without connecting anything, use **Setup > Start mock activity**.

## Running Claude Code from the app

A character can do real work without a terminal: the app starts Claude Code itself and you talk
to it in the **Agent** tab. Claude Code has to be installed on this computer and signed in (run
`claude` once in a terminal to do that); the app uses that installation and that account.

1. Click a character, then **Choose folder…** in the **Claude Code** section and pick the folder
   it should work in. A connected project (Setup) is offered by default. Claude Code can read
   and change files there, so only choose a folder you trust.
2. Choose **Ask before edits and commands** (the default) or **Edit files without asking**, and
   click **Start Claude Code**. The character walks in and sits down.
3. Type what you want and press Enter (Shift+Enter for a new line). Claude Code's replies and the
   tools it uses appear in the conversation, and the character acts them out. Messages sent
   while a turn is running wait their turn; **Stop turn** interrupts the current one.
4. When Claude Code needs permission, the character shows an orange **!** and the panel offers
   **Review request**: approve, reject, or send it back with different instructions. Nothing is
   written or run until you answer.
5. **End session** closes Claude Code; the character leaves the office. **Continue last
   conversation** picks the same conversation up again later.

For these sessions the rest of the office is real, not decoration: dragging the character onto a
sofa suspends the Claude Code process and dragging it back to its desk resumes it, **Send
/compact** compacts the conversation, and the paper piles, the coffee machine and the daily
budget follow what Claude Code reports. The dollar amount is what the turns would cost at API
prices; a Claude subscription is not billed per turn. The character's role and mission are given
to Claude Code as part of its instructions, and it reads the folder's `CLAUDE.md` as usual.

Each running character is one Claude Code process, using your account's usage like a terminal
session would. The conversation text is kept in memory only, until the app closes. Set
`AGENT_OFFICE_CLAUDE_PATH` if Claude Code is installed somewhere unusual, and
`AGENT_OFFICE_CLAUDE_MODEL` to start sessions with a specific model.

## What is in the app

| Tab | What it does |
| --- | --- |
| Team | Import a team from JSON, add, edit and remove agents, pick each agent's character and shirt color |
| Agent | The selected agent: run Claude Code and talk to it, status, workload with history, time spent working, waiting and idle, commands, connected agents, sessions, recent events |
| Feed | Every event, newest first, filtered by agent, type or text; a Collaboration view of tasks, delegations and connections; Replay |
| Office | Build mode (furniture, rooms, walls), regenerate or reset the layout, lock rooms |
| Stats | Company workload and per-agent numbers from the stored event history |
| Setup | Project, whiteboard, budget, widgets and sound, event server, Claude Code hooks, weather, mock activity, workload, privacy and retention |

The bar at the top shows the local time and date, the weather, how busy the office is and how
many agents are working.

In the office, the **Activity** toggle draws delegation and messages as animated links while they
happen; **Hierarchy** draws who reports to whom as thin grey lines; **Workload** shows each
agent's workload bar above its character.

## Playing the office

- **Select** a character with a click; Shift-click or Shift-drag a box to select several.
- **Right-click the floor** to walk the selected characters there. They go back to their desks
  when their agents do something, or after a while. Moving a character is only how it is drawn:
  it never changes what the agent is doing.
- **Right-click a character** for its menu: edit, remove, details, commands, activity history.
- **Build mode** (Office tab): place, move, rotate (R) and remove (Del) furniture, drag a room to
  move it, drag a wall to resize it, drag a rectangle to build a new room, change a room's kind
  and assign agents to rooms. Invalid placements are shown in red with the reason. Everything
  you build is saved as you go and kept when the office is regenerated; **Reset to automatic
  layout** discards it.

## Character studio and project instructions

1. Click **Create character** in an empty office or **Team > Add agent**. Pick an appearance,
   turn the preview, try walking, choose a shirt color or shuffle the look. Give the character
   a name and a role. Keep the generated ID or enter the ID your integration uses.
2. In **Mission**, describe the job in your own language (up to 4,000 characters).
   Saving now keeps it in the office. Click a character to see its mission in the Agent tab.
3. To publish instructions, click **Link CLAUDE.md** and select the project's root folder.
   **Draft with AI & review** uses a local [Ollama](https://ollama.com) chat model. Install
   Ollama, start it and download a model first (for example `ollama pull qwen3:4b`).
   Alternatively, **Use my words** copies your text without calling any model.
4. Review or edit the draft, then click **Add agent** or **Save agent**. The app creates
   `CLAUDE.md` if missing, or updates just the section marked with this agent's ID.
   The instructions apply when acting as that agent. This does not start a process, register
   a Claude subagent or send a command to a running session.

**Look from a photo.** In the studio, under the shirt colors, choose a photo of a person, fit
the square to the face (drag it, drag its corner, or use the sliders) and click **Create look
from photo**. Skin, hair and shirt colors and the hair length are measured from the photo and
drawn as a character in the office style; each part says whether it could be read, and you can
adjust every color and the hair style afterwards. Choosing one of the eight built-in characters
discards the custom look. The photo is read inside the app window only: it is never uploaded,
written to disk or stored. Only the resulting colors and hair style are saved with the agent.
Hats read as hair, and hair length is an estimate; glasses and beards are not read.

**Character concept.** In **Team > Character concept** you choose what every character is drawn as:

- **Classic**: the original office people, including looks made from a photo.
- **Claude mode**: eight variations of a small Claude creature with their own shade and outfit.
  An agent's color recolors the outfit.
- **Your own**: click **New from picture…**, choose a picture with one or more characters and give
  the concept a name, for example "Chiikawa mode". The background is removed, each character is
  redrawn as a small sprite, and the side, back and walking views are made from the front. If one is
  missing or stuck to its neighbour, drag a box around it. You can add several pictures; a concept
  holds up to eight characters and a smaller cast repeats.

Open **Edit** on an agent to choose which member of the cast it is. That choice is one of eight
slots shared by all concepts, so it also changes which Classic or Claude character the agent is.
Looks made from a photo are kept while another concept shows. No character art from other works comes
with the app; use pictures you have the right to use.

**Edit** reopens the character and its saved draft. Changing the role or mission requires
reviewing a new draft. Saving a discovered character makes it a permanent roster member.
**Remove** asks for confirmation and offers to keep the instructions. Unlinking leaves the
file unchanged. If someone edited a managed section by hand, the app refuses to overwrite it.
Keep manual instructions outside the markers. Bulk imports and integration events never
publish to project files.

## Shared project and time capsule

1. Choose **Setup > Connect project…** and select a trusted local folder. This is independent
   of character links. Click the meeting-room whiteboard or **Setup > Whiteboard** to edit shared
   Markdown. Saving replaces only the section between `<!-- AGENT_OFFICE_SHARED_CONTEXT_START -->`
   and `<!-- AGENT_OFFICE_SHARED_CONTEXT_END -->` in the selected root's `CLAUDE.md`. It appends
   the section if absent and refuses stale or malformed edits. Agents must read the file to see changes.
2. With Git on PATH, the app checks worktrees every five seconds or on **Refresh Git**. Report
   the absolute workspace path in `payload.workspace` (standalone MCP: `AGENT_OFFICE_WORKSPACE`).
   Characters share a branch room, with overflow after eight desks. Manual room assignments take
   precedence. Conflicts flash red; detected merges send participants to celebrate.
3. Click a recipient's desk for the last handoff summary and available working-tree `git diff --stat`.
   Handoffs come from messages, new entries in the root's `tasks.json` array, e.g.
   `[{"fromAgentId":"dev","toAgentId":"qa","summary":"Check login"}]`, or a different agent starting
   within ten seconds of a stop on the same branch. The last case is labeled **inferred**.
4. Open **Feed > Replay** and click a diamond to restore the recorded team and office and compare
   the captured instructions with that commit's diff. Change speed or choose **Back to live**.
   The app samples the connected project at connection, every five minutes and on new observed
   commits. This is a local observation history, not a Git checkout. An ordinary timeline seek
   uses the current team and layout. Replay does not issue commands or write to the repository.

**Setup > Disconnect project** stops scanning; it does not erase history or unlink characters.
Git tracking starts at the current HEAD, follows first-parent advances (up to 100 per scan) and
does not reconstruct past sessions. If several commits arrive together, their diffs are separate
but the office and working copy of `CLAUDE.md` are sampled at detection time.

## Desks, budgets and ambient mode

- An orange **!** opens a review. Observed risky calls are warnings, not a permission gate.
  Only an interactive request can be approved (**Y**), rejected (**N**) or retried with revised
  instructions. For hooks, use the VS Code terminal button with the extension installed.
- Click a desk or crumpled paper for reported context, session totals, error and stack details.
  Papers pile up at 50% context; at 80% characters sweat and capable listeners can receive
  `/compact`. Supply `resource.updated` events or the MCP `reportUsage` tool with measured
  `contextUsageRatio` (0–1), `tokensUsedSession` and/or `estimatedCostUsd`. Use one stable
  session ID per set of cumulative counters. Missing measurements are unknown, not estimated.
- Set **Setup > Daily budget** or click a coffee machine. Hover for today's reported usage.
  At 70% the gauge warns; above 90% the office dims and offers a temporary increase or an
  explicit pause for supported agents. It never enforces a billing cap or auto-pauses work.
- Build unlocks a gold keyboard for a detected `Merge pull request #…` commit, a safety sign
  for 20 consecutive successful tools and a monstera for 100 distinct observed commits.
  Progress is local; unlocked items are also written to `unlocked_items.json` in user data.
- In **Setup > Ambient mode**, select a 600 × 120 strip or a 180 × 180 focus desk. The widget
  stays above other windows and passes clicks through outside character and review controls.
  Optional sound uses synthesized weather, night ambience, typing and cues. Windows auto-mute
  checks microphone-use indicators and foreground fullscreen geometry, not audio or window
  contents. It can mute for any app, not just meetings, and is unavailable on other platforms.

## The working floor

- **File locks.** While an agent edits a file, its desk is taped off in yellow with the file's
  name. If another agent starts editing the same file before the first has finished, it walks
  over and waits at the tape, and the Feed says who is waiting for whom. For Claude Code
  sessions the app runs in **Ask before edits and commands** mode this is more than a picture:
  the second agent's edit is held back and only offered for approval once the first is done, so
  the two cannot overwrite each other. Agents that are only observed (hooks, VS Code) cannot be
  held; for them the tape and the queue show a collision that is really happening.
- **Review stamps.** When a reviewer or tester finishes a build, test or lint run, a green
  check or a red cross is stamped on its desk; a pass is cheered, a rejection sends the author
  back to work. A small stamp stays on both desks: click the desk for the verdict, the command
  and the pass/fail counts. A verdict derived this way is marked **inferred**. Agents can also
  report one themselves (`review.completed` events, or the MCP tool `reportReview` with
  `verdict`, `toAgentId`, `summary` and `reasons`).
- **Build conveyor.** A build, test or lint command (`npm test`, `pytest`, `cargo build`, `tsc`,
  `gradle`, ...) starts the conveyor in the meeting room and a chip in the top bar: boxes ride
  the belt while it runs, passed and failed results stack up beside it, and the lamp turns green
  or red. Click the conveyor or the chip to see the command and, with a project connected,
  **Run again here**: that starts exactly that command on this computer in the project folder,
  without any agent and without using tokens. Offices laid out before this version get the
  conveyor from **Office > Reset to automatic layout**, or from Build mode under Decorations.
- **Interior.** With a project connected, the office reflects it: a potted snake on the desks
  for Python, a crab for Rust, shipping containers outside for Docker, a GPU rack for PyTorch.
  The TODO and FIXME notes in the project's tracked files decide how clean the office is: fewer
  than 10 sparkles, 10 to 29 gathers dust, 30 or more grows cobwebs. When a commit removes five
  or more of them, the agents on that branch sweep up. **Setup** shows the numbers. The project
  is read again when it is connected, after a commit and when its build files change.

Pass and fail counts come from the output of the run. Claude Code hooks count the matching
lines themselves and send only the two numbers, never the output; reinstall the hooks
(**Setup > Install hooks**) to get counts from sessions started in a terminal.

## GitHub mailbox

With a project connected, Agent Office lists its open issues and the pull requests waiting for
your review, using the `gh` CLI in that folder (on connect, every two minutes, and on Refresh).
New mail makes an envelope hop above the mailbox by the office entrance and is counted on
**Mail** in the top bar; both open the mailbox. Drag a card onto a character, or use
**Assign to…**, edit the brief and send it. It goes to the agent as a task if the agent takes
tasks (a Claude Code session the app runs, or an agent that polls); otherwise it is added to the
shared whiteboard in the project's `CLAUDE.md`, which only helps agents that read that file. An
item is only ever marked as assigned, never as worked on.

`gh` must be installed and signed in (`gh auth login`), and the project must have a GitHub
remote; otherwise the mailbox says which of these is missing and stays empty. Nothing leaves
your computer except what `gh` itself sends to GitHub. **Draft with local AI** sends only the
item's title, labels and shortened text to Ollama on 127.0.0.1. Set `AGENT_OFFICE_GH_PATH` if
`gh` is installed somewhere unusual.

## Building and floors

Each project gets a floor of its own. The elevator panel on the left of the office shows the
floor on show and has a button per floor; **+** asks for a project folder and opens the next
floor for it (up to nine), and **Setup > Building** lists and removes floors. `Ctrl`/`Cmd` +
`1` to `9` rides to a floor. Every floor has its own rooms and layout, Git worktree rooms,
whiteboard, mailbox, conveyor, server rack and daily briefing.

Agents are placed by where they work: a session whose folder is inside a floor's project (or
one of its worktrees) appears on that floor, and moves when it starts working in another one.
Agents that belong to no project, and the characters you create, are on the floor you are
looking at; the Agent tab can move one by hand. Selecting an agent in the Team list takes you
to its floor.

Everything keeps running on the floors you are not looking at. When one of them has an
approval waiting, a merge conflict or an agent in an error state, its button shows a blinking
red light. Replays and snapshots show the floor they belong to. Removing a floor disconnects
its project and brings its agents down to floor 1; a project can be on one floor only.

## Server rack and board

The server racks light up while an agent runs a training, evaluation, benchmark, build or test
command (`python train.py`, `pytest --benchmark`, `cargo bench`, `npm test`, ...), and the
board on the top wall shows how far the run is and its latest metrics when its output reports
them: a tqdm bar (`45%|████▌ |`) or a single counter such as `Epoch 3/10`, and values such as
`Loss: 0.042 | Acc: 94.2%`. Click a rack or the board for the details. A check started with
**Run again here** is followed live; for agents the progress is read when the command ends,
unless the agent reports it itself with a `telemetry.updated` event (`running`, `command`,
`progressPercent`, `liveMetricLabel`).

CPU use is measured on this computer every two seconds, GPU and VRAM use through `nvidia-smi`
when it is installed. Above 85 % CPU or VRAM the racks show a spinning fan and heat. What is
not measured is shown as "not measured". Only a percentage and a label made of metric names
and numbers are kept from a run's output; other text in a reported label is dropped.

## Onboarding and bugs

- **Onboarding.** A new session's character goes to a bookshelf first. Reading two of the
  project's key documents (`CLAUDE.md`, `AGENTS.md`, a README, files under `docs`, core
  configuration such as `package.json`) earns a badge and sends it to its desk. Editing a file
  before that puts a yellow warning sign over its head, and the Feed and the desk say so. A
  resumed session and one whose start was not seen are not judged.
- **Bugs.** A failed tool run puts a small creature beside the agent's chair, sorted by the
  error text: a blue gear for syntax, type and compile errors, a red radio bug for network
  trouble, a purple slime for running out of memory, a green beetle for the rest. The same
  error again makes it bigger; at three a reviewer or lead on the same floor walks over to
  debug together. Click the creature for the command and the last failures. It bursts when the
  agent runs the same command successfully. Bugs are kept in memory only.

## Daily briefing

The time clock by the entrance and **Briefing** in the top bar open the day's report for the
floor on show: the day's commits and merged pull requests, the five most edited files, what
each agent was observed doing (working time, tool calls, tasks, reported tokens and cost), the
bugs still open and the TODO and FIXME notes left. It is written when you ask for it, at a
daily time set in **Setup**, and 15 minutes after the day's last agent session ended; one that
was written on its own waits at the time clock as a sheet of paper. **Copy Markdown** copies
it, **Save to DAILY_LOG.md** puts it into that file in the connected project, replacing the
same day's earlier report and leaving the rest of the file alone.

## Workload

Each agent's workload is `running tasks x 30 + running tool calls x 10 + waiting tasks x 5`,
capped at 100, computed from the start and end events Agent Office has observed. The weights
and the level thresholds can be changed in Setup. It is an estimate of activity, not a
measurement of CPU, memory, tokens or difficulty, and it does not grow with time. An agent
nothing has been observed about shows **Unknown** rather than 0%.

## Time of day and weather

The office follows the computer's clock: lighting changes continuously from sunrise to night,
and the lamps come on when it is dark. This only changes how the office looks. An agent is
never marked offline because it is night or a weekend; characters arrive and leave only when
their sessions start and end.

Real weather is **off until you set a place** in Setup > Environment. Turning it on sends that
place to [Open-Meteo](https://open-meteo.com) every 30 minutes (configurable) and shows rain,
snow, fog or lightning outside the building. The last result is cached and used when offline.
Open-Meteo needs no API key; its free API is for non-commercial use and its data is licensed
CC BY 4.0.

## Commanding agents

Whether an agent can be given commands depends on how it is connected:

- **Claude Code started by the app** (see [Running Claude Code from the app](#running-claude-code-from-the-app)):
  yes. Tasks, approvals, pause, resume and compact all reach it.
- **Claude Code started in a terminal**: no. Hooks are one-way, so Agent Office can watch that
  session but cannot send it anything. The commands are disabled and say so.
- **Your own agents and MCP agents**: yes, if the agent asks for commands. Agent Office cannot
  push into an agent, so an agent polls, and the poll is also how it declares what it supports:

  ```sh
  # Ask for commands, declaring which kinds this agent can carry out.
  curl -X POST http://127.0.0.1:47821/agents/coder/commands/poll \
    -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
    -d '{ "supports": ["assignTask", "pause", "resume", "joinMeeting"] }'
  # Report what became of a command: accepted, running, completed or failed.
  curl -X POST http://127.0.0.1:47821/commands/<commandId>/status \
    -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
    -d '{ "status": "running" }'
  ```

  MCP agents use the `checkAssignedTasks` and `reportCommandStatus` tools instead.

A command is shown as "sent" until the agent answers, and as failed if nobody picks it up within
a minute. Agent Office never marks a command as done on its own, and a character does not start
working because a task was assigned, only when the agent reports that it did.

Drag a character onto a sofa or coffee machine to request pause and onto its own desk to
request resume. Unlike an ordinary move order, these are real commands. The lounge animation
waits for confirmation. For an executable you explicitly want to manage, run from its workspace:

```sh
npm run build:mcp
node <path-to-agent-office-run.cjs> <unique-agent-id> <executable> [args...]
```

The launcher lives beside the MCP bundle in `services/mcp-server/dist`. It inherits terminal I/O,
listens only for pause/resume and controls only its direct child (not descendants or a supplied
PID). It uses SIGSTOP/SIGCONT on POSIX and a PowerShell child-process helper on Windows.
Use a distinct ID for each launcher. It does not emulate a PTY or inject input into a shell.

## Connecting agents

Agent Office runs a local event server on `127.0.0.1` (port 47821, or a free port if that one
is taken). The port and a per-launch access token are written to
`~/.agent-office/connection.json`; every request needs the token.

### Claude Code

**Setup > Install hooks** adds Agent Office entries to `~/.claude/settings.json` (after backing
it up) without touching your other hooks; **Remove hooks** takes out exactly those entries.
Every Claude Code session then appears as its own character, and subagents appear as its
reports. The hook needs `node` on your PATH. It forwards only a summary of each event (tool
name, file path, command); it never sends prompt text or file contents, prints nothing, always
exits 0 and runs asynchronously, so it cannot block or change what Claude Code does.

### VS Code and GitHub Copilot

`apps/vscode-extension` reports file edits and saves, terminal activity and diagnostics.
VS Code does not say who made a change, so these events are shown as **Unattributed**. See
[its README](apps/vscode-extension/README.md) for what it can and cannot observe.

```sh
npm run build:extension
code --extensionDevelopmentPath=apps/vscode-extension
```

### MCP tools

`services/mcp-server` is an MCP server whose tools let any MCP-capable agent report its own work
(`reportTaskStarted`, `reportTaskCompleted`, `reportDelegation`, `reportUsage`) and receive commands
(`checkAssignedTasks`, `reportCommandStatus`). `requestApproval` takes an agent ID, unique
`requestId`, summary and optional command, file path and diff. Posting is **not consent**.
Poll `checkAssignedTasks` with `supports: "assignTask,resolveApproval,compact"` (only include
implemented kinds). Match `requestId` before acting on `APPROVE`, `REJECT` or `RETRY` with
`overrideInstruction`. Report the outcome by command ID. Only one approval per agent is active.
The VS Code extension registers it automatically. For other clients:

```sh
npm run build:mcp      # creates services/mcp-server/dist/agent-office-mcp.cjs
```

and register `node <path>/agent-office-mcp.cjs` as a stdio MCP server.

### Your own agents

```sh
curl -X POST http://127.0.0.1:47821/events/custom \
  -H "Authorization: Bearer <token from connection.json>" \
  -H "Content-Type: application/json" \
  -d '{ "type": "tool.started", "agentId": "coder", "payload": { "toolName": "Edit", "filePath": "src/auth.ts" } }'
```

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/events/custom` | POST | One event, an array, or `{ "events": [...] }` in Agent Office's own format |
| `/events/claude` | POST | Claude Code hook inputs |
| `/events/copilot` | POST | Reports from the VS Code extension and MCP server |
| `/agents` | GET, POST | List agents; register one |
| `/agents/:id` | DELETE | Remove an agent |
| `/agents/:id/commands/poll` | POST | Fetch the commands waiting for an agent and declare which kinds it supports |
| `/commands/:id/status` | POST | Report what became of a command |
| `/office` | GET | The current office layout |
| `/stream` | WebSocket | Live events; `?since=<ms>` replays what a reconnecting client missed |

An event for an agent id the office does not know yet registers that agent automatically.

## Agent configuration

```json
{
  "agents": [
    { "id": "orchestrator", "name": "Orchestrator", "role": "Manager" },
    {
      "id": "coder",
      "name": "Coding Agent",
      "role": "Developer",
      "jobDescription": "Implement small changes and verify them with focused tests.",
      "parentAgentId": "orchestrator",
      "responsibilities": ["Implementation"],
      "tools": ["Read", "Edit", "Bash"]
    }
  ]
}
```

`id`, `name` and `role` are required. The role decides the room: manager, research, development,
review and testing roles get their own rooms, anything else goes to the General Office, and every
office has a meeting room. A room holds at most eight desks; a larger group gets a second room.

## Checks

```sh
npm run typecheck
npm test           # Vitest: generator, engine, simulation, adapters, server, hook script, storage
npm run test:e2e   # builds, then drives the real Electron app with Playwright
```

## Repository layout

| Path | Purpose |
| --- | --- |
| `packages/shared` | Zod schemas, types and constants shared by every layer |
| `packages/core` | Framework-independent engine: team and office model, event processing, behavior simulation, pathfinding, statistics |
| `packages/adapters` | One adapter per source (`claude-code`, `copilot`, `custom`), plus the Claude Code hook script and installer |
| `packages/storage` | SQLite persistence (Node only) |
| `services/local-event-server` | HTTP and WebSocket server for incoming events |
| `services/mcp-server` | MCP server with the reporting tools |
| `apps/desktop/electron` | Electron main process: hosts the engine, the server and the integrations |
| `apps/desktop/renderer` | React UI and the PixiJS game view (`src/game`) |
| `apps/vscode-extension` | VS Code extension |
| `tests` | Unit tests and the Electron end-to-end tests |
| `website` | The homepage, published to GitHub Pages |
| `assets` | Reserved for real sprite sheets; see `assets/README.md` |

Architecture decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

## Data and privacy

- The team, the office and the event history are stored in `agent-office.sqlite` in the app's
  user-data folder (`%APPDATA%\Agent Office` on Windows). Nothing is sent anywhere, with one
  exception you have to switch on: real weather sends the place you entered to Open-Meteo.
- Character concepts are kept in `character-concepts.json` in the same folder. Pictures are read in
  the window and never uploaded or stored; only the small sprites made from them are.
- Event details (file paths, commands, messages) are shortened and redacted for credentials
  before they are stored. **Setup > Privacy and history** can turn details off entirely, set how
  long events are kept (14 days by default), and delete the stored history.
- Claude hooks do not collect prompt text or file contents. A Claude Code session the app runs
  shows you the whole conversation, but keeps it in memory only; what is stored is the same
  shortened event summary as for any other agent (the start of each message, tool names, paths
  and commands, the proposed change of a permission request). Custom integrations can include
  error excerpts, stack traces and review diffs. With event details enabled (default), connected
  projects save **full unredacted CLAUDE.md text** and bounded, filtered Git diffs in local
  snapshots. Filtering does not guarantee secret removal. Turn details off before connecting
  to omit those contents. Project paths, office state, revisions and usage remain local.
  Clearing event history removes the snapshots too.
- Missions are part of
  the agent profile, including on the local agent API. Linked paths and approved instruction
  sections are kept in the local database. Only the role and mission are sent to Ollama at
  `127.0.0.1:11434`, never the project's contents. The first available local chat model is
  used by default. Set `AGENT_OFFICE_OLLAMA_MODEL` to an exact installed model tag and
  `AGENT_OFFICE_OLLAMA_PORT` to change the loopback port.
- Environment variables: `AGENT_OFFICE_USER_DATA` (data folder), `AGENT_OFFICE_HOME` (folder of
  `connection.json` and the hook script), `AGENT_OFFICE_PORT` (preferred server port).

## Known limitations

- Running Claude Code from the app was checked once against Claude Code 2.1.314 on Windows
  (a file edit with approval, pause and resume in the middle of a turn, ending the session); the
  automated tests use a stand-in for the CLI. It relies on the CLI's non-interactive JSON mode,
  which a later Claude Code version could change. Interactive question dialogs and plan mode are
  not offered; Claude Code asks in its reply instead. Pausing suspends the Claude Code process
  itself, not a command it already started.
- The Claude Code hook integration is tested by feeding documented hook inputs through the
  installed hook script into the running app, not against a live terminal session.
- The VS Code extension is tested against a stand-in for the VS Code API, not inside VS Code.
- Local merge detection cannot reliably identify squash or rebase PRs without a merge subject.
- Commands reach only agents that poll for them and Claude Code sessions the app started.
  Nothing can be sent to a Claude Code session started in a terminal or to Copilot itself.
- Floors, bugs, onboarding, the server rack and the briefing are tested with posted events and
  stand-in projects. GPU and VRAM readings were not checked on a machine with `nvidia-smi`.
- Progress of a run started by an agent is known when its command ends (or when the agent
  reports it); only checks started from the office are followed while they run. A counter such
  as `Epoch 3/10` reads as 30 % whether that epoch just began or just ended.
- A bug is only fixed by the exact same command succeeding, and its kind is a guess from the
  error text. Reading a document through a shell command (`cat README.md`) does not count as
  onboarding. Hooks installed before this version need **Install hooks** again to report
  progress.
- The cost in a briefing is the app-wide total, not the floor's. Pull requests merged by
  squash are not recognised as such.
- Furniture can only be placed inside rooms, and desks cannot be rotated.
- The free Open-Meteo API may only be used non-commercially.
- The artwork is placeholder pixel art drawn in code.
- Characters from a picture are found by their background, not recognized. Plain or transparent
  backgrounds work best; a busy photo needs a box per character and may keep some background. The
  side and back views are derived from the front, so details such as a tail are not added.
- SQLite uses Node's built-in `node:sqlite`, which Node still marks as experimental.

## License

[MIT](LICENSE). The homepage in `website` is based on the AstroWind template, also MIT
(`website/LICENSE.md`).
