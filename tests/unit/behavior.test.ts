import { describe, expect, it } from "vitest";
import {
  buildWalkGrid,
  canTransition,
  findPath,
  generateOffice,
  isWalkable,
  resolveBehavior,
  Simulation,
  TRANSITIONS,
  type FsmState,
} from "@agent-office/core";
import type { Agent, AgentEvent, Office } from "@agent-office/shared";
import { NOW, sampleTeam, teamOf } from "./helpers";

let sequence = 0;
const event = (type: AgentEvent["type"], agentId: string, payload: Record<string, unknown> = {}): AgentEvent => ({
  id: `e${++sequence}`,
  source: "custom",
  sourceSessionId: "s",
  agentId,
  type,
  timestamp: NOW,
  payload,
  confidence: "observed",
});

function world(agents: Agent[] = sampleTeam()) {
  const { office } = generateOffice(agents);
  const transitions: Array<[string, FsmState, FsmState]> = [];
  const simulation = new Simulation({ onTransition: (id, from, to) => transitions.push([id, from, to]) });
  simulation.sync(office, agents);
  const run = (ms: number, step = 16) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) simulation.update(step);
  };
  const seat = (agentId: string) => office.desks.find((desk) => desk.agentId === agentId)?.seat;
  return { office, agents, simulation, transitions, run, seat, view: (id: string) => simulation.view(id) };
}

describe("resolveBehavior", () => {
  it.each([
    ["Read", "reading"],
    ["Edit", "typing"],
    ["Write", "typing"],
    ["Bash", "running_command"],
    ["WebSearch", "searching"],
    ["Grep", "searching"],
    ["Task", "talking"],
    ["SomethingElse", "typing"],
  ])("maps the %s tool to %s", (toolName, action) => {
    expect(resolveBehavior(event("tool.started", "coder", { toolName }))[0]?.action).toBe(action);
  });

  it("maps failures, completions and waiting", () => {
    expect(resolveBehavior(event("tool.failed", "coder"))[0]).toMatchObject({ action: "debugging", priority: 2 });
    expect(resolveBehavior(event("task.completed", "coder"))[0]).toMatchObject({ action: "celebrating", priority: 2 });
    expect(resolveBehavior(event("agent.waiting", "coder"))[0]?.action).toBe("waiting");
  });

  it("sends the delegating agent to the agent it delegates to", () => {
    expect(resolveBehavior(event("agent.message.sent", "orchestrator", { toAgentId: "coder", kind: "delegation" }))).toMatchObject([
      { agentId: "orchestrator", action: "talking", target: { kind: "agent", agentId: "coder" } },
    ]);
    expect(resolveBehavior(event("agent.spawned", "sub", { parentAgentId: "coder" }))[0]).toMatchObject({
      agentId: "coder",
      target: { kind: "agent", agentId: "sub" },
    });
  });

  it("gathers everyone in the meeting room for a multi-recipient message", () => {
    const plans = resolveBehavior(event("agent.message.sent", "orchestrator", { toAgentIds: ["coder", "tester"] }));
    expect(plans.map((plan) => [plan.agentId, plan.target])).toEqual([
      ["orchestrator", { kind: "meeting", slot: 0 }],
      ["coder", { kind: "meeting", slot: 1 }],
      ["tester", { kind: "meeting", slot: 2 }],
    ]);
  });

  it("ignores unattributed events", () => {
    const { agentId: _none, ...unattributed } = event("file.edited", "x");
    expect(resolveBehavior(unattributed)).toEqual([]);
  });
});

describe("findPath", () => {
  const { office } = generateOffice(teamOf(20));
  const grid = buildWalkGrid(office);

  it("finds a walkable, contiguous route between any two desks", () => {
    const seats = office.desks.map((desk) => desk.seat);
    const from = seats[0]!;
    for (const to of [seats[1]!, seats[Math.floor(seats.length / 2)]!, seats.at(-1)!]) {
      const path = findPath(grid, from, to);
      expect(path).not.toBeNull();
      let previous = from;
      for (const step of path ?? []) {
        expect(Math.abs(step.x - previous.x) + Math.abs(step.y - previous.y)).toBe(1);
        expect(isWalkable(grid, step.x, step.y)).toBe(true);
        previous = step;
      }
      expect(previous).toEqual(to);
    }
  });

  it("handles trivial and impossible requests", () => {
    const seat = office.desks[0]!.seat;
    expect(findPath(grid, seat, seat)).toEqual([]);
    const wall = { x: office.rooms[0]!.bounds.x, y: office.rooms[0]!.bounds.y };
    expect(findPath(grid, seat, wall)).toBeNull();
  });
});

describe("Simulation", () => {
  it("starts every character seated at its desk", () => {
    const { simulation, seat } = world();
    const views = simulation.views();
    expect(views).toHaveLength(5);
    for (const view of views) {
      expect({ x: view.x, y: view.y }).toEqual(seat(view.agentId));
      expect(view).toMatchObject({ action: "sitting", state: "idle", moving: false });
    }
  });

  it("shows the tool action, then returns to resting at the desk", () => {
    const { simulation, run, view } = world();
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Edit" }));
    run(100);
    expect(view("coder")).toMatchObject({ action: "typing", state: "working", status: "working" });
    simulation.handleEvent(event("tool.completed", "coder", { toolName: "Edit" }));
    run(700);
    expect(view("coder")?.action).toBe("reading");
    run(1500);
    expect(view("coder")).toMatchObject({ action: "sitting", state: "working" });
  });

  it("debugs after a failure and celebrates after completion", () => {
    const { simulation, run, view } = world();
    simulation.handleEvent(event("tool.started", "tester", { toolName: "Bash" }));
    run(100);
    simulation.handleEvent(event("tool.failed", "tester", { toolName: "Bash" }));
    run(600);
    expect(view("tester")).toMatchObject({ action: "debugging", state: "debugging", status: "error" });
    simulation.handleEvent(event("task.completed", "tester"));
    run(2600);
    expect(view("tester")).toMatchObject({ action: "celebrating", state: "celebrating" });
    run(3500);
    expect(view("tester")).toMatchObject({ action: "sitting", state: "idle", status: "completed" });
  });

  it("does not cut a running animation short, and never drops failures under load", () => {
    const { simulation, run, view } = world();
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Edit" }));
    run(100);
    simulation.handleEvent(event("tool.started", "coder", { toolName: "Bash" }));
    run(100);
    expect(view("coder")?.action).toBe("typing");
    run(400);
    expect(view("coder")?.action).toBe("running_command");

    const tools = ["Read", "Edit", "Bash", "WebSearch"];
    for (let i = 0; i < 200; i++) simulation.handleEvent(event("tool.started", "coder", { toolName: tools[i % 4] }));
    simulation.handleEvent(event("tool.failed", "coder"));
    simulation.handleEvent(event("task.completed", "coder"));
    expect(view("coder")?.animationQueue).toEqual(["debugging", "celebrating"]);
    run(600);
    expect(view("coder")?.action).toBe("debugging");
    run(2600);
    expect(view("coder")?.action).toBe("celebrating");
  });

  it("folds repeated events into one animation", () => {
    const { simulation, view } = world();
    for (let i = 0; i < 50; i++) simulation.handleEvent(event("tool.started", "coder", { toolName: "Read" }));
    expect(view("coder")?.animationQueue).toEqual(["reading"]);
  });

  it("walks the delegating agent to the other desk and back along walkable tiles", () => {
    const { simulation, office, seat, view } = world();
    const grid = buildWalkGrid(office);
    const home = seat("orchestrator")!;
    const target = seat("coder")!;
    simulation.handleEvent(event("agent.message.sent", "orchestrator", { toAgentId: "coder", kind: "delegation" }));

    let talkedAt: { x: number; y: number } | undefined;
    let walked = false;
    for (let elapsed = 0; elapsed < 20_000; elapsed += 16) {
      simulation.update(16);
      const current = view("orchestrator")!;
      expect(isWalkable(grid, Math.round(current.x), Math.round(current.y))).toBe(true);
      if (current.action === "walking") walked = true;
      if (current.action === "talking") talkedAt = { x: current.x, y: current.y };
    }
    expect(walked).toBe(true);
    expect(talkedAt).toBeDefined();
    expect(Math.abs(talkedAt!.x - target.x) + Math.abs(talkedAt!.y - target.y)).toBeLessThanOrEqual(2);
    expect(view("orchestrator")).toMatchObject({ x: home.x, y: home.y, action: "sitting", moving: false });
  });

  it("moves several agents to distinct meeting seats at the same time", () => {
    const { simulation, run, office, agents } = world();
    const others = agents.filter((agent) => agent.id !== "orchestrator").map((agent) => agent.id);
    simulation.handleEvent(event("agent.message.sent", "orchestrator", { toAgentIds: others }));
    run(300);
    expect(simulation.views().filter((view) => view.moving)).toHaveLength(5);

    const meeting = office.rooms.find((room) => room.category === "meeting")!.bounds;
    let inMeeting = new Set<string>();
    for (let elapsed = 0; elapsed < 30_000; elapsed += 16) {
      simulation.update(16);
      const talking = simulation.views().filter((view) => view.action === "talking");
      if (talking.length === 5) {
        inMeeting = new Set(talking.map((view) => `${view.x},${view.y}`));
        for (const view of talking) {
          expect(view.x).toBeGreaterThan(meeting.x);
          expect(view.x).toBeLessThan(meeting.x + meeting.width);
          expect(view.y).toBeGreaterThan(meeting.y);
          expect(view.y).toBeLessThan(meeting.y + meeting.height);
        }
        break;
      }
    }
    expect(inMeeting.size).toBe(5);
    run(30_000);
    expect(simulation.views().every((view) => !view.moving && view.action === "sitting")).toBe(true);
  });

  it("only makes transitions the state machine allows", () => {
    const { simulation, run, transitions } = world();
    const script: Array<[AgentEvent["type"], Record<string, unknown>]> = [
      ["task.started", {}],
      ["tool.started", { toolName: "Read" }],
      ["agent.waiting", {}],
      ["tool.started", { toolName: "Edit" }],
      ["tool.failed", {}],
      ["tool.started", { toolName: "Bash" }],
      ["agent.message.sent", { toAgentId: "tester" }],
      ["task.completed", {}],
    ];
    for (const [type, payload] of script) {
      simulation.handleEvent(event(type, "coder", payload));
      run(1200);
    }
    run(40_000);
    expect(transitions.length).toBeGreaterThan(8);
    for (const [, from, to] of transitions) expect(canTransition(from, to)).toBe(true);
    expect(new Set(transitions.map(([, , to]) => to))).toEqual(new Set(Object.keys(TRANSITIONS)));
  });

  it("rests according to status: waiting agents keep waiting", () => {
    const { simulation, run, view } = world();
    simulation.handleEvent(event("agent.waiting", "reviewer"));
    run(10_000);
    expect(view("reviewer")).toMatchObject({ action: "waiting", state: "waiting", status: "waiting" });
    simulation.handleEvent(event("tool.started", "reviewer", { toolName: "Read" }));
    run(200);
    expect(view("reviewer")).toMatchObject({ action: "reading", state: "working" });
  });

  it("re-homes characters when the layout changes and drops removed agents", () => {
    const { simulation, office, agents, view } = world();
    const next = agents.filter((agent) => agent.id !== "reviewer");
    const moved: Office = generateOffice(next, { previous: office, mode: "fresh" }).office;
    simulation.sync(moved, next);
    expect(view("reviewer")).toBeUndefined();
    for (const desk of moved.desks) {
      if (desk.agentId) expect(view(desk.agentId)).toMatchObject({ x: desk.seat.x, y: desk.seat.y });
    }
  });

  describe("user move orders", () => {
    // The top-left corner of the office is always open corridor.
    const CORNER = { x: 0, y: 0 };

    it("walks a character to the ordered tile along walkable tiles and marks it as commanded", () => {
      const { simulation, office, view } = world();
      const grid = buildWalkGrid(office);
      const target = CORNER;
      expect(simulation.commandMove(["coder"], target)).toEqual(new Map([["coder", target]]));

      let sawMarker = false;
      for (let elapsed = 0; elapsed < 20_000; elapsed += 16) {
        simulation.update(16);
        const current = view("coder")!;
        expect(isWalkable(grid, Math.round(current.x), Math.round(current.y))).toBe(true);
        if (current.moving && current.commanded) {
          sawMarker = true;
          expect([current.targetX, current.targetY]).toEqual([target.x, target.y]);
        }
        if (!current.moving && current.x === target.x && current.y === target.y) break;
      }
      expect(sawMarker).toBe(true);
      expect(view("coder")).toMatchObject({ x: target.x, y: target.y, moving: false, commanded: true, status: "unknown" });
    });

    it("refuses destinations inside walls or furniture and unknown characters", () => {
      const { simulation, office, view } = world();
      const wall = { x: office.rooms[0]!.bounds.x, y: office.rooms[0]!.bounds.y };
      const desk = office.furniture.find((item) => item.type === "desk")!;
      expect(simulation.commandMove(["coder"], wall).size).toBe(0);
      expect(simulation.commandMove(["coder"], { x: desk.x, y: desk.y }).size).toBe(0);
      expect(simulation.commandMove(["coder"], { x: -5, y: 2 }).size).toBe(0);
      expect(simulation.commandMove(["nobody"], { x: 0, y: 0 }).size).toBe(0);
      expect(view("coder")).toMatchObject({ moving: false, commanded: false });
    });

    it("gives every character of a group its own tile and never another agent's seat", () => {
      const { simulation, office, seat, run } = world();
      const ids = ["orchestrator", "researcher", "coder"];
      const given = simulation.commandMove(ids, seat("tester")!);
      const tiles = [...given.values()].map((tile) => `${tile.x},${tile.y}`);
      expect(given.size).toBe(3);
      expect(new Set(tiles).size).toBe(3);
      expect(tiles).not.toContain(`${seat("tester")!.x},${seat("tester")!.y}`);
      run(25_000);
      const grid = buildWalkGrid(office);
      for (const id of ids) {
        const current = simulation.view(id)!;
        expect(given.get(id)).toEqual({ x: current.x, y: current.y });
        expect(isWalkable(grid, current.x, current.y)).toBe(true);
      }
    });

    it("does not change what the agent is doing, and the character returns to work when the agent acts", () => {
      const { simulation, run, seat, view } = world();
      simulation.handleEvent(event("tool.started", "coder", { toolName: "Edit" }));
      run(100);
      simulation.commandMove(["coder"], { x: 0, y: 0 });
      run(15_000);
      expect(view("coder")).toMatchObject({ x: 0, y: 0, status: "working", commanded: true });

      simulation.handleEvent(event("tool.started", "coder", { toolName: "Bash" }));
      run(15_000);
      expect(view("coder")).toMatchObject({ ...seat("coder"), commanded: false, status: "working" });
    });

    it("walks back on request and on its own after a while", () => {
      const { simulation, run, seat, view } = world();
      simulation.commandMove(["coder", "tester"], { x: 0, y: 0 });
      run(15_000);
      simulation.returnHome(["coder"]);
      run(15_000);
      expect(view("coder")).toMatchObject({ ...seat("coder"), commanded: false });
      expect(view("tester")?.commanded).toBe(true);
      run(60_000);
      expect(view("tester")).toMatchObject({ ...seat("tester"), commanded: false });
    });
  });

  describe("arriving and leaving", () => {
    it("walks out when its session ends and back in when the agent returns", () => {
      const { simulation, run, seat, view } = world();
      simulation.handleEvent(event("tool.started", "coder", { toolName: "Edit" }));
      run(200);
      simulation.handleEvent(event("session.ended", "coder"));
      run(200);
      expect(view("coder")).toMatchObject({ status: "offline", moving: true, away: false });
      run(30_000);
      expect(view("coder")).toMatchObject({ away: true, ...simulation.entrance });

      // Offline characters stay out, whatever else happens, and cannot be ordered around.
      run(60_000);
      expect(view("coder")?.away).toBe(true);
      expect(simulation.commandMove(["coder"], { x: 0, y: 0 }).size).toBe(0);

      simulation.handleEvent(event("session.started", "coder"));
      expect(view("coder")).toMatchObject({ away: false, status: "idle", ...simulation.entrance });
      run(30_000);
      expect(view("coder")).toMatchObject({ ...seat("coder"), moving: false, action: "sitting" });
    });

    it("turns around if the agent comes back before its character reached the door", () => {
      const { simulation, run, seat, view } = world();
      simulation.handleEvent(event("agent.stopped", "tester"));
      run(300);
      simulation.handleEvent(event("tool.started", "tester", { toolName: "Bash" }));
      run(30_000);
      expect(view("tester")).toMatchObject({ away: false, status: "working", ...seat("tester") });
    });

    it("follows the status the engine reports, and starts offline agents outside", () => {
      const { simulation, office, agents, run, view } = world();
      const offline = agents.map((agent) => (agent.id === "reviewer" ? { ...agent, status: "offline" as const } : agent));
      simulation.sync(office, offline);
      run(30_000);
      expect(view("reviewer")?.away).toBe(true);

      const fresh = new Simulation();
      fresh.sync(office, offline);
      expect(fresh.view("reviewer")?.away).toBe(true);
      expect(fresh.view("coder")?.away).toBe(false);
    });
  });

  it("simulates 30 busy characters well within a frame", () => {
    const agents = teamOf(30);
    const { simulation } = world(agents);
    const tools = ["Read", "Edit", "Bash", "WebSearch"];
    const started = performance.now();
    for (let frame = 0; frame < 600; frame++) {
      if (frame % 5 === 0) {
        const agent = agents[(frame / 5) % agents.length]!;
        simulation.handleEvent(event("tool.started", agent.id, { toolName: tools[frame % 4] }));
        if (frame % 50 === 0) simulation.handleEvent(event("agent.message.sent", "agent-1", { toAgentId: agent.id }));
      }
      simulation.update(16);
      simulation.views();
    }
    expect((performance.now() - started) / 600).toBeLessThan(4);
  });
});
