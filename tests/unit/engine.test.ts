import { describe, expect, it } from "vitest";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  Deduplicator,
  describeEvent,
  EventGateway,
  MemoryStorage,
  MockGenerator,
  OfficeEngine,
  redactText,
  sanitizePayload,
} from "@agent-office/core";
import { interactionOf } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { loadSampleConfig, NOW, sampleTeam } from "./helpers";

function setup(storage = new MemoryStorage()) {
  let now = NOW;
  let ids = 0;
  const engine = new OfficeEngine(storage, () => now);
  engine.load();
  const gateway = new EventGateway(engine, [createCustomAdapter()], () => now, () => `evt-${++ids}`);
  const emitted: AgentEvent[] = [];
  engine.onEvent((event) => emitted.push(event));
  const send = (event: CustomEvent | CustomEvent[]) => gateway.ingest("custom", event);
  const agent = (id: string) => engine.getState().agents.find((candidate) => candidate.id === id);
  return { engine, gateway, storage, emitted, send, agent, advance: (ms: number) => (now += ms) };
}

function withTeam() {
  const context = setup();
  expect(context.engine.execute({ type: "importConfig", raw: loadSampleConfig() })).toEqual({ ok: true });
  return context;
}

describe("OfficeEngine commands", () => {
  it("imports, edits and removes agents and keeps the office in step", () => {
    const { engine } = withTeam();
    expect(engine.getState().office?.rooms).toHaveLength(6);

    expect(engine.execute({ type: "saveAgent", input: { id: "coder-2", name: "Coder 2", role: "Developer" } })).toEqual({ ok: true });
    expect(engine.execute({ type: "saveAgent", input: { id: "coder-2", name: "Dup", role: "Developer" } })).toMatchObject({ ok: false });
    expect(
      engine.execute({ type: "saveAgent", input: { id: "coder-2", name: "Coder 2", role: "Tester" }, originalId: "coder-2" }),
    ).toEqual({ ok: true });
    const office = engine.getState().office;
    expect(office?.rooms.find((room) => room.assignedAgentIds.includes("coder-2"))?.category).toBe("testing");

    expect(engine.execute({ type: "removeAgent", agentId: "reviewer" })).toEqual({ ok: true });
    expect(engine.getState().agents.map((agent) => agent.id)).not.toContain("reviewer");
    expect(engine.execute({ type: "nonsense" })).toMatchObject({ ok: false });
  });

  it("restores the team after a restart and forgets stale runtime status", () => {
    const first = withTeam();
    first.send({ type: "tool.started", agentId: "coder", payload: { toolName: "Edit" } });
    expect(first.agent("coder")?.status).toBe("working");
    first.engine.flush();

    const second = setup(first.storage);
    expect(second.engine.getState().agents).toHaveLength(5);
    expect(second.engine.getState().office).toEqual(first.engine.getState().office);
    expect(second.agent("coder")?.status).toBe("unknown");
    expect(second.engine.queryEvents({})).toHaveLength(1);
  });
});

describe("event processing", () => {
  it("preserves reported Git revisions and maps only matching workspaces even with event details off", () => {
    const { engine, send, emitted } = setup();
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    const tree = { path: "C:/Work/App", branch: "main", head: "a".repeat(40), conflict: false };
    engine.setWorktrees([tree]);
    send({ type: "session.started", agentId: "dev", payload: { workspace: "c:\\work\\app\\src" } });
    send({ type: "session.started", agentId: "other", payload: { workspace: "c:\\work\\app2" } });
    expect(emitted[0]).toMatchObject({ gitCommitHash: tree.head, payload: {} });
    expect(emitted[0]?.payload).not.toHaveProperty("workspace");
    expect(emitted[1]?.gitCommitHash).toBeUndefined();
    engine.setWorktrees([{ ...tree, head: "b".repeat(40) }]);
    send({ type: "task.started", agentId: "dev" });
    send({ type: "task.completed", agentId: "dev", gitCommitHash: tree.head });
    expect(emitted[2]?.gitCommitHash).toBe("b".repeat(40));
    expect(emitted[3]?.gitCommitHash).toBe(tree.head);
  });

  it("follows a task from start to completion", () => {
    const { send, agent, engine } = withTeam();
    send({ type: "task.started", agentId: "coder", taskId: "t1", payload: { taskTitle: "Fix login" } });
    expect(agent("coder")).toMatchObject({ status: "working", currentTaskId: "t1" });
    expect(engine.getState().tasks).toMatchObject([{ id: "t1", status: "active", title: "Fix login", agentId: "coder" }]);

    send({ type: "tool.started", agentId: "coder", taskId: "t1", payload: { toolName: "Bash", command: "npm test" } });
    send({ type: "tool.failed", agentId: "coder", taskId: "t1", payload: { toolName: "Bash", error: "boom" } });
    expect(agent("coder")?.status).toBe("error");

    send({ type: "task.completed", agentId: "coder", taskId: "t1" });
    expect(agent("coder")?.status).toBe("completed");
    expect(agent("coder")?.currentTaskId).toBeUndefined();
    expect(engine.getState().tasks[0]).toMatchObject({ status: "completed" });
  });

  it("closes an implicit task when the turn completes", () => {
    const { send, agent, engine } = withTeam();
    send({ type: "task.started", agentId: "coder" });
    expect(agent("coder")?.currentTaskId).toMatch(/^turn:coder:/);
    send({ type: "turn.completed", agentId: "coder" });
    expect(agent("coder")).toMatchObject({ status: "idle" });
    expect(agent("coder")?.currentTaskId).toBeUndefined();
    expect(engine.getState().tasks[0]?.status).toBe("completed");
  });

  it("records delegation, communication and collaboration as separate runtime connections", () => {
    const { send, engine } = withTeam();
    send({ type: "agent.message.sent", agentId: "orchestrator", taskId: "t1", payload: { toAgentId: "coder", kind: "delegation" } });
    send({ type: "agent.message.sent", agentId: "coder", payload: { toAgentId: "tester" } });
    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    send({ type: "tool.started", agentId: "tester", taskId: "t1", payload: { toolName: "Bash" } });

    const byId = new Map(engine.getState().connections.map((connection) => [connection.id, connection]));
    expect(byId.get("delegates:orchestrator->coder")).toMatchObject({ type: "delegates", interactionCount: 1 });
    expect(byId.get("communicates:coder->tester")?.type).toBe("communicates");
    expect(byId.get("collaborates:orchestrator->coder")?.type).toBe("collaborates");
    expect(byId.get("collaborates:coder->tester")?.type).toBe("collaborates");
  });

  it("registers unknown agents as discovered and removes them once they have been offline long enough", () => {
    const { send, agent, engine, advance } = withTeam();
    send({
      type: "agent.spawned",
      agentId: "helper-1",
      sourceSessionId: "s1",
      payload: { parentAgentId: "coder" },
      agent: { name: "Explorer", role: "Researcher", parentAgentId: "coder" },
    });
    expect(agent("helper-1")).toMatchObject({ discovered: true, name: "Explorer", parentAgentId: "coder", status: "working" });
    expect(engine.getState().office?.desks.some((desk) => desk.agentId === "helper-1")).toBe(true);
    expect(engine.getState().connections.map((connection) => connection.id)).toContain("delegates:coder->helper-1");

    send({ type: "agent.stopped", agentId: "helper-1", sourceSessionId: "s1" });
    expect(agent("helper-1")?.status).toBe("offline");
    engine.sweep();
    expect(agent("helper-1")).toBeDefined();
    advance(121_000);
    engine.sweep();
    expect(agent("helper-1")).toBeUndefined();
    expect(engine.getState().office?.desks.some((desk) => desk.agentId === "helper-1")).toBe(false);
  });

  it("keeps a player-edited character when its discovered session expires", () => {
    const { send, agent, engine, advance } = withTeam();
    send({ type: "session.started", agentId: "live", sourceSessionId: "s1", agent: { name: "Live", role: "Agent" } });
    const input = { id: "live", name: "Sky", role: "Tester", jobDescription: "Test releases" };
    expect(engine.execute({ type: "saveAgent", originalId: "live", input })).toEqual({ ok: true });
    send({ type: "session.ended", agentId: "live", sourceSessionId: "s1" });
    advance(121_000);
    engine.sweep();
    expect(agent("live")).toMatchObject({ ...input, status: "offline" });
  });

  it("keeps discovered agents when the configured team is re-imported", () => {
    const { send, agent, engine } = withTeam();
    send({ type: "session.started", agentId: "live-1", agent: { name: "Live", role: "Developer" } });
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    expect(agent("live-1")?.discovered).toBe(true);
    expect(engine.getState().agents).toHaveLength(6);
  });

  it("ends every agent of a session when the session ends", () => {
    const { send, agent, engine } = withTeam();
    send({ type: "session.started", agentId: "main-1", sourceSessionId: "s9", payload: { workspace: "/work" }, agent: { name: "Main", role: "Developer" } });
    send({ type: "agent.spawned", agentId: "sub-1", sourceSessionId: "s9", payload: { parentAgentId: "main-1" } });
    send({ type: "session.ended", agentId: "main-1", sourceSessionId: "s9" });
    expect(agent("main-1")?.status).toBe("offline");
    expect(agent("sub-1")?.status).toBe("offline");
    const sessions = engine.getState().sessions.filter((session) => session.sourceSessionId === "s9");
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => session.status === "ended")).toBe(true);
    expect(sessions.find((session) => session.agentId === "main-1")?.workspacePath).toBe("/work");
  });

  it("stores unattributed events without inventing an agent", () => {
    const { send, engine, emitted } = withTeam();
    expect(send({ type: "file.edited", payload: { filePath: "a.ts", attribution: "unattributed" } })).toMatchObject({ accepted: 1 });
    expect(emitted[0]?.agentId).toBeUndefined();
    expect(engine.getState().agents).toHaveLength(5);
  });
});

describe("gateway", () => {
  it("drops duplicate events and keeps the history intact", () => {
    const { send, engine, emitted } = withTeam();
    const event: CustomEvent = { id: "same", type: "tool.started", agentId: "coder", payload: { toolName: "Read" } };
    expect(send(event)).toEqual({ ok: true, accepted: 1, duplicates: 0, eventIds: ["same"] });
    expect(send(event)).toEqual({ ok: true, accepted: 0, duplicates: 1, eventIds: [] });
    expect(send([event, { ...event, id: "other" }])).toEqual({ ok: true, accepted: 1, duplicates: 1, eventIds: ["other"] });
    expect(emitted).toHaveLength(2);
    expect(engine.queryEvents({}).map((stored) => stored.id)).toEqual(["same", "other"]);
  });

  it("rejects malformed events without disturbing the engine", () => {
    const { send, engine, gateway } = withTeam();
    for (const bad of [null, "text", {}, { type: "made.up" }, { type: "tool.started", agentId: "bad id!" }, []]) {
      expect(send(bad as CustomEvent)).toMatchObject({ ok: false });
    }
    expect(gateway.ingest("claude-code", {})).toMatchObject({ ok: false });
    expect(engine.queryEvents({})).toEqual([]);
    expect(engine.getState().agents).toHaveLength(5);
  });

  it("keeps running when storage fails", () => {
    const storage = new MemoryStorage();
    const context = setup(storage);
    context.engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const errors: string[] = [];
    context.engine.onError((message) => errors.push(message));
    storage.appendEvents = () => {
      throw new Error("disk full");
    };
    expect(context.send({ type: "tool.started", agentId: "coder", payload: { toolName: "Read" } })).toMatchObject({ ok: true });
    expect(context.agent("coder")?.status).toBe("working");
    expect(errors.join()).toContain("disk full");
  });
});

describe("privacy", () => {
  it("redacts secrets in free text", () => {
    const redacted = redactText(
      'curl -H "Authorization: Bearer abcdefghijklmnop" https://bob:hunter2@host/x --token s3cr3t API_KEY=sk-abcdefghijklmnopqrstuv ghp_abcdefghijklmnopqrstuvwxyz0123',
    );
    for (const secret of ["abcdefghijklmnop", "hunter2", "s3cr3t", "sk-abcdefghijklmnopqrstuv", "ghp_abcdefghijklmnopqrstuvwxyz0123"]) {
      expect(redacted).not.toContain(secret);
    }
    expect(redacted).toContain("https://[REDACTED]@host/x");
    expect(redactText("npm run build")).toBe("npm run build");
    expect(redactText("x".repeat(500)).length).toBe(300);
  });

  it("stores only flat, redacted payload values", () => {
    expect(
      sanitizePayload({ toolName: "Bash", command: "export PASSWORD=abc123", nested: { prompt: "secret" }, toAgentIds: ["a", 5], n: 3 }, true),
    ).toEqual({ toolName: "Bash", command: "export PASSWORD=[REDACTED]", toAgentIds: ["a"], n: 3 });
  });

  it("stores only structural fields when event details are turned off", () => {
    const { send, engine } = withTeam();
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    send({ type: "tool.started", agentId: "coder", payload: { toolName: "Bash", command: "npm test", filePath: "/x/y.ts" } });
    expect(engine.queryEvents({})[0]?.payload).toEqual({ toolName: "Bash" });
  });

  it("applies the retention policy", () => {
    const { send, engine, advance } = withTeam();
    engine.execute({ type: "updateSettings", settings: { retentionDays: 1, maxEvents: 100 } });
    send({ type: "tool.started", agentId: "coder", timestamp: NOW - 3 * 86_400_000, payload: {} });
    for (let i = 0; i < 150; i++) send({ type: "tool.started", agentId: "coder", timestamp: NOW + i, payload: {} });
    advance(1000);
    expect(engine.pruneEvents()).toBe(51);
    const kept = engine.queryEvents({ limit: 1000 });
    expect(kept).toHaveLength(100);
    expect(kept[0]?.timestamp).toBe(NOW + 50);
  });
});

describe("Deduplicator", () => {
  it("forgets windowed keys after the window and bounds its memory", () => {
    const dedupe = new Deduplicator(2);
    expect(dedupe.isDuplicate("a", 0, 1000)).toBe(false);
    expect(dedupe.isDuplicate("a", 500, 1000)).toBe(true);
    expect(dedupe.isDuplicate("a", 1600, 1000)).toBe(false);
    dedupe.isDuplicate("b", 1600);
    dedupe.isDuplicate("c", 1600);
    expect(dedupe.isDuplicate("a", 1700)).toBe(false);
  });
});

describe("describeEvent", () => {
  const nameOf = (id: string) => ({ coder: "Coding Agent" })[id] ?? id;
  const event = (type: AgentEvent["type"], payload: Record<string, unknown>): AgentEvent => ({
    id: "e",
    source: "custom",
    sourceSessionId: "s",
    agentId: "orchestrator",
    type,
    timestamp: NOW,
    payload,
    confidence: "observed",
  });

  it.each([
    ["tool.started", { toolName: "Edit", filePath: "/src/auth.ts" }, "Editing auth.ts"],
    ["tool.started", { toolName: "Bash", command: "npm test" }, "Running npm test"],
    ["tool.started", { toolName: "WebSearch", query: "docs" }, "Searching docs"],
    ["tool.started", { toolName: "mcp__github__list_issues" }, "Reading mcp__github__list_issues"],
    ["tool.failed", { toolName: "Bash", error: "exit 1" }, "Bash failed: exit 1"],
    ["file.edited", { filePath: "C:\\repo\\auth.ts" }, "Modified auth.ts"],
    ["agent.message.sent", { toAgentId: "coder", kind: "delegation" }, "Assigned task to Coding Agent"],
    ["task.completed", {}, "Completed task"],
  ] as const)("%s %j -> %s", (type, payload, expected) => {
    expect(describeEvent(event(type, payload), nameOf)).toBe(expected);
  });
});

describe("interactionOf", () => {
  const event = (type: AgentEvent["type"], agentId: string | undefined, payload: Record<string, unknown>): AgentEvent => ({
    id: "e",
    source: "custom",
    sourceSessionId: "s",
    ...(agentId ? { agentId } : {}),
    type,
    timestamp: NOW,
    payload,
    confidence: "observed",
  });

  it("reads delegation, messages and meetings out of events", () => {
    expect(interactionOf(event("agent.spawned", "sub", { parentAgentId: "main" }))).toEqual({ from: "main", to: ["sub"], kind: "delegates" });
    expect(interactionOf(event("task.started", "coder", { delegatedBy: "lead" }))).toEqual({ from: "lead", to: ["coder"], kind: "delegates" });
    expect(interactionOf(event("agent.message.sent", "a", { toAgentId: "b", kind: "delegation" }))?.kind).toBe("delegates");
    expect(interactionOf(event("agent.message.sent", "a", { toAgentId: "b" }))?.kind).toBe("communicates");
    expect(interactionOf(event("agent.message.sent", "a", { toAgentIds: ["a", "b", "c"] }))).toEqual({ from: "a", to: ["b", "c"], kind: "meeting" });
    expect(interactionOf(event("agent.message.received", "b", { fromAgentId: "a" }))).toEqual({ from: "a", to: ["b"], kind: "communicates" });
  });

  it("finds nothing in ordinary, self-directed or unattributed events", () => {
    expect(interactionOf(event("tool.started", "a", { toolName: "Read" }))).toBeNull();
    expect(interactionOf(event("task.started", "a", {}))).toBeNull();
    expect(interactionOf(event("agent.message.sent", "a", { toAgentId: "a" }))).toBeNull();
    expect(interactionOf(event("agent.message.sent", undefined, { toAgentId: "b" }))).toBeNull();
  });
});

describe("MockGenerator", () => {
  it("produces a repeatable stream of valid events that the gateway accepts", () => {
    const run = () => {
      const { engine, gateway } = withTeam();
      const mock = new MockGenerator(7);
      const team = sampleTeam();
      const types: string[] = [];
      for (let step = 0; step < 300; step++) {
        const events = mock.next(team, NOW + step * 600);
        if (events.length === 0) continue;
        const result = gateway.ingest("custom", events);
        expect(result).toMatchObject({ ok: true, duplicates: 0 });
        types.push(...events.map((event) => event.type));
      }
      return { types, engine };
    };
    const first = run();
    expect(first.types).toEqual(run().types);
    for (const type of ["task.started", "tool.started", "tool.failed", "task.completed", "agent.message.sent"]) {
      expect(first.types).toContain(type);
    }
    expect(first.engine.queryEvents({ limit: 1 })[0]?.payload.simulated).toBe(true);
    expect(first.engine.getState().connections.some((connection) => connection.type === "delegates")).toBe(true);
  });
});
