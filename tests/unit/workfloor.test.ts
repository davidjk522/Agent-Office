import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  cleanlinessOf, countResults, EventGateway, isVerification, MemoryStorage, OfficeEngine, reduceLocks, resolveBehavior, type FileLock,
} from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { ProjectBridge, surveyProject } from "../../apps/desktop/electron/projectBridge";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

const event = (type: AgentEvent["type"], agentId: string, payload: AgentEvent["payload"] = {}): AgentEvent => ({
  id: crypto.randomUUID(), source: "custom", sourceSessionId: "s", type, agentId, payload, timestamp: Date.now(), confidence: "observed",
});

function office() {
  const engine = new OfficeEngine(new MemoryStorage());
  engine.load();
  const gateway = new EventGateway(engine, [createCustomAdapter(), createClaudeCodeAdapter()]);
  const seen: AgentEvent[] = [];
  engine.onEvent((item) => seen.push(item));
  const send = (item: CustomEvent) => gateway.ingest("custom", item);
  for (const [id, role] of [["ann", "Developer"], ["bo", "Developer"], ["rev", "Code Reviewer"]] as const) {
    engine.registerAgent({ id, name: id, role });
  }
  const status = (id: string) => engine.getState().agents.find((agent) => agent.id === id)?.status;
  return { engine, gateway, seen, send, status };
}

describe("file locks", () => {
  it("gives a file to the first editor, queues the next and hands it over", () => {
    const edit = (agent: string, call: string, filePath = "C:\\work\\src\\auth.ts") => event("tool.started", agent, { toolName: "Edit", toolUseId: call, filePath });
    let locks: FileLock[] = [];
    const apply = (item: AgentEvent) => {
      const change = reduceLocks(locks, item);
      locks = change.locks;
      return change;
    };
    expect(apply(event("tool.started", "ann", { toolName: "Read", toolUseId: "r", filePath: "C:\\work\\src\\auth.ts" })).locks).toEqual([]);
    apply(edit("ann", "a1"));
    // Another spelling of the same Windows path is the same file.
    expect(apply(edit("bo", "b1", "c:/work/src/AUTH.ts")).contended).toEqual({ filePath: "C:\\work\\src\\auth.ts", ownerAgentId: "ann" });
    expect(apply(edit("bo", "b1", "c:/work/src/AUTH.ts")).contended).toBeUndefined();
    expect(locks).toMatchObject([{ ownerAgentId: "ann", waitingAgentIds: ["bo"] }]);
    // Finishing some other call changes nothing.
    expect(apply(event("tool.completed", "ann", { toolUseId: "other" })).locks).toBe(locks);
    expect(apply(event("tool.completed", "ann", { toolUseId: "a1" })).released).toEqual({ filePath: "C:\\work\\src\\auth.ts", toAgentIds: ["bo"] });
    expect(locks).toMatchObject([{ ownerAgentId: "bo", waitingAgentIds: [] }]);
    apply(edit("ann", "a2"));
    // A waiting agent whose own call ended simply leaves the queue; a finished turn drops everything it held.
    expect(apply(event("tool.failed", "ann", { toolUseId: "a2" })).released).toBeUndefined();
    expect(apply(event("turn.completed", "bo")).locks).toEqual([]);
  });

  it("makes the second editor wait in the office and tells who it waits for, also with event details off", () => {
    const { engine, send, seen, status } = office();
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    send({ type: "tool.started", agentId: "ann", payload: { toolName: "Write", toolUseId: "a1", filePath: "/repo/app.ts" } });
    send({ type: "tool.started", agentId: "bo", payload: { toolName: "Edit", toolUseId: "b1", filePath: "/repo/app.ts" } });
    const contended = seen.find((item) => item.type === "file.lock.contended");
    expect(contended).toMatchObject({ agentId: "bo", payload: { ownerAgentId: "ann" } });
    expect(contended?.payload).not.toHaveProperty("filePath");
    expect(resolveBehavior({ ...contended!, payload: { ownerAgentId: "ann" } })).toMatchObject([{ agentId: "bo", action: "waiting", target: { kind: "agent", agentId: "ann" } }]);
    expect(status("bo")).toBe("waiting");
    expect(engine.getState().locks).toMatchObject([{ filePath: "/repo/app.ts", ownerAgentId: "ann", waitingAgentIds: ["bo"] }]);

    send({ type: "tool.completed", agentId: "ann", payload: { toolName: "Write", toolUseId: "a1" } });
    expect(seen.at(-1)).toMatchObject({ type: "file.lock.released", agentId: "ann", payload: { toAgentIds: ["bo"] } });
    expect(engine.getState().locks).toMatchObject([{ ownerAgentId: "bo", waitingAgentIds: [] }]);
    engine.execute({ type: "removeAgent", agentId: "bo" });
    expect(engine.getState().locks).toEqual([]);
  });
});

describe("build conveyor and reviews", () => {
  it("recognizes checks and counts what their output reports", () => {
    expect(["npm test", "cd app && pnpm run build", "npx vitest run", "cargo clippy", "python -m pytest -q", "tsc --noEmit"].every(isVerification)).toBe(true);
    expect(["npm install", "git status", "echo test", "cargo run", undefined].some(isVerification)).toBe(false);
    expect(countResults(" ✓ adds\n ✗ divides\nPASS src/a.test.ts\nFAILED tests/b.py::c\nok 3 - parses\nnot ok 4 - prints\nError: boom\nlooks ok\nnothing here")).toEqual({ passed: 4, failed: 4 });
  });

  it("follows a check from start to result and turns a reviewer's check into a verdict", () => {
    const { engine, send, seen } = office();
    send({ type: "tool.started", agentId: "ann", payload: { toolName: "Bash", toolUseId: "t1", command: "npm install" } });
    expect(engine.getState().pipeline).toBeNull();
    send({ type: "tool.started", agentId: "ann", payload: { toolName: "Bash", toolUseId: "t2", command: "npm test" } });
    expect(engine.getState().pipeline).toMatchObject({ isRunning: true, command: "npm test", agentId: "ann", totalItems: 0 });
    // Someone else's result does not end it.
    send({ type: "tool.completed", agentId: "bo", payload: { toolName: "Bash", toolUseId: "t9" } });
    expect(engine.getState().pipeline?.isRunning).toBe(true);
    send({ type: "tool.completed", agentId: "ann", payload: { toolName: "Bash", toolUseId: "t2", passCount: 7, failCount: 0, exitCode: 0 } });
    expect(engine.getState().pipeline).toMatchObject({ isRunning: false, passedItems: 7, failedItems: 0, totalItems: 7, lastExitCode: 0 });
    // A developer running tests is not a review.
    expect(seen.some((item) => item.type === "review.completed")).toBe(false);

    send({ type: "handoff", agentId: "ann", payload: { toAgentId: "rev", summary: "Please check" } });
    send({ type: "tool.started", agentId: "rev", payload: { toolName: "Bash", toolUseId: "t3", command: "npm run lint" } });
    send({ type: "tool.failed", agentId: "rev", payload: { toolName: "Bash", toolUseId: "t3", passCount: 2, failCount: 3 } });
    const verdict = seen.find((item) => item.type === "review.completed");
    expect(verdict).toMatchObject({ agentId: "rev", confidence: "inferred", payload: { verdict: "REJECT", toAgentId: "ann", failCount: 3, exitCode: 1 } });
    expect(engine.getState().signals.ann?.review).toBe(verdict);
    expect(engine.getState().signals.rev?.review).toBe(verdict);
    // A rejection sends the author back to work; a pass is celebrated by both.
    expect(resolveBehavior(verdict!)).toMatchObject([{ agentId: "ann", action: "debugging" }]);
    send({ type: "review.completed", agentId: "rev", payload: { verdict: "PASS", toAgentId: "ann" } });
    expect(resolveBehavior(seen.at(-1)!).map((behavior) => [behavior.agentId, behavior.action])).toEqual([["rev", "celebrating"], ["ann", "celebrating"]]);
    expect(engine.getState().signals.ann?.review?.payload.verdict).toBe("PASS");
  });
});

describe("project survey", () => {
  function repository() {
    const root = mkdtempSync(path.join(tmpdir(), "office-survey-"));
    cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
    const git = (...args: string[]) => execFileSync("git", ["--no-pager", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgSign=false", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
    const write = (name: string, body: string) => writeFileSync(path.join(root, name), body);
    return { root, git, write };
  }

  it("reads the stack from build files and counts the notes in tracked files only", async () => {
    const { root, git, write } = repository();
    expect(cleanlinessOf()).toBe("NORMAL");
    expect([cleanlinessOf(4, 5), cleanlinessOf(5, 5), cleanlinessOf(20, 9), cleanlinessOf(30, 0)]).toEqual(["SPARKLING", "DUSTY", "DUSTY", "COBWEBS"]);
    write("package.json", JSON.stringify({ devDependencies: { typescript: "^5" } }));
    write("requirements.txt", "numpy\ntorch==2.4\n");
    write("Dockerfile", "FROM node:22\n");
    // Without a repository there is no telling which files are the project's, so nothing is counted.
    expect(await surveyProject(root)).toEqual({ detectedStacks: ["node", "typescript", "python", "pytorch", "docker"], todoCount: 0, fixmeCount: 0, cleanlinessLevel: "NORMAL" });
    git("init", "-b", "main");
    write("a.ts", Array.from({ length: 8 }, (_, line) => `// TODO: item ${line}`).join("\n") + "\n// TODOS are not a note\n");
    write("b.py", "# FIXME: one\n# FIXME: two\n");
    git("add", "a.ts", "b.py");
    write("untracked.ts", "// TODO: not part of the project yet\n");
    expect(await surveyProject(root)).toMatchObject({ todoCount: 8, fixmeCount: 2, cleanlinessLevel: "DUSTY" });
  }, 30_000);

  it("updates the office when a commit cleans notes up, and runs the last check again on request", async () => {
    const { root, git, write } = repository();
    git("init", "-b", "main");
    write("notes.ts", Array.from({ length: 12 }, (_, line) => `// TODO: item ${line}`).join("\n") + "\n");
    write("check.js", "console.log('PASS one');\nconsole.log('FAIL two');\n");
    write("package.json", JSON.stringify({ name: "fixture", scripts: { test: "node check.js" } }));
    git("add", ".");
    git("commit", "-m", "start");
    const storage = new MemoryStorage();
    const engine = new OfficeEngine(storage);
    engine.load();
    const seen: AgentEvent[] = [];
    engine.onEvent((item) => seen.push(item));
    const notices: string[] = [];
    const bridge = new ProjectBridge(engine, storage, root, (message) => notices.push(message));
    cleanup.push(() => bridge.dispose());
    expect(() => bridge.checkPlan()).toThrow(/Connect the project/);
    await bridge.connect(root);
    expect(engine.getState().interior).toMatchObject({ detectedStacks: ["node"], todoCount: 12, cleanlinessLevel: "DUSTY" });
    expect(seen.filter((item) => item.type === "env.scan.updated")).toMatchObject([{ payload: { todoCount: 12, cleanliness: "DUSTY" } }]);
    engine.ingest(event("session.started", "ann", { workspace: root }));
    await bridge.refresh();
    expect(seen.filter((item) => item.type === "env.scan.updated")).toHaveLength(1);

    write("notes.ts", "// TODO: the last one\n");
    git("commit", "-am", "tidy up");
    await bridge.refresh();
    expect(engine.getState().interior).toMatchObject({ todoCount: 1, cleanlinessLevel: "SPARKLING" });
    expect(seen.at(-1)).toMatchObject({ type: "env.scan.updated", payload: { cleaned: 11, participants: ["ann"], cleanliness: "SPARKLING" } });

    expect(() => bridge.checkPlan()).toThrow(/No build, test or lint run/);
    engine.ingest(event("tool.started", "ann", { toolName: "Bash", toolUseId: "t1", command: "npm test" }));
    engine.ingest(event("tool.completed", "ann", { toolName: "Bash", toolUseId: "t1" }));
    expect(bridge.checkPlan()).toMatchObject({ command: "npm test", running: false });
    // Only the command the user was shown may run.
    expect(() => bridge.runCheck("npm test && del /q *")).toThrow(/changed/);
    bridge.runCheck("npm test");
    expect(() => bridge.runCheck("npm test")).toThrow(/already running/);
    expect(engine.getState().pipeline).toMatchObject({ isRunning: true, local: true, command: "npm test" });
    await expect.poll(() => engine.getState().pipeline?.isRunning, { timeout: 30_000 }).toBe(false);
    expect(engine.getState().pipeline).toMatchObject({ local: true, passedItems: 1, failedItems: 1, totalItems: 2, lastExitCode: 0 });
    expect(seen.some((item) => item.type === "review.completed")).toBe(false);

    await bridge.connect("");
    expect(engine.getState().interior).toBeNull();
    expect(notices).toEqual([]);
  }, 60_000);
});
