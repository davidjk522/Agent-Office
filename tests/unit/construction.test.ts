import { describe, expect, it } from "vitest";
import {
  assignAgentToRoom,
  createRoom,
  FURNITURE_CATALOG,
  generateOffice,
  layoutMetadata,
  MemoryStorage,
  moveFurniture,
  OfficeEngine,
  placeFurniture,
  removeFurniture,
  removeRoom,
  resizeRoom,
  rotateFurniture,
  setRoomCategory,
  validateOffice,
  type EditResult,
} from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import { FURNITURE_TYPES, type Agent, type Office } from "@agent-office/shared";
import { buildTeam, loadSampleConfig, NOW, sampleTeam } from "./helpers";

function setup() {
  const agents = sampleTeam();
  return { agents, office: generateOffice(agents).office };
}
const unwrap = (result: EditResult): Office => {
  if (!result.ok) throw new Error(result.error);
  return result.office;
};
const room = (office: Office, id: string) => office.rooms.find((candidate) => candidate.id === id)!;
/** A free floor tile of a room: the bottom-left corner of its interior. */
const corner = (office: Office, id: string) => {
  const { bounds } = room(office, id);
  return { x: bounds.x + 1, y: bounds.y + bounds.height - 2 };
};

describe("furniture catalog", () => {
  it("describes every furniture type", () => {
    expect(Object.keys(FURNITURE_CATALOG).sort()).toEqual([...FURNITURE_TYPES].sort());
    for (const spec of Object.values(FURNITURE_CATALOG)) {
      expect(spec.width).toBeGreaterThan(0);
      expect(spec.asset).toBe(spec.type);
    }
  });
});

describe("placing furniture", () => {
  it("places a piece on the grid, marks it as the user's and locks its room", () => {
    const { agents, office } = setup();
    const at = corner(office, "room-development");
    const next = unwrap(placeFurniture(office, agents, "plant", at.x, at.y));
    const placed = next.furniture.find((item) => item.userPlaced)!;

    expect(placed).toMatchObject({ type: "plant", ...at, width: 1, height: 1, solid: true, roomId: "room-development" });
    expect(layoutMetadata(placed)).toEqual({ generated: false, userModified: true, locked: true });
    expect(layoutMetadata(room(next, "room-development"))).toEqual({ generated: false, userModified: true, locked: true });
    expect(layoutMetadata(room(next, "room-research"))).toEqual({ generated: true, userModified: false, locked: false });
    expect(next.layoutVersion).toBe(office.layoutVersion + 1);
    expect(validateOffice(next, agents)).toEqual([]);
  });

  it("rejects placements on walls, outside rooms, on other furniture and off the grid", () => {
    const { agents, office } = setup();
    const { bounds } = room(office, "room-development");
    const desk = office.furniture.find((item) => item.type === "desk")!;
    const chair = office.furniture.find((item) => item.type === "chair")!;
    for (const [x, y] of [
      [bounds.x, bounds.y + 2],
      [0, 0],
      [desk.x, desk.y],
      [chair.x, chair.y],
      [bounds.x + 1.5, bounds.y + 2],
    ] as const) {
      expect(placeFurniture(office, agents, "plant", x, y)).toMatchObject({ ok: false });
    }
    const at = corner(office, "room-development");
    expect(placeFurniture(office, agents, "table", at.x + bounds.width - 4, at.y)).toMatchObject({ ok: false });
  });

  it("refuses furniture that would cut a desk off", () => {
    const { agents, office } = setup();
    const seat = office.desks.find((desk) => desk.agentId === "coder")!.seat;
    // Wall the seat in: left, right and above. The last piece is the one that traps it.
    let current = office;
    const results = [
      [seat.x - 1, seat.y],
      [seat.x + 1, seat.y],
      [seat.x, seat.y - 1],
    ].map(([x, y]) => {
      const result = placeFurniture(current, agents, "plant", x!, y!);
      if (result.ok) current = result.office;
      return result;
    });
    expect(results.at(-1)).toEqual({ ok: false, error: "That would block the way to a desk or a door." });
    expect(validateOffice(current, agents)).toEqual([]);
  });

  it("adds a workstation that the next agent of that room then uses", () => {
    const agents = buildTeam([
      { id: "a", name: "A", role: "Developer" },
      { id: "b", name: "B", role: "Developer" },
    ]);
    const office = generateOffice(agents).office;
    expect(office.desks.filter((desk) => desk.roomId === "room-development")).toHaveLength(3);

    const at = corner(office, "room-development");
    // Between two generated stations: the desk on the bottom row, its chair on the tile above.
    const built = unwrap(placeFurniture(office, agents, "desk", at.x + 3, at.y));
    const added = built.desks.find((desk) => desk.seat.y === at.y - 1 && desk.x === at.x + 3)!;
    expect(added).toMatchObject({ roomId: "room-development", seat: { x: at.x + 3, y: at.y - 1 } });
    expect(built.furniture.filter((item) => item.userPlaced).map((item) => item.type).sort()).toEqual(["chair", "desk"]);

    const grown = buildTeam(["a", "b", "c", "d"].map((id) => ({ id, name: id.toUpperCase(), role: "Developer" })));
    const after = generateOffice(grown, { previous: built });
    expect(after.issues).toEqual([]);
    expect(room(after.office, "room-development").bounds).toEqual(room(built, "room-development").bounds);
    expect(room(after.office, "room-development").assignedAgentIds).toEqual(["a", "b", "c", "d"]);
    expect(after.office.desks.some((desk) => desk.x === added.x && desk.y === added.y && desk.agentId === "d")).toBe(true);
  });
});

describe("moving, rotating and removing furniture", () => {
  it("moves a decoration and refuses blocked targets", () => {
    const { agents, office } = setup();
    const plant = office.furniture.find((item) => item.roomId === "room-development" && item.type === "plant")!;
    const at = corner(office, "room-development");
    const moved = unwrap(moveFurniture(office, agents, plant.id, at.x, at.y));
    expect(moved.furniture.find((item) => item.id === plant.id)).toMatchObject({ ...at, userPlaced: true });

    const desk = office.furniture.find((item) => item.roomId === "room-development" && item.type === "desk")!;
    expect(moveFurniture(office, agents, plant.id, desk.x, desk.y)).toMatchObject({ ok: false });
    expect(moveFurniture(office, agents, plant.id, 0, 0)).toMatchObject({ ok: false });
    expect(moveFurniture(office, agents, "nothing", 3, 3)).toMatchObject({ ok: false });
  });

  it("moves a whole workstation with its agent, but not into another room", () => {
    const { agents, office } = setup();
    const desk = office.desks.find((candidate) => candidate.agentId === "coder")!;
    const sprite = office.furniture.find((item) => item.type === "desk" && item.x === desk.x && item.y === desk.y)!;
    // The station slides down one row: its chair takes the tile the desk was on.
    const moved = unwrap(moveFurniture(office, agents, sprite.id, desk.x, desk.y + 1));
    expect(moved.desks.find((candidate) => candidate.id === desk.id)).toMatchObject({
      agentId: "coder",
      y: desk.y + 1,
      seat: { x: desk.seat.x, y: desk.seat.y + 1 },
    });
    expect(moved.furniture.some((item) => item.type === "chair" && item.x === desk.seat.x && item.y === desk.seat.y + 1)).toBe(true);

    const research = corner(office, "room-research");
    expect(moveFurniture(office, agents, sprite.id, research.x, research.y)).toMatchObject({ ok: false });
  });

  it("rotates what can be rotated, swapping its footprint", () => {
    const { agents, office } = setup();
    const at = corner(office, "room-management");
    const withSofa = unwrap(placeFurniture(office, agents, "sofa", at.x + 2, at.y - 3));
    const sofa = withSofa.furniture.find((item) => item.type === "sofa")!;
    expect(sofa).toMatchObject({ width: 2, height: 1 });

    const turned = unwrap(rotateFurniture(withSofa, agents, sofa.id));
    expect(turned.furniture.find((item) => item.id === sofa.id)).toMatchObject({ width: 1, height: 2, rotation: 90 });
    expect(unwrap(placeFurniture(office, agents, "sofa", at.x, at.y - 1, 90)).furniture.find((item) => item.type === "sofa")).toMatchObject({
      width: 1,
      height: 2,
      rotation: 90,
    });

    const plant = office.furniture.find((item) => item.type === "plant")!;
    expect(rotateFurniture(office, agents, plant.id)).toMatchObject({ ok: false });
    // No space to turn against the bottom wall.
    const low = unwrap(placeFurniture(office, agents, "sofa", at.x + 1, at.y));
    expect(rotateFurniture(low, agents, low.furniture.find((item) => item.type === "sofa")!.id)).toMatchObject({ ok: false });
  });

  it("removes free furniture but not the desk an agent works at", () => {
    const { agents, office } = setup();
    const plant = office.furniture.find((item) => item.type === "plant")!;
    expect(unwrap(removeFurniture(office, agents, plant.id)).furniture.some((item) => item.id === plant.id)).toBe(false);

    const occupied = office.desks.find((desk) => desk.agentId === "coder")!;
    const sprite = office.furniture.find((item) => item.type === "desk" && item.x === occupied.x && item.y === occupied.y)!;
    expect(removeFurniture(office, agents, sprite.id)).toEqual({
      ok: false,
      error: "Coding Agent works at this desk. Assign the agent to another room first.",
    });

    const free = office.desks.find((desk) => desk.roomId === "room-development" && !desk.agentId)!;
    const freeChair = office.furniture.find((item) => item.type === "chair" && item.x === free.seat.x && item.y === free.seat.y)!;
    const removed = unwrap(removeFurniture(office, agents, freeChair.id));
    expect(removed.desks.some((desk) => desk.id === free.id)).toBe(false);
    expect(removed.furniture.filter((item) => item.roomId === "room-development" && item.type === "desk")).toHaveLength(1);
  });
});

describe("rooms", () => {
  it("creates an empty, locked room next to the office and grows the office", () => {
    const { agents, office } = setup();
    const bounds = { x: office.width, y: 2, width: 8, height: 6 };
    const next = unwrap(createRoom(office, agents, "general", bounds));
    const created = next.rooms.at(-1)!;
    expect(created).toMatchObject({ id: "room-general", name: "General Office", bounds, locked: true, userModified: true, assignedAgentIds: [] });
    expect(created.door).toEqual({ x: bounds.x + 4, y: bounds.y + 5 });
    expect(next.width).toBe(bounds.x + 8 + 2);
    expect(unwrap(createRoom(next, agents, "general", { ...bounds, y: 12 })).rooms.at(-1)).toMatchObject({ id: "room-general-2", name: "General Office 2" });

    expect(createRoom(office, agents, "general", { x: 3, y: 3, width: 8, height: 6 })).toMatchObject({ ok: false });
    expect(createRoom(office, agents, "general", { ...bounds, width: 4 })).toMatchObject({ ok: false });
    expect(createRoom(office, agents, "meeting", bounds)).toMatchObject({ ok: false });
    expect(createRoom(office, agents, "general", { ...bounds, x: 0 })).toMatchObject({ ok: false });
  });

  it("resizes a room as long as its contents fit and the corridor stays open", () => {
    const { agents, office } = setup();
    const meeting = room(office, "room-meeting");
    const taller = unwrap(resizeRoom(office, agents, meeting.id, { ...meeting.bounds, height: meeting.bounds.height + 3 }));
    expect(room(taller, meeting.id)).toMatchObject({
      locked: true,
      userModified: true,
      door: { x: meeting.door.x, y: meeting.bounds.y + meeting.bounds.height + 2 },
    });
    expect(validateOffice(taller, agents)).toEqual([]);

    expect(resizeRoom(office, agents, meeting.id, { ...meeting.bounds, width: meeting.bounds.width - 3 })).toEqual({
      ok: false,
      error: "The furniture in this room would no longer fit. Move or remove it first.",
    });
    const research = room(office, "room-research");
    expect(resizeRoom(office, agents, research.id, { ...research.bounds, width: research.bounds.width + 2 })).toMatchObject({ ok: false });
    expect(resizeRoom(office, agents, research.id, { ...research.bounds, width: 3 })).toMatchObject({ ok: false });
  });

  it("changes a room's type and keeps its agents there afterwards", () => {
    const { agents, office } = setup();
    const next = unwrap(setRoomCategory(office, agents, "room-review", "development"));
    const changed = next.rooms.find((candidate) => candidate.assignedAgentIds.includes("reviewer"))!;
    expect(changed).toMatchObject({ id: "room-development-2", category: "development", name: "Development Room 2", locked: true });
    expect(next.assignments).toEqual({ reviewer: "room-development-2" });
    expect(next.desks.filter((desk) => desk.roomId === changed.id)).toHaveLength(2);

    const regenerated = generateOffice(agents, { previous: next });
    expect(regenerated.issues).toEqual([]);
    expect(regenerated.categories.reviewer).toBe("development");
    expect(room(regenerated.office, "room-development-2").assignedAgentIds).toEqual(["reviewer"]);
    expect(regenerated.office.rooms.some((candidate) => candidate.category === "review")).toBe(false);

    expect(setRoomCategory(office, agents, "room-meeting", "general")).toMatchObject({ ok: false });
    expect(setRoomCategory(office, agents, "room-review", "meeting")).toMatchObject({ ok: false });
  });

  it("assigns an agent to a room with a free desk, and that survives regeneration", () => {
    const { agents, office } = setup();
    const next = unwrap(assignAgentToRoom(office, agents, "tester", "room-development"));
    expect(room(next, "room-development").assignedAgentIds).toEqual(["coder", "tester"]);
    expect(room(next, "room-testing").assignedAgentIds).toEqual([]);
    expect(next.desks.filter((desk) => desk.agentId === "tester")).toHaveLength(1);
    expect(next.assignments).toEqual({ tester: "room-development" });
    expect(validateOffice(next, agents)).toEqual([]);

    for (const mode of ["incremental", "fresh"] as const) {
      const regenerated = generateOffice(agents, { previous: next, mode });
      expect(regenerated.issues).toEqual([]);
      expect(room(regenerated.office, "room-development").assignedAgentIds).toEqual(["coder", "tester"]);
      expect(regenerated.office.rooms.some((candidate) => candidate.id === "room-testing")).toBe(false);
    }
    expect(assignAgentToRoom(next, agents, "reviewer", "room-development")).toEqual({
      ok: false,
      error: '"Development Room" has no free desk. Add a desk there first.',
    });
    expect(assignAgentToRoom(office, agents, "tester", "room-meeting")).toMatchObject({ ok: false });
  });

  it("removes an empty room only", () => {
    const { agents, office } = setup();
    expect(removeRoom(office, agents, "room-development")).toMatchObject({ ok: false });
    const emptied = unwrap(assignAgentToRoom(office, agents, "tester", "room-development"));
    const removed = unwrap(removeRoom(emptied, agents, "room-testing"));
    expect(removed.rooms.some((candidate) => candidate.id === "room-testing")).toBe(false);
    expect(removed.furniture.some((item) => item.roomId === "room-testing")).toBe(false);
    expect(validateOffice(removed, agents)).toEqual([]);
  });
});

describe("automatic generation respects what the user built", () => {
  const withDecor = () => {
    const { agents, office } = setup();
    const at = corner(office, "room-development");
    const built = unwrap(placeFurniture(office, agents, "sofa", at.x, at.y));
    return { agents, built, sofa: built.furniture.find((item) => item.type === "sofa")! };
  };
  const extra = (id: string, role: string): Agent => buildTeam([{ id, name: id, role }])[0]!;

  it("keeps user furniture when agents come and go, and on a full regenerate", () => {
    const { agents, built, sofa } = withDecor();
    const steps: Array<[Agent[], "incremental" | "fresh"]> = [
      [[...agents, extra("coder-2", "Developer")], "incremental"],
      [agents.filter((agent) => agent.id !== "reviewer"), "incremental"],
      [agents, "fresh"],
    ];
    for (const [team, mode] of steps) {
      const { office, issues } = generateOffice(team, { previous: built, mode });
      expect(issues).toEqual([]);
      expect(office.furniture.find((item) => item.type === "sofa")).toMatchObject({ x: sofa.x, y: sofa.y, userPlaced: true, roomId: "room-development" });
      expect(room(office, "room-development")).toMatchObject({ locked: true, userModified: true, bounds: room(built, "room-development").bounds });
    }
  });

  it("opens another room instead of rebuilding a locked room that is full", () => {
    const { agents, built, sofa } = withDecor();
    const team = [...agents, extra("d2", "Developer"), extra("d3", "Developer")];
    const { office, issues } = generateOffice(team, { previous: built });
    expect(issues).toEqual([]);
    expect(room(office, "room-development").assignedAgentIds).toEqual(["coder", "d2"]);
    expect(room(office, "room-development-2").assignedAgentIds).toEqual(["d3"]);
    expect(office.furniture.find((item) => item.type === "sofa")).toMatchObject({ x: sofa.x, y: sofa.y });
  });

  it("does not seat agents in an empty room the user created", () => {
    const { agents, office } = setup();
    const custom = unwrap(createRoom(office, agents, "development", { x: office.width, y: 2, width: 8, height: 6 }));
    const { office: next, issues } = generateOffice([...agents, extra("d2", "Developer"), extra("d3", "Developer")], { previous: custom });
    expect(issues).toEqual([]);
    expect(room(next, "room-development-2")).toMatchObject({ assignedAgentIds: [], bounds: room(custom, "room-development-2").bounds });
    expect(next.rooms.filter((candidate) => candidate.category === "development")).toHaveLength(2);
  });

  it("discards everything on an explicit layout reset", () => {
    const engine = new OfficeEngine(new MemoryStorage(), () => NOW);
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const fresh = engine.getState().office!;
    const at = corner(fresh, "room-development");
    expect(engine.execute({ type: "placeFurniture", furnitureType: "lamp", x: at.x, y: at.y })).toEqual({ ok: true });
    expect(engine.execute({ type: "placeFurniture", furnitureType: "lamp", x: at.x, y: at.y })).toEqual({ ok: false, errors: ["Something is already there."] });
    engine.execute({ type: "regenerateOffice" });
    expect(engine.getState().office!.furniture.some((item) => item.type === "lamp")).toBe(true);

    expect(engine.execute({ type: "resetLayout" })).toEqual({ ok: true });
    const reset = engine.getState().office!;
    expect(reset.furniture.some((item) => item.type === "lamp")).toBe(false);
    expect(reset.rooms.every((candidate) => !candidate.locked)).toBe(true);
    expect(reset.layoutVersion).toBeGreaterThan(fresh.layoutVersion);
  });
});

describe("layout persistence", () => {
  it("restores a built office exactly after a restart", () => {
    const storage = new OfficeStore(":memory:");
    const engine = new OfficeEngine(storage, () => NOW);
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const start = engine.getState().office!;
    const at = corner(start, "room-management");
    const commands = [
      { type: "placeFurniture", furnitureType: "sofa", x: at.x, y: at.y - 1, rotation: 90 },
      { type: "placeFurniture", furnitureType: "rug", x: at.x + 2, y: at.y - 3 },
      { type: "createRoom", category: "general", bounds: { x: start.width, y: 2, width: 9, height: 7 } },
      { type: "placeFurniture", furnitureType: "desk", x: start.width + 2, y: 5 },
      { type: "resizeRoom", roomId: "room-meeting", bounds: { ...room(start, "room-meeting").bounds, height: room(start, "room-meeting").bounds.height + 2 } },
      { type: "setRoomCategory", roomId: "room-review", category: "testing" },
      { type: "assignAgentRoom", agentId: "researcher", roomId: "room-general" },
    ];
    for (const command of commands) expect(engine.execute(command), JSON.stringify(command)).toEqual({ ok: true });
    const built = engine.getState().office!;
    expect(validateOffice(built, engine.getState().agents)).toEqual([]);

    const restarted = new OfficeEngine(storage, () => NOW);
    restarted.load();
    expect(restarted.getState().office).toEqual(built);
    expect(built.assignments).toEqual({ reviewer: "room-testing-2", researcher: "room-general" });
    expect(built.furniture.find((item) => item.type === "sofa")).toMatchObject({ rotation: 90, userPlaced: true, width: 1, height: 2 });
    storage.close();
  });
});
