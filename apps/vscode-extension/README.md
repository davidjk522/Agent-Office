# Agent Office for VS Code

Reports workspace activity to the Agent Office desktop app running on the same computer, and
offers Agent Office's MCP reporting tools to agents such as GitHub Copilot.

## What it reports

Using stable VS Code APIs only:

| Activity | API | Reported as |
| --- | --- | --- |
| File edits (summed per file every 2 s) | `workspace.onDidChangeTextDocument` | file path, language, number of changes |
| File saves | `workspace.onDidSaveTextDocument` | file path, language |
| Terminals opened and closed | `window.onDidOpenTerminal` / `onDidCloseTerminal` | terminal name |
| Commands run in a terminal | `window.onDidEndTerminalShellExecution` (needs shell integration) | command line, exit code |
| Problems | `languages.onDidChangeDiagnostics` | error, warning and file counts |

File contents are never read or sent.

## What it cannot do

VS Code does not expose Copilot's internal operations to extensions, and the APIs above do not
say who made a change. A file edit may come from you, from Copilot, or from another extension.
Everything in the table is therefore shown in Agent Office as **Unattributed**; this extension
never guesses an agent.

The chat-session APIs that would give more insight are still proposed APIs, so they are not
used.

## Attributed events: the MCP tools

The extension registers the Agent Office MCP server (`lm.registerMcpServerDefinitionProvider`).
An agent that calls its tools reports its own work, and those events are attributed to the
agent id it gives:

- `reportTaskStarted({ agentId, taskId, description })`
- `reportTaskCompleted({ agentId, taskId, summary? })`
- `reportDelegation({ fromAgentId, toAgentId, taskId })`
- `reportUsage({ agentId, contextUsageRatio?, tokensUsedSession?, estimatedCostUsd? })`
- `requestApproval({ agentId, requestId, summary, command?, filePath?, diff? })`
- `checkAssignedTasks({ agentId, supports? })` (comma-separated capabilities; default `assignTask`)
- `reportCommandStatus({ commandId, status, message? })`

Agents only use these if they are asked to, for example in your custom instructions. The tools
see only what the agent passes to them and the supplied workspace/session metadata. The first
workspace folder's filesystem path enables worktree mapping. Requesting approval does not grant
permission: the agent must poll with `resolveApproval` and check the decision and request ID.
The desktop's terminal link opens the VS Code terminal panel via the extension URI handler;
it does not send keystrokes or identify which terminal owns an external process.

## Settings

- `agentOffice.enabled`: turn reporting on or off.
- `agentOffice.reportTerminalCommands`: include terminal command lines.
- `agentOffice.mcp.enabled`: offer the MCP server.
- `agentOffice.connectionFile`: where to find Agent Office's port and token
  (default `~/.agent-office/connection.json`).

## Build and try it

```sh
npm run build -w agent-office-vscode
code --extensionDevelopmentPath=apps/vscode-extension
```

Start the Agent Office app first. The status bar shows whether it is reachable; when it is not,
reports are dropped and nothing else is affected.
