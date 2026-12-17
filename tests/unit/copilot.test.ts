import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createCopilotAdapter, type CopilotReport } from "@agent-office/adapters/copilot";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { MemoryStorage } from "@agent-office/core";
import { startEventServer } from "@agent-office/local-event-server";
import { createPoster, handleMessage, serve, toReport, TOOLS, type McpDeps } from "@agent-office/mcp-server";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";
import { ReportClient, type Report } from "../../apps/vscode-extension/src/client";
import { startCollector, type CollectorApi } from "../../apps/vscode-extension/src/collector";
import { loadSampleConfig, NOW } from "./helpers";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A running Agent Office backend with a connection file, as the extension would find it. */
async function runningOffice() {
  const host = new OfficeHost(new MemoryStorage(), [createCustomAdapter(), createCopilotAdapter()]);
  host.engine.execute({ type: "importConfig", raw: loadSampleConfig() });
  const server = await startEventServer({ backend: host.backend(), token: "vscode-token", port: 0 });
  const dir = mkdtempSync(path.join(tmpdir(), "agent-office-vscode-"));
  const connectionFile = path.join(dir, "connection.json");
  writeFileSync(connectionFile, JSON.stringify({ port: server.port, token: "vscode-token" }));
  let closed = false;
  const stop = async () => {
    if (closed) return;
    closed = true;
    await server.close();
    host.dispose();
  };
  cleanup.push(stop, () => rmSync(dir, { recursive: true, force: true }));
  return { host, connectionFile, stop, events: () => host.engine.queryEvents({}) };
}

describe("CopilotAdapter", () => {
  const adapter = createCopilotAdapter();
  const normalize = (report: CopilotReport | CopilotReport[]) => {
    const result = adapter.normalize(report, NOW);
    if (!result.ok) throw new Error(result.error);
    return result.items.map((item) => item.event);
  };

  it("marks workspace activity as unattributed and never names an agent", () => {
    const events = normalize([
      { kind: "workspace.opened", sessionId: "w1", workspace: "shop" },
      { kind: "document.changed", sessionId: "w1", path: "src/auth.ts", languageId: "typescript", changes: 4 },
      { kind: "document.saved", sessionId: "w1", path: "src/auth.ts" },
      { kind: "terminal.opened", sessionId: "w1", terminalName: "zsh" },
      { kind: "terminal.executed", sessionId: "w1", command: "npm test", exitCode: 1 },
      { kind: "diagnostics.changed", sessionId: "w1", errors: 2, warnings: 1, files: 1 },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "session.started",
      "file.edited",
      "file.edited",
      "notification.received",
      "terminal.executed",
      "notification.received",
    ]);
    for (const event of events) {
      expect(event.agentId).toBeUndefined();
      expect(event).toMatchObject({ source: "copilot", confidence: "observed", payload: { attribution: "unattributed" } });
    }
    expect(events[1]?.payload).toMatchObject({ filePath: "src/auth.ts", changes: 4, kind: "document.changed" });
    expect(events[3]?.payload.message).toBe("Terminal opened: zsh");
    expect(events[5]?.payload.message).toBe("Diagnostics: 2 errors, 1 warning in 1 file");
  });

  it("drops an agent id that workspace activity cannot justify", () => {
    const [event] = normalize({ kind: "document.saved", sessionId: "w1", path: "a.ts", agentId: "copilot" } as CopilotReport);
    expect(event?.agentId).toBeUndefined();
  });

  it("attributes instrumentation reports to the agent that sent them", () => {
    const events = normalize([
      { kind: "task.started", sessionId: "m1", agentId: "planner", taskId: "t1", description: "Plan the release" },
      { kind: "delegation", sessionId: "m1", fromAgentId: "planner", toAgentId: "coder", taskId: "t1" },
      { kind: "task.completed", sessionId: "m1", agentId: "planner", taskId: "t1", summary: "Done" },
    ]);
    expect(events.map((event) => [event.type, event.agentId, event.taskId, event.payload.attribution])).toEqual([
      ["task.started", "planner", "t1", "reported"],
      ["agent.message.sent", "planner", "t1", "reported"],
      ["task.completed", "planner", "t1", "reported"],
    ]);
    expect(events[1]?.payload).toMatchObject({ toAgentId: "coder", kind: "delegation" });
  });

  it("rejects reports that do not match the format", () => {
    for (const bad of [{}, { kind: "copilot.thought", sessionId: "w" }, { kind: "document.saved" }, { kind: "task.started", sessionId: "w", agentId: "x y", taskId: "t" }]) {
      expect(adapter.normalize(bad, NOW).ok).toBe(false);
    }
  });
});

describe("VS Code collector", () => {
  type Listener<T> = (value: T) => void;
  function emitter<T>() {
    const listeners = new Set<Listener<T>>();
    return {
      event: (listener: Listener<T>) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
      fire: (value: T) => listeners.forEach((listener) => listener(value)),
      count: () => listeners.size,
    };
  }

  function fakeVscode() {
    const changed = emitter<unknown>();
    const saved = emitter<unknown>();
    const opened = emitter<unknown>();
    const closed = emitter<unknown>();
    const executed = emitter<unknown>();
    const diagnostics = emitter<unknown>();
    let problems: Array<[unknown, Array<{ severity: number }>]> = [];
    const api = {
      workspace: {
        onDidChangeTextDocument: changed.event,
        onDidSaveTextDocument: saved.event,
        asRelativePath: (uri: { fsPath: string }) => uri.fsPath.replace("/work/shop/", ""),
      },
      window: { onDidOpenTerminal: opened.event, onDidCloseTerminal: closed.event, onDidEndTerminalShellExecution: executed.event },
      languages: { onDidChangeDiagnostics: diagnostics.event, getDiagnostics: () => problems },
      DiagnosticSeverity: { Error: 0, Warning: 1 },
    } as unknown as CollectorApi;
    const document = (file: string, scheme = "file") => ({ uri: { scheme, fsPath: `/work/shop/${file}` }, languageId: "typescript" });
    return {
      api,
      document,
      edit: (file: string, edits = 1, scheme?: string) =>
        changed.fire({ document: document(file, scheme), contentChanges: Array.from({ length: edits }, () => ({ text: "secret source code" })) }),
      save: (file: string) => saved.fire(document(file)),
      terminal: { open: (name: string) => opened.fire({ name }), close: (name: string) => closed.fire({ name }) },
      execute: (command: string, exitCode?: number) => executed.fire({ execution: { commandLine: { value: command } }, exitCode }),
      setProblems: (next: typeof problems) => {
        problems = next;
        diagnostics.fire({});
      },
      listeners: () => changed.count() + saved.count() + opened.count() + closed.count() + executed.count() + diagnostics.count(),
    };
  }

  it("reports edits, saves, terminals, commands and diagnostics without any content", async () => {
    const vscode = fakeVscode();
    const reports: Report[] = [];
    const collector = startCollector(vscode.api, (report) => reports.push(report), { changeDebounceMs: 20, diagnosticsDebounceMs: 20 });

    vscode.edit("src/auth.ts", 2);
    vscode.edit("src/auth.ts", 3);
    vscode.edit("Untitled-1", 1, "untitled");
    vscode.edit("output", 1, "output");
    await sleep(60);
    vscode.edit("src/store.ts");
    vscode.save("src/store.ts");
    vscode.terminal.open("pwsh");
    vscode.execute("npm test", 1);
    vscode.terminal.close("pwsh");
    vscode.setProblems([[{}, [{ severity: 0 }, { severity: 1 }, { severity: 3 }]], [{}, [{ severity: 2 }]]]);
    vscode.setProblems([[{}, [{ severity: 0 }, { severity: 1 }, { severity: 3 }]], [{}, [{ severity: 2 }]]]);
    await sleep(60);
    vscode.setProblems([[{}, [{ severity: 0 }, { severity: 1 }]]]);
    await sleep(60);

    expect(reports).toEqual([
      { kind: "document.changed", path: "src/auth.ts", languageId: "typescript", changes: 5 },
      { kind: "document.changed", path: "src/store.ts", languageId: "typescript", changes: 1 },
      { kind: "document.saved", path: "src/store.ts", languageId: "typescript" },
      { kind: "terminal.opened", terminalName: "pwsh" },
      { kind: "terminal.executed", command: "npm test", exitCode: 1 },
      { kind: "terminal.closed", terminalName: "pwsh" },
      { kind: "diagnostics.changed", errors: 1, warnings: 1, files: 1 },
    ]);
    expect(JSON.stringify(reports)).not.toContain("secret source code");

    collector.dispose();
    expect(vscode.listeners()).toBe(0);
  });

  it("can leave terminal command lines out", () => {
    const vscode = fakeVscode();
    const reports: Report[] = [];
    startCollector(vscode.api, (report) => reports.push(report), { reportTerminalCommands: false });
    vscode.execute("deploy --token abc", 0);
    expect(reports).toEqual([{ kind: "terminal.executed", exitCode: 0 }]);
  });

  it("delivers reports to Agent Office, where they appear unattributed", async () => {
    const office = await runningOffice();
    const vscode = fakeVscode();
    let id = 0;
    const client = new ReportClient(createPoster(office.connectionFile), () => ({ id: `r${++id}`, sessionId: "window-1", timestamp: NOW }), 10);
    startCollector(vscode.api, (report) => client.send(report), { changeDebounceMs: 10 });

    vscode.save("src/auth.ts");
    vscode.execute("npm test", 0);
    await client.flush();

    expect(client.getStatus()).toMatchObject({ connected: true, sent: 2, dropped: 0 });
    const events = office.events();
    expect(events.map((event) => [event.type, event.agentId, event.sourceSessionId])).toEqual([
      ["file.edited", undefined, "window-1"],
      ["terminal.executed", undefined, "window-1"],
    ]);
    expect(office.host.engine.getState().agents).toHaveLength(5);
  });

  it("drops reports quietly when Agent Office is not running", async () => {
    const office = await runningOffice();
    await office.stop();
    const client = new ReportClient(createPoster(office.connectionFile, 500), () => ({ id: "x", sessionId: "w" }), 10);
    client.send({ kind: "workspace.opened" });
    await client.flush();
    expect(client.getStatus()).toMatchObject({ connected: false, sent: 0, dropped: 1, lastError: "Agent Office is not running." });

    const missing = new ReportClient(createPoster(path.join(tmpdir(), "no-such-agent-office", "connection.json")), () => ({}), 10);
    missing.send({ kind: "workspace.opened" });
    await missing.flush();
    expect(missing.getStatus().connected).toBe(false);
  });
});

describe("MCP server", () => {
  const deps = (source: McpDeps["source"], posted: Array<{ path: string; body: unknown }> = []): McpDeps => ({
    source,
    sessionId: "mcp-1",
    now: () => NOW,
    post: async (requestPath, body) => {
      posted.push({ path: requestPath, body });
      return { ok: true };
    },
  });
  const call = (name: string, args: unknown, using: McpDeps, id = 1) =>
    handleMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, using);

  it("speaks the MCP handshake and lists its tools", async () => {
    const using = deps("custom");
    const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, using);
    expect(init).toMatchObject({ id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "agent-office" } } });
    expect(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, using)).toBeNull();
    expect(await handleMessage({ jsonrpc: "2.0", id: 2, method: "ping" }, using)).toMatchObject({ result: {} });
    const list = (await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }, using)) as { result: { tools: typeof TOOLS } };
    expect(list.result.tools.map((tool) => tool.name)).toEqual([
      "reportTaskStarted",
      "reportTaskCompleted",
      "reportDelegation",
      "reportUsage",
      "reportReview",
      "requestApproval",
      "checkAssignedTasks",
      "reportCommandStatus",
    ]);
    expect(await handleMessage({ jsonrpc: "2.0", id: 4, method: "resources/list" }, using)).toMatchObject({ error: { code: -32601 } });
  });

  it("turns tool calls into reports for either endpoint", () => {
    expect(toReport("reportDelegation", { fromAgentId: "a", toAgentId: "b", taskId: "t" }, deps("copilot"))).toEqual({
      path: "/events/copilot",
      body: { sessionId: "mcp-1", timestamp: NOW, taskId: "t", kind: "delegation", fromAgentId: "a", toAgentId: "b" },
    });
    expect(toReport("reportTaskStarted", { agentId: "a", taskId: "t", description: "Do it" }, deps("custom"))).toEqual({
      path: "/events/custom",
      body: { sourceSessionId: "mcp-1", timestamp: NOW, taskId: "t", type: "task.started", agentId: "a", payload: { taskTitle: "Do it" } },
    });
  });

  it("validates arguments and reports problems as tool errors", async () => {
    const posted: Array<{ path: string; body: unknown }> = [];
    const using = deps("copilot", posted);
    expect(await call("reportTaskStarted", { agentId: "coder", taskId: "t1" }, using)).toMatchObject({
      result: { isError: true, content: [{ text: '"description" is required.' }] },
    });
    expect(await call("reportTaskStarted", { agentId: "not valid!", taskId: "t1", description: "x" }, using)).toMatchObject({ result: { isError: true } });
    expect(await call("reportTaskCompleted", { agentId: 5, taskId: "t1" }, using)).toMatchObject({ result: { isError: true } });
    expect(await call("deleteEverything", {}, using)).toMatchObject({ error: { code: -32602 } });
    expect(posted).toEqual([]);
  });

  it("does not turn an unreachable Agent Office into a tool failure", async () => {
    const offline: McpDeps = { ...deps("custom"), post: createPoster(path.join(tmpdir(), "no-such-agent-office", "connection.json")) };
    expect(await call("reportTaskCompleted", { agentId: "coder", taskId: "t1" }, offline)).toMatchObject({
      result: { isError: false, content: [{ text: "Not recorded: Agent Office is not running." }] },
    });
  });

  it("serves line-delimited JSON-RPC over stdio and records the agent's reports in the office", async () => {
    const office = await runningOffice();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: Array<Record<string, unknown>> = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) lines.push(JSON.parse(part) as Record<string, unknown>);
    });
    serve(input, output, { source: "copilot", sessionId: "mcp-9", now: () => NOW, post: createPoster(office.connectionFile) });

    const request = (id: number, name: string, args: unknown) =>
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
    input.write("this is not json\n");
    request(1, "reportTaskStarted", { agentId: "orchestrator", taskId: "rel-1", description: "Plan the release" });
    await expect.poll(() => lines.length).toBe(2);
    request(2, "reportDelegation", { fromAgentId: "orchestrator", toAgentId: "coder", taskId: "rel-1" });
    await expect.poll(() => lines.length).toBe(3);
    request(3, "reportTaskCompleted", { agentId: "orchestrator", taskId: "rel-1", summary: "Shipped" });
    await expect.poll(() => lines.length).toBe(4);

    expect(lines[0]).toMatchObject({ error: { code: -32700 } });
    expect(lines.slice(1).map((line) => (line.result as { content: Array<{ text: string }> }).content[0]?.text)).toEqual([
      "Recorded in Agent Office.",
      "Recorded in Agent Office.",
      "Recorded in Agent Office.",
    ]);
    const state = office.host.engine.getState();
    expect(office.events().map((event) => [event.type, event.agentId, event.source])).toEqual([
      ["task.started", "orchestrator", "copilot"],
      ["agent.message.sent", "orchestrator", "copilot"],
      ["task.completed", "orchestrator", "copilot"],
    ]);
    expect(state.connections.map((connection) => connection.id)).toContain("delegates:orchestrator->coder");
    expect(state.tasks.find((task) => task.id === "rel-1")).toMatchObject({ status: "completed", title: "Plan the release" });
    input.end();
  });
});
