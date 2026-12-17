import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { budgetLevel, MemoryStorage, OfficeEngine, reduceSignal, resolveBehavior } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { OfficeStore } from "@agent-office/storage";
import { sharedBoard } from "../../apps/desktop/electron/instructions";
import { ProjectBridge } from "../../apps/desktop/electron/projectBridge";
import { replay } from "../../apps/desktop/renderer/src/game/replay";

const cleanup: (() => void)[] = [];
const temp = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "office-project-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  return directory;
};
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose(); });

const event = (type: AgentEvent["type"], payload: AgentEvent["payload"] = {}, agentId = "dev"): AgentEvent => ({
  id: crypto.randomUUID(), source: "custom", sourceSessionId: "session", type, payload, agentId,
  timestamp: Date.now(), confidence: "observed",
});

describe("project bridge", () => {
  it("atomically replaces just the shared block and rejects stale or malformed edits", () => {
    const root = temp();
    const file = path.join(root, "CLAUDE.md");
    writeFileSync(file, "My rules\r\n");
    sharedBoard(root, { previous: "", body: "새 기준\nline 2" });
    const read = () => readFileSync(file, "utf8");
    expect(read()).toBe("My rules\r\n<!-- AGENT_OFFICE_SHARED_CONTEXT_START -->\r\n새 기준\r\nline 2\r\n<!-- AGENT_OFFICE_SHARED_CONTEXT_END -->\r\n");
    expect(() => sharedBoard(root, { previous: "", body: "stale" })).toThrow(/changed/);
    writeFileSync(file, read() + "Manual note\r\n");
    sharedBoard(root, { previous: sharedBoard(root), body: "Updated" });
    expect(read()).toMatch(/^My rules\r\n.*\r\nUpdated\r\n.*\r\nManual note\r\n$/);
    writeFileSync(file, read().replace("CONTEXT_END", "broken"));
    expect(() => sharedBoard(root)).toThrow(/markers/);
    writeFileSync(file, `<!-- agent-office:dev:start -->\n${read().replace("broken", "CONTEXT_END")}\n<!-- agent-office:dev:end -->`);
    expect(() => sharedBoard(root)).toThrow(/overlaps/);
  });

  it("rebuilds replay signals on seek and does not mutate the saved snapshot during playback", () => {
    const state = new OfficeEngine(new MemoryStorage()).getState();
    const marker = { ...event("git.commit"), timestamp: 1000, gitCommitHash: "b".repeat(40) };
    const usage = { ...event("resource.updated", { estimatedCostUsd: 2, contextUsageRatio: 0.91 }), timestamp: 1500 };
    const failure = { ...event("tool.failed", { exitCode: 1 }), timestamp: 2000 };
    replay.start([marker, usage, failure]);
    try {
      replay.restore({ state, timestamp: marker.timestamp }, marker);
      replay.setPlaying(true);
      replay.advance(1200);
      expect(replay.signals.dev).toMatchObject({ contextUsageRatio: 0.91, result: "failure" });
      expect(replay.usage.cost).toBe(2);
      expect(state.signals).toEqual({});
      expect(state.usage.cost).toBeUndefined();
      replay.seek(0.75);
      expect(replay.signals.dev?.result).toBeUndefined();
      expect(replay.signals.dev?.contextUsageRatio).toBe(0.91);
      replay.seek(0);
      expect(replay.signals).toEqual({});
    } finally { replay.stop(); }
  });

  it("tracks real Git worktrees, handoffs, conflicts, merges, SQLite commit snapshots and retention", async () => {
    const root = temp();
    const git = (...args: string[]) => execFileSync("git", ["--no-pager", "-c", "user.name=Fixture", "-c",
      "user.email=test@example.invalid", "-c", "commit.gpgSign=false", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "-b", "main");
    const file = path.join(root, "hello.txt");
    writeFileSync(file, "first\n");
    git("add", "hello.txt");
    git("commit", "-m", "initial");
    const other = path.join(root, "feature");
    git("worktree", "add", "-b", "feat/ui", other);
    const storage = new OfficeStore(":memory:");
    cleanup.push(() => storage.close());
    const engine = new OfficeEngine(storage);
    engine.load();
    const notices: string[] = [];
    const bridge = new ProjectBridge(engine, storage, root, (message) => notices.push(message));
    cleanup.push(() => bridge.dispose());
    await bridge.connect(root);
    engine.ingest(event("session.started", { workspace: root }));
    engine.ingest(event("session.started", { workspace: other }, "art"));
    engine.ingest(event("turn.completed", { summary: "Done" }));
    engine.ingest(event("session.started", { workspace: root }, "next"));
    expect(engine.getState().office?.rooms.find((r) => r.name === "main")?.assignedAgentIds).toEqual(["dev", "next"]);
    expect(engine.getState().office?.rooms.find((r) => r.name === "feat/ui")?.assignedAgentIds).toEqual(["art"]);
    const roomId = engine.getState().office!.rooms.find((r) => r.name === "main")!.id;
    expect(engine.execute({ type: "setRoomLocked", roomId, locked: true })).toEqual({ ok: true });
    engine.ingest(event("session.started", { workspace: other }, "design"));
    expect(engine.getState().office?.rooms.filter((r) => r.name === "main")).toMatchObject([
      { id: roomId, locked: true, assignedAgentIds: ["dev", "next"] },
    ]);
    await expect.poll(() => engine.getState().signals.next?.handoff?.payload.summary).toBe("Done");
    expect(engine.getState().signals.next?.handoff?.confidence).toBe("inferred");
    bridge.board({ previous: "", body: "Review everything" });
    git("commit", "--allow-empty", "-m", "intermediate");
    const intermediate = git("rev-parse", "HEAD");
    writeFileSync(file, "revised\n");
    git("commit", "-am", "update");
    const hash = git("rev-parse", "HEAD");
    await bridge.refresh();
    const commits = engine.queryEvents({ order: "asc" }).filter((e) => e.type === "git.commit");
    expect(commits.map((e) => e.gitCommitHash)).toEqual([intermediate, hash]);
    const commit = commits.at(-1);
    const capsule = storage.loadCapsule(commit!.timestamp, hash);
    expect(capsule?.markdown).toContain("Review everything");
    expect(capsule?.diff).toContain("+revised");
    expect(capsule?.state.agents).toHaveLength(4);
    writeFileSync(path.join(other, "hello.txt"), "other\n");
    git("-C", other, "commit", "-am", "feature");
    expect(() => git("merge", "feat/ui")).toThrow();
    await bridge.refresh();
    expect(engine.getState().signals.dev?.conflict).toBe(true);
    writeFileSync(file, "resolved\n");
    git("commit", "-am", "Merge pull request #42");
    await bridge.refresh();
    expect(engine.getState().signals.dev?.conflict).toBe(false);
    const merge = engine.queryEvents({}).find((e) => e.type === "git.merge");
    expect(resolveBehavior(merge!)).toHaveLength(4);
    expect(JSON.parse(readFileSync(path.join(root, "unlocked_items.json"), "utf8"))).toContain("gold-keyboard");
    storage.clearEvents();
    expect(storage.loadCapsule(Date.now())).toBeNull();
    expect(notices).toEqual([]);
  }, 30000);

  it("keeps unknown measurements unknown, counts deltas and skips simulated rewards", () => {
    const storage = new MemoryStorage();
    const engine = new OfficeEngine(storage);
    engine.load();
    engine.ingest(event("resource.updated", { contextUsageRatio: 2, estimatedCostUsd: -1 }));
    expect(engine.getState().signals.dev?.contextUsageRatio).toBeUndefined();
    expect(engine.getState().usage.cost).toBeUndefined();
    for (const n of [6, 7, 7, 9]) engine.ingest(event("resource.updated", { contextUsageRatio: 0.85, tokensUsedSession: n * 10, estimatedCostUsd: n }));
    expect(engine.getState().usage).toMatchObject({ cost: 9, tokens: 90 });
    expect([6.99, 7, 9, 9.01].map((value) => budgetLevel(value, 10))).toEqual(["normal", "warning", "warning", "saving"]);
    for (let i = 0; i < 20; i++) engine.ingest(event("tool.completed", { simulated: true }));
    expect(engine.getState().unlocked).toEqual([]);
    engine.ingest(event("tool.started", { command: "npm install example" }));
    expect(engine.getState().signals.dev?.approval?.payload.risk).toBe(true);
    engine.ingest(event("tool.completed", { exitCode: 1, error: "failed" }));
    expect(engine.getState().signals.dev?.approval).toBeUndefined();
    expect(engine.getState().signals.dev?.result).toBe("failure");
    for (let i = 0; i < 20; i++) engine.ingest(event("tool.completed", { exitCode: 0 }));
    expect(engine.getState().unlocked).toEqual(["safety-sign"]);
    for (let i = 0; i < 100; i++) engine.ingest({ ...event("git.commit"), gitCommitHash: (i % 99).toString(16).padStart(40, "0") });
    expect(engine.getState().unlocked).not.toContain("monstera");
    engine.ingest({ ...event("git.commit"), gitCommitHash: "a".repeat(40) });
    engine.flush();
    const restored = new OfficeEngine(storage);
    restored.load();
    expect(restored.getState().unlocked).toEqual(["safety-sign", "monstera"]);
    expect(reduceSignal(engine.getState().signals.dev!, event("session.started"))).toEqual({});
  });
});
