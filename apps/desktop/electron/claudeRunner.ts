import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { toolPayload } from "@agent-office/adapters/claude-code";
import { classifyTool, countResults, isLongRun, isVerification, lockKey, parseProgress, type DeliveredCommand, type EngineStorage } from "@agent-office/core";
import { IdSchema, type AgentEventType, type CommandKind, type DiscoveredAgent, type TaskPriority } from "@agent-office/shared";
import { setSuspendedAsync } from "../../../services/mcp-server/suspend";
import type { OfficeHost } from "./officeHost";

/**
 * Runs Claude Code sessions for characters, so nobody has to open a terminal. Each session is
 * the installed `claude` CLI in its non-interactive mode, talking JSON lines over stdin and
 * stdout. What it prints becomes office events; what the user asks for in the office (a task,
 * an approval, pause, resume, compact) reaches it through the same command queue any other
 * agent polls, so nothing is marked done until Claude Code itself says so.
 */

const MODES = ["ask", "acceptEdits"] as const;
export type RunnerMode = (typeof MODES)[number];

export const RunnerRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("folder"), agentId: IdSchema }),
  z.object({ action: z.literal("start"), agentId: IdSchema, mode: z.enum(MODES), resume: z.boolean() }),
  z.object({ action: z.literal("interrupt"), agentId: IdSchema }),
  z.object({ action: z.literal("stop"), agentId: IdSchema }),
]);
export type RunnerRequest = z.infer<typeof RunnerRequest>;

export type RunnerEntry = { seq: number; at: number; kind: "you" | "claude" | "tool" | "note" | "error"; text: string };
export type RunnerApproval = { requestId: string; summary: string; detail: string };
export type RunnerSession = {
  agentId: string;
  state: "idle" | "working" | "approval" | "paused" | "ended";
  cwd: string;
  mode: RunnerMode;
  model?: string;
  pid?: number;
  /** What the turns so far would cost at API prices, as Claude Code reports it. */
  costUsd?: number;
  /** Messages waiting for the current turn to end. */
  queued: number;
  approval?: RunnerApproval;
  error?: string;
};
const SavedSchema = z.record(z.string(), z.object({ cwd: z.string().optional(), mode: z.enum(MODES).optional(), sessionId: z.string().optional() }));
export type RunnerSaved = z.infer<typeof SavedSchema>[string];
export type RunnerSnapshot = {
  cli: { path?: string; error?: string };
  /** The connected project, offered when a character has no folder of its own. */
  defaultCwd: string;
  saved: Record<string, RunnerSaved>;
  sessions: Record<string, RunnerSession>;
  transcripts: Record<string, RunnerEntry[]>;
};
export type RunnerUpdate = { agentId: string; session: RunnerSession | null; entries: RunnerEntry[]; reset?: boolean };

type Json = Record<string, unknown>;
type Prompt = { commandId: string; taskId?: string; text: string; priority: TaskPriority; order: number };
type Pending = {
  requestId: string; cliId: string; input: Json; toolUseId?: string; summary: string; detail: string; payload: Json; announced: boolean;
  /** The file this would edit, while another agent is still editing it. */
  heldFor?: string;
};
type Live = {
  agentId: string;
  /** Identifies this process in events; usage totals restart with every process. */
  run: string;
  child: ChildProcess;
  cwd: string;
  mode: RunnerMode;
  sessionId: string;
  model?: string;
  paused: boolean;
  ended: boolean;
  /** The agent was removed: finish quietly. */
  silent: boolean;
  stopping: boolean;
  interrupting: boolean;
  error?: string;
  stderr: string;
  prompts: Prompt[];
  order: number;
  active?: Prompt;
  approvals: Pending[];
  asked: number;
  tools: Map<string, { name: string; actor: string; command?: string }>;
  /** Task tool call id -> the subagent it started. */
  subs: Map<string, string>;
  denied: Set<string>;
  costUsd?: number;
  context?: number;
  transcript: RunnerEntry[];
  seq: number;
  chain: Promise<void>;
  keepalive?: ReturnType<typeof setInterval>;
};

const SUPPORTS: readonly CommandKind[] = ["assignTask", "pause", "resume", "resolveApproval", "compact"];
const PRIORITY: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const MAX_ENTRIES = 300;
const KEEPALIVE_MS = 20_000;
const STOP_GRACE_MS = 4000;

const record = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
const items = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);
const clip = (value: string, length: number) => (value.length > length ? `${value.slice(0, length - 1)}…` : value);
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
// An empty file is a Windows app alias (for example of a desktop app with the same name), not a program.
const isFile = (file: string) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() === true && stat.size > 0;
};

export type ClaudeCli = { command: string; prefix: string[]; path: string; env?: Record<string, string> };

/** Locates the installed Claude Code. `AGENT_OFFICE_CLAUDE_PATH` overrides the search. */
export function findClaude(env: NodeJS.ProcessEnv = process.env): ClaudeCli | { error: string } {
  const windows = process.platform === "win32";
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const search = (names: string[], extra: string[] = []) => {
    for (const dir of [...dirs, ...extra]) {
      for (const name of names) if (isFile(path.join(dir, name))) return path.join(dir, name);
    }
    return undefined;
  };
  // An app started from the desktop may not have the shell's PATH, so the usual places are tried too.
  const usual = [path.join(homedir(), ".local", "bin"), path.join(homedir(), ".claude", "local"), "/usr/local/bin", "/opt/homebrew/bin"];
  let file = env.AGENT_OFFICE_CLAUDE_PATH || search(windows ? ["claude.exe", "claude.cmd"] : ["claude"], usual);
  if (!file || !isFile(file)) {
    return { error: "Claude Code was not found on this computer. Install it and sign in once by running `claude` in a terminal." };
  }
  const found = file;
  if (/\.cmd$/i.test(file)) {
    // An npm install on Windows is a .cmd shim, which cannot be started safely with arguments. Run its script instead.
    file = path.join(path.dirname(file), "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    if (!isFile(file)) return { error: `Claude Code at ${found} could not be started directly. Install the native build with \`claude install\`.` };
  }
  if (!/\.[cm]?js$/i.test(file)) return { command: file, prefix: [], path: found };
  const node = search(windows ? ["node.exe"] : ["node"]);
  return node ? { command: node, prefix: [file], path: found } : { command: process.execPath, prefix: [file], path: found, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** What a permission request is about, in words for the event and in full for the person deciding. */
function describeRequest(tool: string, input: Json, reason: string | undefined): Pick<Pending, "summary" | "detail" | "payload"> {
  const command = text(input.command);
  const file = text(input.file_path) ?? text(input.notebook_path);
  const lines = (prefix: string, value: unknown) => (typeof value === "string" ? value.split("\n").map((line) => `${prefix}${line}`) : []);
  const diff = [...lines("-", input.old_string), ...lines("+", input.new_string ?? input.content)].join("\n") || undefined;
  const detail = [
    command && `$ ${command}`,
    file && `File: ${file}`,
    diff,
    !command && !diff && JSON.stringify(input, null, 2),
    reason && `Why it asks: ${reason}`,
  ].filter(Boolean).join("\n\n");
  const about = command ?? (file ? path.basename(file) : text(input.description)) ?? "needs your approval";
  const summary = clip(`${tool}: ${about}`, 200);
  return { summary, detail: clip(detail, 8000), payload: { summary, command, filePath: file, diff, toolName: tool } };
}

export class ClaudeRunner {
  private readonly sessions = new Map<string, Live>();
  private readonly saved: Record<string, RunnerSaved>;
  private readonly backend: ReturnType<OfficeHost["backend"]>;
  private readonly unsubscribe: Array<() => void>;

  constructor(
    private readonly host: OfficeHost,
    private readonly storage: Pick<EngineStorage, "loadCache" | "saveCache">,
    private readonly defaultFolder: (agentId?: string) => string,
    private readonly notify: (update: RunnerUpdate) => void,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.backend = host.backend();
    let saved: unknown = null;
    try {
      saved = storage.loadCache("claude-runner");
    } catch {
      // Without the saved folders the user simply picks them again.
    }
    this.saved = SavedSchema.catch({}).parse(saved ?? {});
    this.unsubscribe = [
      // A command for one of our sessions is in the queue right after the change that announces it.
      host.control.onChange(({ commands }) => {
        for (const live of this.sessions.values()) {
          if (!live.ended && commands.some((command) => command.agentId === live.agentId && command.status === "requested")) {
            setImmediate(() => this.pump(live));
          }
        }
      }),
      // A file another agent was editing is free again: requests that waited for it can be shown.
      host.engine.onEvent((event) => {
        if (event.type !== "file.lock.released") return;
        // Later, not inside the engine's own delivery of that event.
        setImmediate(() => {
          for (const live of this.sessions.values()) if (!live.ended) this.surface(live);
        });
      }),
      host.engine.onState(({ agents }) => {
        for (const live of [...this.sessions.values()]) {
          if (agents.some((agent) => agent.id === live.agentId)) continue;
          // The character was removed: its session goes with it, without bringing the agent back.
          live.silent = true;
          this.sessions.delete(live.agentId);
          if (!live.ended) this.kill(live);
          this.notify({ agentId: live.agentId, session: null, entries: [], reset: true });
        }
      }),
    ];
  }

  snapshot(): RunnerSnapshot {
    const cli = findClaude(this.env);
    const sessions = [...this.sessions.values()];
    return {
      cli: "error" in cli ? { error: cli.error } : { path: cli.path },
      defaultCwd: this.defaultFolder(),
      saved: this.saved,
      sessions: Object.fromEntries(sessions.map((live) => [live.agentId, this.view(live)])),
      transcripts: Object.fromEntries(sessions.map((live) => [live.agentId, live.transcript])),
    };
  }

  /** Remembers the folder a character works in. `folder` must come from the native folder dialog. */
  setFolder(agentId: string, folder: string): void {
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error("That folder does not exist.");
    // A conversation belongs to the folder it ran in, so a new folder starts a new one.
    this.saved[agentId] = { mode: this.saved[agentId]?.mode, cwd: folder };
    this.save();
  }

  start(agentId: string, mode: RunnerMode, resume: boolean): void {
    const agent = this.host.engine.getState().agents.find((candidate) => candidate.id === agentId);
    if (!agent) throw new Error("That agent no longer exists.");
    if (this.sessions.get(agentId)?.ended === false) throw new Error("Claude Code is already running for this agent.");
    const cli = findClaude(this.env);
    if ("error" in cli) throw new Error(cli.error);
    const cwd = this.saved[agentId]?.cwd ?? this.defaultFolder(agentId);
    if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Choose the folder Claude Code should work in first.");
    const previous = this.saved[agentId]?.sessionId;
    if (resume && !previous) throw new Error("There is no earlier conversation to continue.");
    const sessionId = resume && previous ? previous : randomUUID();

    const brief = [
      `You are working inside Agent Office as the agent \`${agent.id}\` (${agent.name}, ${agent.role}).`,
      "The user reads your replies in a small side panel and cannot answer interactive question dialogs, so ask anything you need to know in your reply text.",
      agent.jobDescription ? `Your standing brief from the user:\n${agent.jobDescription}` : "",
    ].filter(Boolean).join("\n\n");
    const model = this.env.AGENT_OFFICE_CLAUDE_MODEL;
    const args = [
      ...cli.prefix,
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      // Permission questions come to this process instead of being refused.
      "--permission-prompt-tool", "stdio",
      "--disallowedTools", "AskUserQuestion",
      ...(mode === "acceptEdits" ? ["--permission-mode", "acceptEdits"] : []),
      ...(resume ? ["--resume", sessionId] : ["--session-id", sessionId]),
      ...(model ? ["--model", model] : []),
      "--append-system-prompt", brief,
    ];
    const env: NodeJS.ProcessEnv = { ...this.env, ...cli.env, AGENT_OFFICE_MANAGED: "1" };
    // Set when the app itself was started from a Claude Code terminal; this is a session of its own.
    delete env.CLAUDECODE;
    if (!cli.env) delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(cli.command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const live: Live = {
      agentId, run: `run-${randomUUID().slice(0, 8)}`, child, cwd, mode, sessionId,
      paused: false, ended: false, silent: false, stopping: false, interrupting: false, stderr: "",
      prompts: [], order: 0, approvals: [], asked: 0, tools: new Map(), subs: new Map(), denied: new Set(),
      transcript: [], seq: 0, chain: Promise.resolve(),
    };
    this.sessions.set(agentId, live);
    this.host.managedAgents.add(agentId);
    this.host.managedSessions.add(sessionId);
    this.saved[agentId] = { cwd, mode, sessionId };
    this.save();

    child.stdin?.on("error", () => undefined);
    child.stderr?.on("data", (chunk) => { live.stderr = (live.stderr + String(chunk)).slice(-2000); });
    if (child.stdout) createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY }).on("line", (line) => this.onLine(live, line));
    child.once("error", (error) => this.end(live, null, `Claude Code could not be started: ${error.message}`));
    child.once("close", (code) => this.end(live, code));

    this.emit(live, "session.started", { workspace: cwd, kind: "APP_MANAGED", pid: child.pid });
    this.notify({ agentId, session: this.view(live), entries: [], reset: true });
    this.entry(live, "note", `Claude Code ${resume ? "continued the earlier conversation" : "started"} in ${cwd}`);
    live.keepalive = setInterval(() => {
      this.pump(live);
      // A lock that expired without anyone reporting its end must not hold a request forever.
      this.surface(live);
    }, KEEPALIVE_MS);
    live.keepalive.unref();
    this.pump(live);
  }

  /** Stops the turn that is running; the session stays open. */
  interrupt(agentId: string): void {
    const live = this.running(agentId);
    if (!live.active) throw new Error("Nothing is running right now.");
    if (live.paused) throw new Error("Resume the agent first.");
    live.interrupting = true;
    this.send(live, { type: "control_request", request_id: `office-${randomUUID()}`, request: { subtype: "interrupt" } });
    this.entry(live, "note", "Stopping the current turn…");
  }

  /** Ends the session: the turn is interrupted and the process exits. */
  async stop(agentId: string): Promise<void> {
    const live = this.running(agentId);
    live.stopping = true;
    if (live.paused) {
      await setSuspendedAsync(live.child, false).catch(() => undefined);
      live.paused = false;
    }
    if (live.active) {
      live.interrupting = true;
      this.send(live, { type: "control_request", request_id: `office-${randomUUID()}`, request: { subtype: "interrupt" } });
    }
    live.child.stdin?.end();
    const timer = setTimeout(() => this.kill(live), STOP_GRACE_MS);
    live.child.once("close", () => clearTimeout(timer));
  }

  dispose(): void {
    for (const stop of this.unsubscribe) stop();
    for (const live of this.sessions.values()) {
      if (live.ended) continue;
      live.stopping = true;
      this.end(live, 0);
      this.kill(live);
    }
  }

  private running(agentId: string): Live {
    const live = this.sessions.get(agentId);
    if (!live || live.ended) throw new Error("Claude Code is not running for this agent.");
    return live;
  }

  private save(): void {
    try {
      this.storage.saveCache("claude-runner", this.saved);
    } catch {
      // Forgetting a folder is not worth interrupting a session for.
    }
  }

  private kill(live: Live): void {
    try {
      live.child.stdin?.end();
      // On Windows the tools Claude Code started are separate processes; take the whole tree.
      if (process.platform === "win32" && live.child.pid) execFile("taskkill", ["/PID", String(live.child.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
      else live.child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }

  private view(live: Live): RunnerSession {
    const pending = live.approvals[0];
    return {
      agentId: live.agentId,
      state: live.ended ? "ended" : live.paused ? "paused" : pending?.announced ? "approval" : live.active ? "working" : "idle",
      cwd: live.cwd,
      mode: live.mode,
      queued: live.prompts.length,
      ...(live.model ? { model: live.model } : {}),
      ...(live.child.pid ? { pid: live.child.pid } : {}),
      ...(live.costUsd !== undefined ? { costUsd: live.costUsd } : {}),
      ...(pending?.announced ? { approval: { requestId: pending.requestId, summary: pending.summary, detail: pending.detail } } : {}),
      ...(live.error ? { error: live.error } : {}),
    };
  }

  private publish(live: Live, entries: RunnerEntry[] = []): void {
    if (!live.silent) this.notify({ agentId: live.agentId, session: this.view(live), entries });
  }

  private entry(live: Live, kind: RunnerEntry["kind"], body: string): void {
    const entry: RunnerEntry = { seq: ++live.seq, at: Date.now(), kind, text: clip(body, 6000) };
    live.transcript.push(entry);
    if (live.transcript.length > MAX_ENTRIES) live.transcript.splice(0, live.transcript.length - MAX_ENTRIES);
    this.publish(live, [entry]);
  }

  private emit(live: Live, type: AgentEventType, payload: Json, options: { agentId?: string; taskId?: string; hints?: DiscoveredAgent[] } = {}): void {
    if (live.silent) return;
    this.host.engine.ingest({
      id: randomUUID(),
      source: "claude-code",
      sourceSessionId: live.run,
      agentId: options.agentId ?? live.agentId,
      ...(options.taskId ? { taskId: options.taskId } : {}),
      type,
      timestamp: Date.now(),
      payload: Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)),
      confidence: "observed",
    }, options.hints ?? []);
  }

  private send(live: Live, value: unknown): void {
    if (live.child.stdin?.writable) live.child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  /** Fetches the commands the user gave this agent. Doing so is also what makes them available. */
  private pump(live: Live): void {
    if (live.ended) return;
    const commands = this.backend.pollCommands(live.agentId, SUPPORTS) as DeliveredCommand[] | null;
    for (const command of commands ?? []) {
      live.chain = live.chain.then(() => this.handle(live, command)).catch(() => undefined);
    }
  }

  private async handle(live: Live, command: DeliveredCommand): Promise<void> {
    const report = (status: "accepted" | "completed" | "failed", message?: string) => void this.backend.reportCommand(command.id, status, message);
    if (live.ended) return report("failed", "The Claude Code session has ended.");
    switch (command.kind) {
      case "assignTask":
      case "compact":
        live.prompts.push({
          commandId: command.id,
          ...(command.taskId ? { taskId: command.taskId } : {}),
          text: command.kind === "compact" ? "/compact" : (command.description ?? ""),
          priority: command.priority ?? "normal",
          order: ++live.order,
        });
        report("accepted");
        this.next(live);
        return;
      case "pause":
      case "resume": {
        const pause = command.kind === "pause";
        try {
          if (live.paused !== pause) await setSuspendedAsync(live.child, pause);
        } catch (error) {
          return report("failed", describe(error));
        }
        live.paused = pause;
        // The office shows the pause only now that the process really stopped.
        report("completed");
        this.entry(live, "note", pause ? "Paused." : "Resumed.");
        if (!pause) this.next(live);
        return;
      }
      case "resolveApproval": {
        const pending = live.approvals[0];
        if (!pending?.announced || pending.requestId !== command.requestId) return report("failed", "That request is no longer waiting.");
        const allow = command.decision === "APPROVE";
        const response = allow
          ? { behavior: "allow", updatedInput: pending.input }
          : {
              behavior: "deny",
              message: command.decision === "RETRY" && command.overrideInstruction
                ? `The user did not approve this. Do this instead: ${command.overrideInstruction}`
                : "The user did not approve this action.",
            };
        this.send(live, { type: "control_response", response: { subtype: "success", request_id: pending.cliId, response } });
        if (!allow && pending.toolUseId) live.denied.add(pending.toolUseId);
        live.approvals.shift();
        report("completed");
        this.entry(live, "note", `${allow ? "Approved" : command.decision === "RETRY" ? "Sent back with new instructions" : "Rejected"}: ${pending.summary}`);
        this.surface(live);
        return;
      }
      default:
        return report("failed", "A Claude Code session cannot do that.");
    }
  }

  /** Gives Claude Code the next message once it is free. One at a time, so every answer belongs to one request. */
  private next(live: Live): void {
    if (live.ended || live.paused || live.active || live.prompts.length === 0) return;
    live.prompts.sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || a.order - b.order);
    const prompt = live.prompts.shift() as Prompt;
    live.active = prompt;
    this.send(live, { type: "user", message: { role: "user", content: prompt.text }, parent_tool_use_id: null });
    this.backend.reportCommand(prompt.commandId, "running");
    if (prompt.taskId) this.emit(live, "task.started", { taskTitle: clip(prompt.text, 200) }, { taskId: prompt.taskId });
    this.entry(live, "you", prompt.text);
  }

  /** Shows the oldest permission request; the office holds one per agent. */
  private surface(live: Live): void {
    const pending = live.approvals[0];
    if (pending?.heldFor) {
      // Two agents writing one file at once would overwrite each other, so this one waits its turn.
      const key = lockKey(pending.heldFor);
      const lock = this.host.engine.getState().locks.find((candidate) => lockKey(candidate.filePath) === key);
      if (lock && lock.ownerAgentId !== live.agentId) return;
      delete pending.heldFor;
    }
    if (pending && !pending.announced) {
      pending.announced = true;
      this.emit(live, "approval.required", { requestId: pending.requestId, ...pending.payload });
      this.entry(live, "note", `Waiting for your approval: ${pending.summary}`);
    } else {
      this.publish(live);
    }
  }

  private withdraw(live: Live, pending: Pending): void {
    live.approvals.splice(live.approvals.indexOf(pending), 1);
    if (pending.announced) this.emit(live, "approval.resolved", { requestId: pending.requestId, decision: "CANCELLED" });
  }

  private onLine(live: Live, line: string): void {
    if (live.ended || !line.trim()) return;
    let message: Json;
    try {
      message = record(JSON.parse(line));
    } catch {
      return;
    }
    try {
      this.onMessage(live, message);
    } catch (error) {
      this.entry(live, "error", `Agent Office could not read a message from Claude Code: ${describe(error)}`);
    }
  }

  private onMessage(live: Live, message: Json): void {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          const sessionId = text(message.session_id);
          if (sessionId && sessionId !== live.sessionId) {
            live.sessionId = sessionId;
            this.host.managedSessions.add(sessionId);
            this.saved[live.agentId] = { ...this.saved[live.agentId], sessionId };
            this.save();
          }
          if (text(message.model) && message.model !== live.model) {
            live.model = message.model as string;
            this.publish(live);
          }
        } else if (message.subtype === "compact_boundary") {
          live.context = count(record(message.compact_metadata).post_tokens);
          this.entry(live, "note", "The conversation was compacted.");
        }
        return;
      case "assistant":
        return this.onAssistant(live, message);
      case "user":
        return this.onToolResults(live, message);
      case "result":
        return this.onResult(live, message);
      case "control_request": {
        const request = record(message.request);
        const cliId = text(message.request_id);
        if (!cliId) return;
        if (request.subtype !== "can_use_tool") {
          this.send(live, { type: "control_response", response: { subtype: "error", request_id: cliId, error: "Not supported by Agent Office." } });
          return;
        }
        const input = record(request.input);
        const toolUseId = text(request.tool_use_id);
        const file = classifyTool(text(request.tool_name) ?? "") === "edit" ? (text(input.file_path) ?? text(input.notebook_path)) : undefined;
        const owner = file && this.host.engine.getState().locks.find((lock) => lockKey(lock.filePath) === lockKey(file))?.ownerAgentId;
        if (file && owner && owner !== live.agentId) {
          const name = this.host.engine.getState().agents.find((agent) => agent.id === owner)?.name ?? owner;
          this.entry(live, "note", `Waiting for ${name} to finish editing ${path.basename(file)}.`);
        }
        live.approvals.push({
          ...(file && owner && owner !== live.agentId ? { heldFor: file } : {}),
          requestId: `ap-${live.run.slice(4)}-${++live.asked}`,
          cliId,
          input,
          ...(toolUseId ? { toolUseId } : {}),
          ...describeRequest(text(request.display_name) ?? text(request.tool_name) ?? "Tool", input, text(request.decision_reason)),
          announced: false,
        });
        this.surface(live);
        return;
      }
      case "control_cancel_request": {
        // Claude Code no longer needs an answer, for example because the turn was interrupted.
        const pending = live.approvals.find((candidate) => candidate.cliId === message.request_id);
        if (pending) {
          this.withdraw(live, pending);
          this.surface(live);
        }
        return;
      }
    }
  }

  private onAssistant(live: Live, message: Json): void {
    const parent = text(message.parent_tool_use_id);
    const sub = parent ? live.subs.get(parent) : undefined;
    const actor = sub ?? live.agentId;
    const body = record(message.message);
    for (const block of items(body.content)) {
      if (block.type === "text" && !parent) {
        const said = text(block.text)?.trim();
        if (said) this.entry(live, "claude", said);
      } else if (block.type === "tool_use") {
        const id = text(block.id);
        const name = text(block.name) ?? "Tool";
        if (!id) continue;
        const input = record(block.input);
        const payload: Json = { ...toolPayload(name, id, input), gated: true };
        const command = text(input.command);
        live.tools.set(id, { name, actor, ...(command ? { command } : {}) });
        this.emit(live, "tool.started", payload, { agentId: actor });
        if (name === "Task" && !parent) {
          // A subagent gets a character of its own, reporting to this one, for as long as it runs.
          const role = clip(text(input.subagent_type) ?? "Subagent", 80);
          const subId = `${live.agentId.slice(0, 48)}-sub-${id.replace(/[^A-Za-z0-9]/g, "").slice(-8)}`;
          live.subs.set(id, subId);
          this.emit(live, "agent.spawned", { parentAgentId: live.agentId, agentRole: role }, {
            agentId: subId,
            hints: [{ id: subId, name: role, role, source: "claude-code", parentAgentId: live.agentId }],
          });
        }
        if (!parent) {
          const about = text(payload.command) ?? text(payload.filePath) ?? text(payload.pattern) ?? text(payload.query) ?? text(payload.url) ?? text(payload.description);
          this.entry(live, "tool", about ? `${name} · ${clip(about, 200)}` : name);
        }
      }
    }
    if (!parent) {
      const usage = record(body.usage);
      const used = (count(usage.input_tokens) ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0) + (count(usage.cache_read_input_tokens) ?? 0);
      if (used > 0) live.context = used;
    }
  }

  private onToolResults(live: Live, message: Json): void {
    for (const block of items(record(message.message).content)) {
      const id = text(block.tool_use_id);
      const tool = block.type === "tool_result" && id ? live.tools.get(id) : undefined;
      if (!id || !tool) continue;
      live.tools.delete(id);
      const failed = block.is_error === true;
      const output = typeof block.content === "string" ? block.content : items(block.content).map((part) => text(part.text) ?? "").join("\n");
      // For a build or test run, how many lines reported a pass or a failure; the output itself stays here.
      const tally = isVerification(tool.command) ? countResults(output) : undefined;
      const about = {
        toolName: tool.name, toolUseId: id, gated: true,
        ...(tally ? { passCount: tally.passed, failCount: tally.failed } : {}),
        // How far a long run got and its latest metrics, read here so that only those leave.
        ...(isLongRun(tool.command) ? parseProgress(output) : {}),
      };
      // A call the user turned down did not fail; it never ran.
      if (live.denied.delete(id)) this.emit(live, "tool.completed", { ...about, skipped: true }, { agentId: tool.actor });
      else if (failed) this.emit(live, "tool.failed", { ...about, error: clip(output, 300) }, { agentId: tool.actor });
      else this.emit(live, "tool.completed", about, { agentId: tool.actor });
      const sub = live.subs.get(id);
      if (sub) {
        live.subs.delete(id);
        this.emit(live, "agent.stopped", {}, { agentId: sub });
      }
    }
  }

  private onResult(live: Live, message: Json): void {
    const prompt = live.active;
    live.active = undefined;
    const interrupted = live.interrupting;
    live.interrupting = false;
    this.settle(live);

    let tokens = 0;
    let window: number | undefined;
    for (const [model, value] of Object.entries(record(message.modelUsage))) {
      const usage = record(value);
      for (const key of ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"]) tokens += count(usage[key]) ?? 0;
      if (model === live.model || window === undefined) window = count(usage.contextWindow) ?? window;
    }
    live.costUsd = count(message.total_cost_usd) ?? live.costUsd;
    this.emit(live, "resource.updated", {
      estimatedCostUsd: live.costUsd,
      tokensUsedSession: tokens > 0 ? tokens : undefined,
      contextUsageRatio: live.context !== undefined && window ? Math.min(1, live.context / window) : undefined,
    });

    const ok = message.subtype === "success" && message.is_error !== true;
    const answer = text(message.result) ?? "";
    const why = interrupted ? "Stopped by you." : clip(answer || `Claude Code ended the turn: ${String(message.subtype)}`, 300);
    if (prompt) {
      this.backend.reportCommand(prompt.commandId, ok ? "completed" : "failed", ok ? clip(answer, 200) || undefined : why);
      if (!prompt.taskId) this.emit(live, "turn.completed", {});
      else if (ok) this.emit(live, "task.completed", { summary: clip(answer, 300) }, { taskId: prompt.taskId });
      else this.emit(live, "task.failed", { error: why }, { taskId: prompt.taskId });
    }
    const seconds = count(message.duration_ms);
    if (ok) this.entry(live, "note", `Done${seconds !== undefined ? ` in ${(seconds / 1000).toFixed(1)} s` : ""}.`);
    else this.entry(live, interrupted ? "note" : "error", why);
    this.next(live);
  }

  /** Closes what a finished turn or session left open: unanswered requests, tools and subagents. */
  private settle(live: Live): void {
    for (const pending of [...live.approvals]) this.withdraw(live, pending);
    for (const [id, tool] of live.tools) this.emit(live, "tool.completed", { toolName: tool.name, toolUseId: id, gated: true, skipped: true }, { agentId: tool.actor });
    live.tools.clear();
    live.denied.clear();
    for (const sub of live.subs.values()) this.emit(live, "agent.stopped", {}, { agentId: sub });
    live.subs.clear();
  }

  private end(live: Live, code: number | null, failure?: string): void {
    if (live.ended) return;
    live.ended = true;
    if (live.keepalive) clearInterval(live.keepalive);
    const reason = "Claude Code ended before this was done.";
    // Whatever was still waiting can no longer be answered, and is said to have failed rather than left pending.
    const waiting = (this.backend.pollCommands(live.agentId, SUPPORTS) as DeliveredCommand[] | null) ?? [];
    for (const command of waiting) this.backend.reportCommand(command.id, "failed", reason);
    for (const prompt of [...(live.active ? [live.active] : []), ...live.prompts]) {
      this.backend.reportCommand(prompt.commandId, "failed", reason);
      if (prompt.taskId && prompt === live.active) this.emit(live, "task.failed", { error: reason }, { taskId: prompt.taskId });
    }
    live.active = undefined;
    live.prompts = [];
    this.settle(live);
    this.emit(live, "session.ended", {});
    // The agent stops listening: nothing more can be sent to it.
    this.backend.pollCommands(live.agentId, []);
    this.host.managedAgents.delete(live.agentId);
    this.host.control.refresh();

    if (failure) live.error = failure;
    else if (!live.stopping && code !== 0) live.error = clip(`Claude Code exited unexpectedly (code ${code ?? "unknown"}). ${live.stderr.trim()}`.trim(), 600);
    if (live.error) this.entry(live, "error", live.error);
    else this.entry(live, "note", "The session ended.");
  }
}
