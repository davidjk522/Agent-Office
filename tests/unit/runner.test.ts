import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { MemoryStorage } from "@agent-office/core";
import { ClaudeRunner, findClaude } from "../../apps/desktop/electron/claudeRunner";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";

const FAKE = path.resolve("tests/fixtures/fake-claude.cjs");
const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

/** An office with one character, and a runner that starts the stand-in CLI instead of the real one. */
function setup(source: "claude-code" | "custom" = "custom") {
  const folder = mkdtempSync(path.join(tmpdir(), "office-runner-"));
  const storage = new MemoryStorage();
  const host = new OfficeHost(storage, [createCustomAdapter(), createClaudeCodeAdapter()]);
  host.engine.registerAgent({ id: "dev", name: "Dev", role: "Developer", source, jobDescription: "Keep the build green." });
  // As if the app had been started from a Claude Code terminal.
  const env = { ...process.env, AGENT_OFFICE_CLAUDE_PATH: FAKE, CLAUDECODE: "1" };
  const runner = new ClaudeRunner(host, storage, () => folder, () => undefined, env);
  // The folder is free once the stand-in, whose working directory it is, has gone.
  cleanup.push(() => rm(folder, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }), () => host.dispose(), () => runner.dispose());

  const state = () => host.engine.getState();
  const tasks = () => host.control.getState().tasks;
  const ask = (description: string) =>
    (host.control.request({ action: "assignTask", agentId: "dev", description, priority: "normal" }) as { taskId: string }).taskId;
  const task = (id: string) => tasks().find((candidate) => candidate.id === id)?.status;
  const session = () => runner.snapshot().sessions.dev;
  const said = () => runner.snapshot().transcripts.dev?.map((entry) => `${entry.kind}: ${entry.text}`) ?? [];
  const launch = () => JSON.parse(readFileSync(path.join(folder, "fake-claude-launch.json"), "utf8")) as { args: string[]; managed: string; nested: string | null };
  const answer = (decision: "APPROVE" | "REJECT" | "RETRY", overrideInstruction?: string) =>
    host.control.request({ action: "resolveApproval", agentId: "dev", requestId: session()?.approval?.requestId, decision, overrideInstruction });
  return { folder, host, runner, state, ask, task, session, said, launch, answer };
}

describe("Claude Code sessions run by the app", () => {
  it("starts Claude Code for a character, gives it work and reports what it reports", async () => {
    // A character first seen through hooks cannot be commanded; one whose session the app runs can.
    const { folder, host, runner, state, ask, task, session, said, launch, answer } = setup("claude-code");
    const capabilities = () => host.control.getState().capabilities.dev;
    expect(capabilities()?.canAssignTask).toBe(false);
    expect(() => runner.start("ghost", "ask", false)).toThrow(/no longer exists/);

    runner.start("dev", "ask", false);
    expect(() => runner.start("dev", "ask", false)).toThrow(/already running/);
    expect(capabilities()).toMatchObject({ canAssignTask: true, canPause: true, canResume: true, canResolveApproval: true, canCompact: true, canJoinMeeting: false });
    expect(state().signals.dev).toMatchObject({ managed: true });
    expect(state().agents.find((agent) => agent.id === "dev")?.status).toBe("idle");

    const first = ask("say hello");
    await expect.poll(() => task(first)).toBe("completed");
    expect(said()).toContain("you: say hello");
    expect(said()).toContain("claude: Echo: say hello");
    expect(state().usage.cost).toBeCloseTo(0.01);
    expect(state().signals.dev).toMatchObject({ contextUsageRatio: 0.85, estimatedCostUsd: 0.01 });
    expect(session()).toMatchObject({ state: "idle", model: "fake-model", cwd: folder, costUsd: 0.01 });

    const started = launch();
    const sessionId = started.args[started.args.indexOf("--session-id") + 1] as string;
    expect(started).toMatchObject({ managed: "1", nested: null });
    expect(started.args.at(-1)).toContain("agent `dev` (Dev, Developer)");
    expect(started.args.at(-1)).toContain("Keep the build green.");
    // The session's own hooks would otherwise show it a second time, as a stranger.
    expect(host.backend().ingest("claude-code", { hook_event_name: "SessionStart", session_id: sessionId })).toMatchObject({ accepted: 0 });
    expect(state().agents).toHaveLength(1);

    // Claude Code asks before writing. Until the user answers, nothing is written.
    const refused = ask("write the note");
    await expect.poll(() => session()?.state).toBe("approval");
    expect(state().signals.dev?.approval).toMatchObject({ type: "approval.required", payload: { summary: "Write: note.txt", diff: "+hi" } });
    expect(session()?.approval?.detail).toContain("Writing a file needs approval.");
    expect(state().agents[0]?.status).toBe("waiting");
    expect(answer("RETRY").status).toBe("failed");
    expect(answer("RETRY", "Call it todo.txt").status).toBe("requested");
    await expect.poll(() => task(refused)).toBe("completed");
    expect(said().at(-2)).toContain("Not written. The user did not approve this. Do this instead: Call it todo.txt");
    expect(existsSync(path.join(folder, "note.txt"))).toBe(false);
    // Turning a request down is not a failure of the tool.
    expect(state().signals.dev?.approval).toBeUndefined();
    expect(state().signals.dev?.error).toBeUndefined();
    expect(state().workloads[0]?.activeToolCount).toBe(0);

    const allowed = ask("write it now");
    await expect.poll(() => session()?.state).toBe("approval");
    expect(answer("APPROVE").status).toBe("requested");
    await expect.poll(() => task(allowed)).toBe("completed");
    expect(readFileSync(path.join(folder, "note.txt"), "utf8")).toBe("hi");
    expect(state().signals.dev?.result).toBe("success");

    const failing = ask("run the broken tests");
    await expect.poll(() => task(failing)).toBe("completed");
    expect(state().signals.dev).toMatchObject({ result: "failure", error: { payload: { toolName: "Bash", error: "Exit code 1\n2 tests failed" } } });
  }, 60_000);

  it("queues messages, stops a turn, pauses the process and ends the session", async () => {
    const { folder, host, runner, state, ask, task, session, said, launch } = setup();
    const control = (action: "pause" | "resume" | "compact") => host.control.request({ action, agentId: "dev" });
    runner.start("dev", "acceptEdits", false);
    await expect.poll(() => existsSync(path.join(folder, "fake-claude-launch.json"))).toBe(true);
    expect(launch().args).toContain("acceptEdits");

    const slow = ask("a slow job");
    await expect.poll(() => task(slow)).toBe("running");
    const next = ask("then this");
    const urgent = (host.control.request({ action: "assignTask", agentId: "dev", description: "but first this", priority: "urgent" }) as { taskId: string }).taskId;
    await expect.poll(() => session()).toMatchObject({ state: "working", queued: 2 });
    expect([task(slow), task(next), task(urgent)]).toEqual(["running", "assigned", "assigned"]);

    // Pausing suspends the real process; the office says so only once that has happened.
    expect(control("pause").status).toBe("requested");
    await expect.poll(() => state().signals.dev?.paused, { timeout: 60_000 }).toBe(true);
    expect(session()?.state).toBe("paused");
    expect(() => runner.interrupt("dev")).toThrow(/Resume/);
    control("resume");
    await expect.poll(() => state().signals.dev?.paused, { timeout: 60_000 }).toBe(false);

    runner.interrupt("dev");
    await expect.poll(() => task(slow)).toBe("failed");
    expect(host.control.getState().commands.find((command) => command.taskId === slow)?.message).toBe("Stopped by you.");
    // The interrupted tool call is closed without counting as an error.
    expect(state().signals.dev?.error).toBeUndefined();
    await expect.poll(() => [task(urgent), task(next)]).toEqual(["completed", "completed"]);
    const order = said().filter((line) => line.startsWith("you:"));
    expect(order).toEqual(["you: a slow job", "you: but first this", "you: then this"]);

    const delegated = ask("delegate the search");
    await expect.poll(() => task(delegated)).toBe("completed");
    const sub = state().agents.find((agent) => agent.parentAgentId === "dev");
    expect(sub).toMatchObject({ name: "Explore", discovered: true, status: "offline", source: "claude-code" });
    expect(host.control.getState().capabilities[sub!.id]?.canAssignTask).toBe(false);

    expect(control("compact").status).toBe("requested");
    await expect.poll(() => said().at(-2)).toBe("note: The conversation was compacted.");

    const sessionId = launch().args[launch().args.indexOf("--session-id") + 1];
    const unfinished = ask("one more slow job");
    await expect.poll(() => task(unfinished)).toBe("running");
    await runner.stop("dev");
    await expect.poll(() => session()?.state).toBe("ended");
    expect(session()?.error).toBeUndefined();
    expect(task(unfinished)).toBe("failed");
    expect(state().agents.find((agent) => agent.id === "dev")?.status).toBe("offline");
    expect(state().signals.dev?.managed).toBeUndefined();
    expect(host.control.request({ action: "assignTask", agentId: "dev", description: "anyone there?", priority: "normal" }).status).toBe("unsupported");

    runner.start("dev", "ask", true);
    await expect.poll(() => launch().args).toEqual(expect.arrayContaining(["--resume", sessionId]));
    expect(launch().args).not.toContain("--session-id");
  }, 120_000);

  it("keeps a second session from writing a file the first is still writing", async () => {
    const { host, runner, state, ask, task, session, answer } = setup();
    host.engine.registerAgent({ id: "peer", name: "Peer", role: "Developer" });
    const peer = () => runner.snapshot().sessions.peer;
    runner.start("dev", "ask", false);
    runner.start("peer", "ask", false);

    const first = ask("write the note");
    await expect.poll(() => session()?.state).toBe("approval");
    const second = (host.control.request({ action: "assignTask", agentId: "peer", description: "write it too", priority: "normal" }) as { taskId: string }).taskId;
    // The second request is not even offered for approval while the first agent has the file.
    await expect.poll(() => runner.snapshot().transcripts.peer?.at(-1)?.text).toBe("Waiting for Dev to finish editing note.txt.");
    expect(state().locks).toMatchObject([{ ownerAgentId: "dev", waitingAgentIds: ["peer"] }]);
    expect(peer()).toMatchObject({ state: "working" });
    expect(peer()?.approval).toBeUndefined();
    expect(state().signals.peer?.approval).toBeUndefined();
    expect(state().agents.find((agent) => agent.id === "peer")?.status).toBe("waiting");

    answer("APPROVE");
    await expect.poll(() => task(first)).toBe("completed");
    await expect.poll(() => peer()?.state).toBe("approval");
    expect(state().locks).toMatchObject([{ ownerAgentId: "peer", waitingAgentIds: [] }]);
    host.control.request({ action: "resolveApproval", agentId: "peer", requestId: peer()?.approval?.requestId, decision: "REJECT" });
    await expect.poll(() => task(second)).toBe("completed");
    expect(state().locks).toEqual([]);
  }, 60_000);

  it("says why Claude Code cannot be started instead of failing silently", () => {
    const { runner, host } = setup();
    expect(findClaude({ PATH: "", AGENT_OFFICE_CLAUDE_PATH: path.join(tmpdir(), "no-such-claude") })).toMatchObject({ error: expect.stringContaining("not found") });
    expect(() => runner.start("dev", "ask", true)).toThrow(/no earlier conversation/);
    expect(() => runner.setFolder("dev", path.join(tmpdir(), "no-such-folder"))).toThrow(/does not exist/);
    expect(host.managedAgents.size).toBe(0);
  });
});
