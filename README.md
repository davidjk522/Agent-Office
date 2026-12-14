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
| Agent | The selected agent: status, current task, tools, connected agents, sessions, recent events |
| Feed | Every event, newest first, filtered by agent, type or text; a Collaboration view of tasks, delegations and connections; Replay |
| Office | Regenerate or hand-edit the layout (drag rooms), lock rooms, change decorations |
| Stats | Per-agent numbers from the stored event history |
| Setup | Event server status, Claude Code hooks, mock activity, privacy and retention |

In the office, the **Activity** toggle draws delegation and messages as animated links while they
happen; **Hierarchy** draws who reports to whom as thin grey lines.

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

`services/mcp-server` is an MCP server with three tools (`reportTaskStarted`,
`reportTaskCompleted`, `reportDelegation`) that let any MCP-capable agent report its own work.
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
  user-data folder (`%APPDATA%\Agent Office` on Windows). Nothing is sent anywhere.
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
- The artwork is placeholder pixel art drawn in code.
- SQLite uses Node's built-in `node:sqlite`, which Node still marks as experimental.
