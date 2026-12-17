import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { classifyTool, redactText, type BugMonster, type EngineState, type EngineStorage } from "@agent-office/core";
import type { AgentEvent, EventQuery } from "@agent-office/shared";

/**
 * The daily briefing: what happened in one project on one local day, written as Markdown from
 * the events the office stored, from Git, and from what the engine knows right now. Nothing in
 * it is estimated: a section without data says that there is none.
 */

const run = promisify(execFile);
const pad = (value: number) => String(value).padStart(2, "0");
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The local day of a moment, as YYYY-MM-DD. */
export function localDate(time: number): string {
  const day = new Date(time);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}
/** Local midnight before a moment, and the one after it. */
export function dayBounds(time: number): [start: number, end: number] {
  const day = new Date(time);
  return [new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime(), new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()];
}
function isoLocal(time: number): string {
  const day = new Date(time);
  const offset = -day.getTimezoneOffset();
  const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `${localDate(time)}T${pad(day.getHours())}:${pad(day.getMinutes())}:${pad(day.getSeconds())}${zone}`;
}
const clock = (time: number) => `${pad(new Date(time).getHours())}:${pad(new Date(time).getMinutes())}`;

export type BriefingCommit = { hash: string; subject: string; author: string; committedAt: number; files: string[] };
export type BriefingGit =
  | { state: "ok"; commits: BriefingCommit[]; truncated?: boolean }
  | { state: "none"; reason: "no-project" | "not-a-repository" }
  | { state: "error"; message: string };
/** An agent as the office knew it during the day. `workedMs` is absent when its working time was not observed. */
export type BriefingMember = { id: string; name: string; role?: string; workedMs?: number };
export type BriefingInput = {
  /** The local day the briefing is about, as YYYY-MM-DD. */
  date: string;
  generatedAt: number;
  /** The connected project; absent when there is none. */
  project?: { name: string; root: string };
  git: BriefingGit;
  /** The day's stored events of this project, oldest first. Simulated ones are ignored. */
  events: readonly AgentEvent[];
  members: readonly BriefingMember[];
  bugs: ReadonlyArray<Pick<BugMonster, "targetAgentId" | "type" | "errorSignature" | "occurrenceCount">>;
  interior: { todoCount: number; fixmeCount: number } | null;
  /** What agents reported spending today, as the engine accounted it. */
  usage: { cost?: number; tokens?: number };
  /** Whether event details are stored. Without them what a bug said is left out. */
  details: boolean;
};
export type BriefingResult = {
  markdown: string;
  /** 0 when no agent reported a cost; `costReported` tells the two apart. */
  totalCostUsd: number;
  commitsCount: number;
  costReported: boolean;
};

const GIT_LIMIT = 1500;
const LISTED_COMMITS = 30;
const LISTED_AGENTS = 40;
const LISTED_BUGS = 20;
const PULL_REQUEST = /^Merge pull request #(\d+)(?: from (\S+))?/i;

/**
 * The commits of one local day on the project's local branches, newest first, with the files
 * each one changed. Git is asked for a wider window and the day is cut out here, by commit time.
 */
export async function readDayCommits(root: string, since: number, until: number): Promise<BriefingGit> {
  if (!existsSync(path.join(root, ".git"))) return { state: "none", reason: "not-a-repository" };
  const args = [
    "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false",
    "log", "HEAD", "--branches", `--since=${isoLocal(since - 86_400_000)}`, `--until=${isoLocal(until + 86_400_000)}`,
    "-n", String(GIT_LIMIT), "--name-only", "--format=%x1e%H%x1f%an%x1f%ct%x1f%s",
  ];
  let output: string;
  try {
    // Git's own words are read below, so it is asked to speak plainly.
    output = (await run("git", args, { cwd: root, timeout: 8000, maxBuffer: 16_000_000, windowsHide: true, env: { ...process.env, LC_ALL: "C", LANG: "C" } })).stdout;
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? "");
    // A repository without a first commit has nothing to list.
    if (/unknown revision|bad revision|does not have any commits/i.test(said)) return { state: "ok", commits: [] };
    return { state: "error", message: redactText((said || describe(error)).trim().split(/\r?\n/)[0] ?? "", 160) };
  }
  const records = output.split("\x1e").slice(1);
  const commits: BriefingCommit[] = [];
  for (const record of records) {
    const [head = "", ...rest] = record.split(/\r?\n/);
    const [hash = "", author = "", time = "", ...subject] = head.split("\x1f");
    const committedAt = Number(time) * 1000;
    if (!/^[a-f0-9]{7,64}$/.test(hash) || !(committedAt >= since && committedAt < until)) continue;
    commits.push({ hash, author, committedAt, subject: subject.join(" "), files: rest.map((line) => line.trim()).filter(Boolean) });
  }
  return { state: "ok", commits, ...(records.length >= GIT_LIMIT ? { truncated: true } : {}) };
}

/** Outside text on one line, with secrets removed and nothing that could be taken for a marker in DAILY_LOG.md. */
const clean = (value: string, max = 160) => redactText(value.replace(/\s+/g, " ").trim(), max).replaceAll("<!--", "<\\!--");
const code = (value: string) => `\`${clean(value, 200).replaceAll("`", "'")}\``;
const count = (value: number, noun: string, plural = `${noun}s`) => `${value.toLocaleString("en-US")} ${value === 1 ? noun : plural}`;
const money = (value: number) => `$${value.toFixed(value !== 0 && value < 0.1 ? 4 : 2)}`;
function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
const BUG_WORDS: Record<string, string> = { SYNTAX_GEAR: "Syntax error", NETWORK_SIGNAL: "Network error", MEMORY_SLIME: "Memory error", GENERIC_BUG: "Error" };

/**
 * A file's path inside the project, with forward slashes. A path outside the project is left
 * out; without a project the path is kept as it was stored.
 */
function projectFile(file: string, root: string | undefined): string | undefined {
  const unix = file.replaceAll("\\", "/");
  if (!root) return unix;
  if (!/^(?:[a-z]:)?\//i.test(unix)) return unix.replace(/^\.\//, "");
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
  const fold = (value: string) => (/^[a-z]:/i.test(base) ? value.toLowerCase() : value);
  return fold(unix).startsWith(`${fold(base)}/`) ? unix.slice(base.length + 1) : undefined;
}

/** Writes the briefing for one day. Pure: everything it says comes from `input`. */
export function buildBriefing(input: BriefingInput): BriefingResult {
  const root = input.project?.root;
  const fold = (file: string) => (root && /^[a-z]:/i.test(root) ? file.toLowerCase() : file);
  const lines: string[] = [
    `## Daily briefing · ${input.date}`,
    "",
    `_${input.project ? `Project: ${clean(input.project.name)}.` : "No project is connected."} Written by Agent Office at ${clock(input.generatedAt)} from the events it observed${
      input.project ? " and the project's Git history" : ""
    }. What was not observed or reported is said to be unknown, not estimated._`,
    "",
    "### Commits and pull requests",
    "",
  ];

  const files = new Map<string, { path: string; edits: number; commits: number }>();
  let commitsCount = 0;
  if (input.git.state === "none") {
    lines.push(input.git.reason === "no-project"
      ? "No project is connected, so the day's commits and pull requests are not known."
      : "The connected project is not a Git repository, so there are no commits to read.");
  } else if (input.git.state === "error") {
    lines.push(`Git could not be read (${clean(input.git.message)}), so the day's commits and pull requests are not known.`);
  } else {
    const { commits } = input.git;
    commitsCount = commits.length;
    const merged = commits.filter((commit) => PULL_REQUEST.test(commit.subject));
    const plain = commits.filter((commit) => !PULL_REQUEST.test(commit.subject));
    if (commits.length === 0) lines.push("No commits were made today on this project's local branches.");
    else {
      lines.push(`${count(commits.length, "commit")} today on this project's local branches${
        merged.length > 0 ? `, including ${count(merged.length, "pull request merge")}` : ""
      }${input.git.truncated ? " (the list was cut off; there may be more)" : ""}.`);
      if (plain.length > 0) lines.push("");
      for (const commit of plain.slice(0, LISTED_COMMITS)) lines.push(`- ${code(commit.hash.slice(0, 7))} ${clean(commit.subject) || "(no subject)"}${commit.author ? ` (${clean(commit.author, 60)})` : ""}`);
      if (plain.length > LISTED_COMMITS) lines.push(`- … and ${count(plain.length - LISTED_COMMITS, "more commit")}`);
      lines.push("");
      if (merged.length === 0) lines.push("No pull request was merged today.");
      else {
        lines.push("Merged pull requests:", "");
        for (const commit of merged.slice(0, LISTED_COMMITS)) {
          const [, number, from] = PULL_REQUEST.exec(commit.subject) ?? [];
          lines.push(`- #${number}${from ? ` from ${code(from)}` : ""} (${code(commit.hash.slice(0, 7))})`);
        }
        if (merged.length > LISTED_COMMITS) lines.push(`- … and ${count(merged.length - LISTED_COMMITS, "more pull request")}`);
      }
    }
    for (const commit of commits) {
      for (const file of new Set(commit.files)) {
        const entry = files.get(fold(file)) ?? { path: file, edits: 0, commits: 0 };
        entry.commits++;
        files.set(fold(file), entry);
      }
    }
  }

  // What each agent did, counted from the day's events.
  type Tally = { toolCalls: number; completed: number; failed: number; meters: Map<string, { tokens?: number; cost?: number }> };
  const tallies = new Map<string, Tally>();
  let editsWithoutPath = 0;
  for (const event of input.events) {
    const { payload, agentId } = event;
    if (payload.simulated) continue;
    const tool = typeof payload.toolName === "string" ? payload.toolName : "";
    if (event.type === "file.edited" || (event.type === "tool.started" && classifyTool(tool) === "edit")) {
      const file = typeof payload.filePath === "string" && payload.filePath !== "" ? projectFile(payload.filePath, root) : undefined;
      if (typeof payload.filePath !== "string" || payload.filePath === "") editsWithoutPath++;
      else if (file) {
        const entry = files.get(fold(file)) ?? { path: file, edits: 0, commits: 0 };
        entry.edits++;
        files.set(fold(file), entry);
      }
    }
    // What the office itself derived (reviews, bugs, mail) is not the agent's own activity.
    if (!agentId || event.sourceSessionId === "office") continue;
    const tally = tallies.get(agentId) ?? { toolCalls: 0, completed: 0, failed: 0, meters: new Map() };
    tallies.set(agentId, tally);
    if (event.type === "tool.started") tally.toolCalls++;
    if (event.type === "task.completed") tally.completed++;
    if (event.type === "task.failed") tally.failed++;
    // Sessions report running totals, so the last report of each session is that session's total.
    const meter = tally.meters.get(`${event.source}:${event.sourceSessionId}`) ?? {};
    const tokens = payload.tokensUsedSession;
    const cost = payload.estimatedCostUsd;
    if (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0) meter.tokens = tokens;
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) meter.cost = cost;
    if (meter.tokens !== undefined || meter.cost !== undefined) tally.meters.set(`${event.source}:${event.sourceSessionId}`, meter);
  }

  lines.push("", "### Most edited files", "");
  const ranked = [...files.values()]
    .sort((a, b) => b.edits + b.commits - (a.edits + a.commits) || b.edits - a.edits || a.path.localeCompare(b.path))
    .slice(0, 5);
  if (ranked.length === 0) lines.push("No file edit with a stored path was observed today, and no commit of the day changed a file.");
  ranked.forEach((file, index) => {
    const seen = [...(file.edits > 0 ? [count(file.edits, "edit event")] : []), ...(file.commits > 0 ? [count(file.commits, "commit")] : [])];
    lines.push(`${index + 1}. ${code(file.path)}: ${seen.join(", ")}`);
  });
  if (editsWithoutPath > 0) {
    lines.push("", `${count(editsWithoutPath, "edit event")} had no stored file path${input.details ? "" : " (event details are off)"}, so ${editsWithoutPath === 1 ? "it is" : "they are"} not part of this ranking.`);
  }

  lines.push("", "### Agents", "");
  const members = new Map(input.members.map((member) => [member.id, member]));
  const active = [...new Set([...tallies.keys(), ...input.members.filter((member) => (member.workedMs ?? 0) > 0).map((member) => member.id)])]
    .map((id) => ({ member: members.get(id) ?? { id, name: id }, tally: tallies.get(id) ?? { toolCalls: 0, completed: 0, failed: 0, meters: new Map<string, { tokens?: number; cost?: number }>() } }))
    .sort((a, b) => b.tally.toolCalls - a.tally.toolCalls || a.member.name.localeCompare(b.member.name));
  if (active.length === 0) lines.push("No agent activity was observed today.");
  for (const { member, tally } of active.slice(0, LISTED_AGENTS)) {
    const meters = [...tally.meters.values()];
    const tokens = meters.some((meter) => meter.tokens !== undefined) ? meters.reduce((sum, meter) => sum + (meter.tokens ?? 0), 0) : undefined;
    const cost = meters.some((meter) => meter.cost !== undefined) ? meters.reduce((sum, meter) => sum + (meter.cost ?? 0), 0) : undefined;
    const reported = [...(tokens !== undefined ? [count(tokens, "token")] : []), ...(cost !== undefined ? [money(cost)] : [])];
    lines.push(`- **${clean(member.name, 80)}**${member.role ? ` (${clean(member.role, 80)})` : ""}: ${[
      member.workedMs !== undefined ? `observed working for ${duration(member.workedMs)}` : "working time not observed",
      count(tally.toolCalls, "tool call"),
      `${count(tally.completed, "task")} completed, ${tally.failed} failed`,
      reported.length > 0 ? `${reported.join(", ")} (session ${meters.length === 1 ? "total" : "totals"}, as reported)` : "tokens and cost not reported",
    ].join(" · ")}`);
  }
  if (active.length > LISTED_AGENTS) lines.push(`- … and ${count(active.length - LISTED_AGENTS, "more agent")}`);
  const costReported = input.usage.cost !== undefined;
  lines.push("", costReported || input.usage.tokens !== undefined
    ? `Reported today across all agents: ${[
      ...(input.usage.tokens !== undefined ? [count(input.usage.tokens, "token")] : []),
      ...(input.usage.cost !== undefined ? [`${money(input.usage.cost)} estimated cost`] : []),
    ].join(", ")}.`
    : "No agent reported tokens or cost today.");

  lines.push("", "### Open problems", "");
  if (input.bugs.length === 0) lines.push("- Unresolved bugs: none that the office knows of.");
  else {
    lines.push(`- Unresolved bugs: ${input.bugs.length}`);
    for (const bug of input.bugs.slice(0, LISTED_BUGS)) {
      const who = clean(members.get(bug.targetAgentId)?.name ?? bug.targetAgentId, 80);
      lines.push(`  - ${BUG_WORDS[bug.type] ?? "Error"} at ${who}, seen ${count(bug.occurrenceCount, "time")}${input.details && bug.errorSignature ? `: ${code(bug.errorSignature)}` : ""}`);
    }
    if (input.bugs.length > LISTED_BUGS) lines.push(`  - … and ${input.bugs.length - LISTED_BUGS} more`);
  }
  lines.push(input.interior
    ? `- Notes left in the project's tracked files: ${input.interior.todoCount} TODO, ${input.interior.fixmeCount} FIXME.`
    : `- TODO and FIXME notes were not counted: ${input.project ? "the project has not been scanned" : "no project is connected"}.`);

  return { markdown: lines.join("\n"), totalCostUsd: input.usage.cost ?? 0, commitsCount, costReported };
}

export const DAILY_LOG = "DAILY_LOG.md";
const MAX_LOG_BYTES = 2_000_000;
const MARKER = /<!-- agent-office:briefing:(\d{4}-\d{2}-\d{2}):(start|end) -->/g;
const marker = (date: string, edge: "start" | "end") => `<!-- agent-office:briefing:${date}:${edge} -->`;

/**
 * Puts one day's briefing into DAILY_LOG.md in the project folder, between markers of its own,
 * newest day first. An existing block for that day is replaced; everything else in the file
 * stays as it is. The file is written beside the old one and renamed over it.
 */
export function writeDailyLog(root: string, date: string, markdown: string): { file: string; change: "added" | "replaced" | "unchanged" } {
  if (!root) throw new Error("Connect a project in Setup first: DAILY_LOG.md is written into the connected project's folder.");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error("The connected project folder no longer exists. Connect it again in Setup.");
  const file = path.join(root, DAILY_LOG);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error("DAILY_LOG.md in the project is not a regular file, so it was left alone.");
  if (stat && stat.size > MAX_LOG_BYTES) throw new Error("DAILY_LOG.md is larger than 2 MB, so it was left alone.");
  let text = "";
  try {
    if (stat) text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
  } catch {
    throw new Error("DAILY_LOG.md is not UTF-8 text, so it was left alone.");
  }
  if (text.includes("\0")) throw new Error("DAILY_LOG.md is not UTF-8 text, so it was left alone.");
  if (markdown.includes("\0") || markdown.search(MARKER) >= 0) throw new Error("The briefing contains text reserved for DAILY_LOG.md markers, so it was not saved.");

  // Every block has to be a start followed by the end of the same day, and a day may be there once.
  const blocks: Array<{ date: string; from: number; to: number }> = [];
  let open: { date: string; from: number } | undefined;
  for (const found of text.matchAll(MARKER)) {
    const [whole, day = "", edge] = found;
    const damaged = edge === "start" ? open !== undefined || blocks.some((block) => block.date === day) : open?.date !== day;
    if (damaged) throw new Error("The briefing markers in DAILY_LOG.md are damaged or duplicated. Nothing was changed; repair or remove them and save again.");
    if (edge === "start") open = { date: day, from: found.index };
    else if (open) {
      blocks.push({ ...open, to: found.index + whole.length });
      open = undefined;
    }
  }
  if (open) throw new Error("The briefing markers in DAILY_LOG.md are damaged or duplicated. Nothing was changed; repair or remove them and save again.");

  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const block = [marker(date, "start"), ...markdown.replace(/\r\n?/g, "\n").split("\n"), marker(date, "end")].join(newline);
  const existing = blocks.find((item) => item.date === date);
  const older = blocks.find((item) => item.date < date);
  const last = blocks.at(-1);
  let output: string;
  if (existing) output = text.slice(0, existing.from) + block + text.slice(existing.to);
  else if (older) output = text.slice(0, older.from) + block + newline + newline + text.slice(older.from);
  else if (last) output = text.slice(0, last.to) + newline + newline + block + text.slice(last.to);
  else if (text.trim() === "") output = `# Daily log${newline}${newline}${block}${newline}`;
  else output = text + (text.endsWith("\n") ? "" : newline) + newline + block + newline;

  if (output === text) return { file, change: "unchanged" };
  if (Buffer.byteLength(output) > MAX_LOG_BYTES) throw new Error("DAILY_LOG.md would exceed 2 MB. Move older days out of it, then save again.");
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, output, { flag: "wx", mode: stat?.mode ?? 0o644 });
    const current = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.ino !== current?.ino || stat?.mtimeMs !== current?.mtimeMs || stat?.size !== current?.size) {
      throw new Error("DAILY_LOG.md changed during the save. Nothing was written; save again.");
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return { file, change: existing ? "replaced" : "added" };
}

const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const BriefingRequest = z.discriminatedUnion("action", [
  /** `opened` says that the user is looking at the briefing, which is no longer new then. */
  z.object({ action: z.literal("status"), opened: z.boolean().optional() }),
  z.object({ action: z.literal("generate") }),
  /** Without `date`, the day of the briefing that `status` returns. */
  z.object({ action: z.literal("save"), date: DateSchema.optional() }),
]);
export type BriefingRequest = z.infer<typeof BriefingRequest>;
/** manual: the user asked. scheduled: the daily time came. sessions-ended: the day's last session has been over for a while. */
export type BriefingTrigger = "manual" | "scheduled" | "sessions-ended";
export type BriefingUpdate = {
  /** A briefing was generated on its own and has not been opened yet. */
  ready: boolean;
  /** The day of the briefing below: today, or else the day of the one generated last. */
  date: string;
  floor: number;
  /** The report; null when none has been generated for that day. */
  markdown: string | null;
  generatedAt?: number;
  trigger?: BriefingTrigger;
  generating: boolean;
  /** The connected project folder, where DAILY_LOG.md goes; "" when there is none. */
  project: string;
  /** The time of day set for the daily briefing, when one is set. */
  briefingTime?: string;
};
export type BriefingSaved = { ok: boolean; message: string; file?: string };
export type BriefingReply = BriefingUpdate & { saved?: BriefingSaved };

/** What the service reads of the engine's state. Agents without an entry in `agentFloors` are on the first floor. */
type BriefingState = Pick<EngineState, "agents" | "sessions" | "timeMetrics" | "bugs" | "interior" | "usage" | "settings"> & { agentFloors?: Record<string, number> };
export type BriefingEngine = {
  getState(floor?: number): BriefingState;
  queryEvents(query: EventQuery): AgentEvent[];
  ingest(event: AgentEvent): void;
  onEvent(listener: (event: AgentEvent) => void): () => void;
};
export type BriefingDeps = {
  engine: BriefingEngine;
  storage: Pick<EngineStorage, "saveBriefing" | "loadBriefing" | "loadCache" | "saveCache">;
  /** The connected project: its folder ("" when none), its floor and optionally its name. */
  project: () => { root: string; floor: number; name?: string };
  notify: (update: BriefingUpdate) => void;
  now?: () => number;
};

/** How long after the last session ended the day counts as over. */
export const QUIET_MS = 15 * 60_000;
const TICK_MS = 30_000;

/** An agent's working time on the ledger's day: finished sessions, plus the current one since the day began. */
const SeenSchema = z.object({
  name: z.string(),
  role: z.string().optional(),
  sessionStartedAt: z.number().optional(),
  currentMs: z.number(),
  baseMs: z.number(),
  closedMs: z.number(),
});
type Seen = z.infer<typeof SeenSchema>;
const SavedSchema = z.object({
  ready: z.boolean(),
  latest: z.object({ date: DateSchema, floor: z.number(), generatedAt: z.number(), trigger: z.enum(["manual", "scheduled", "sessions-ended"]) }).optional(),
  ledger: z.object({ date: DateSchema, agents: z.record(z.string(), SeenSchema) }),
});

export class BriefingService {
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private unsubscribe?: () => void;
  private running?: Promise<void>;
  private ready = false;
  private latest?: { date: string; floor: number; generatedAt: number; trigger: BriefingTrigger };
  /** Real agent activity that no briefing has covered yet, and the local day it happened on. */
  private pending = false;
  private activityDate = "";
  /** Since when no agent session has been active; undefined while one is, and before any activity. */
  private quietSince?: number;
  private lastTick: number;
  private scheduleSeen?: string;
  private ledger: { date: string; agents: Map<string, Seen> };

  constructor(private readonly deps: BriefingDeps) {
    this.now = deps.now ?? Date.now;
    this.lastTick = this.now();
    this.ledger = { date: localDate(this.lastTick), agents: new Map() };
  }

  /** Starts watching the clock and the agents' sessions. */
  start(): void {
    if (this.unsubscribe) return;
    const now = this.now();
    this.lastTick = now;
    this.restore(now);
    this.scheduleSeen = this.state().settings.briefingTime;
    this.unsubscribe = this.deps.engine.onEvent((event) => this.observe(event));
    this.timer = setInterval(() => void this.tick().catch(() => undefined), TICK_MS);
    this.timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.unsubscribe) return;
    this.unsubscribe();
    this.unsubscribe = undefined;
    this.persist();
  }

  /** Answers one request from the window. */
  async handle(raw: unknown): Promise<BriefingReply> {
    const request = BriefingRequest.parse(raw);
    switch (request.action) {
      case "status":
        if (request.opened) this.opened();
        return this.snapshot();
      case "generate":
        await this.generate("manual");
        // The user asked for it, so it is in front of them.
        this.opened();
        return this.snapshot();
      case "save":
        return { ...this.snapshot(), saved: this.save(request.date) };
    }
  }

  snapshot(): BriefingUpdate {
    const { root, floor } = this.deps.project();
    const today = localDate(this.now());
    const load = (date: string) => {
      try {
        return this.deps.storage.loadBriefing(date, floor);
      } catch {
        return null;
      }
    };
    let date = today;
    let briefing = load(today);
    if (!briefing && this.latest && this.latest.floor === floor && this.latest.date !== today) {
      briefing = load(this.latest.date);
      if (briefing) date = this.latest.date;
    }
    const made = briefing && this.latest?.date === date && this.latest.floor === floor ? this.latest : undefined;
    const briefingTime = this.state().settings.briefingTime;
    return {
      ready: this.ready && briefing !== null,
      date,
      floor,
      markdown: briefing?.markdown ?? null,
      ...(made ? { generatedAt: made.generatedAt, trigger: made.trigger } : {}),
      generating: this.running !== undefined,
      project: root,
      ...(briefingTime ? { briefingTime } : {}),
    };
  }

  /**
   * Looks at the clock: writes the briefing when the daily time has just passed, or when the
   * day's last session ended a quarter of an hour ago. Runs every half minute once started.
   */
  async tick(): Promise<void> {
    const now = this.now();
    this.rollover(now);
    this.watchSessions(now);
    const time = this.state().settings.briefingTime;
    // A time that was just set, or changed, counts from now: one already past waits for tomorrow.
    if (time !== this.scheduleSeen) {
      this.scheduleSeen = time;
      this.lastTick = now;
    }
    const previous = this.lastTick;
    this.lastTick = now;
    const [hours, minutes] = (time ?? "").split(":").map(Number);
    const due = time && hours !== undefined && minutes !== undefined ? new Date(now).setHours(hours, minutes, 0, 0) : undefined;
    if (due !== undefined && previous < due && now >= due) return this.generate("scheduled");
    if (this.pending && this.quietSince !== undefined && now - this.quietSince >= QUIET_MS && this.activityDate === localDate(now)) {
      return this.generate("sessions-ended");
    }
  }

  /** Writes today's briefing, stores it and announces it. Calls made while one is being written share it. */
  generate(trigger: BriefingTrigger): Promise<void> {
    if (!this.running) {
      this.running = this.write(trigger).finally(() => {
        this.running = undefined;
        this.publish();
      });
      this.publish();
    }
    return this.running;
  }

  private state(floor = this.deps.project().floor): BriefingState {
    return this.deps.engine.getState(floor);
  }

  private opened(): void {
    if (!this.ready) return;
    this.ready = false;
    this.persist();
    this.publish();
  }

  private async write(trigger: BriefingTrigger): Promise<void> {
    const now = this.now();
    const { root, floor, name } = this.deps.project();
    // With nobody at work, this briefing covers all there is: the quiet one waits for new activity.
    if (trigger === "sessions-ended" || this.quietSince !== undefined) this.pending = false;
    const [since, until] = dayBounds(now);
    // Always a step behind the caller, so that whoever asked sees it as under way.
    await Promise.resolve();
    const git: BriefingGit = root ? await readDayCommits(root, since, until) : { state: "none", reason: "no-project" };
    this.rollover(now);
    const state = this.state(floor);
    const onFloor = (agentId: string) => (state.agentFloors?.[agentId] ?? 1) === floor;
    for (const agent of state.agents) if (onFloor(agent.id)) this.note(agent.id, state);
    const events = this.deps.engine.queryEvents({ since, until: until - 1, order: "asc", limit: 100_000 })
      .filter((event) => (event.floorNumber ?? 1) === floor);
    const today = new Date(now).toDateString() === state.usage.day;
    const result = buildBriefing({
      date: localDate(now),
      generatedAt: now,
      ...(root ? { project: { name: name ?? path.basename(root), root } } : {}),
      git,
      events,
      members: [...this.ledger.agents].map(([id, seen]) => ({
        id,
        name: seen.name,
        ...(seen.role ? { role: seen.role } : {}),
        ...(seen.sessionStartedAt !== undefined ? { workedMs: seen.closedMs + Math.max(0, seen.currentMs - seen.baseMs) } : {}),
      })),
      bugs: state.bugs.filter((bug) => onFloor(bug.targetAgentId)),
      interior: state.interior,
      usage: today ? { ...(state.usage.cost !== undefined ? { cost: state.usage.cost } : {}), ...(state.usage.tokens !== undefined ? { tokens: state.usage.tokens } : {}) } : {},
      details: state.settings.storeEventDetails,
    });
    const date = localDate(now);
    this.deps.storage.saveBriefing({ date, floor, markdown: result.markdown, totalCostUsd: result.totalCostUsd, commitsCount: result.commitsCount });
    this.latest = { date, floor, generatedAt: now, trigger };
    this.ready = trigger !== "manual";
    this.persist();
    this.deps.engine.ingest({
      id: randomUUID(),
      source: "custom",
      sourceSessionId: "office",
      type: "briefing.ready",
      timestamp: now,
      confidence: "observed",
      // Not `estimatedCostUsd`: the engine would count that as an agent's usage.
      payload: { date, commits: result.commitsCount, ...(result.costReported ? { totalCostUsd: result.totalCostUsd } : {}) },
    });
  }

  private save(date?: string): BriefingSaved {
    const { root, floor } = this.deps.project();
    if (!root) return { ok: false, message: "Connect a project in Setup first: DAILY_LOG.md is written into the connected project's folder." };
    const day = date ?? this.snapshot().date;
    try {
      const briefing = this.deps.storage.loadBriefing(day, floor);
      if (!briefing) return { ok: false, message: `There is no briefing for ${day} yet. Generate it first.` };
      const { file, change } = writeDailyLog(root, day, briefing.markdown);
      return {
        ok: true,
        file,
        message: change === "unchanged" ? `${file} already holds this briefing for ${day}.` : change === "replaced" ? `Replaced the briefing for ${day} in ${file}.` : `Added the briefing for ${day} to ${file}.`,
      };
    } catch (error) {
      return { ok: false, message: describe(error) };
    }
  }

  /** Takes note of an agent's own activity: that there was some today, and how long it has worked. */
  private observe(event: AgentEvent): void {
    if (event.payload.simulated || !event.agentId || event.sourceSessionId === "office") return;
    const { floor } = this.deps.project();
    if ((event.floorNumber ?? 1) !== floor) return;
    try {
      const now = this.now();
      this.rollover(now);
      this.pending = true;
      this.activityDate = localDate(now);
      // Counted again from here: nobody may be at work, but not since before this.
      this.quietSince = undefined;
      const state = this.state(floor);
      this.note(event.agentId, state);
      this.watchSessions(now, state);
    } catch {
      // Watching must never get in the way of the event itself.
    }
  }

  /** Keeps the agent's name and working time, so both outlive an agent that leaves the office before the briefing. */
  private note(agentId: string, state: BriefingState): void {
    const agent = state.agents.find((candidate) => candidate.id === agentId);
    if (!agent) return;
    const metrics = state.timeMetrics.find((candidate) => candidate.agentId === agentId);
    const seen: Seen = this.ledger.agents.get(agentId) ?? { name: agent.name, currentMs: 0, baseMs: 0, closedMs: 0 };
    seen.name = agent.name;
    seen.role = agent.role;
    if (metrics?.sessionStartedAt !== undefined) {
      // A new session counts from zero again, so what the previous one reached is set aside first.
      if (seen.sessionStartedAt !== undefined && seen.sessionStartedAt !== metrics.sessionStartedAt) {
        seen.closedMs += Math.max(0, seen.currentMs - seen.baseMs);
        seen.baseMs = 0;
      }
      seen.sessionStartedAt = metrics.sessionStartedAt;
      seen.currentMs = metrics.activeWorkDurationMs;
    }
    this.ledger.agents.set(agentId, seen);
  }

  /** At the first look on a new day, working time starts again from what each running session had reached. */
  private rollover(now: number): void {
    const date = localDate(now);
    if (date === this.ledger.date) return;
    const state = this.state();
    const floor = this.deps.project().floor;
    const agents = new Map<string, Seen>();
    for (const metrics of state.timeMetrics) {
      const agent = state.agents.find((candidate) => candidate.id === metrics.agentId);
      if (!agent || metrics.sessionStartedAt === undefined || (state.agentFloors?.[agent.id] ?? 1) !== floor) continue;
      agents.set(agent.id, {
        name: agent.name, role: agent.role, sessionStartedAt: metrics.sessionStartedAt,
        currentMs: metrics.activeWorkDurationMs, baseMs: metrics.activeWorkDurationMs, closedMs: 0,
      });
    }
    this.ledger = { date, agents };
  }

  private watchSessions(now: number, state: BriefingState = this.state()): void {
    const floor = this.deps.project().floor;
    const active = state.sessions.some((session) => session.status === "active" && (state.agentFloors?.[session.agentId] ?? 1) === floor);
    if (active) this.quietSince = undefined;
    else if (this.pending && this.quietSince === undefined) this.quietSince = now;
  }

  private cacheKey(): string {
    return `briefing:${this.deps.project().floor}`;
  }

  private restore(now: number): void {
    try {
      const saved = SavedSchema.safeParse(this.deps.storage.loadCache(this.cacheKey()));
      if (!saved.success) return;
      this.ready = saved.data.ready;
      this.latest = saved.data.latest;
      if (saved.data.ledger.date === localDate(now)) this.ledger = { date: saved.data.ledger.date, agents: new Map(Object.entries(saved.data.ledger.agents)) };
    } catch {
      // Without it the day's working time starts from what is observed from now on.
    }
  }

  private persist(): void {
    try {
      this.deps.storage.saveCache(this.cacheKey(), {
        ready: this.ready,
        ...(this.latest ? { latest: this.latest } : {}),
        ledger: { date: this.ledger.date, agents: Object.fromEntries(this.ledger.agents) },
      });
    } catch {
      // The briefing itself is stored; only its "new" mark and the day's working time may be lost at a restart.
    }
  }

  private publish(): void {
    try {
      this.deps.notify(this.snapshot());
    } catch {
      // A window that cannot be reached asks for the state when it opens.
    }
  }
}
