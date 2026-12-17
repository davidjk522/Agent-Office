import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { Graphics } from "pixi.js";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  BUG_TYPES, canTransition, classifyError, COLLAB_AT, describeEvent, errorSignature, EventGateway, generateOffice, MAX_BUGS, MemoryStorage,
  normalizeError, OfficeEngine, reduceBugs, resolveBehavior, Simulation,
  type BugMonster, type FsmState, type OpenCalls,
} from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { BugDetails } from "../../apps/desktop/renderer/src/components/BugDialog";
import { BUG_SIZE, bugAt, bugSize, bugSpot, drawBug, drawBugPop, drawOnboardingBadge, drawOnboardingWarning, hitBug } from "../../apps/desktop/renderer/src/game/creatures";
import { TRANSIENT_MS, transients } from "../../apps/desktop/renderer/src/game/transients";
import { NOW, sampleTeam } from "./helpers";

let clock = NOW;
const event = (type: AgentEvent["type"], agentId: string, payload: AgentEvent["payload"] = {}): AgentEvent => ({
  id: crypto.randomUUID(), source: "custom", sourceSessionId: "s", type, agentId, payload, timestamp: (clock += 1000), confidence: "observed",
});
const fail = (agentId: string, payload: AgentEvent["payload"]) => event("tool.failed", agentId, { toolName: "Bash", ...payload });
const pass = (agentId: string, payload: AgentEvent["payload"]) => event("tool.completed", agentId, { toolName: "Bash", ...payload });

/** A reducer with its own memory of open calls, fed one event at a time. */
function tracker() {
  let bugs: BugMonster[] = [];
  const calls: OpenCalls = new Map();
  const apply = (item: AgentEvent) => {
    const change = reduceBugs(bugs, item, calls);
    bugs = change.bugs;
    return change;
  };
  return { apply, bugs: () => bugs };
}

describe("classifying a failure", () => {
  it.each([
    ["src/app.ts(12,5): error TS2304: Cannot find name 'foo'.", "SYNTAX_GEAR"],
    ["error[E0308]: mismatched types\n --> src/main.rs:4:18", "SYNTAX_GEAR"],
    ["TypeError: Cannot read properties of undefined (reading 'map')", "SYNTAX_GEAR"],
    ["SyntaxError: Unexpected token '}' in JSON at position 12", "SYNTAX_GEAR"],
    ["Type 'string' is not assignable to type 'number'.", "SYNTAX_GEAR"],
    ["  File \"app.py\", line 3\n    def run(:\n            ^\nSyntaxError: invalid syntax", "SYNTAX_GEAR"],
    // The file is called timeout.ts; nothing timed out.
    ["src/timeout.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.", "SYNTAX_GEAR"],
    ["Error: connect ECONNREFUSED 127.0.0.1:5432", "NETWORK_SIGNAL"],
    ["TypeError: fetch failed\n  cause: Error: getaddrinfo ENOTFOUND api.example.com", "NETWORK_SIGNAL"],
    ["Error: Test timed out in 5000ms.", "NETWORK_SIGNAL"],
    ["requests.exceptions.ReadTimeout: HTTPSConnectionPool(host='x', port=443)", "NETWORK_SIGNAL"],
    ["curl: (6) Could not resolve host: registry.example.com", "NETWORK_SIGNAL"],
    ["Request failed with status code 503", "NETWORK_SIGNAL"],
    ["npm ERR! 404 Not Found - GET https://registry.npmjs.org/nope", "NETWORK_SIGNAL"],
    ["FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory", "MEMORY_SLIME"],
    ["RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB", "MEMORY_SLIME"],
    ["java.lang.OutOfMemoryError: Java heap space", "MEMORY_SLIME"],
    ["bash: line 1: 48213 Killed                  python train.py", "MEMORY_SLIME"],
    ["Process terminated by SIGKILL", "MEMORY_SLIME"],
    ["AssertionError: expected 2 to be 3", "GENERIC_BUG"],
    [" FAIL  tests/unit/cart.test.ts > adds an item\n 1 failed | 12 passed", "GENERIC_BUG"],
    ["E501 line too long (120 > 100 characters)", "GENERIC_BUG"],
    ["ZeroDivisionError: division by zero", "GENERIC_BUG"],
  ])("%j is a %s", (error, type) => {
    expect(classifyError(error)).toBe(type);
  });

  it("falls back to what the command was for when the error text does not say", () => {
    expect(classifyError(undefined, "npx tsc --noEmit")).toBe("SYNTAX_GEAR");
    expect(classifyError("Exit code 2", "npm run typecheck")).toBe("SYNTAX_GEAR");
    expect(classifyError(undefined, "curl -fsS https://example.com/health")).toBe("NETWORK_SIGNAL");
    expect(classifyError(undefined, "npx vitest run --testTimeout=5000")).toBe("GENERIC_BUG");
    expect(classifyError(undefined)).toBe("GENERIC_BUG");
    // What the error says outranks the command.
    expect(classifyError("JavaScript heap out of memory", "npx tsc --noEmit")).toBe("MEMORY_SLIME");
  });
});

describe("recognizing the same error again", () => {
  it("collapses numbers, hex, paths, positions and quoted values", () => {
    expect(normalizeError("C:\\work\\src\\app.ts(12,5): error TS2304: Cannot find name 'foo'.")).toBe("<path>(#): error TS#: Cannot find name <q>.");
    expect(normalizeError("/home/me/app/src/app.ts:40:17 - error TS2304: Cannot find name \"bar\".")).toBe("<path>:# - error TS#: Cannot find name <q>.");
    expect(normalizeError("cart.test.ts:88:3 can't read `total` at 0x7ffd3a10 after 1.5s (id 9f86d081884c)")).toBe("<path>:# can't read <q> at # after #s (id #)");
    expect(normalizeError("GET https://api.example.com/v2/users?id=7 returned   500")).toBe("GET <url> returned #");
  });

  it("gives one signature to an error that moved to another line or file, and another to a different error", () => {
    const first = errorSignature("SYNTAX_GEAR", "Exit code 2\n> app@1.0.0 typecheck\n> tsc --noEmit\n\nsrc/app.ts(12,5): error TS2304: Cannot find name 'foo'.");
    const moved = errorSignature("SYNTAX_GEAR", "Exit code 2\nsrc/other/file.ts(240,11): error TS2304: Cannot find name 'somethingElse'.");
    expect(first).toBe("SYNTAX_GEAR: <path>(#): error TS#: Cannot find name <q>.");
    expect(moved).toBe(first);
    expect(errorSignature("SYNTAX_GEAR", "src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.")).not.toBe(first);
    // A Python traceback is told by its last line, not by its frames.
    expect(errorSignature("GENERIC_BUG", "Traceback (most recent call last):\n  File \"run.py\", line 3, in <module>\n    1 / 0\nZeroDivisionError: division by zero"))
      .toBe("GENERIC_BUG: ZeroDivisionError: division by zero");
    // Without an error text the command tells failures apart, and without that the tool.
    expect(errorSignature("GENERIC_BUG", undefined, "npm test")).toBe("GENERIC_BUG: npm test");
    expect(errorSignature("GENERIC_BUG", undefined, undefined, "Edit")).toBe("GENERIC_BUG: Edit failed");
  });
});

describe("reduceBugs", () => {
  it("spawns a bug on the first failure and counts the same failure again, keeping the latest five attempts", () => {
    const { apply, bugs } = tracker();
    const first = apply(fail("ann", { command: "npm run typecheck", error: "src/a.ts(1,1): error TS2304: Cannot find name 'x'." }));
    expect(first.spawned).toMatchObject({
      targetAgentId: "ann", type: "SYNTAX_GEAR", occurrenceCount: 1, command: "npm run typecheck", toolName: "Bash",
      errorSignature: "SYNTAX_GEAR: <path>(#): error TS#: Cannot find name <q>.",
    });
    expect(first.spawned?.spawnedAt).toBe(first.spawned?.attempts[0]?.at);
    expect(first.repeated).toBeUndefined();

    for (let line = 2; line <= 7; line++) {
      const again = apply(fail("ann", { command: "npm run typecheck", error: `src/a.ts(${line},1): error TS2304: Cannot find name 'x${line}'.\n${"x".repeat(900)}` }));
      expect(again.spawned).toBeUndefined();
      expect(again.repeated).toMatchObject({ bugId: first.spawned?.bugId, occurrenceCount: line });
    }
    expect(bugs()).toHaveLength(1);
    const [bug] = bugs();
    expect(bug?.attempts).toHaveLength(5);
    expect(bug?.attempts.map((attempt) => attempt.error.slice(0, 9))).toEqual(["src/a.ts(", "src/a.ts(", "src/a.ts(", "src/a.ts(", "src/a.ts("]);
    expect(bug?.attempts.at(-1)?.error).toContain("(7,1)");
    expect(bug?.attempts.every((attempt) => attempt.error.length <= 500)).toBe(true);
    expect(bug?.spawnedAt).toBe(first.spawned?.spawnedAt);

    // Another agent with the same error has its own bug, and so has another error of the same agent.
    expect(apply(fail("bo", { command: "npm run typecheck", error: "src/a.ts(1,1): error TS2304: Cannot find name 'x'." })).spawned?.targetAgentId).toBe("bo");
    expect(apply(fail("ann", { command: "npm test", error: "AssertionError: expected 2 to be 3" })).spawned?.type).toBe("GENERIC_BUG");
    expect(bugs()).toHaveLength(3);
  });

  it("treats a non-zero exit code as a failure, and nothing that did not run or that a demo made up", () => {
    const { apply, bugs } = tracker();
    expect(apply(pass("ann", { command: "npm test", exitCode: 1 })).spawned).toMatchObject({ type: "GENERIC_BUG", attempts: [{ error: "Exit code 1" }] });
    expect(apply(event("terminal.executed", "ann", { command: "cargo build", exitCode: 101 })).spawned).toMatchObject({ type: "SYNTAX_GEAR", command: "cargo build" });
    const before = bugs();
    expect(apply(fail("ann", { command: "npm run lint", error: "boom", skipped: true })).bugs).toBe(before);
    expect(apply(fail("ann", { command: "npm run lint", error: "boom", interrupted: true })).bugs).toBe(before);
    expect(apply(fail("ann", { command: "npm run lint", error: "boom", simulated: true })).bugs).toBe(before);
    expect(apply(event("task.failed", "ann", { error: "boom" })).bugs).toBe(before);
    const { agentId: _nobody, ...unattributed } = fail("ann", { command: "npm run lint", error: "boom" });
    expect(apply(unattributed).bugs).toBe(before);
  });

  it("resolves a bug when the same agent completes the same command, and not before", () => {
    const { apply, bugs } = tracker();
    const bug = apply(fail("ann", { command: "npm test", error: "AssertionError: expected 2 to be 3" })).spawned!;
    for (const other of [
      pass("ann", { command: "git status" }),
      pass("bo", { command: "npm test" }),
      pass("ann", { command: "npm test", skipped: true }),
      pass("ann", { command: "npm test", exitCode: 1, simulated: true }),
      event("tool.started", "ann", { toolName: "Bash", command: "npm test" }),
      event("terminal.executed", "ann", { command: "npm test" }),
      event("session.ended", "ann"),
      event("session.started", "ann"),
    ]) expect(apply(other).resolved).toBeUndefined();
    expect(bugs()).toEqual([bug]);

    const fixed = apply(pass("ann", { command: "  npm test ", exitCode: 0 }));
    expect(fixed.resolved).toEqual([bug]);
    expect(bugs()).toEqual([]);
  });

  it("resolves every bug of the agent that remembers the command that now succeeds, and keeps the others", () => {
    const { apply, bugs } = tracker();
    apply(fail("ann", { command: "npm test", error: "AssertionError: expected 2 to be 3" }));
    apply(fail("ann", { command: "npm test", error: "Error: connect ECONNREFUSED 127.0.0.1:5432" }));
    apply(fail("ann", { command: "npm run build", error: "src/a.ts(1,1): error TS2304: Cannot find name 'x'." }));
    apply(fail("bo", { command: "npm test", error: "AssertionError: expected 2 to be 3" }));
    expect(apply(pass("ann", { command: "npm test" })).resolved?.map((bug) => bug.type)).toEqual(["GENERIC_BUG", "NETWORK_SIGNAL"]);
    expect(bugs().map((bug) => [bug.targetAgentId, bug.command])).toEqual([["ann", "npm run build"], ["bo", "npm test"]]);
  });

  it("resolves a bug without a command by the same tool, and follows a bug to the command it failed with last", () => {
    const { apply, bugs } = tracker();
    apply(event("tool.failed", "ann", { toolName: "Edit", error: "String to replace not found in file." }));
    expect(apply(pass("ann", { command: "npm test" })).resolved).toBeUndefined();
    expect(apply(event("tool.completed", "ann", { toolName: "Edit" })).resolved).toHaveLength(1);

    apply(fail("ann", { command: "npm test", error: "AssertionError: expected 2 to be 3" }));
    expect(apply(fail("ann", { command: "npx vitest run cart", error: "AssertionError: expected 2 to be 3" })).repeated).toMatchObject({ occurrenceCount: 2, command: "npx vitest run cart" });
    expect(apply(pass("ann", { command: "npm test" })).resolved).toBeUndefined();
    expect(apply(pass("ann", { command: "npx vitest run cart" })).resolved).toHaveLength(1);
    expect(bugs()).toEqual([]);
  });

  it("remembers the command of a call from its start when its end does not repeat it", () => {
    const { apply, bugs } = tracker();
    apply(event("tool.started", "ann", { toolName: "Bash", toolUseId: "t1", command: "npm test" }));
    expect(apply(event("tool.failed", "ann", { toolUseId: "t1", error: "AssertionError: expected 2 to be 3" })).spawned).toMatchObject({ command: "npm test", toolName: "Bash" });
    // Some other command of the same tool succeeding fixes nothing.
    apply(event("tool.started", "ann", { toolName: "Bash", toolUseId: "t2", command: "git status" }));
    expect(apply(event("tool.completed", "ann", { toolName: "Bash", toolUseId: "t2" })).resolved).toBeUndefined();
    apply(event("tool.started", "ann", { toolName: "Bash", toolUseId: "t3", command: "npm test" }));
    expect(apply(event("tool.completed", "ann", { toolUseId: "t3" })).resolved).toHaveLength(1);
    expect(bugs()).toEqual([]);
  });

  it("keeps at most 30 bugs, dropping the one that was seen longest ago", () => {
    const { apply, bugs } = tracker();
    for (let index = 0; index < MAX_BUGS; index++) apply(fail("ann", { command: `run-${index}`, error: `Problem number ${"abcdefghijklmnopqrstuvwxyzABCD"[index]}` }));
    expect(bugs()).toHaveLength(MAX_BUGS);
    // The oldest bug comes back, so the second oldest is now the one seen longest ago.
    apply(fail("ann", { command: "run-0", error: "Problem number a" }));
    const newest = apply(fail("bo", { command: "npm test", error: "AssertionError: expected 2 to be 3" })).spawned;
    expect(bugs()).toHaveLength(MAX_BUGS);
    expect(bugs().at(-1)).toBe(newest);
    expect(bugs().some((bug) => bug.command === "run-0")).toBe(true);
    expect(bugs().some((bug) => bug.command === "run-1")).toBe(false);
    expect(new Set(bugs().map((bug) => bug.bugId)).size).toBe(MAX_BUGS);
  });

  it("blanks secrets in what it remembers", () => {
    const { apply } = tracker();
    const bug = apply(fail("ann", { command: "deploy --token abcdef1234567890", error: "Error: request failed, api_key=sk-live-0123456789abcdef0123" })).spawned;
    expect(JSON.stringify(bug)).not.toMatch(/abcdef1234567890|0123456789abcdef0123/);
    expect(bug?.command).toContain("[REDACTED]");
  });
});

describe("bugs in the office", () => {
  function office() {
    const engine = new OfficeEngine(new MemoryStorage());
    engine.load();
    const gateway = new EventGateway(engine, [createCustomAdapter()]);
    const seen: AgentEvent[] = [];
    engine.onEvent((item) => seen.push(item));
    const send = (item: CustomEvent) => gateway.ingest("custom", item);
    for (const [id, role] of [["ann", "Developer"], ["bo", "Developer"], ["rev", "Code Reviewer"]] as const) engine.registerAgent({ id, name: id, role });
    return { engine, seen, send, of: (type: AgentEvent["type"]) => seen.filter((item) => item.type === type) };
  }
  const run = `office-${crypto.randomUUID()}`;
  let call = 0;

  it("announces a bug, sends a reviewer over when it keeps coming back, and announces the fix, also with event details off", () => {
    const { engine, send, of } = office();
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    const attempt = (ok: boolean) => {
      const toolUseId = `${run}-${++call}`;
      send({ type: "tool.started", agentId: "ann", payload: { toolName: "Bash", toolUseId, command: "npm test" } });
      // Like the app's own Claude Code sessions: the end of a call names the tool, not the command.
      send(ok ? { type: "tool.completed", agentId: "ann", payload: { toolName: "Bash", toolUseId } }
        : { type: "tool.failed", agentId: "ann", payload: { toolName: "Bash", toolUseId, error: "Error: connect ECONNREFUSED 127.0.0.1:5432" } });
    };

    attempt(false);
    const [bug] = engine.getState().bugs;
    expect(bug).toMatchObject({ targetAgentId: "ann", type: "NETWORK_SIGNAL", occurrenceCount: 1, command: "npm test" });
    expect(of("bug.spawned")).toMatchObject([{ agentId: "ann", payload: { bugId: bug?.bugId, bugType: "NETWORK_SIGNAL", occurrences: 1 } }]);
    // The error line is content: it is not stored when details are off.
    expect(of("bug.spawned")[0]?.payload).not.toHaveProperty("signature");

    for (let count = 2; count < COLLAB_AT; count++) attempt(false);
    expect(of("bug.collab")).toEqual([]);
    attempt(false);
    attempt(false);
    expect(of("bug.spawned")).toHaveLength(1);
    expect(of("bug.collab")).toMatchObject([{ agentId: "rev", payload: { toAgentId: "ann", bugId: bug?.bugId, occurrences: COLLAB_AT } }]);
    expect(engine.getState().bugs).toMatchObject([{ bugId: bug?.bugId, occurrenceCount: COLLAB_AT + 1, helperAgentId: "rev" }]);
    expect(resolveBehavior(of("bug.collab")[0]!).map((plan) => [plan.agentId, plan.action, plan.target])).toEqual([
      ["rev", "debugging", { kind: "agent", agentId: "ann" }],
      ["ann", "debugging", undefined],
    ]);

    // The session ending changes nothing: the bug is still unresolved.
    send({ type: "session.ended", agentId: "ann" });
    expect(engine.getState().bugs).toHaveLength(1);
    attempt(true);
    expect(of("bug.resolved")).toMatchObject([{ agentId: "ann", payload: { bugId: bug?.bugId, bugType: "NETWORK_SIGNAL" } }]);
    expect(engine.getState().bugs).toEqual([]);
  });

  it("describes the bug events for the feed", () => {
    const nameOf = (id: string) => id.toUpperCase();
    const about = { bugId: "b", bugType: "SYNTAX_GEAR", signature: "SYNTAX_GEAR: <path>(#): error TS#: Cannot find name <q>.", occurrences: 3 };
    expect(describeEvent(event("bug.spawned", "ann", { ...about, occurrences: 1 }), nameOf)).toBe("Ran into a bug (syntax or type error): <path>(#): error TS#: Cannot find name <q>.");
    expect(describeEvent(event("bug.collab", "rev", { ...about, toAgentId: "ann" }), nameOf)).toBe("Came over to help ANN debug a bug that happened 3 times");
    expect(describeEvent(event("bug.resolved", "ann", about), nameOf)).toBe("Fixed a bug (syntax or type error) after 3 failures: <path>(#): error TS#: Cannot find name <q>.");
    // With details off only the kind and the count are left.
    expect(describeEvent(event("bug.resolved", "ann", { bugId: "b", bugType: "MEMORY_SLIME", occurrences: 1 }), nameOf)).toBe("Fixed a bug (out of memory)");
  });
});

describe("debugging together and celebrating a fix", () => {
  function world() {
    const agents = sampleTeam();
    const { office } = generateOffice(agents);
    const transitions: Array<[FsmState, FsmState]> = [];
    const simulation = new Simulation({ onTransition: (_id, from, to) => transitions.push([from, to]) });
    simulation.sync(office, agents);
    const seat = (agentId: string) => office.desks.find((desk) => desk.agentId === agentId)!.seat;
    return { simulation, transitions, seat, view: (id: string) => simulation.view(id)! };
  }

  it("plans nothing without someone to help, and a short cheer for a fix", () => {
    expect(resolveBehavior(event("bug.collab", "rev"))).toEqual([]);
    expect(resolveBehavior(event("bug.collab", "ann", { toAgentId: "ann" }))).toEqual([]);
    expect(resolveBehavior(event("bug.spawned", "ann", { bugType: "GENERIC_BUG" }))).toEqual([]);
    const [cheer] = resolveBehavior(event("bug.resolved", "ann", { bugType: "GENERIC_BUG" }));
    expect(cheer).toMatchObject({ agentId: "ann", action: "celebrating", state: "celebrating" });
    expect(cheer?.maxMs).toBeLessThanOrEqual(2000);
  });

  it("walks the helper to the stuck agent's desk, where the two debug at the same time, then sends it home", () => {
    const { simulation, transitions, seat, view } = world();
    simulation.handleEvent(event("bug.collab", "reviewer", { toAgentId: "coder" }));

    let walked = false;
    let togetherMs = 0;
    let helperAloneMs = 0;
    for (let elapsed = 0; elapsed < 45_000; elapsed += 16) {
      simulation.update(16);
      const helper = view("reviewer");
      if (helper.action === "walking") walked = true;
      if (helper.action !== "debugging") continue;
      const near = Math.abs(helper.x - seat("coder").x) + Math.abs(helper.y - seat("coder").y);
      expect(near).toBeLessThanOrEqual(2);
      if (view("coder").action === "debugging") togetherMs += 16;
      else helperAloneMs += 16;
    }
    expect(walked).toBe(true);
    // The stuck agent waited for its helper: they were at it together for the whole few seconds.
    expect(togetherMs).toBeGreaterThanOrEqual(3000);
    expect(togetherMs).toBeLessThanOrEqual(5200);
    expect(helperAloneMs).toBeLessThan(100);
    expect(view("reviewer")).toMatchObject({ ...seat("reviewer"), moving: false, action: "sitting" });
    for (const [from, to] of transitions) expect(canTransition(from, to)).toBe(true);
  });

  it("does not keep the stuck agent waiting for a helper whose visit was pushed out of a full queue", () => {
    const { simulation, view } = world();
    simulation.handleEvent(event("bug.collab", "reviewer", { toAgentId: "coder" }));
    // The visit is routine for the helper; a flood of its own work pushes it out again.
    const tools = ["Read", "Edit", "Bash", "WebSearch"];
    for (let index = 0; index < 40; index++) simulation.handleEvent(event("tool.started", "reviewer", { toolName: tools[index % 4] }));
    let waitedMs = 0;
    for (let elapsed = 0; elapsed < 30_000; elapsed += 16) {
      simulation.update(16);
      if (view("coder").action === "debugging") waitedMs += 16;
    }
    expect(waitedMs).toBeLessThanOrEqual(5200);
  });

  it("cheers when the bug is fixed", () => {
    const { simulation, view } = world();
    simulation.handleEvent(event("tool.completed", "coder", { toolName: "Bash" }));
    simulation.handleEvent(event("bug.resolved", "coder", { bugType: "GENERIC_BUG" }));
    let cheeredMs = 0;
    for (let elapsed = 0; elapsed < 6000; elapsed += 16) {
      simulation.update(16);
      if (view("coder").action === "celebrating") cheeredMs += 16;
    }
    expect(cheeredMs).toBeGreaterThanOrEqual(1100);
    expect(cheeredMs).toBeLessThanOrEqual(2000);
  });
});

describe("drawing the creatures", () => {
  /** Stands in for a Pixi Graphics: remembers the box around everything drawn into it. */
  function canvas() {
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity, shapes: 0 };
    const cover = (x: number, y: number) => {
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    };
    const g = {
      rect(x: number, y: number, w: number, h: number) { box.shapes++; cover(x, y); cover(x + w, y + h); return g; },
      circle(x: number, y: number, r: number) { box.shapes++; cover(x - r, y - r); cover(x + r, y + r); return g; },
      poly(points: number[]) { box.shapes++; for (let i = 0; i < points.length; i += 2) cover(points[i]!, points[i + 1]!); return g; },
      moveTo(x: number, y: number) { cover(x, y); return g; },
      lineTo(x: number, y: number) { cover(x, y); return g; },
      fill: () => g,
      stroke: () => g,
    };
    return { g: g as unknown as Graphics, box };
  }

  it.each(BUG_TYPES)("draws a %s around its center, a little bigger when it keeps coming back", (type) => {
    const widths: number[] = [];
    for (const occurrences of [1, 9]) {
      const { g, box } = canvas();
      for (const now of [0, 130, 410, 777, 1234, 5000]) drawBug(g, type, 100, 60, now, occurrences);
      expect(box.shapes).toBeGreaterThan(20);
      // It stays close enough to its center that a click on what is drawn is a click on the bug.
      const reach = bugSize(occurrences) / 2 + 4;
      expect(box.left).toBeGreaterThanOrEqual(100 - reach);
      expect(box.right).toBeLessThanOrEqual(100 + reach);
      expect(box.top).toBeGreaterThanOrEqual(60 - reach - 2);
      expect(box.bottom).toBeLessThanOrEqual(60 + reach);
      widths.push(box.right - box.left);
    }
    expect(widths[0]).toBeGreaterThanOrEqual(BUG_SIZE - 2);
    expect(widths[1]).toBeGreaterThan(widths[0]!);
  });

  it("bursts outward as the pop progresses, and keeps the signs small", () => {
    const spread = [0, 0.5, 1].map((progress) => {
      const { g, box } = canvas();
      drawBugPop(g, 50, 50, progress, "MEMORY_SLIME");
      return box.right - box.left;
    });
    expect(spread[0]).toBeLessThan(spread[1]!);
    expect(spread[1]).toBeLessThan(spread[2]!);
    for (const draw of [drawOnboardingBadge, drawOnboardingWarning]) {
      const { g, box } = canvas();
      for (const now of [0, 300, 900]) draw(g, 50, 50, now);
      expect(box.shapes).toBeGreaterThan(2);
      expect(box.right - box.left).toBeLessThanOrEqual(20);
      expect(box.bottom - box.top).toBeLessThanOrEqual(20);
      expect(box.left).toBeLessThan(50);
      expect(box.right).toBeGreaterThan(50);
    }
  });

  it("recognizes a click on a bug, the one on top first", () => {
    expect(hitBug(100, 60, 100, 60)).toBe(true);
    expect(hitBug(100 + BUG_SIZE / 2, 60 - BUG_SIZE / 2, 100, 60)).toBe(true);
    expect(hitBug(100 + BUG_SIZE, 60, 100, 60)).toBe(false);
    expect(hitBug(100 + 9, 60, 100, 60, 1)).toBe(false);
    expect(hitBug(100 + 9, 60, 100, 60, 5)).toBe(true);

    const desk = { seat: { x: 4, y: 7 } };
    const drawn = [0, 1, 2].map((index) => ({ bugId: `b${index}`, occurrenceCount: 1, ...bugSpot(desk, index) }));
    expect(new Set(drawn.map((bug) => `${bug.x},${bug.y}`)).size).toBe(3);
    for (const bug of drawn) expect(bugAt(bug.x, bug.y, drawn)?.bugId).toBe(bug.bugId);
    expect(bugAt(drawn[0]!.x + 7, drawn[0]!.y, drawn)?.bugId).toBe("b1");
    expect(bugAt(0, 0, drawn)).toBeUndefined();
  });
});

describe("effects and the bug dialog", () => {
  afterEach(() => transients.clear());

  it("starts a pop for a fixed bug and a badge for a finished onboarding, apart from the stamps and brooms", () => {
    transients.play(event("bug.resolved", "ann", { bugId: "b1", bugType: "NETWORK_SIGNAL" }));
    transients.play(event("bug.resolved", "ann", { bugType: "SOMETHING_NEW" }));
    transients.play(event("onboarding.completed", "bo", { readDocsCount: 2 }));
    transients.play(event("review.completed", "rev", { verdict: "PASS" }));
    transients.play(event("bug.spawned", "ann", { bugType: "NETWORK_SIGNAL" }));
    const now = performance.now();
    expect(transients.creatures(now)).toMatchObject([
      { kind: "pop", agentId: "ann", bugType: "NETWORK_SIGNAL", bugId: "b1" },
      { kind: "pop", agentId: "ann", bugType: "GENERIC_BUG" },
      { kind: "badge", agentId: "bo" },
    ]);
    // What the existing overlay asks for still holds only what it knows how to draw.
    expect(transients.active(now).map((effect) => effect.kind)).toEqual(["stamp"]);
    expect(transients.creatures(now + TRANSIENT_MS.pop + 50).map((effect) => effect.kind)).toEqual(["badge"]);
    expect(transients.creatures(now + TRANSIENT_MS.badge + 50)).toEqual([]);
  });

  it("shows whose bug it is, the command, how often it happened, who helped and the attempts, newest first", () => {
    const bug: BugMonster = {
      bugId: "b1", targetAgentId: "ann", type: "NETWORK_SIGNAL", errorSignature: "NETWORK_SIGNAL: Error: connect ECONNREFUSED #",
      occurrenceCount: 7, spawnedAt: NOW, command: "npm run integration", toolName: "Bash", helperAgentId: "rev",
      attempts: [{ at: NOW + 1000, error: "first failure text" }, { at: NOW + 2000, error: "" }, { at: NOW + 3000, error: "latest failure text" }],
    };
    const nameOf = (agentId: string) => ({ ann: "Ann", rev: "Riley" })[agentId] ?? agentId;
    const html = renderToStaticMarkup(createElement(BugDetails, { bug, nameOf }));
    expect(html).toContain("Network error · Ann");
    expect(html).toContain("npm run integration");
    expect(html).toContain("Happened 7 times");
    expect(html).toContain("Riley came over to help");
    expect(html).toContain("latest 3 of 7");
    expect(html.indexOf("latest failure text")).toBeGreaterThan(0);
    expect(html.indexOf("latest failure text")).toBeLessThan(html.indexOf("No error text was reported."));
    expect(html.indexOf("No error text was reported.")).toBeLessThan(html.indexOf("first failure text"));

    expect(renderToStaticMarkup(createElement(BugDetails, { bug: undefined, nameOf }))).toContain("It was fixed");
  });
});
