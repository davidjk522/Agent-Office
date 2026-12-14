# Agent Office

A desktop app that turns an AI agent team into an automatically generated 2D pixel-art office.
Every agent is a character with its own desk; rooms are created from the agents' roles.

**Status: Phase 1 (basic office generation).** Importing a team generates, renders and persists
the office. Characters do not react to agent activity yet; that starts with Phase 2.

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
shows the format). Drag to pan, scroll to zoom, click a character to inspect it.

## Checks

```sh
npm run typecheck
npm test           # Vitest unit tests (generator, config parsing, SQLite store)
npm run test:e2e   # builds, then drives the real Electron app with Playwright
```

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
office has a meeting room.

## Layout

| Path | Purpose |
| --- | --- |
| `packages/shared` | Zod schemas, types and constants shared by every layer |
| `packages/core` | Framework-independent engine: config parsing, role classification, office generation, walk grid |
| `packages/storage` | SQLite persistence (Node only) |
| `apps/desktop/electron` | Electron main process, preload script and IPC |
| `apps/desktop/renderer` | React UI and the PixiJS game view (`src/game`) |
| `tests` | Unit tests and the Electron end-to-end test |
| `assets` | Reserved for real sprite sheets; see `assets/README.md` |

Architecture decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

## Data

The team and office are stored locally in `agent-office.sqlite` in the app's user-data folder
(`%APPDATA%\Agent Office` on Windows). Nothing leaves the machine. Set
`AGENT_OFFICE_USER_DATA` to use a different folder.
