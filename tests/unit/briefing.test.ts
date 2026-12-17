import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeEvent, MemoryStorage, OfficeEngine } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import {
  BriefingService, buildBriefing, DAILY_LOG, dayBounds, readDayCommits, writeDailyLog, type BriefingInput, type BriefingUpdate,
} from "../../apps/desktop/electron/briefing";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

/** A moment on the day every test is about, in this computer's own time zone. */
const at = (hours: number, minutes = 0, day = 1) => new Date(2024, 4, day, hours, minutes).getTime();
const DATE = "2024-05-01";
const MINUTE = 60_000;

/** A folder of its own under the repository's ignored cache folder; Git never looks above it. */
function scratch(name: string): string {
  const dir = path.resolve("node_modules", ".cache", "agent-office-tests", `${name}-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }));
  return dir;
}

const event = (type: AgentEvent["type"], agentId: string | undefined, payload: AgentEvent["payload"] = {}, more: Partial<AgentEvent> = {}): AgentEvent => ({
  id: randomUUID(), source: "claude-code", sourceSessionId: "s1", type, ...(agentId ? { agentId } : {}), payload, timestamp: at(10), confidence: "observed", ...more,
});

describe("briefing builder", () => {
  const root = "C:\\work\\shop";
  const input: BriefingInput = {
    date: DATE,
    generatedAt: at(18, 42),
    project: { name: "shop", root },
    git: {
      state: "ok",
      commits: [
        { hash: "c".repeat(40), subject: "Merge pull request #12 from acme/fix-login", author: "Ann", committedAt: at(15), files: [] },
        { hash: "b".repeat(40), subject: "Fix login redirect <!-- agent-office:briefing:2024-05-01:end -->", author: "Ann", committedAt: at(14), files: ["src/auth.ts", "src/login.ts"] },
        { hash: "a".repeat(40), subject: "Add cache", author: "Bo", committedAt: at(11), files: ["src/cache.ts", "src/auth.ts"] },
      ],
    },
    events: [
      event("tool.started", "ann", { toolName: "Edit", filePath: "C:\\work\\shop\\src\\auth.ts" }),
      // Another spelling of the same Windows path is the same file.
      event("tool.started", "ann", { toolName: "Edit", filePath: "c:/work/shop/src/AUTH.ts" }),
      event("tool.started", "ann", { toolName: "Edit", filePath: "C:\\Users\\me\\notes.md" }),
      event("tool.started", "ann", { toolName: "Edit" }),
      event("tool.started", "ann", { toolName: "Bash", command: "npm test" }),
      event("tool.started", "ann", { toolName: "Edit", filePath: "C:\\work\\shop\\src\\fake.ts", simulated: true }),
      event("task.completed", "ann"),
      event("task.completed", "ann"),
      event("task.failed", "ann"),
      event("resource.updated", "ann", { tokensUsedSession: 120_000, estimatedCostUsd: 1.234 }),
      event("resource.updated", "ann", { tokensUsedSession: 150_000, estimatedCostUsd: 1.5 }),
      event("resource.updated", "ann", { tokensUsedSession: 1000, estimatedCostUsd: 0.25 }, { sourceSessionId: "s2" }),
      event("tool.started", "bo", { toolName: "Write", filePath: "C:\\work\\shop\\README.md" }),
      event("file.edited", undefined, { filePath: "src/cache.ts" }, { source: "copilot" }),
      event("tool.started", "claude-123", { toolName: "Read", filePath: "C:\\work\\shop\\src\\auth.ts" }),
      // What the office derived is not the reviewer's own activity.
      event("review.completed", "rev", { verdict: "PASS" }, { source: "custom", sourceSessionId: "office" }),
    ],
    members: [
      { id: "ann", name: "Ann", role: "Developer", workedMs: 72 * MINUTE },
      { id: "bo", name: "Bo", role: "Tester", workedMs: 45_000 },
      { id: "idle", name: "Idle", role: "Designer", workedMs: 0 },
      { id: "rev", name: "Rev", role: "Reviewer" },
    ],
    bugs: [{ targetAgentId: "ann", type: "SYNTAX_GEAR", errorSignature: "SyntaxError: Unexpected token `}`", occurrenceCount: 3 }],
    interior: { todoCount: 12, fixmeCount: 3 },
    usage: { cost: 1.75, tokens: 151_000 },
    details: true,
  };

  it("writes the day from commits, events and what the engine knows", () => {
    expect(buildBriefing(input)).toEqual({
      totalCostUsd: 1.75,
      commitsCount: 3,
      costReported: true,
      markdown: [
        "## Daily briefing · 2024-05-01",
        "",
        "_Project: shop. Written by Agent Office at 18:42 from the events it observed and the project's Git history. What was not observed or reported is said to be unknown, not estimated._",
        "",
        "### Commits and pull requests",
        "",
        "3 commits today on this project's local branches, including 1 pull request merge.",
        "",
        "- `bbbbbbb` Fix login redirect <\\!-- agent-office:briefing:2024-05-01:end --> (Ann)",
        "- `aaaaaaa` Add cache (Bo)",
        "",
        "Merged pull requests:",
        "",
        "- #12 from `acme/fix-login` (`ccccccc`)",
        "",
        "### Most edited files",
        "",
        "1. `src/auth.ts`: 2 edit events, 2 commits",
        "2. `src/cache.ts`: 1 edit event, 1 commit",
        "3. `README.md`: 1 edit event",
        "4. `src/login.ts`: 1 commit",
        "",
        "1 edit event had no stored file path, so it is not part of this ranking.",
        "",
        "### Agents",
        "",
        "- **Ann** (Developer): observed working for 1 h 12 min · 5 tool calls · 2 tasks completed, 1 failed · 151,000 tokens, $1.75 (session totals, as reported)",
        "- **Bo** (Tester): observed working for 45 s · 1 tool call · 0 tasks completed, 0 failed · tokens and cost not reported",
        "- **claude-123**: working time not observed · 1 tool call · 0 tasks completed, 0 failed · tokens and cost not reported",
        "",
        "Reported today across all agents: 151,000 tokens, $1.75 estimated cost.",
        "",
        "### Open problems",
        "",
        "- Unresolved bugs: 1",
        "  - Syntax error at Ann, seen 3 times: `SyntaxError: Unexpected token '}'`",
        "- Notes left in the project's tracked files: 12 TODO, 3 FIXME.",
      ].join("\n"),
    });
  });

  it("says plainly what it does not know instead of leaving it out", () => {
    const empty = buildBriefing({ date: DATE, generatedAt: at(18, 42), git: { state: "none", reason: "no-project" }, events: [], members: [], bugs: [], interior: null, usage: {}, details: true });
    expect(empty).toEqual({
      totalCostUsd: 0,
      commitsCount: 0,
      costReported: false,
      markdown: [
        "## Daily briefing · 2024-05-01",
        "",
        "_No project is connected. Written by Agent Office at 18:42 from the events it observed. What was not observed or reported is said to be unknown, not estimated._",
        "",
        "### Commits and pull requests",
        "",
        "No project is connected, so the day's commits and pull requests are not known.",
        "",
        "### Most edited files",
        "",
        "No file edit with a stored path was observed today, and no commit of the day changed a file.",
        "",
        "### Agents",
        "",
        "No agent activity was observed today.",
        "",
        "No agent reported tokens or cost today.",
        "",
        "### Open problems",
        "",
        "- Unresolved bugs: none that the office knows of.",
        "- TODO and FIXME notes were not counted: no project is connected.",
      ].join("\n"),
    });

    const quiet = buildBriefing({ ...input, git: { state: "ok", commits: [] }, events: [], members: [], bugs: input.bugs, interior: null, usage: {}, details: false }).markdown;
    expect(quiet).toContain("No commits were made today on this project's local branches.");
    expect(quiet).toContain("- TODO and FIXME notes were not counted: the project has not been scanned.");
    // With event details off, what the failure said stays out of the report.
    expect(quiet).toContain("  - Syntax error at ann, seen 3 times\n");
    expect(quiet).not.toContain("Unexpected token");
    expect(buildBriefing({ ...input, git: { state: "none", reason: "not-a-repository" } }).markdown).toContain("The connected project is not a Git repository, so there are no commits to read.");
    expect(buildBriefing({ ...input, git: { state: "error", message: "fatal: bad object" } })).toMatchObject({ commitsCount: 0, markdown: expect.stringContaining("Git could not be read (fatal: bad object), so the day's commits and pull requests are not known.") });
    const blind = buildBriefing({ ...input, git: { state: "ok", commits: [] }, details: false, events: [event("tool.started", "ann", { toolName: "Edit" }), event("tool.started", "ann", { toolName: "Write" })] }).markdown;
    expect(blind).toContain("2 edit events had no stored file path (event details are off), so they are not part of this ranking.");
  });
});

describe("the day's commits", () => {
  function repository() {
    const root = scratch("briefing-repo");
    const git = (args: string[], date?: number) => {
      const stamp = date === undefined ? undefined : `${Math.floor(date / 1000)} +0000`;
      return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", ...args], {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        // Should the folder ever not be a repository, Git must not reach for the one around it.
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(root), ...(stamp ? { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp } : {}) },
      }).trim();
    };
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    return { root, git, write };
  }

  it("reads one local day from every local branch, with the files each commit changed", async () => {
    const { root, git, write } = repository();
    const [since, until] = dayBounds(at(12));
    expect(await readDayCommits(root, since, until)).toEqual({ state: "none", reason: "not-a-repository" });
    git(["init", "-b", "main"]);
    expect(existsSync(path.join(root, ".git"))).toBe(true);
    expect(await readDayCommits(root, since, until)).toEqual({ state: "ok", commits: [] });

    write("a.txt", "one\n");
    git(["add", "."]);
    git(["commit", "-m", "Late yesterday"], at(23, 30, 0));
    write("a.txt", "two\n");
    write("src/b.ts", "export {};\n");
    write("docs/メモ.md", "note\n");
    git(["add", "."]);
    git(["commit", "-m", "Add b"], at(10));
    git(["checkout", "-q", "-b", "feat"]);
    write("src/b.ts", "export const b = 1;\n");
    git(["commit", "-qam", "Tune b"], at(11));
    git(["checkout", "-q", "main"]);
    git(["commit", "--allow-empty", "-m", "Merge pull request #12 from acme/fix-login"], at(12));
    write("a.txt", "three\n");
    git(["commit", "-qam", "Early tomorrow"], at(0, 30, 2));

    const read = await readDayCommits(root, since, until);
    if (read.state !== "ok") throw new Error(JSON.stringify(read));
    expect(read.commits.map((commit) => [commit.subject, commit.author, commit.committedAt, commit.files.sort()])).toEqual([
      ["Merge pull request #12 from acme/fix-login", "Fixture", at(12), []],
      ["Tune b", "Fixture", at(11), ["src/b.ts"]],
      ["Add b", "Fixture", at(10), ["a.txt", "docs/メモ.md", "src/b.ts"]],
    ]);
    expect(read.commits.every((commit) => /^[a-f0-9]{40}$/.test(commit.hash))).toBe(true);
    expect(await readDayCommits(root, ...dayBounds(at(12, 0, 3)))).toEqual({ state: "ok", commits: [] });
  }, 60_000);
});

/** An office with one agent, a clock the test moves, and the briefing service over them. */
function setup(options: { root?: string; start?: number; storage?: MemoryStorage } = {}) {
  let time = options.start ?? at(9);
  const clock = () => time;
  const storage = options.storage ?? new MemoryStorage();
  const engine = new OfficeEngine(storage, clock);
  engine.load();
  engine.registerAgent({ id: "dev", name: "Dev", role: "Developer" });
  const project = { root: options.root ?? "", floor: 1 };
  const updates: BriefingUpdate[] = [];
  const open = () => {
    const service = new BriefingService({ engine, storage, project: () => project, notify: (update) => updates.push(update), now: clock });
    cleanup.push(() => service.dispose());
    return service;
  };
  const service = open();
  const send = (type: AgentEvent["type"], payload: AgentEvent["payload"] = {}, session = "s1", agentId = "dev") =>
    engine.ingest({ id: randomUUID(), source: "custom", sourceSessionId: session, agentId, type, timestamp: time, payload, confidence: "observed" });
  const ready = () => engine.queryEvents({ order: "asc", limit: 10_000 }).filter((item) => item.type === "briefing.ready");
  return {
    engine, storage, service, updates, project, send, ready, open,
    now: clock,
    to: (moment: number) => { time = moment; },
    wait: (ms: number) => { time += ms; },
  };
}

describe("briefing service", () => {
  it("writes the briefing when asked, stores it and announces it once", async () => {
    const { service, storage, updates, ready, engine } = setup();
    service.start();
    expect(await service.handle({ action: "status" })).toEqual({ ready: false, date: DATE, floor: 1, markdown: null, generating: false, project: "" });

    const reply = await service.handle({ action: "generate" });
    expect(reply).toMatchObject({ ready: false, date: DATE, floor: 1, generatedAt: at(9), trigger: "manual", generating: false, project: "" });
    expect(reply.markdown).toContain("## Daily briefing · 2024-05-01");
    expect(storage.loadBriefing(DATE, 1)).toEqual({ date: DATE, floor: 1, markdown: reply.markdown, totalCostUsd: 0, commitsCount: 0 });
    // No cost was reported, so none is claimed; and never under the name the engine counts as usage.
    expect(ready().map(({ source, sourceSessionId, agentId, confidence, payload }) => ({ source, sourceSessionId, agentId, confidence, payload })))
      .toEqual([{ source: "custom", sourceSessionId: "office", agentId: undefined, confidence: "observed", payload: { date: DATE, commits: 0 } }]);
    expect(engine.getState().usage.cost).toBeUndefined();
    expect(describeEvent(ready()[0] as AgentEvent, (id) => id)).toBe("Daily briefing ready: 2024-05-01 · 0 commits");
    expect(updates.map((update) => update.generating)).toEqual([true, false]);

    await expect(service.handle({ action: "erase" })).rejects.toThrow();
    await expect(service.handle({ action: "save", date: "../2024" })).rejects.toThrow();
    // Two requests at once are one briefing.
    await Promise.all([service.handle({ action: "generate" }), service.handle({ action: "generate" })]);
    expect(ready()).toHaveLength(2);
  });

  it("writes it at the daily time, once, when the clock passes that time", async () => {
    const { service, engine, updates, ready, to, storage } = setup({ start: at(17) });
    expect(engine.execute({ type: "updateSettings", settings: { briefingTime: "25:00" } }).ok).toBe(false);
    expect(engine.execute({ type: "updateSettings", settings: { briefingTime: "18:00" } }).ok).toBe(true);
    service.start();
    to(at(17, 59));
    await service.tick();
    expect(ready()).toHaveLength(0);
    to(at(18, 0) + 10_000);
    await service.tick();
    expect(ready()).toHaveLength(1);
    expect(updates.at(-1)).toMatchObject({ ready: true, trigger: "scheduled", date: DATE, briefingTime: "18:00", generatedAt: at(18, 0) + 10_000 });
    to(at(18, 1));
    await service.tick();
    to(at(23, 0));
    await service.tick();
    expect(ready()).toHaveLength(1);

    // Opening it is what makes it no longer new; that survives a restart.
    expect(await service.handle({ action: "status", opened: true })).toMatchObject({ ready: false, markdown: expect.stringContaining("Daily briefing") });
    expect(storage.loadCache("briefing:1")).toMatchObject({ ready: false, latest: { date: DATE, trigger: "scheduled" } });

    // The next day it is yesterday's that is shown until today's exists.
    to(at(17, 59, 2));
    await service.tick();
    expect(ready()).toHaveLength(1);
    expect(await service.handle({ action: "status" })).toMatchObject({ date: DATE, ready: false, markdown: expect.stringContaining("2024-05-01") });
    to(at(18, 0, 2));
    await service.tick();
    expect(ready()).toHaveLength(2);
    expect(await service.handle({ action: "status" })).toMatchObject({ date: "2024-05-02", ready: true });

    // A time that has already passed when it is set waits for tomorrow; a later one still comes today.
    to(at(18, 10, 2));
    engine.execute({ type: "updateSettings", settings: { briefingTime: "09:00" } });
    await service.tick();
    engine.execute({ type: "updateSettings", settings: { briefingTime: "18:30" } });
    to(at(18, 20, 2));
    await service.tick();
    expect(ready()).toHaveLength(2);
    to(at(18, 31, 2));
    await service.tick();
    expect(ready()).toHaveLength(3);

    // Without a time there is no daily briefing.
    expect(engine.execute({ type: "updateSettings", settings: { briefingTime: undefined } }).ok).toBe(true);
    expect(engine.getState().settings.briefingTime).toBeUndefined();
    to(at(18, 0, 3));
    await service.tick();
    to(at(18, 31, 3));
    await service.tick();
    expect(ready()).toHaveLength(3);
  });

  it("writes it a quarter of an hour after the day's last session ended, and not again without new activity", async () => {
    const { service, updates, ready, send, wait, storage } = setup();
    service.start();
    wait(4 * 60 * MINUTE);
    await service.tick();
    // Nothing happened today, so there is nothing to brief about.
    expect(ready()).toHaveLength(0);

    send("session.started");
    send("tool.started", { toolName: "Bash", command: "npm test" });
    wait(20 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(0);
    send("session.ended");
    wait(14 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(0);
    wait(MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(1);
    expect(updates.at(-1)).toMatchObject({ ready: true, trigger: "sessions-ended", date: DATE });
    expect(storage.loadBriefing(DATE, 1)?.markdown).toContain("- **Dev** (Developer): ");
    wait(60 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(1);

    // New work, a second agent still at it when the first leaves: the day is not over yet.
    send("session.started", {}, "s2");
    send("session.started", {}, "s3", "ops");
    send("session.ended", {}, "s2");
    wait(30 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(1);
    send("session.ended", {}, "s3", "ops");
    wait(15 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(2);
    wait(15 * MINUTE);
    await service.tick();
    expect(ready()).toHaveLength(2);
  });

  it("does not take simulated activity, or yesterday's, for a day's work", async () => {
    const simulated = setup();
    simulated.service.start();
    simulated.send("session.started", { simulated: true });
    simulated.send("session.ended", { simulated: true });
    simulated.wait(20 * MINUTE);
    await simulated.service.tick();
    expect(simulated.ready()).toHaveLength(0);

    const late = setup({ start: at(23, 50) });
    late.service.start();
    late.send("session.started");
    late.send("session.ended");
    late.to(at(0, 6, 2));
    await late.service.tick();
    expect(late.ready()).toHaveLength(0);

    // Asked for by hand while nobody is at work, it already covers the day: no second one follows.
    const asked = setup();
    asked.service.start();
    asked.send("session.started");
    asked.send("session.ended");
    asked.wait(5 * MINUTE);
    await asked.service.handle({ action: "generate" });
    asked.wait(30 * MINUTE);
    await asked.service.tick();
    expect(asked.ready()).toHaveLength(1);
  });

  it("keeps what an agent did after the agent has left the office, also over a restart", async () => {
    const { service, engine, storage, ready, send, wait, open } = setup();
    service.start();
    send("session.started");
    send("task.started", { taskTitle: "Fix the build" });
    send("tool.started", { toolName: "Edit", toolUseId: "t1", filePath: "src/app.ts" });
    wait(10 * MINUTE);
    send("tool.completed", { toolName: "Edit", toolUseId: "t1" });
    wait(2 * MINUTE);
    send("task.completed", { tokensUsedSession: 1200, estimatedCostUsd: 0.5 });
    wait(MINUTE);
    send("session.ended");
    // The way a session's agent is cleared away once it is gone.
    expect(engine.execute({ type: "removeAgent", agentId: "dev" }).ok).toBe(true);
    wait(15 * MINUTE);
    await service.tick();

    const line = "- **Dev** (Developer): observed working for 12 min · 1 tool call · 1 task completed, 0 failed · 1,200 tokens, $0.50 (session total, as reported)";
    const written = storage.loadBriefing(DATE, 1);
    expect(written).toMatchObject({ totalCostUsd: 0.5, commitsCount: 0 });
    expect(written?.markdown).toContain(line);
    expect(written?.markdown).toContain("1. `src/app.ts`: 1 edit event");
    expect(written?.markdown).toContain("Reported today across all agents: 1,200 tokens, $0.50 estimated cost.");
    expect(ready().at(-1)?.payload).toEqual({ date: DATE, commits: 0, totalCostUsd: 0.5 });
    expect(engine.getState().usage.cost).toBe(0.5);

    service.dispose();
    const again = open();
    again.start();
    expect(await again.handle({ action: "status" })).toMatchObject({ ready: true, trigger: "sessions-ended" });
    expect((await again.handle({ action: "generate" })).markdown).toContain(line);
  });
});

describe("DAILY_LOG.md", () => {
  const start = (date: string) => `<!-- agent-office:briefing:${date}:start -->`;
  const end = (date: string) => `<!-- agent-office:briefing:${date}:end -->`;

  it("saves the day's briefing into the project and replaces only that day's block", async () => {
    const root = scratch("briefing-log");
    const { service, send, to, project } = setup({ root });
    const file = path.join(root, DAILY_LOG);
    service.start();
    expect((await service.handle({ action: "save" })).saved).toEqual({ ok: false, message: `There is no briefing for ${DATE} yet. Generate it first.` });
    expect(existsSync(file)).toBe(false);

    const first = (await service.handle({ action: "generate" })).markdown as string;
    expect((await service.handle({ action: "save" })).saved).toEqual({ ok: true, file, message: `Added the briefing for ${DATE} to ${file}.` });
    expect(readFileSync(file, "utf8")).toBe(`# Daily log\n\n${start(DATE)}\n${first}\n${end(DATE)}\n`);
    expect((await service.handle({ action: "save", date: DATE })).saved).toMatchObject({ ok: true, message: expect.stringContaining("already holds") });

    // The user's own notes around the block, in a file with Windows line endings.
    const mine = `# Team log\r\n\r\nNotes of my own.\r\n\r\n${start(DATE)}\r\n${first.replaceAll("\n", "\r\n")}\r\n${end(DATE)}\r\n\r\n## Older, by hand\r\n\r\nKept as it is.\r\n`;
    writeFileSync(file, mine);
    send("session.started");
    send("tool.started", { toolName: "Edit", filePath: path.join(root, "src", "app.ts") });
    const second = (await service.handle({ action: "generate" })).markdown as string;
    expect(second).not.toBe(first);
    expect((await service.handle({ action: "save" })).saved).toEqual({ ok: true, file, message: `Replaced the briefing for ${DATE} in ${file}.` });
    expect(readFileSync(file, "utf8")).toBe(mine.replace(first.replaceAll("\n", "\r\n"), () => second.replaceAll("\n", "\r\n")));

    // The next day goes above the day before; an earlier day below it.
    to(at(9, 0, 2));
    const next = (await service.handle({ action: "generate" })).markdown as string;
    expect((await service.handle({ action: "save" })).saved).toMatchObject({ ok: true, message: expect.stringContaining("Added the briefing for 2024-05-02") });
    expect(writeDailyLog(root, "2024-04-30", "An earlier day.")).toEqual({ file, change: "added" });
    const text = readFileSync(file, "utf8");
    expect([...text.matchAll(/<!-- agent-office:briefing:(\S+) -->/g)].map((match) => match[1])).toEqual([
      "2024-05-02:start", "2024-05-02:end", "2024-05-01:start", "2024-05-01:end", "2024-04-30:start", "2024-04-30:end",
    ]);
    expect(text.startsWith("# Team log\r\n\r\nNotes of my own.\r\n\r\n" + start("2024-05-02"))).toBe(true);
    expect(text.endsWith(`${end("2024-04-30")}\r\n\r\n## Older, by hand\r\n\r\nKept as it is.\r\n`)).toBe(true);
    expect(text).toContain(next.replaceAll("\n", "\r\n"));
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
    // Nothing but the log is left behind.
    expect(readdirSync(root)).toEqual([DAILY_LOG]);

    project.root = "";
    expect((await service.handle({ action: "save" })).saved).toEqual({ ok: false, message: "Connect a project in Setup first: DAILY_LOG.md is written into the connected project's folder." });
  });

  it("refuses rather than damage a file", async () => {
    const root = scratch("briefing-refuse");
    const file = path.join(root, DAILY_LOG);
    expect(() => writeDailyLog("", DATE, "text")).toThrow(/Connect a project/);
    expect(() => writeDailyLog(path.join(root, "gone"), DATE, "text")).toThrow(/no longer exists/);
    expect(() => writeDailyLog(root, DATE, `text ${end(DATE)}`)).toThrow(/reserved/);

    mkdirSync(file);
    expect(() => writeDailyLog(root, DATE, "text")).toThrow(/not a regular file/);
    expect(readdirSync(file)).toEqual([]);
    await rm(file, { recursive: true });

    for (const damaged of [
      `${start(DATE)}\nno end\n`,
      `${end(DATE)}\n${start(DATE)}\n`,
      `${start(DATE)}\na\n${end(DATE)}\n${start(DATE)}\nb\n${end(DATE)}\n`,
      `${start(DATE)}\n${start("2024-04-30")}\n${end("2024-04-30")}\n${end(DATE)}\n`,
    ]) {
      writeFileSync(file, damaged);
      expect(() => writeDailyLog(root, DATE, "text")).toThrow(/damaged or duplicated/);
      expect(readFileSync(file, "utf8")).toBe(damaged);
    }

    const nearlyFull = `${"a".repeat(1_999_950)}\n`;
    writeFileSync(file, nearlyFull);
    expect(() => writeDailyLog(root, DATE, "b".repeat(200))).toThrow(/would exceed 2 MB/);
    expect(readFileSync(file, "utf8")).toBe(nearlyFull);
    writeFileSync(file, "a".repeat(2_000_001));
    expect(() => writeDailyLog(root, DATE, "text")).toThrow(/larger than 2 MB/);
    writeFileSync(file, Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
    expect(() => writeDailyLog(root, DATE, "text")).toThrow(/not UTF-8 text/);
    expect(readdirSync(root)).toEqual([DAILY_LOG]);
  });
});
