import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateOffice } from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import { DEFAULT_SETTINGS, type AgentEvent, type OfficeSnapshot } from "@agent-office/shared";
import { sampleTeam, teamOf } from "./helpers";

function snapshotOf(agents = sampleTeam()): OfficeSnapshot {
  const { office, characters } = generateOffice(agents);
  return { agents, office, characters };
}

describe("OfficeStore", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const task of cleanup.splice(0).reverse()) task();
  });

  const tempDatabase = () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-office-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, "office.sqlite");
  };
  const open = (path: string) => {
    const store = new OfficeStore(path);
    cleanup.push(() => store.close());
    return store;
  };

  it("returns null before anything is saved", () => {
    expect(open(":memory:").loadSnapshot()).toBeNull();
  });

  it("restores the exact office after the application restarts", () => {
    const path = tempDatabase();
    const snapshot = snapshotOf();
    snapshot.office.rooms[1] = { ...snapshot.office.rooms[1]!, locked: true };
    snapshot.agents[2] = { ...snapshot.agents[2]!, appearance: { characterId: "char-03", color: "#aa5500" } };

    const first = new OfficeStore(path);
    first.saveSnapshot(snapshot);
    first.close();

    const started = performance.now();
    const restored = open(path).loadSnapshot();
    expect(performance.now() - started).toBeLessThan(3000);
    expect(restored).toEqual(snapshot);
  });

  it("replaces the previous state on every save", () => {
    const store = open(":memory:");
    store.saveSnapshot(snapshotOf(teamOf(20)));
    const smaller = snapshotOf(teamOf(3));
    store.saveSnapshot(smaller);
    expect(store.loadSnapshot()).toEqual(smaller);
  });

  it("refuses an invalid snapshot and keeps the stored one", () => {
    const store = open(":memory:");
    const snapshot = snapshotOf();
    store.saveSnapshot(snapshot);
    const broken = { ...snapshot, office: { ...snapshot.office, width: -1 } };
    expect(() => store.saveSnapshot(broken)).toThrow();
    expect(store.loadSnapshot()).toEqual(snapshot);
  });

  it("stores, queries and prunes the event history", () => {
    const store = open(":memory:");
    const event = (id: string, timestamp: number, agentId?: string): AgentEvent => ({
      id,
      source: "custom",
      sourceSessionId: "s",
      ...(agentId ? { agentId } : {}),
      type: "tool.started",
      timestamp,
      payload: { toolName: "Read" },
      confidence: "observed",
    });
    store.appendEvents([event("a", 10, "coder"), event("b", 20), event("c", 30, "coder")]);
    store.appendEvents([event("a", 99, "coder")]);

    expect(store.queryEvents({}).map((stored) => stored.id)).toEqual(["a", "b", "c"]);
    expect(store.queryEvents({})[0]).toEqual(event("a", 10, "coder"));
    expect(store.queryEvents({ agentId: "coder", order: "desc" }).map((stored) => stored.id)).toEqual(["c", "a"]);
    expect(store.queryEvents({ since: 15, until: 25 }).map((stored) => stored.id)).toEqual(["b"]);
    expect(store.queryEvents({ limit: 1, order: "desc" }).map((stored) => stored.id)).toEqual(["c"]);

    expect(store.pruneEvents(15, 1)).toBe(2);
    expect(store.queryEvents({}).map((stored) => stored.id)).toEqual(["c"]);
    store.clearEvents();
    expect(store.queryEvents({})).toEqual([]);
  });

  it("round-trips sessions, tasks, connections and settings", () => {
    const path = tempDatabase();
    const records = {
      sessions: [{ id: "s", agentId: "coder", sourceSessionId: "abc", status: "ended" as const, startedAt: 1, endedAt: 2 }],
      tasks: [{ id: "t", title: "Fix", status: "active" as const, source: "custom" as const, sourceSessionId: "abc", startedAt: 1 }],
      connections: [{ id: "c", fromAgentId: "a", toAgentId: "b", type: "delegates" as const, lastInteractionAt: 5, interactionCount: 2 }],
    };
    const first = new OfficeStore(path);
    first.saveRuntime(records);
    first.saveSettings({ ...DEFAULT_SETTINGS, retentionDays: 3 });
    first.close();

    const second = open(path);
    expect(second.loadRuntime()).toEqual(records);
    expect(second.loadSettings()).toEqual({ ...DEFAULT_SETTINGS, retentionDays: 3 });
  });

  it("upgrades a database created by the first release", () => {
    const path = tempDatabase();
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
      source TEXT NOT NULL, parent_agent_id TEXT, responsibilities TEXT NOT NULL, tools TEXT NOT NULL, status TEXT NOT NULL,
      current_task_id TEXT, character_id TEXT NOT NULL, color TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    legacy.close();

    const store = open(path);
    const snapshot = snapshotOf();
    snapshot.agents[0] = { ...snapshot.agents[0]!, discovered: true };
    store.saveSnapshot(snapshot);
    expect(store.loadSnapshot()).toEqual(snapshot);
  });
});
