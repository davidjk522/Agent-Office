import { describe, expect, it } from "vitest";
import {
  computeStats,
  generateOffice,
  MemoryStorage,
  moveRoom,
  OfficeEngine,
  setFurnitureType,
  validateOffice,
} from "@agent-office/core";
import { MAX_DESKS_PER_ROOM, type AgentEvent, type AgentInput, type Office } from "@agent-office/shared";
import { buildTeam, loadSampleConfig, NOW, sampleTeam } from "./helpers";

const developers = (count: number, start = 1): AgentInput[] =>
  Array.from({ length: count }, (_, index) => ({ id: `dev-${start + index}`, name: `Dev ${start + index}`, role: "Developer" }));
const roomsOf = (office: Office, category: string) => office.rooms.filter((room) => room.category === category);

describe("office evolution", () => {
  it("splits a large group into several rooms of at most eight desks", () => {
    const agents = buildTeam(developers(25));
    const { office, issues } = generateOffice(agents);
    const rooms = roomsOf(office, "development");

    expect(issues).toEqual([]);
    expect(rooms.map((room) => room.name)).toEqual(["Development Room", "Development Room 2", "Development Room 3", "Development Room 4"]);
    expect(rooms.map((room) => room.assignedAgentIds.length)).toEqual([7, 7, 7, 4]);
    for (const room of rooms) {
      expect(office.desks.filter((desk) => desk.roomId === room.id).length).toBeLessThanOrEqual(MAX_DESKS_PER_ROOM);
    }
    expect(validateOffice(office, agents)).toEqual([]);
  });

  it("opens a second room when the first is full, without moving anyone", () => {
    const first = buildTeam(developers(8));
    const before = generateOffice(first).office;
    expect(roomsOf(before, "development")).toHaveLength(1);

    const grown = buildTeam(developers(10));
    const after = generateOffice(grown, { previous: before }).office;
    const [original, added] = roomsOf(after, "development");
    expect(original?.bounds).toEqual(roomsOf(before, "development")[0]?.bounds);
    expect(original?.assignedAgentIds).toEqual(first.map((agent) => agent.id));
    expect(added).toMatchObject({ id: "room-development-2", assignedAgentIds: ["dev-9", "dev-10"] });
    for (const agent of first) {
      expect(after.desks.find((desk) => desk.agentId === agent.id)).toEqual(before.desks.find((desk) => desk.agentId === agent.id));
    }
    expect(validateOffice(after, grown)).toEqual([]);
  });

  it("closes a room again when its last agent leaves", () => {
    const full = generateOffice(buildTeam(developers(8))).office;
    const before = generateOffice(buildTeam(developers(10)), { previous: full }).office;
    expect(roomsOf(before, "development")).toHaveLength(2);
    const shrunk = buildTeam(developers(8));
    const after = generateOffice(shrunk, { previous: before }).office;
    expect(roomsOf(after, "development").map((room) => room.id)).toEqual(["room-development"]);
    expect(validateOffice(after, shrunk)).toEqual([]);
  });
});

describe("manual layout editing", () => {
  const setup = () => {
    const agents = sampleTeam();
    return { agents, office: generateOffice(agents).office };
  };

  it("moves a room with its contents, locks it and grows the office", () => {
    const { agents, office } = setup();
    const room = office.rooms.find((candidate) => candidate.id === "room-research")!;
    const result = moveRoom(office, agents, room.id, office.width + 4, room.bounds.y);
    if (!result.ok) throw new Error(result.error);

    const moved = result.office.rooms.find((candidate) => candidate.id === room.id)!;
    const dx = moved.bounds.x - room.bounds.x;
    expect(moved).toMatchObject({ locked: true, door: { x: room.door.x + dx, y: room.door.y } });
    expect(result.office.width).toBeGreaterThan(office.width);
    expect(result.office.layoutVersion).toBe(office.layoutVersion + 1);
    const seat = (target: Office) => target.desks.find((desk) => desk.agentId === "researcher")!.seat;
    expect(seat(result.office)).toEqual({ x: seat(office).x + dx, y: seat(office).y });
    expect(validateOffice(result.office, agents)).toEqual([]);

    // A regenerated layout keeps the room where the user put it.
    const regenerated = generateOffice(agents, { previous: result.office, mode: "fresh" });
    expect(regenerated.office.rooms.find((candidate) => candidate.id === room.id)?.bounds).toEqual(moved.bounds);
    expect(regenerated.issues).toEqual([]);
  });

  it("refuses moves that overlap another room, close the corridor or leave the office", () => {
    const { agents, office } = setup();
    const [first, second] = office.rooms;
    expect(moveRoom(office, agents, first!.id, second!.bounds.x, second!.bounds.y)).toMatchObject({ ok: false });
    expect(moveRoom(office, agents, first!.id, second!.bounds.x - first!.bounds.width - 1, second!.bounds.y)).toMatchObject({ ok: false });
    expect(moveRoom(office, agents, first!.id, 0, 0)).toMatchObject({ ok: false });
    expect(moveRoom(office, agents, "room-nowhere", 5, 5)).toMatchObject({ ok: false });
  });

  it("swaps decorations but not working furniture", () => {
    const { office } = setup();
    const plant = office.furniture.find((item) => item.type === "plant")!;
    const desk = office.furniture.find((item) => item.type === "desk")!;
    const swapped = setFurnitureType(office, plant.id, "water-cooler");
    expect(swapped.ok && swapped.office.furniture.find((item) => item.id === plant.id)?.type).toBe("water-cooler");
    expect(setFurnitureType(office, desk.id, "plant").ok).toBe(false);
    expect(setFurnitureType(office, plant.id, "desk").ok).toBe(false);
  });

  it("applies edits through the engine and keeps them across incremental changes and restarts", () => {
    const storage = new MemoryStorage();
    const engine = new OfficeEngine(storage, () => NOW);
    engine.load();
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const office = engine.getState().office!;
    const plant = office.furniture.find((item) => item.roomId === "room-development" && item.type === "plant")!;

    expect(engine.execute({ type: "moveRoom", roomId: "room-development", x: office.width + 2, y: 2 })).toEqual({ ok: true });
    expect(engine.execute({ type: "setFurnitureType", furnitureId: plant.id, furnitureType: "bookshelf" })).toEqual({ ok: true });
    expect(engine.execute({ type: "moveRoom", roomId: "room-development", x: 0, y: 0 })).toMatchObject({ ok: false });
    engine.execute({ type: "saveAgent", input: { id: "coder-2", name: "Coder 2", role: "Developer" } });

    const restarted = new OfficeEngine(storage, () => NOW);
    restarted.load();
    const restored = restarted.getState().office!;
    const room = restored.rooms.find((candidate) => candidate.id === "room-development")!;
    expect(room).toMatchObject({ locked: true, bounds: { x: office.width + 2, y: 2 } });
    expect(restored.furniture.filter((item) => item.roomId === room.id && item.type === "bookshelf")).toHaveLength(1);
    expect(restored.furniture.some((item) => item.roomId === room.id && item.type === "plant")).toBe(false);
    expect(validateOffice(restored, restarted.getState().agents)).toEqual([]);
  });
});

describe("character customization", () => {
  it("changes and resets an agent's sprite and shirt color", () => {
    const engine = new OfficeEngine(new MemoryStorage(), () => NOW);
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const save = (appearance: AgentInput["appearance"]) =>
      engine.execute({ type: "saveAgent", input: { id: "coder", name: "Coding Agent", role: "Developer", appearance }, originalId: "coder" });
    const appearance = () => engine.getState().agents.find((agent) => agent.id === "coder")?.appearance;

    expect(save({ characterId: "char-07", color: "#3366cc" })).toEqual({ ok: true });
    expect(appearance()).toEqual({ characterId: "char-07", color: "#3366cc" });
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    expect(appearance()).toEqual({ characterId: "char-07", color: "#3366cc" });
    save({ characterId: "char-07" });
    expect(appearance()).toEqual({ characterId: "char-07" });
    expect(save({ characterId: "char-07", color: "blue" })).toMatchObject({ ok: false });
  });
});

describe("computeStats", () => {
  let sequence = 0;
  const event = (type: AgentEvent["type"], agentId: string | undefined, at: number, payload: Record<string, unknown> = {}): AgentEvent => ({
    id: `e${++sequence}`,
    source: "custom",
    sourceSessionId: "s",
    ...(agentId ? { agentId } : {}),
    type,
    timestamp: NOW + at,
    payload,
    confidence: "observed",
  });

  it("summarizes activity per agent", () => {
    const report = computeStats([
      event("task.started", "coder", 0),
      event("tool.started", "coder", 1000, { toolName: "Edit", filePath: "a.ts" }),
      event("tool.started", "coder", 2000, { toolName: "Edit", filePath: "a.ts" }),
      event("tool.started", "coder", 3000, { toolName: "Bash" }),
      event("tool.failed", "coder", 4000, { toolName: "Bash" }),
      event("file.edited", "coder", 5000, { filePath: "b.ts" }),
      event("task.completed", "coder", 600_000),
      event("agent.message.sent", "lead", 0, { toAgentId: "coder", kind: "delegation", simulated: true }),
      event("file.edited", undefined, 10, { filePath: "c.ts" }),
    ]);

    expect(report).toMatchObject({ totalEvents: 9, unattributedEvents: 1, simulatedEvents: 1, from: NOW, to: NOW + 10 });
    expect(report.agents.map((agent) => agent.agentId)).toEqual(["coder", "lead"]);
    expect(report.agents[0]).toMatchObject({
      events: 7,
      toolCalls: 3,
      toolFailures: 1,
      tasksStarted: 1,
      tasksCompleted: 1,
      filesEdited: 2,
      topTools: [
        { name: "Edit", count: 2 },
        { name: "Bash", count: 1 },
      ],
      activeMs: 5000,
    });
    expect(report.agents[1]).toMatchObject({ delegationsSent: 1, events: 1 });
  });

  it("reports an empty history", () => {
    expect(computeStats([])).toEqual({ totalEvents: 0, unattributedEvents: 0, simulatedEvents: 0, from: null, to: null, agents: [] });
  });
});
