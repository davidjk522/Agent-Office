import { describe, expect, it } from "vitest";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  buildWalkGrid, canTransition, describeEvent, EventGateway, generateOffice, isWalkable, keyDocument, MemoryStorage, OfficeEngine, reduceOnboarding,
  resolveBehavior, sanitizePayload, Simulation,
  type FsmState, type Onboarding,
} from "@agent-office/core";
import type { Agent, AgentEvent, Office } from "@agent-office/shared";
import { buildTeam, NOW, sampleTeam } from "./helpers";

const event = (type: AgentEvent["type"], agentId: string, payload: AgentEvent["payload"] = {}): AgentEvent => ({
  id: crypto.randomUUID(), source: "custom", sourceSessionId: "s", type, agentId, payload, timestamp: NOW, confidence: "observed",
});

/** One agent's onboarding, fed one event at a time. */
function session(start: AgentEvent["payload"] = {}) {
  let state = reduceOnboarding(undefined, event("session.started", "ann", start)).state;
  const apply = (type: AgentEvent["type"], payload: AgentEvent["payload"] = {}) => {
    const change = reduceOnboarding(state, event(type, "ann", payload));
    state = change.state;
    return change;
  };
  let call = 0;
  /** A whole tool call: its start and its successful end. */
  const use = (toolName: string, payload: AgentEvent["payload"] = {}) => {
    const toolUseId = `c${++call}`;
    const started = apply("tool.started", { toolName, toolUseId, ...payload });
    const ended = apply("tool.completed", { toolName, toolUseId });
    return { ...started, ...ended };
  };
  return { apply, use, state: () => state };
}

describe("key documents", () => {
  it.each([
    "CLAUDE.md", "C:\\work\\app\\claude.md", "/repo/AGENTS.md", "README", "readme.md", "packages/core/README.ko.md", "CONTRIBUTING.md", "docs/ARCHITECTURE.md",
    "Architecture-overview.txt", "DESIGN.md", "/repo/docs/adr/0007-storage.md", "C:\\work\\app\\Docs\\setup.md", "package.json", "apps/desktop/tsconfig.json",
    "pyproject.toml", "Cargo.toml", "go.mod", "requirements.txt", "Dockerfile", "./Makefile",
  ])("counts %s", (file) => {
    expect(keyDocument(file)).toBeDefined();
  });

  it.each([
    "src/app.ts", "notes.md", "docs/diagram.png", "src/docs.md", "design-tokens.json", "designer.ts", "src/readme-loader.ts", "package-lock.json",
    "tsconfig.build.json", "node_modules/react/README.md", "node_modules/zod/package.json", ".venv/lib/site-packages/requests/README.md", "docs", "",
  ])("does not count %s", (file) => {
    expect(keyDocument(file)).toBeUndefined();
  });
});

describe("reduceOnboarding", () => {
  it("begins with a session and claims nothing about an agent whose session start was not seen", () => {
    expect(session().state()).toEqual({ completed: false, readDocsCount: 0, docs: [], warned: false });
    expect(reduceOnboarding(undefined, event("tool.started", "ann", { toolName: "Edit", toolUseId: "e", filePath: "/repo/a.ts" }))).toEqual({});
    expect(reduceOnboarding(undefined, event("tool.completed", "ann", { toolName: "Read", filePath: "/repo/README.md" }))).toEqual({});
    // A session that continues an earlier conversation is not a newcomer, and a demo is not a session.
    expect(session({ sessionSource: "resume" }).state()).toBeUndefined();
    expect(session({ sessionSource: "compact" }).state()).toBeUndefined();
    expect(session({ simulated: true }).state()).toBeUndefined();
    expect(session({ sessionSource: "clear" }).state()).toMatchObject({ completed: false });
  });

  it("counts each key document once, when its read has succeeded, and completes exactly once at two", () => {
    const { apply, use, state } = session();
    expect(use("Read", { filePath: "/repo/src/app.ts" })).toEqual({ state: state() });
    expect(state()).toMatchObject({ readDocsCount: 0 });

    // Starting to read is not having read.
    apply("tool.started", { toolName: "Read", toolUseId: "r1", filePath: "/repo/CLAUDE.md" });
    expect(state()).toMatchObject({ readDocsCount: 0, completed: false });
    expect(apply("tool.completed", { toolName: "Read", toolUseId: "r1" }).completed).toBeUndefined();
    expect(state()).toEqual({ completed: false, readDocsCount: 1, docs: ["/repo/CLAUDE.md"], warned: false });

    // The same file again, in another spelling, is still one document.
    expect(use("Read", { filePath: "/repo/claude.md" }).completed).toBeUndefined();
    expect(use("Grep", { pattern: "TODO", filePath: "CLAUDE.md" }).completed).toBeUndefined();
    expect(state()).toMatchObject({ readDocsCount: 1 });

    expect(use("Read", { filePath: "/repo/package.json" })).toMatchObject({ completed: true });
    expect(state()).toEqual({ completed: true, readDocsCount: 2, docs: ["/repo/CLAUDE.md", "/repo/package.json"], warned: false });
    const done = state();
    expect(use("Read", { filePath: "/repo/README.md" })).toEqual({ state: done });
    expect(use("Edit", { filePath: "/repo/src/app.ts" })).toEqual({ state: done });
  });

  it("does not count a read that failed, was rejected or never reported, nor a demo", () => {
    const { apply, state } = session();
    apply("tool.started", { toolName: "Read", toolUseId: "r1", filePath: "/repo/README.md" });
    apply("tool.failed", { toolName: "Read", toolUseId: "r1", error: "File does not exist." });
    apply("tool.started", { toolName: "Read", toolUseId: "r2", filePath: "/repo/README.md" });
    apply("tool.completed", { toolName: "Read", toolUseId: "r2", skipped: true });
    apply("tool.started", { toolName: "Read", toolUseId: "r3", filePath: "/repo/README.md" });
    apply("tool.completed", { toolName: "Read", toolUseId: "other" });
    apply("tool.completed", { toolName: "Read", toolUseId: "r4", filePath: "/repo/AGENTS.md", simulated: true });
    apply("turn.completed");
    expect(state()).toMatchObject({ completed: false, readDocsCount: 0, docs: [] });
    // The end of a call that names its file counts by itself, and so does a plain file.read event.
    apply("tool.completed", { toolName: "Read", filePath: "/repo/AGENTS.md" });
    expect(apply("file.read", { filePath: "/repo/docs/DECISIONS.md" }).completed).toBe(true);
  });

  it("counts a search that names a key document, not one that merely could match it", () => {
    const { use, state } = session();
    use("Glob", { pattern: "**/*.md" });
    use("Glob", { pattern: "README*" });
    use("Glob", { pattern: "docs/**/*.md" });
    use("Grep", { pattern: "TODO|FIXME", filePath: "src" });
    use("WebSearch", { query: "README.md best practices" });
    use("Bash", { command: "cat README.md" });
    expect(state()).toMatchObject({ readDocsCount: 0 });
    use("Glob", { pattern: "**/CLAUDE.md" });
    expect(state()).toMatchObject({ readDocsCount: 1, docs: ["CLAUDE.md"] });
    // The glob found it, reading it afterwards adds nothing new.
    use("Read", { filePath: "C:\\work\\app\\CLAUDE.md" });
    expect(state()).toMatchObject({ readDocsCount: 1 });
    expect(use("Grep", { pattern: "scripts", filePath: "C:\\work\\app\\package.json" }).completed).toBe(true);
  });

  it("reports an edit before completion once, and still completes afterwards", () => {
    const { apply, use, state } = session();
    use("Read", { filePath: "/repo/README.md" });
    // A to-do list or a plan is not a change to a file.
    expect(use("TodoWrite").skipped).toBeUndefined();
    expect(apply("tool.started", { toolName: "Edit", toolUseId: "e1", filePath: "/repo/src/app.ts" })).toMatchObject({ skipped: true, state: { warned: true, completed: false, readDocsCount: 1 } });
    expect(apply("tool.completed", { toolName: "Edit", toolUseId: "e1", filePath: "/repo/src/app.ts" }).skipped).toBeUndefined();
    expect(use("Write", { filePath: "/repo/src/new.ts" }).skipped).toBeUndefined();
    expect(apply("file.edited", { filePath: "/repo/src/new.ts" }).skipped).toBeUndefined();

    expect(use("Read", { filePath: "/repo/tsconfig.json" })).toMatchObject({ completed: true });
    // The warning is over once it has read enough: `warned && !completed` no longer holds.
    expect(state()).toMatchObject({ warned: true, completed: true, readDocsCount: 2 });
    expect(use("Edit", { filePath: "/repo/src/app.ts" }).skipped).toBeUndefined();
  });

  it("does not warn about an edit that comes after the reading", () => {
    const { use } = session();
    use("Read", { filePath: "/repo/README.md" });
    use("Read", { filePath: "/repo/CLAUDE.md" });
    expect(use("Edit", { filePath: "/repo/src/app.ts" }).skipped).toBeUndefined();
  });
});

describe("onboarding in the office", () => {
  function office() {
    const engine = new OfficeEngine(new MemoryStorage());
    engine.load();
    const gateway = new EventGateway(engine, [createCustomAdapter()]);
    const seen: AgentEvent[] = [];
    engine.onEvent((item) => seen.push(item));
    const send = (item: CustomEvent) => gateway.ingest("custom", item);
    for (const [id, role] of [["ann", "Developer"], ["bo", "Developer"]] as const) engine.registerAgent({ id, name: id, role });
    const onboarding = (id: string): Onboarding | undefined => engine.getState().signals[id]?.onboarding;
    return { engine, seen, send, onboarding, of: (type: AgentEvent["type"]) => seen.filter((item) => item.type === type) };
  }

  it("follows a new session to completion and marks its tool calls until then, also with event details off", () => {
    const { engine, send, onboarding, of } = office();
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    const use = (agentId: string, toolName: string, toolUseId: string, filePath: string) => {
      send({ type: "tool.started", agentId, payload: { toolName, toolUseId, filePath } });
      const started = of("tool.started").at(-1)!;
      send({ type: "tool.completed", agentId, payload: { toolName, toolUseId } });
      return started;
    };

    send({ type: "session.started", agentId: "ann", payload: { workspace: "/repo" } });
    expect(onboarding("ann")).toEqual({ completed: false, readDocsCount: 0, docs: [], warned: false });
    expect(use("ann", "Read", "r1", "/repo/CLAUDE.md").payload).toMatchObject({ toolName: "Read", onboarding: true });
    expect(onboarding("ann")).toMatchObject({ readDocsCount: 1, warned: false });

    expect(use("ann", "Edit", "e1", "/repo/src/app.ts").payload.onboarding).toBe(true);
    expect(of("onboarding.skipped")).toMatchObject([{ agentId: "ann", payload: { readDocsCount: 1 } }]);
    expect(onboarding("ann")).toMatchObject({ warned: true, completed: false });
    use("ann", "Edit", "e2", "/repo/src/app.ts");
    expect(of("onboarding.skipped")).toHaveLength(1);

    use("ann", "Read", "r2", "/repo/package.json");
    expect(of("onboarding.completed")).toMatchObject([{ agentId: "ann", payload: { readDocsCount: 2 } }]);
    expect(onboarding("ann")).toMatchObject({ completed: true, warned: true, readDocsCount: 2 });
    expect(use("ann", "Read", "r3", "/repo/README.md").payload).not.toHaveProperty("onboarding");
    expect(of("onboarding.completed")).toHaveLength(1);

    // Nothing is claimed about an agent that was already at work when the office started watching.
    expect(use("bo", "Edit", "b1", "/repo/src/app.ts").payload).not.toHaveProperty("onboarding");
    expect(onboarding("bo")).toBeUndefined();
    expect(of("onboarding.skipped")).toHaveLength(1);

    // A new session starts over.
    send({ type: "session.started", agentId: "ann", payload: { workspace: "/repo" } });
    expect(onboarding("ann")).toEqual({ completed: false, readDocsCount: 0, docs: [], warned: false });
  });

  it("describes the onboarding events for the feed", () => {
    expect(describeEvent(event("onboarding.completed", "ann", { readDocsCount: 2 }), String)).toBe("Read up on the project: 2 key documents");
    expect(describeEvent(event("onboarding.skipped", "ann", { readDocsCount: 1 }), String)).toBe("Started editing before reading the project's key documents (1 of 2 read)");
  });
});

describe("reading up at the bookshelf", () => {
  function world(agents: Agent[] = sampleTeam()) {
    const { office } = generateOffice(agents);
    const transitions: Array<[FsmState, FsmState]> = [];
    const simulation = new Simulation({ onTransition: (_id, from, to) => transitions.push([from, to]) });
    simulation.sync(office, agents);
    const run = (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 16) simulation.update(16);
    };
    const seat = (agentId: string) => office.desks.find((desk) => desk.agentId === agentId)!.seat;
    const view = (id: string) => simulation.view(id)!;
    /** Advances until the character does `action` standing still; fails when it never does. */
    const until = (id: string, action: string, limitMs = 30_000) => {
      for (let elapsed = 0; elapsed < limitMs; elapsed += 16) {
        simulation.update(16);
        if (view(id).action === action && !view(id).moving) return view(id);
      }
      throw new Error(`${id} never got to ${action}`);
    };
    return { office, simulation, transitions, run, seat, view, until };
  }
  /** The bookshelf a tile is next to, if any. */
  const shelfAt = (office: Office, x: number, y: number) =>
    office.furniture.find((item) => item.type === "bookshelf" && Math.abs(item.x - x) + Math.abs(item.y - y) === 1);

  it("sends a new session to the bookshelf and keeps an onboarding newcomer's reading there", () => {
    expect(resolveBehavior(event("session.started", "ann"))).toMatchObject([{ agentId: "ann", action: "reading", state: "working", target: { kind: "bookshelf" } }]);
    expect(resolveBehavior(event("session.started", "ann", { sessionSource: "resume" }))).toEqual([]);
    // The office is told about a resumed session also when event details are not stored.
    expect(resolveBehavior(event("session.started", "ann", sanitizePayload({ sessionSource: "compact", workspace: "/repo" }, false)))).toEqual([]);

    for (const toolName of ["Read", "Grep", "Glob"]) {
      expect(resolveBehavior(event("tool.started", "ann", { toolName, onboarding: true }))).toMatchObject([{ action: "reading", target: { kind: "bookshelf" } }]);
    }
    // Editing and running commands happen at the desk, as does everything once the onboarding is over.
    expect(resolveBehavior(event("tool.started", "ann", { toolName: "Edit", onboarding: true }))[0]).toMatchObject({ action: "typing" });
    expect(resolveBehavior(event("tool.started", "ann", { toolName: "Edit", onboarding: true }))[0]?.target).toBeUndefined();
    expect(resolveBehavior(event("tool.started", "ann", { toolName: "Read" }))[0]?.target).toBeUndefined();
    expect(resolveBehavior(event("onboarding.completed", "ann", { readDocsCount: 2 }))).toMatchObject([{ agentId: "ann", action: "celebrating" }]);
    expect(resolveBehavior(event("onboarding.skipped", "ann", { readDocsCount: 0 }))).toEqual([]);
  });

  it("walks a new session to a free tile next to a bookshelf, reads there facing it, and returns to its desk", () => {
    const { office, simulation, transitions, seat, view } = world();
    const grid = buildWalkGrid(office);
    simulation.handleEvent(event("session.started", "coder"));

    let readAt: { x: number; y: number; direction: string } | undefined;
    for (let elapsed = 0; elapsed < 40_000; elapsed += 16) {
      simulation.update(16);
      const current = view("coder");
      expect(isWalkable(grid, Math.round(current.x), Math.round(current.y))).toBe(true);
      if (current.action === "reading") readAt = { x: current.x, y: current.y, direction: current.direction };
    }
    expect(readAt).toBeDefined();
    const shelf = shelfAt(office, readAt!.x, readAt!.y)!;
    expect(shelf).toBeDefined();
    expect(readAt).not.toEqual(expect.objectContaining(seat("coder")));
    expect(office.desks.some((desk) => desk.seat.x === readAt!.x && desk.seat.y === readAt!.y)).toBe(false);
    const toward = shelf.y < readAt!.y ? "up" : shelf.y > readAt!.y ? "down" : shelf.x < readAt!.x ? "left" : "right";
    expect(readAt!.direction).toBe(toward);
    expect(view("coder")).toMatchObject({ ...seat("coder"), moving: false, action: "sitting", direction: "down" });
    for (const [from, to] of transitions) expect(canTransition(from, to)).toBe(true);
  });

  it("stays at the shelf between reads, cheers there when it has read enough, then works at its desk", () => {
    const { office, simulation, seat, view, until, run } = world();
    simulation.handleEvent(event("session.started", "coder"));
    simulation.handleEvent(event("task.started", "coder"));
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Read", onboarding: true }));
    const spot = until("coder", "reading");
    expect(shelfAt(office, spot.x, spot.y)).toBeDefined();

    // The end of the read and the next read do not send it to its desk and back.
    simulation.handleEvent(event("tool.completed", "coder", { toolName: "Read" }));
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Grep", onboarding: true }));
    simulation.handleEvent(event("tool.completed", "coder", { toolName: "Grep" }));
    expect(view("coder").animationQueue).toEqual([]);
    run(1000);
    expect(view("coder")).toMatchObject({ x: spot.x, y: spot.y, action: "reading", moving: false });

    simulation.handleEvent(event("onboarding.completed", "coder", { readDocsCount: 2 }));
    expect(until("coder", "celebrating")).toMatchObject({ x: spot.x, y: spot.y });

    // From here on reading is done at the desk.
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Read" }));
    expect(until("coder", "reading")).toMatchObject(seat("coder"));
    run(10_000);
    expect(view("coder")).toMatchObject({ ...seat("coder"), action: "sitting", moving: false });
  });

  it("goes back to the desk to edit, and to the shelf again for more onboarding reading", () => {
    const { office, simulation, seat, until, run } = world();
    simulation.handleEvent(event("session.started", "coder"));
    const spot = until("coder", "reading");
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Edit", onboarding: true }));
    expect(until("coder", "typing")).toMatchObject(seat("coder"));
    simulation.handleEvent(event("tool.completed", "coder", { toolName: "Edit" }));
    expect(until("coder", "reading")).toMatchObject(seat("coder"));
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Read", onboarding: true }));
    // The glance at the result is over within a second; the next reading is at the shelf.
    run(1500);
    const again = until("coder", "reading");
    expect(shelfAt(office, again.x, again.y)).toBeDefined();
    expect(again).toMatchObject({ x: spot.x, y: spot.y });
  });

  it("gives newcomers that arrive together their own tiles", () => {
    const { office, simulation, view } = world();
    const ids = ["coder", "tester", "orchestrator"];
    for (const id of ids) simulation.handleEvent(event("session.started", id));
    const readAt = new Map<string, string>();
    for (let elapsed = 0; elapsed < 40_000; elapsed += 16) {
      simulation.update(16);
      for (const id of ids) {
        const current = view(id);
        if (current.action !== "reading" || current.moving) continue;
        expect(shelfAt(office, current.x, current.y)).toBeDefined();
        readAt.set(id, `${current.x},${current.y}`);
      }
    }
    expect([...readAt.keys()].sort()).toEqual([...ids].sort());
    expect(new Set(readAt.values()).size).toBe(3);
  });

  it("reads at its own desk in an office without a bookshelf", () => {
    const agents = buildTeam([{ id: "dev-1", name: "Dev 1", role: "Developer" }, { id: "dev-2", name: "Dev 2", role: "Developer" }]);
    const { office, simulation, seat, view } = world(agents);
    expect(office.furniture.some((item) => item.type === "bookshelf")).toBe(false);
    simulation.handleEvent(event("session.started", "dev-1"));
    let readMs = 0;
    for (let elapsed = 0; elapsed < 6000; elapsed += 16) {
      simulation.update(16);
      expect(view("dev-1")).toMatchObject({ ...seat("dev-1"), moving: false });
      if (view("dev-1").action === "reading") readMs += 16;
    }
    expect(readMs).toBeGreaterThanOrEqual(1500);
  });

  it("still walks an agent that was out in from the entrance, by way of the shelf", () => {
    const { office, simulation, seat, view, run, until } = world();
    simulation.handleEvent(event("session.ended", "coder"));
    run(30_000);
    expect(view("coder").away).toBe(true);
    simulation.handleEvent(event("session.started", "coder"));
    expect(view("coder")).toMatchObject({ away: false, status: "idle", ...simulation.entrance });
    const spot = until("coder", "reading");
    expect(shelfAt(office, spot.x, spot.y)).toBeDefined();
    run(30_000);
    expect(view("coder")).toMatchObject({ ...seat("coder"), moving: false, action: "sitting" });
  });
});
