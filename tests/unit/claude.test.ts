import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_HOOK_EVENTS, createClaudeCodeAdapter, sessionAgentId, subagentId } from "@agent-office/adapters/claude-code";
import { HOOK_SCRIPT_NAME } from "@agent-office/adapters/claude-code/hook-script";
import {
  hookStatus,
  INSTALLED_HOOK_EVENTS,
  installHooks,
  uninstallHooks,
  type HookPaths,
} from "@agent-office/adapters/claude-code/installer";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { EventGateway, MemoryStorage, OfficeEngine } from "@agent-office/core";
import { startEventServer, type EventServer } from "@agent-office/local-event-server";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";
import { NOW } from "./helpers";

const SESSION = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";
const MAIN = sessionAgentId(SESSION);
const hook = (name: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: name,
  session_id: SESSION,
  transcript_path: "/home/u/.claude/projects/x/transcript.jsonl",
  cwd: "/home/u/shop",
  permission_mode: "default",
  ...extra,
});

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agent-office-claude-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

describe("ClaudeCodeAdapter", () => {
  const adapter = createClaudeCodeAdapter();
  const one = (raw: unknown) => {
    const result = adapter.normalize(raw, NOW);
    if (!result.ok) throw new Error(result.error);
    return result.items[0];
  };

  it.each(Object.entries(CLAUDE_HOOK_EVENTS))("maps %s to %s", (name, type) => {
    const item = one(hook(name, { agent_id: name.startsWith("Subagent") ? "agent-7" : undefined }));
    expect(item?.event).toMatchObject({ source: "claude-code", sourceSessionId: SESSION, type, confidence: "observed", timestamp: NOW });
  });

  it("extracts the tool, a short summary of its input, and the turn as the task", () => {
    const item = one(
      hook("PreToolUse", {
        prompt_id: "turn-1",
        tool_name: "Edit",
        tool_use_id: "toolu_1",
        tool_input: { file_path: "/home/u/shop/src/auth.ts", old_string: "secret old code", new_string: "secret new code" },
      }),
    );
    expect(item?.event).toMatchObject({
      agentId: MAIN,
      taskId: "turn-1",
      payload: { toolName: "Edit", toolUseId: "toolu_1", filePath: "/home/u/shop/src/auth.ts" },
    });
    expect(JSON.stringify(item)).not.toContain("secret");
    expect(item?.agents).toEqual([{ id: MAIN, name: "Claude Code (shop)", role: "Coding Agent", source: "claude-code" }]);
  });

  it("never carries the prompt text", () => {
    const item = one(hook("UserPromptSubmit", { prompt: "my private prompt", prompt_length: 17, prompt_id: "turn-1" }));
    expect(item?.event).toMatchObject({ type: "task.started", taskId: "turn-1", payload: { promptLength: 17 } });
    expect(JSON.stringify(item)).not.toContain("private");
  });

  it("attributes events from inside a subagent to that subagent, under the session's agent", () => {
    const sub = subagentId(SESSION, "agent-7");
    const spawned = one(hook("SubagentStart", { agent_id: "agent-7", agent_type: "Explore" }));
    expect(spawned?.event).toMatchObject({ type: "agent.spawned", agentId: sub, payload: { parentAgentId: MAIN } });
    expect(spawned?.agents?.map((agent) => [agent.id, agent.name, agent.parentAgentId])).toEqual([
      [MAIN, "Claude Code (shop)", undefined],
      [sub, "Explore", MAIN],
    ]);
    const tool = one(hook("PreToolUse", { agent_id: "agent-7", agent_type: "Explore", tool_name: "Grep", tool_use_id: "t2" }));
    expect(tool?.event.agentId).toBe(sub);
  });

  it("ignores hooks it has no use for and rejects payloads that are not hook inputs", () => {
    expect(adapter.normalize(hook("PreCompact"), NOW)).toEqual({ ok: true, items: [] });
    expect(adapter.normalize(hook("SubagentStart"), NOW)).toEqual({ ok: true, items: [] });
    expect(adapter.normalize({ hook_event_name: "Stop" }, NOW).ok).toBe(false);
    expect(adapter.normalize("nope", NOW).ok).toBe(false);
  });
});

describe("Claude Code events in the engine", () => {
  function setup() {
    let now = NOW;
    const engine = new OfficeEngine(new MemoryStorage(), () => now);
    engine.load();
    const gateway = new EventGateway(engine, [createClaudeCodeAdapter()], () => now);
    const send = (name: string, extra: Record<string, unknown> = {}) => gateway.ingest("claude-code", hook(name, extra));
    const agent = (id: string) => engine.getState().agents.find((candidate) => candidate.id === id);
    return { engine, send, agent, advance: (ms: number) => (now += ms) };
  }

  it("represents a session and its subagent, and follows them to the end", () => {
    const { engine, send, agent } = setup();
    const sub = subagentId(SESSION, "agent-7");
    send("SessionStart", { source: "startup" });
    expect(agent(MAIN)).toMatchObject({ status: "idle", discovered: true, source: "claude-code" });
    expect(engine.getState().sessions[0]).toMatchObject({ agentId: MAIN, status: "active", workspacePath: "/home/u/shop" });

    send("UserPromptSubmit", { prompt_id: "p1", prompt_length: 20 });
    send("PreToolUse", { prompt_id: "p1", tool_name: "Task", tool_use_id: "t1", tool_input: { description: "Explore the code" } });
    send("SubagentStart", { agent_id: "agent-7", agent_type: "Explore" });
    expect(agent(sub)).toMatchObject({ name: "Explore", parentAgentId: MAIN, status: "working" });
    expect(engine.getState().office?.desks.filter((desk) => desk.agentId).map((desk) => desk.agentId).sort()).toEqual([MAIN, sub].sort());
    expect(engine.getState().connections.map((connection) => connection.id)).toContain(`delegates:${MAIN}->${sub}`);

    send("PostToolUseFailure", { agent_id: "agent-7", agent_type: "Explore", tool_name: "Bash", tool_use_id: "t2", error: "exit 1" });
    expect(agent(sub)?.status).toBe("error");
    send("SubagentStop", { agent_id: "agent-7", agent_type: "Explore" });
    expect(agent(sub)?.status).toBe("offline");

    send("Stop", { prompt_id: "p1" });
    expect(agent(MAIN)?.status).toBe("idle");
    expect(engine.getState().tasks.find((task) => task.id === "p1")?.status).toBe("completed");
    send("SessionEnd", { reason: "prompt_input_exit" });
    expect(agent(MAIN)?.status).toBe("offline");
  });

  it("keeps concurrent sessions apart", () => {
    const { engine, send } = setup();
    const gateway = new EventGateway(engine, [createClaudeCodeAdapter()]);
    send("PreToolUse", { tool_name: "Read", tool_use_id: "t1" });
    gateway.ingest("claude-code", { ...hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "t9" }), session_id: "ffffffff-1111-2222-3333-444444444444", cwd: "/w/api" });

    const agents = engine.getState().agents;
    expect(agents.map((agent) => [agent.name, agent.status])).toEqual([
      ["Claude Code (shop)", "working"],
      ["Claude Code (api)", "error"],
    ]);
  });

  it("deduplicates repeated deliveries but not genuinely repeated hooks", () => {
    const { engine, send, advance } = setup();
    const tool = { tool_name: "Read", tool_use_id: "t1" };
    expect(send("PreToolUse", tool)).toMatchObject({ accepted: 1 });
    expect(send("PreToolUse", tool)).toMatchObject({ accepted: 0, duplicates: 1 });
    advance(60_000);
    expect(send("PreToolUse", tool)).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(send("PostToolUse", tool)).toMatchObject({ accepted: 1 });

    expect(send("Stop", { prompt_id: "p1" })).toMatchObject({ accepted: 1 });
    expect(send("Stop", { prompt_id: "p1" })).toMatchObject({ duplicates: 1 });
    advance(5000);
    expect(send("Stop", { prompt_id: "p1" })).toMatchObject({ accepted: 1 });
    expect(engine.queryEvents({})).toHaveLength(4);
  });
});

describe("hook installer", () => {
  const USER_SETTINGS = {
    model: "opus",
    permissions: { allow: ["Bash(npm test)"] },
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/audit.sh" }] }],
      Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
    },
  };

  function paths(initial?: unknown): HookPaths & { home: string } {
    const dir = tempDir();
    const settingsPath = path.join(dir, "claude", "settings.json");
    if (initial !== undefined) {
      mkdirSync(path.dirname(settingsPath), { recursive: true });
      writeFileSync(settingsPath, typeof initial === "string" ? initial : JSON.stringify(initial, null, 2));
    }
    return { settingsPath, hookDir: path.join(dir, "home", "hooks"), home: path.join(dir, "home") };
  }
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as typeof USER_SETTINGS;
  const backups = (settingsPath: string) =>
    readdirSync(path.dirname(settingsPath)).filter((name) => name.includes("agent-office-backup"));

  it("adds its hooks next to existing ones, backs up first, and is idempotent", () => {
    const target = paths(USER_SETTINGS);
    expect(hookStatus(target)).toMatchObject({ installed: false, registeredEvents: [], settingsExists: true });

    const first = installHooks(target, NOW);
    expect(first).toMatchObject({ ok: true, changed: INSTALLED_HOOK_EVENTS.length });
    const settings = read(target.settingsPath);
    expect(settings.model).toBe("opus");
    expect(settings.permissions).toEqual(USER_SETTINGS.permissions);
    expect(settings.hooks.PreToolUse[0]).toEqual(USER_SETTINGS.hooks.PreToolUse[0]);
    expect(settings.hooks.Stop[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(Object.keys(settings.hooks).sort()).toEqual([...INSTALLED_HOOK_EVENTS].sort());
    const ours = settings.hooks.PreToolUse[1]?.hooks[0] as unknown as { command: string; async: boolean; timeout: number };
    expect(ours).toMatchObject({ type: "command", async: true, timeout: 5 });
    expect(ours.command).toMatch(/^node ".*\/agent-office-hook\.cjs"$/);
    expect(ours.command).not.toContain("\\");

    expect(backups(target.settingsPath)).toHaveLength(1);
    expect(read(path.join(path.dirname(target.settingsPath), backups(target.settingsPath)[0]!))).toEqual(USER_SETTINGS);
    expect(existsSync(path.join(target.hookDir, HOOK_SCRIPT_NAME))).toBe(true);
    expect(hookStatus(target).installed).toBe(true);

    expect(installHooks(target, NOW + 1000)).toEqual({ ok: true, changed: 0, backupPath: null });
    expect(read(target.settingsPath)).toEqual(settings);
    expect(backups(target.settingsPath)).toHaveLength(1);
  });

  it("removes only its own entries on uninstall", () => {
    const target = paths(USER_SETTINGS);
    installHooks(target, NOW);
    expect(uninstallHooks(target, NOW + 1000)).toMatchObject({ ok: true, changed: INSTALLED_HOOK_EVENTS.length });
    expect(read(target.settingsPath)).toEqual(USER_SETTINGS);
    expect(existsSync(path.join(target.hookDir, HOOK_SCRIPT_NAME))).toBe(false);
    expect(hookStatus(target)).toMatchObject({ installed: false, registeredEvents: [] });
    expect(uninstallHooks(target, NOW + 2000)).toEqual({ ok: true, changed: 0, backupPath: null });
  });

  it("creates the settings file when there is none and leaves nothing behind after uninstall", () => {
    const target = paths();
    expect(installHooks(target, NOW)).toMatchObject({ ok: true, backupPath: null });
    expect(hookStatus(target).installed).toBe(true);
    uninstallHooks(target, NOW + 1000);
    expect(read(target.settingsPath)).toEqual({});
  });

  it("repairs a stale entry instead of adding a second one", () => {
    const stale = { hooks: { Stop: [{ hooks: [{ type: "command", command: 'node "/old/place/agent-office-hook.cjs"' }] }] } };
    const target = paths(stale);
    installHooks(target, NOW);
    const stop = read(target.settingsPath).hooks.Stop;
    expect(stop).toHaveLength(1);
    expect(JSON.stringify(stop)).not.toContain("/old/place");
  });

  it("refuses to touch a settings file it cannot understand", () => {
    for (const broken of ["{ not json", "[1, 2]", '{ "hooks": [] }', '{ "hooks": { "Stop": {} } }']) {
      const target = paths(broken);
      expect(installHooks(target, NOW).ok).toBe(false);
      expect(readFileSync(target.settingsPath, "utf8")).toBe(broken);
      expect(backups(target.settingsPath)).toEqual([]);
    }
  });
});

describe("hook script", () => {
  function runHook(script: string, input: string): Promise<{ code: number | null; stdout: string; ms: number }> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, ms: Date.now() - started }));
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    });
  }

  async function installed() {
    const dir = tempDir();
    const home = path.join(dir, "home");
    const target: HookPaths = { settingsPath: path.join(dir, "claude", "settings.json"), hookDir: path.join(home, "hooks") };
    installHooks(target, NOW);
    const host = new OfficeHost(new MemoryStorage(), [createCustomAdapter(), createClaudeCodeAdapter()]);
    const server: EventServer = await startEventServer({ backend: host.backend(), token: "hook-token", port: 0 });
    let closed = false;
    const stop = async () => {
      if (closed) return;
      closed = true;
      await server.close();
      host.dispose();
    };
    cleanup.push(stop);
    writeFileSync(path.join(home, "connection.json"), JSON.stringify({ port: server.port, token: "hook-token" }));
    return { script: path.join(target.hookDir, HOOK_SCRIPT_NAME), host, home, stop };
  }

  it("delivers a minimal event to the server without printing or failing", async () => {
    const { script, host } = await installed();
    const input = JSON.stringify(
      hook("PostToolUse", {
        tool_name: "Read",
        tool_use_id: "toolu_9",
        tool_input: { file_path: "/home/u/shop/.env" },
        tool_response: { content: `API_KEY=super-secret-value ${"x".repeat(200_000)}` },
      }),
    );
    const result = await runHook(script, input);
    expect(result).toMatchObject({ code: 0, stdout: "" });

    const stored = host.engine.queryEvents({});
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ type: "tool.completed", payload: { toolName: "Read", filePath: "/home/u/shop/.env" } });
    expect(JSON.stringify(stored)).not.toContain("super-secret-value");

    const prompt = await runHook(script, JSON.stringify(hook("UserPromptSubmit", { prompt: "do not store this", prompt_id: "p1" })));
    expect(prompt.code).toBe(0);
    const task = host.engine.queryEvents({}).find((event) => event.type === "task.started");
    expect(task?.payload).toEqual({ promptLength: 17 });
  });

  it("exits cleanly and quickly when Agent Office is not running or the input is unusable", async () => {
    const { script, home, stop } = await installed();
    const input = JSON.stringify(hook("Stop"));
    await stop();
    const down = await runHook(script, input);
    expect(down).toMatchObject({ code: 0, stdout: "" });
    expect(down.ms).toBeLessThan(3500);

    rmSync(path.join(home, "connection.json"));
    expect(await runHook(script, input)).toMatchObject({ code: 0, stdout: "" });
    expect(await runHook(script, "this is not json")).toMatchObject({ code: 0, stdout: "" });
    expect(await runHook(script, "")).toMatchObject({ code: 0, stdout: "" });
  });
});
