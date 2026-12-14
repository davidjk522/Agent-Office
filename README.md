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

In the app, use **Team > Sample team**, or import your own JSON (`examples/sample-team.json`
shows the format). Drag to pan, scroll to zoom, click a character to inspect it. To see the
office move without connecting anything, use **Setup > Start mock activity**.

## What is in the app

| Tab | What it does |
| --- | --- |
| Team | Import a team from JSON, add, edit and remove agents, pick each agent's character and shirt color |
| Agent | The selected agent: status, workload with history, time spent working, waiting and idle, commands, connected agents, sessions, recent events |
| Feed | Every event, newest first, filtered by agent, type or text; a Collaboration view of tasks, delegations and connections; Replay |
| Office | Build mode (furniture, rooms, walls), regenerate or reset the layout, lock rooms |
| Stats | Company workload and per-agent numbers from the stored event history |
| Setup | Event server status, Claude Code hooks, environment and weather, mock activity, workload scoring, privacy and retention |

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
- **Right-click a character** for its menu: details, commands, activity history.
- **Build mode** (Office tab): place, move, rotate (R) and remove (Del) furniture, drag a room to
  move it, drag a wall to resize it, drag a rectangle to build a new room, change a room's kind
  and assign agents to rooms. Invalid placements are shown in red with the reason. Everything
  you build is saved as you go and kept when the office is regenerated; **Reset to automatic
  layout** discards it.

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

- **Claude Code**: no. Hooks are one-way, so Agent Office can watch a session but cannot send
  it anything. The commands are disabled and say so.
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
(`reportTaskStarted`, `reportTaskCompleted`, `reportDelegation`) and receive tasks assigned in
Agent Office (`checkAssignedTasks`, `reportCommandStatus`).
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
| `assets` | Reserved for real sprite sheets; see `assets/README.md` |

Architecture decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

## Data and privacy

- The team, the office and the event history are stored in `agent-office.sqlite` in the app's
  user-data folder (`%APPDATA%\Agent Office` on Windows). Nothing is sent anywhere, with one
  exception you have to switch on: real weather sends the place you entered to Open-Meteo.
- Event details (file paths, commands, messages) are shortened and redacted for credentials
  before they are stored. **Setup > Privacy and history** can turn details off entirely, set how
  long events are kept (14 days by default), and delete the stored history.
- Prompt text, tool output and file contents are never stored.
- Environment variables: `AGENT_OFFICE_USER_DATA` (data folder), `AGENT_OFFICE_HOME` (folder of
  `connection.json` and the hook script), `AGENT_OFFICE_PORT` (preferred server port).

## Known limitations

- The Claude Code integration is tested by feeding documented hook inputs through the installed
  hook script into the running app. It has not been run against a live Claude Code session.
- The VS Code extension is tested against a stand-in for the VS Code API, not inside VS Code.
- Replay uses the current office and team: events of agents that no longer exist are skipped.
- Commands reach only agents that poll for them. Nothing can be sent to a Claude Code session
  or to Copilot itself.
- Furniture can only be placed inside rooms, and desks cannot be rotated.
- The free Open-Meteo API may only be used non-commercially.
- The artwork is placeholder pixel art drawn in code.
- SQLite uses Node's built-in `node:sqlite`, which Node still marks as experimental.
