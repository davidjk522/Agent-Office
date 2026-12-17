import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import {
  AgentControl,
  CommandQueueAdapter,
  LISTENER_TTL_MS,
  MemoryStorage,
  ObserveOnlyControlAdapter,
  PICKUP_TIMEOUT_MS,
} from "@agent-office/core";
import { startEventServer } from "@agent-office/local-event-server";
import { createPoster, handleMessage, type McpDeps } from "@agent-office/mcp-server";
import type { Agent, AgentEvent } from "@agent-office/shared";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";
import { loadSampleConfig, NOW, sampleTeam } from "./helpers";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});

function setup(storage = new MemoryStorage()) {
  let now = NOW;
  let ids = 0;
  const claude: Agent = { ...sampleTeam()[0]!, id: "claude-1", name: "Claude Code", source: "claude-code" };
  const agents = [...sampleTeam(), claude];
  const queue = new CommandQueueAdapter(() => now);
  const control = new AgentControl({
    adapters: { "claude-code": new ObserveOnlyControlAdapter("Hooks are one-way."), copilot: queue, custom: queue },
    agents: () => agents,
    storage,
    now: () => now,
    newId: () => String(++ids),
  });
  queue.onReport = (id, status, message) => control.report(id, status, message);
  const task = (id: string) => control.getState().tasks.find((candidate) => candidate.id === id);
  const command = (id: string) => control.getState().commands.find((candidate) => candidate.id === id);
  return { control, queue, storage, task, command, advance: (ms: number) => (now += ms) };
}

describe("capability detection", () => {
  it("reports nothing for integrations that can only observe, with the reason", () => {
    const { control } = setup();
    expect(control.getState().capabilities["claude-1"]).toEqual({
      canAssignTask: false,
      canPause: false,
      canResume: false,
      canDelegate: false,
      canJoinMeeting: false,
      reason: "Hooks are one-way.",
    });
  });

  it("gives an agent exactly the capabilities it declares by polling, for as long as it keeps polling", () => {
    const { control, queue, advance } = setup();
    expect(control.getState().capabilities.coder).toMatchObject({ canAssignTask: false, reason: expect.stringContaining("not listening") });

    queue.poll("coder", ["assignTask", "pause"]);
    expect(control.getState().capabilities.coder).toMatchObject({ canAssignTask: true, canPause: true, canResume: false, canJoinMeeting: false });
    expect(control.getState().capabilities.tester?.canAssignTask).toBe(false);

    advance(LISTENER_TTL_MS + 1);
    expect(control.getState().capabilities.coder?.canAssignTask).toBe(false);
  });

  it("announces capability changes", () => {
    const { control, queue } = setup();
    let changes = 0;
    control.onChange(() => changes++);
    control.refresh();
    expect(changes).toBe(1);
    control.refresh();
    expect(changes).toBe(1);
    queue.poll("coder", ["assignTask"]);
    control.refresh();
    expect(changes).toBe(2);
  });
});

describe("unsupported commands", () => {
  it("are never sent and never look successful", async () => {
    const { control } = setup();
    const result = control.request({ action: "assignTask", agentId: "claude-1", description: "Fix it", priority: "high" });
    expect(result).toEqual({ status: "unsupported", message: "Hooks are one-way." });
    await flush();
    expect(control.getState().tasks).toEqual([]);
    expect(control.getState().commands).toMatchObject([{ agentId: "claude-1", kind: "assignTask", status: "unsupported", message: "Hooks are one-way." }]);

    expect(control.request({ action: "pause", agentId: "coder" })).toMatchObject({ status: "unsupported" });
    expect(control.request({ action: "sendToMeeting", agentIds: ["coder", "tester"] })).toMatchObject({ status: "unsupported" });
    expect(control.getState().commands.every((command) => command.status === "unsupported")).toBe(true);
  });

  it("rejects malformed requests and unknown agents", () => {
    const { control } = setup();
    expect(control.request({ action: "assignTask", agentId: "coder", description: "   ", priority: "high" })).toMatchObject({ status: "failed" });
    expect(control.request({ action: "assignTask", agentId: "coder", description: "x", priority: "asap" })).toMatchObject({ status: "failed" });
    expect(control.request({ action: "explode" })).toMatchObject({ status: "failed" });
    expect(control.request({ action: "pause", agentId: "ghost" })).toMatchObject({ status: "failed", message: "That agent no longer exists." });
  });
});

describe("task assignment", () => {
  it("follows a task from request to completion, only as the agent reports it", async () => {
    const { control, queue, task, command } = setup();
    queue.poll("coder", ["assignTask"]);

    const result = control.request({ action: "assignTask", agentId: "coder", description: "Fix the login bug", priority: "high" });
    expect(result).toMatchObject({ status: "requested" });
    const { commandId, taskId } = result as { commandId: string; taskId: string };
    await flush();
    // Sent, but the agent has not answered: nothing may claim otherwise.
    expect(command(commandId)?.status).toBe("requested");
    expect(task(taskId)).toMatchObject({ status: "pending", agentId: "coder", priority: "high", description: "Fix the login bug" });
    expect(control.pendingTaskCount("coder")).toBe(1);

    expect(queue.poll("coder", ["assignTask"])).toEqual([{ id: commandId, kind: "assignTask", taskId, description: "Fix the login bug", priority: "high" }]);
    expect(queue.poll("coder", ["assignTask"])).toEqual([]);
    await flush();
    expect(command(commandId)?.status).toBe("requested");

    queue.report(commandId, "accepted");
    await flush();
    expect(command(commandId)?.status).toBe("accepted");
    expect(task(taskId)?.status).toBe("assigned");

    queue.report(commandId, "running");
    expect(task(taskId)).toMatchObject({ status: "running", startedAt: NOW });
    expect(control.pendingTaskCount("coder")).toBe(0);

    queue.report(commandId, "completed", "Merged");
    expect(command(commandId)).toMatchObject({ status: "completed", message: "Merged" });
    expect(task(taskId)).toMatchObject({ status: "completed", completedAt: NOW });
    expect(queue.report(commandId, "running")).toBe(false);
  });

  it("also follows the task through the agent's ordinary events", () => {
    const { control, queue, task } = setup();
    queue.poll("coder", ["assignTask"]);
    const { taskId } = control.request({ action: "assignTask", agentId: "coder", description: "Refactor", priority: "normal" }) as { taskId: string };
    const event = (type: AgentEvent["type"]): AgentEvent => ({
      id: type,
      source: "custom",
      sourceSessionId: "s",
      agentId: "coder",
      taskId,
      type,
      timestamp: NOW + 5,
      payload: {},
      confidence: "observed",
    });
    control.handleEvent(event("task.started"));
    expect(task(taskId)).toMatchObject({ status: "running", startedAt: NOW + 5 });
    control.handleEvent(event("task.failed"));
    expect(task(taskId)?.status).toBe("failed");
    control.handleEvent(event("task.completed"));
    expect(task(taskId)?.status).toBe("failed");
  });

  it("records a failure the agent reports", async () => {
    const { control, queue, task, command } = setup();
    queue.poll("coder", ["assignTask"]);
    const { commandId, taskId } = control.request({ action: "assignTask", agentId: "coder", description: "Deploy", priority: "urgent" }) as {
      commandId: string;
      taskId: string;
    };
    queue.poll("coder", ["assignTask"]);
    queue.report(commandId, "failed", "No deploy permission");
    await flush();
    expect(command(commandId)).toMatchObject({ status: "failed", message: "No deploy permission" });
    expect(task(taskId)?.status).toBe("failed");
  });

  it("fails a command nobody picks up", async () => {
    const { control, queue, task, command, advance } = setup();
    queue.poll("coder", ["assignTask"]);
    const { commandId, taskId } = control.request({ action: "assignTask", agentId: "coder", description: "Deploy", priority: "low" }) as {
      commandId: string;
      taskId: string;
    };
    advance(PICKUP_TIMEOUT_MS - 1);
    queue.expire();
    await flush();
    expect(command(commandId)?.status).toBe("requested");
    advance(2);
    queue.expire();
    await flush();
    expect(command(commandId)).toMatchObject({ status: "failed", message: "The agent did not pick the command up." });
    expect(task(taskId)?.status).toBe("failed");
  });

  it("delivers the most urgent task first and allows priority changes only before pickup", async () => {
    const { control, queue, task } = setup();
    queue.poll("coder", ["assignTask"]);
    const assign = (description: string, priority: string) =>
      (control.request({ action: "assignTask", agentId: "coder", description, priority }) as { taskId: string }).taskId;
    const low = assign("Tidy up", "low");
    const urgent = assign("Outage", "urgent");
    const normal = assign("Feature", "normal");

    expect(control.request({ action: "setPriority", taskId: low, priority: "urgent" })).toMatchObject({ status: "accepted" });
    expect(task(low)?.priority).toBe("urgent");
    expect(queue.poll("coder", ["assignTask"]).map((command) => command.description)).toEqual(["Tidy up", "Outage", "Feature"]);

    expect(control.request({ action: "setPriority", taskId: normal, priority: "high" })).toMatchObject({ status: "failed" });
    expect(task(normal)?.priority).toBe("normal");
    expect(urgent).toBeTruthy();
  });

  it("withdraws a task before pickup but not after", async () => {
    const { control, queue, task } = setup();
    queue.poll("coder", ["assignTask"]);
    const assign = () => (control.request({ action: "assignTask", agentId: "coder", description: "Task", priority: "normal" }) as { taskId: string }).taskId;
    const first = assign();
    expect(control.request({ action: "cancelTask", taskId: first })).toMatchObject({ status: "accepted" });
    await flush();
    expect(task(first)?.status).toBe("cancelled");
    expect(queue.poll("coder", ["assignTask"])).toEqual([]);

    const second = assign();
    queue.poll("coder", ["assignTask"]);
    expect(control.request({ action: "cancelTask", taskId: second })).toMatchObject({ status: "failed" });
    expect(task(second)?.status).toBe("pending");
  });

  it("keeps tasks across a restart and cancels the ones that were never delivered", () => {
    const first = setup();
    first.queue.poll("coder", ["assignTask"]);
    const waiting = (first.control.request({ action: "assignTask", agentId: "coder", description: "A", priority: "normal" }) as { taskId: string }).taskId;
    const delivered = first.control.request({ action: "assignTask", agentId: "coder", description: "B", priority: "urgent" }) as { taskId: string; commandId: string };
    first.queue.poll("coder", ["assignTask"]);
    first.queue.report(delivered.commandId, "running");
    // "A" was delivered in the same poll; make it look undelivered by assigning one more.
    const never = (first.control.request({ action: "assignTask", agentId: "coder", description: "C", priority: "low" }) as { taskId: string }).taskId;

    const second = setup(first.storage);
    expect(second.task(delivered.taskId)).toMatchObject({ status: "running", description: "B" });
    expect(second.task(never)).toMatchObject({ status: "cancelled" });
    expect(second.task(waiting)?.description).toBe("A");
  });
});

describe("commands over the local server and MCP", () => {
  async function running() {
    const host = new OfficeHost(new MemoryStorage(), [createCustomAdapter(), createClaudeCodeAdapter()]);
    host.engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const server = await startEventServer({ backend: host.backend(), token: "ctl-token", port: 0 });
    const dir = mkdtempSync(path.join(tmpdir(), "agent-office-control-"));
    const connectionFile = path.join(dir, "connection.json");
    writeFileSync(connectionFile, JSON.stringify({ port: server.port, token: "ctl-token" }));
    cleanup.push(
      async () => {
        await server.close();
        host.dispose();
      },
      () => rmSync(dir, { recursive: true, force: true }),
    );
    const call = async (route: string, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${server.port}${route}`, {
        method: "POST",
        headers: { authorization: "Bearer ctl-token", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    return { host, call, connectionFile };
  }

  it("lets an agent declare itself, fetch a task and report on it over HTTP", async () => {
    const { host, call } = await running();
    expect(host.control.getState().capabilities.coder?.canAssignTask).toBe(false);
    expect((await call("/agents/ghost/commands/poll", {})).status).toBe(404);
    expect((await call("/agents/coder/commands/poll", { supports: ["fly"] })).status).toBe(400);

    expect(await call("/agents/coder/commands/poll", { supports: ["assignTask", "pause"] })).toEqual({ status: 200, body: { commands: [] } });
    expect(host.control.getState().capabilities.coder).toMatchObject({ canAssignTask: true, canPause: true });

    const { commandId, taskId } = host.control.request({ action: "assignTask", agentId: "coder", description: "Ship it", priority: "high" }) as {
      commandId: string;
      taskId: string;
    };
    const polled = await call("/agents/coder/commands/poll", { supports: ["assignTask", "pause"] });
    expect(polled.body.commands).toEqual([{ id: commandId, kind: "assignTask", taskId, description: "Ship it", priority: "high" }]);

    expect((await call(`/commands/${commandId}/status`, { status: "done" })).status).toBe(400);
    expect((await call("/commands/nope/status", { status: "accepted" })).status).toBe(404);
    expect((await call(`/commands/${commandId}/status`, { status: "running" })).status).toBe(200);
    expect(host.control.getState().tasks[0]).toMatchObject({ id: taskId, status: "running" });

    // The agent reports the task through ordinary events too; the office and the task agree.
    await call("/events/custom", { type: "task.completed", agentId: "coder", taskId });
    expect(host.control.getState().tasks[0]?.status).toBe("completed");
    expect(host.engine.getState().agents.find((agent) => agent.id === "coder")?.status).toBe("completed");
  });

  it("lets an MCP agent pick up and answer a task", async () => {
    const { host, connectionFile } = await running();
    const deps: McpDeps = { source: "custom", sessionId: "mcp", now: () => NOW, post: createPoster(connectionFile) };
    const tool = async (name: string, args: unknown) => {
      const response = (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, deps)) as {
        result: { content: Array<{ text: string }>; isError: boolean };
      };
      return response.result;
    };

    expect((await tool("checkAssignedTasks", { agentId: "tester" })).content[0]?.text).toBe("No new tasks are waiting.");
    const { commandId } = host.control.request({ action: "assignTask", agentId: "tester", description: "Run the suite", priority: "normal" }) as {
      commandId: string;
    };
    const listed = (await tool("checkAssignedTasks", { agentId: "tester" })).content[0]?.text ?? "";
    expect(listed).toContain(commandId);
    expect(listed).toContain("Run the suite");

    expect((await tool("reportCommandStatus", { commandId, status: "sideways" })).isError).toBe(true);
    expect((await tool("reportCommandStatus", { commandId, status: "completed", message: "All green" })).content[0]?.text).toBe("Recorded in Agent Office.");
    expect(host.control.getState().commands.at(-1)).toMatchObject({ status: "completed", message: "All green" });
    expect((await tool("checkAssignedTasks", { agentId: "ghost" })).content[0]?.text).toContain("No such agent");
    expect((await tool("requestApproval", { agentId: "tester", requestId: "req-1", summary: "Publish changes" })).isError).toBe(false);
    const decision = { action: "resolveApproval", agentId: "tester", requestId: "req-1", decision: "APPROVE" };
    expect(host.control.request(decision).status).toBe("unsupported");
    const poll = { agentId: "tester", supports: "resolveApproval,compact,pause,resume" };
    await tool("checkAssignedTasks", poll);
    expect(host.control.request({ ...decision, requestId: "stale" }).status).toBe("failed");
    const sent = host.control.request(decision);
    expect(sent.status).toBe("requested");
    expect(host.control.request(decision).status).toBe("failed");
    expect((await tool("checkAssignedTasks", poll)).content[0]?.text).toContain('"decision":"APPROVE"');
    expect(host.engine.getState().signals.tester?.approval).toBeDefined();
    await tool("reportCommandStatus", { commandId: sent.commandId, status: "completed" });
    expect(host.engine.getState().signals.tester?.approval).toBeUndefined();
    expect(host.control.request(decision).status).toBe("failed");
    expect(host.control.request({ action: "compact", agentId: "tester" }).status).toBe("requested");
    expect((await tool("checkAssignedTasks", poll)).content[0]?.text).toContain('"kind":"compact"');
    expect((await tool("reportUsage", { agentId: "tester", contextUsageRatio: 2 })).isError).toBe(true);
    expect((await tool("reportUsage", { agentId: "tester", contextUsageRatio: 0.85, estimatedCostUsd: 2 })).isError).toBe(false);
    expect(host.engine.getState().signals.tester).toMatchObject({ contextUsageRatio: 0.85, estimatedCostUsd: 2 });
    await tool("requestApproval", { agentId: "tester", requestId: "req-2", summary: "Retry publishing" });
    expect(host.control.request({ ...decision, requestId: "req-2" }).status).toBe("requested");
    await tool("requestApproval", { agentId: "tester", requestId: "req-3", summary: "Revised plan" });
    expect((await tool("checkAssignedTasks", poll)).content[0]?.text).not.toContain("req-2");
  });
});
