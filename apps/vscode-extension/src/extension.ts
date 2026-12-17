import { randomUUID } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import { createPoster, defaultConnectionFile } from "@agent-office/mcp-server";
import { ReportClient } from "./client";
import { startCollector } from "./collector";

let client: ReportClient | null = null;

export function activate(context: vscode.ExtensionContext): void {
  const settings = () => vscode.workspace.getConfiguration("agentOffice");
  const connectionFile = () => settings().get<string>("connectionFile")?.trim() || defaultConnectionFile();

  const reports = new ReportClient(
    (requestPath, body) => createPoster(connectionFile(), 1500)(requestPath, body),
    () => ({
      id: randomUUID(),
      sessionId: vscode.env.sessionId,
      timestamp: Date.now(),
      workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? vscode.workspace.name,
    }),
  );
  client = reports;

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 0);
  status.command = "agentOffice.showStatus";
  const render = () => {
    const { connected } = reports.getStatus();
    status.text = connected ? "$(organization) Agent Office" : "$(organization) Agent Office (offline)";
    status.tooltip = connected
      ? "Workspace activity is being reported to Agent Office on this computer."
      : "Agent Office is not running. Activity is not being reported.";
  };
  render();
  status.show();
  reports.onStatus(render);

  let collector: vscode.Disposable | null = null;
  const applySettings = () => {
    collector?.dispose();
    collector = null;
    if (!settings().get<boolean>("enabled", true)) {
      status.hide();
      return;
    }
    status.show();
    collector = startCollector(vscode, (report) => reports.send(report), {
      reportTerminalCommands: settings().get<boolean>("reportTerminalCommands", true),
    });
  };
  applySettings();
  if (settings().get<boolean>("enabled", true)) reports.send({ kind: "workspace.opened" });

  const mcpChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri) {
        if (uri.path === "/terminal") await vscode.commands.executeCommand("workbench.action.terminal.focus");
      },
    }),
    status,
    mcpChanged,
    { dispose: () => collector?.dispose() },
    { dispose: () => reports.dispose() },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("agentOffice")) return;
      applySettings();
      mcpChanged.fire();
    }),
    vscode.commands.registerCommand("agentOffice.showStatus", () => {
      const { connected, lastError, sent, dropped } = reports.getStatus();
      void vscode.window.showInformationMessage(
        connected
          ? `Agent Office is connected. ${sent} reports sent.`
          : `Agent Office is not reachable${lastError ? ` (${lastError})` : ""}. ${dropped} reports were not delivered. Looking in ${connectionFile()}.`,
      );
    }),
    // Offers the reporting tools to agents through MCP. The tools carry what an agent says about
    // itself; they do not expose Copilot's internal activity.
    vscode.lm.registerMcpServerDefinitionProvider("agentOffice.mcp", {
      onDidChangeMcpServerDefinitions: mcpChanged.event,
      provideMcpServerDefinitions: () => {
        if (!settings().get<boolean>("mcp.enabled", true)) return [];
        return [
          new vscode.McpStdioServerDefinition(
            "Agent Office",
            process.execPath,
            [path.join(context.extensionPath, "dist", "agent-office-mcp.cjs")],
            {
              AGENT_OFFICE_SOURCE: "copilot",
              AGENT_OFFICE_SESSION: vscode.env.sessionId,
              AGENT_OFFICE_WORKSPACE: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
              AGENT_OFFICE_HOME: path.dirname(connectionFile()),
              // The editor's own binary runs the script as plain Node.js.
              ELECTRON_RUN_AS_NODE: "1",
            },
            "0.1.0",
          ),
        ];
      },
    }),
  );
}

export async function deactivate(): Promise<void> {
  if (!client) return;
  client.send({ kind: "workspace.closed" });
  await client.flush();
  client = null;
}
