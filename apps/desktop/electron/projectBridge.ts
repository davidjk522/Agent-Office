import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { cleanlinessOf, countResults, parseProgress, redactText, type EngineStorage, type Interior, type OfficeEngine, type Worktree } from "@agent-office/core";
import { IdSchema, type AgentEvent } from "@agent-office/shared";
import { readInstructions, sharedBoard } from "./instructions";

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run("git",
  ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
  { cwd, timeout: 8000, maxBuffer: 4_000_000, windowsHide: true })).stdout;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const task = z.object({ fromAgentId: IdSchema, toAgentId: IdSchema, summary: z.string().optional() });
const tasks = z.array(task).max(500);

export async function readTrees(root: string): Promise<Worktree[]> {
  if (!existsSync(path.join(root, ".git"))) return [];
  const canonical = realpathSync.native(root);
  const raw = await git(root, "worktree", "list", "--porcelain", "-z");
  const trees: Worktree[] = [];
  for (const record of raw.split("\0\0")) {
    const fields = record.split("\0");
    const folder = fields[0]?.slice("worktree ".length);
    if (!folder || fields.includes("bare") || !existsSync(folder)) continue;
    const head = fields.find((s) => s.startsWith("HEAD "))?.slice(5);
    const branch = fields.find((s) => s.startsWith("branch "))?.slice("branch refs/heads/".length) ?? `detached:${path.basename(folder)}`;
    const conflict = (await git(folder, "ls-files", "--unmerged", "-z")).length > 0;
    const relative = path.relative(canonical, realpathSync.native(folder));
    const alias = path.resolve(root, relative);
    trees.push({ path: folder, alias, branch, conflict, head: head && !/^0+$/.test(head) ? head : undefined });
  }
  return trees.sort((a, b) => Number(b.alias === root) - Number(a.alias === root));
}

/** Files whose presence, or whose contents, say what a project is built with. */
const STACKS: ReadonlyArray<readonly [stack: string, files: readonly string[], mention?: RegExp]> = [
  ["node", ["package.json"]],
  ["typescript", ["tsconfig.json"]],
  ["typescript", ["package.json"], /"typescript"\s*:/],
  ["react", ["package.json"], /"react"\s*:/],
  ["python", ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"]],
  ["pytorch", ["requirements.txt", "pyproject.toml", "environment.yml"], /\btorch\b/],
  ["rust", ["Cargo.toml"]],
  ["go", ["go.mod"]],
  ["java", ["pom.xml", "build.gradle", "build.gradle.kts"]],
  ["docker", ["Dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yaml"]],
];
const STACK_FILES = [...new Set(STACKS.flatMap(([, files]) => files))];
const CHECK_TIMEOUT_MS = 15 * 60_000;

/** Reads what the project is built with and how many TODO and FIXME notes its tracked files hold. */
export async function surveyProject(root: string): Promise<Interior> {
  const contents = new Map<string, string>();
  for (const name of STACK_FILES) {
    const stat = lstatSync(path.join(root, name), { throwIfNoEntry: false });
    if (stat?.isFile()) contents.set(name, stat.size <= 512_000 ? readFileSync(path.join(root, name), "utf8") : "");
  }
  const detectedStacks = [...new Set(STACKS
    .filter(([, files, mention]) => files.some((name) => contents.has(name) && (!mention || mention.test(contents.get(name) as string))))
    .map(([stack]) => stack))];
  // Only a Git repository says which files belong to the project; without one nothing is counted.
  if (!existsSync(path.join(root, ".git"))) return { detectedStacks, todoCount: 0, fixmeCount: 0, cleanlinessLevel: cleanlinessOf() };
  const notes = async (word: string) => {
    try {
      const found = await git(root, "grep", "-I", "-c", "-w", "-e", word);
      return found.split("\n").reduce((sum, line) => sum + (Number(line.slice(line.lastIndexOf(":") + 1)) || 0), 0);
    } catch (error) {
      // Exit code 1 is how git grep says "no matches".
      if ((error as { code?: unknown }).code === 1) return 0;
      throw error;
    }
  };
  const [todoCount, fixmeCount] = await Promise.all([notes("TODO"), notes("FIXME")]);
  return { detectedStacks, todoCount, fixmeCount, cleanlinessLevel: cleanlinessOf(todoCount, fixmeCount) };
}

export const ProjectRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("runCheck"), command: z.string().min(1).max(300) }),
  z.object({ action: z.literal("stopCheck") }),
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("connect") }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("refresh") }),
  z.object({ action: z.literal("focus") }),
  z.object({ action: z.literal("terminal") }),
  z.object({ action: z.literal("read") }),
  z.object({ action: z.literal("save"), previous: z.string(), body: z.string().max(64_000) }),
]);
export type ProjectRequest = z.infer<typeof ProjectRequest>;

export class ProjectBridge {
  root = "";
  private version = 0;
  private lastSnapshot = 0;
  private running?: Promise<void>;
  private lastTasks?: Set<string>;
  private stopped = new Map<string, AgentEvent>();
  private summaries = new Map<string, string>();
  private timer?: ReturnType<typeof setInterval>;
  private unsubscribe: () => void;
  private lastRewards = "";
  /** What the last survey was taken of, so an unchanged project is not read again. */
  private surveyed = "";
  private notes?: number;
  private check?: ChildProcess;

  constructor(private engine: OfficeEngine, private storage: EngineStorage, private data: string, private notify: (message: string) => void) {
    this.unsubscribe = engine.onEvent((event) => {
      try {
        const unlocked = JSON.stringify(engine.getState().unlocked);
        if (unlocked !== this.lastRewards && unlocked !== "[]") {
          const file = path.join(this.data, "unlocked_items.json");
          const temp = `${file}.${randomUUID()}.tmp`;
          try {
            writeFileSync(temp, unlocked, { flag: "wx" });
            renameSync(temp, file);
            this.lastRewards = unlocked;
          } finally { rmSync(temp, { force: true }); }
        }
        if (this.root && !event.payload.simulated) this.observe(event);
      } catch (error) { notify(String(error)); }
    });
  }

  start() {
    const saved = this.storage.loadCache("project");
    if (typeof saved === "string" && saved) void this.connect(saved).catch((error) => this.notify(String(error)));
    this.timer = setInterval(() => {
      if (this.root) void this.refresh().catch((error) => this.notify(String(error)));
    }, 5000);
  }

  dispose() {
    clearInterval(this.timer);
    this.version++;
    this.unsubscribe();
    this.stopCheck();
  }

  async connect(root: string) {
    this.version++;
    this.root = root;
    this.lastSnapshot = 0;
    this.lastTasks = undefined;
    this.stopped.clear();
    this.summaries.clear();
    this.running = undefined;
    this.storage.saveCache("project", root);
    this.stopCheck();
    this.surveyed = "";
    this.notes = undefined;
    if (!root) this.engine.setInterior(null);
    if (!root || this.engine.getState().worktrees.length) this.engine.setWorktrees([]);
    if (root) await this.refresh();
  }

  board(change?: { previous: string; body: string }) {
    if (!this.root) throw new Error("Connect a project in Setup first.");
    const value = sharedBoard(this.root, change);
    if (change) this.emit("whiteboard.updated", {});
    return value;
  }

  refresh() {
    if (!this.root) throw new Error("No project connected.");
    const version = this.version;
    this.running ??= this.scan(version).finally(() => { if (this.version === version) this.running = undefined; });
    return this.running;
  }

  private emit(type: AgentEvent["type"], payload: AgentEvent["payload"], tree?: Worktree, agentId?: string, inferred = false) {
    const timestamp = Date.now();
    this.engine.ingest({ id: randomUUID(), source: "custom", sourceSessionId: "office", agentId, type, timestamp,
      gitCommitHash: tree?.head, confidence: inferred ? "inferred" : "observed", payload: { branch: tree?.branch, ...payload } });
    return timestamp;
  }

  private async scan(version: number) {
    if (!existsSync(this.root)) throw new Error("Connected project no longer exists. Disconnect it in Setup.");
    const trees = await readTrees(this.root);
    if (this.version !== version) return;
    const prior = this.engine.getState().worktrees;
    if (JSON.stringify(trees) !== JSON.stringify(prior) || !this.lastSnapshot) {
      const mapped = this.engine.setWorktrees(trees);
      if (!mapped.ok) throw new Error(mapped.errors.join(" "));
    }
    const survey = await this.survey(version, trees[0]?.head);
    if (this.version !== version) return;
    let committed: Worktree | undefined;
    for (const tree of trees) {
      if (this.version !== version) return;
      const old = prior.find((item) => item.path === tree.path && item.branch === tree.branch);
      if (tree.conflict !== (old?.conflict ?? false)) this.emit(tree.conflict ? "git.conflict" : "git.resolved", {}, tree);
      if (!old || !tree.head || tree.head === old.head) continue;
      const range = old.head ? `${old.head}..${tree.head}` : tree.head;
      const log = await git(tree.path, "log", "--first-parent", "-101", "--format=%H%x09%P%x09%s", range);
      const entries = log.split("\n").filter(Boolean).reverse();
      if (this.version !== version || !entries.length) continue;
      if (entries.length > 100) {
        this.notify("More than 100 new commits since the last scan. Only the latest 100 are recorded.");
        entries.shift();
      } else if (old.head && entries[0]?.split("\t")[1]?.split(" ")[0] !== old.head) {
        // A rewritten branch is a new baseline, not a run of newly made commits.
        continue;
      }
      for (const line of entries) {
        const [head, parents, subject = ""] = line.split("\t");
        if (!head || this.version !== version) return;
        const commit = { ...tree, head };
        const diff = this.engine.getState().settings.storeEventDetails
          ? await git(tree.path, "show", "--no-ext-diff", "--no-textconv", "--format=", "--first-parent", head)
            .catch((error) => { this.notify(`Diff unavailable: ${String(error)}`); return undefined; }) : undefined;
        if (this.version !== version) return;
        const hashes = parents?.split(" ") ?? [];
        const pullRequest = /merge pull request #\d+/i.test(subject);
        if (hashes.length > 1 || pullRequest) {
          const branches = trees.filter((t) => t === tree || hashes.includes(t.head ?? "-")).map((t) => t.branch);
          const participants = Object.entries(this.engine.getState().signals)
            .filter(([, signal]) => signal.branch && branches.includes(signal.branch)).map(([id]) => id);
          this.emit("git.merge", { participants, pullRequest }, commit);
        }
        const at = this.emit("git.commit", { summary: subject }, commit);
        this.capture(at, commit, diff);
        committed = commit;
      }
    }
    if (survey) {
      const { detectedStacks: stacks, todoCount, fixmeCount, cleanlinessLevel: cleanliness } = survey.interior;
      // Notes that went away with a commit were cleaned up by whoever works on that branch.
      const cleaned = committed && survey.removed >= 5 ? survey.removed : undefined;
      const participants = cleaned === undefined ? undefined : Object.entries(this.engine.getState().signals)
        .filter(([, signal]) => signal.branch === committed?.branch).map(([id]) => id);
      this.emit("env.scan.updated", { stacks, todoCount, fixmeCount, cleanliness, cleaned, participants }, committed);
    }
    if (Date.now() - this.lastSnapshot >= 300_000) this.capture(Date.now(), trees[0]);
    this.scanTasks();
  }

  /** Surveys the project when it was just connected, has a new commit, or its build files changed. */
  private async survey(version: number, head: string | undefined) {
    const marks = STACK_FILES.map((name) => statSync(path.join(this.root, name), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    const signature = JSON.stringify([head, marks]);
    if (signature === this.surveyed) return undefined;
    const interior = await surveyProject(this.root);
    if (this.version !== version) return undefined;
    this.surveyed = signature;
    const before = this.notes;
    this.notes = interior.todoCount + interior.fixmeCount;
    if (JSON.stringify(interior) === JSON.stringify(this.engine.getState().interior)) return undefined;
    this.engine.setInterior(interior);
    return { interior, removed: before === undefined ? 0 : before - this.notes };
  }

  /** The check the office saw last, and where running it again would happen. */
  checkPlan() {
    const { pipeline, signals, worktrees } = this.engine.getState();
    if (!this.root) throw new Error("Connect the project in Setup first: a check only runs inside a connected project.");
    if (!pipeline) throw new Error("No build, test or lint run has been seen yet.");
    const branch = pipeline.agentId ? signals[pipeline.agentId]?.branch : undefined;
    return { command: pipeline.command, cwd: worktrees.find((tree) => tree.branch === branch)?.path ?? this.root, running: this.check !== undefined };
  }

  /**
   * Runs the last seen check again on this computer, without an agent. `command` is what the
   * user was shown and confirmed; anything else is refused.
   */
  runCheck(command: string) {
    const plan = this.checkPlan();
    if (this.check) throw new Error("A check is already running.");
    if (command !== plan.command) throw new Error("The check changed. Look at it again before running it.");
    const child = spawn(command, { cwd: plan.cwd, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    this.check = child;
    const version = this.version;
    let pending = "";
    let passed = 0;
    let failed = 0;
    let reported = 0;
    let tail = "";
    let shown = "";
    const report = (done?: number) => {
      if (this.version !== version) return;
      this.emit("pipeline.result", { command, running: done === undefined, passCount: passed, failCount: failed, exitCode: done });
      // The same run lights the server rack; how far it is comes from its own output.
      const progress = parseProgress(tail);
      const key = JSON.stringify(progress);
      if (reported === 0 || done !== undefined || key !== shown) this.emit("telemetry.updated", { command, running: done === undefined, ...progress });
      shown = key;
      passed = failed = 0;
      reported = Date.now();
    };
    const read = (chunk: unknown) => {
      tail = (tail + String(chunk)).slice(-8000);
      const lines = (pending + String(chunk)).split("\n");
      pending = (lines.pop() ?? "").slice(-4000);
      const found = countResults(lines.join("\n"));
      passed += found.passed;
      failed += found.failed;
      if ((passed + failed > 0 || JSON.stringify(parseProgress(tail)) !== shown) && Date.now() - reported > 700) report();
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    const timer = setTimeout(() => this.stopCheck(), CHECK_TIMEOUT_MS);
    const finish = (code: number | null) => {
      if (this.check !== child) return;
      clearTimeout(timer);
      this.check = undefined;
      read("\n");
      report(code ?? 1);
    };
    child.once("error", () => finish(1));
    child.once("close", finish);
    report();
  }

  stopCheck() {
    const child = this.check;
    if (!child?.pid) return;
    // A shell started the command, so the whole tree has to go.
    if (process.platform === "win32") execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
    else child.kill("SIGKILL");
  }

  private capture(timestamp: number, tree?: Worktree, diff?: string) {
    const state = this.engine.getState();
    let markdown: string | undefined;
    if (tree) state.worktrees = state.worktrees.map((item) => item.path === tree.path ? tree : item);
    if (state.settings.storeEventDetails) {
      try { markdown = readInstructions(tree?.path ?? this.root); }
      catch (error) { this.notify(`Instructions unavailable for snapshot: ${String(error)}`); }
    } else {
      state.signals = Object.fromEntries(Object.entries(state.signals).map(([id, signal]) => {
        const { approval, error, handoff, onboarding, ...metrics } = signal;
        if (!onboarding) return [id, metrics];
        // How far a newcomer got is kept; which files it read is a detail.
        const { pending, ...progress } = onboarding;
        return [id, { ...metrics, onboarding: { ...progress, docs: [] } }];
      }));
      state.sessions = state.sessions.map(({ workspacePath, ...session }) => session);
      state.locks = [];
      state.bugs = state.bugs.map(({ command, ...bug }) => ({ ...bug, errorSignature: "", attempts: [] }));
      state.floors = state.floors.map((floor) => ({ ...floor, rootPath: "" }));
      if (state.pipeline) state.pipeline = { ...state.pipeline, command: "" };
      const { command: _ran, liveMetricLabel: _metrics, ...rack } = state.rack;
      state.rack = rack;
    }
    const hash = markdown === undefined ? undefined : digest(markdown);
    this.storage.saveCapsule({ timestamp, state, commit: tree?.head, branch: tree?.branch, hash,
      markdown, diff: diff && state.settings.storeEventDetails ? redactText(diff.slice(0, 128000), 64000) : undefined });
    this.lastSnapshot = timestamp;
  }

  private scanTasks() {
    const file = path.join(this.root, "tasks.json");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 256000) { this.lastTasks = new Set(); return; }
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    const parsed = tasks.safeParse(raw);
    if (!parsed.success) return;
    const next = new Set<string>();
    for (const item of parsed.data) {
      const key = JSON.stringify(item);
      if (this.lastTasks && !this.lastTasks.has(key)) this.handoff(item.fromAgentId, item.toAgentId, item.summary, false);
      next.add(key);
    }
    this.lastTasks = next;
  }

  private observe(event: AgentEvent) {
    const id = event.agentId;
    if (!id || event.sourceSessionId === "office") return;
    const branch = this.engine.getState().signals[id]?.branch;
    if (typeof event.payload.summary === "string") this.summaries.set(id, event.payload.summary);
    if (event.type === "agent.message.sent" && typeof event.payload.toAgentId === "string") {
      this.handoff(id, event.payload.toAgentId, String(event.payload.message ?? this.summaries.get(id) ?? ""), false, true);
    }
    if (!branch) return;
    if (["agent.stopped", "session.ended", "turn.completed"].includes(event.type)) this.stopped.set(branch, event);
    if (event.type === "session.started") {
      const stop = this.stopped.get(branch);
      this.stopped.delete(branch);
      if (stop?.agentId && stop.agentId !== id && event.timestamp >= stop.timestamp && event.timestamp - stop.timestamp <= 10000) {
        this.handoff(stop.agentId, id, this.summaries.get(stop.agentId), true);
      }
    }
  }

  private handoff(from: string, to: string, summary: string | undefined, inferred: boolean, message = false) {
    const state = this.engine.getState();
    const tree = state.worktrees.find((item) => item.branch === state.signals[from]?.branch);
    const version = this.version;
    const stat = tree?.head && state.settings.storeEventDetails
      ? git(tree.path, "diff", "--stat", "--no-ext-diff", "--no-textconv", tree.head)
        .catch((error) => { this.notify(String(error)); return undefined; }) : Promise.resolve(undefined);
    void stat.then((diffStat) => {
      if (this.version !== version || !this.engine.getState().agents.some((a) => a.id === from)) return;
      this.emit("handoff", { toAgentId: to, summary, diffStat, messageHandoff: message }, tree, from, inferred);
    }).catch((error) => this.notify(String(error)));
  }
}
