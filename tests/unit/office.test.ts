import { describe, expect, it } from "vitest";
import {
  buildWalkGrid,
  classifyRole,
  generateOffice,
  isWalkable,
  OfficeGenerationError,
  reachableFrom,
  removeAgent,
  tooClose,
  validateOffice,
} from "@agent-office/core";
import { CORRIDOR_WIDTH, OfficeSchema, type Agent, type Office } from "@agent-office/shared";
import { buildTeam, NOW, sampleTeam, teamOf } from "./helpers";

function expectValidLayout(office: Office, agents: readonly Agent[]) {
  expect(validateOffice(office, agents)).toEqual([]);
  expect(OfficeSchema.safeParse(office).success).toBe(true);
  office.rooms.forEach((room, index) => {
    for (const other of office.rooms.slice(index + 1)) {
      expect(tooClose(room.bounds, other.bounds, CORRIDOR_WIDTH - 1)).toBe(false);
    }
  });
  const seated = office.desks.flatMap((desk) => (desk.agentId ? [desk.agentId] : []));
  expect([...seated].sort()).toEqual(agents.map((agent) => agent.id).sort());
}

const roomOf = (office: Office, agentId: string) =>
  office.rooms.find((room) => room.assignedAgentIds.includes(agentId));
const deskOf = (office: Office, agentId: string) => office.desks.find((desk) => desk.agentId === agentId);

describe("classifyRole", () => {
  it.each([
    ["Manager", "management"],
    ["Orchestrator", "management"],
    ["Researcher", "research"],
    ["Senior Developer", "development"],
    ["QA", "testing"],
    ["Code Reviewer", "review"],
    ["Test Manager", "management"],
    ["백엔드 개발자", "development"],
    ["코드 리뷰어", "review"],
    ["품질 관리자", "management"],
    ["Illustrator", "general"],
  ])("classifies role %s as %s", (role, category) => {
    expect(classifyRole({ role, name: "x", responsibilities: [] }).category).toBe(category);
  });

  it("falls back to the name and responsibilities when the role is unknown", () => {
    expect(classifyRole({ role: "Agent", name: "Coding Agent", responsibilities: [] })).toMatchObject({
      category: "development",
      matchedBy: "name",
    });
    expect(classifyRole({ role: "Agent", name: "Bob", responsibilities: ["Unit testing"] })).toMatchObject({
      category: "testing",
      matchedBy: "responsibilities",
    });
  });

  it("matches whole-word prefixes only", () => {
    expect(classifyRole({ role: "Aquatic expert", name: "x", responsibilities: [] }).category).toBe("general");
  });
});

describe("generateOffice", () => {
  it("builds the expected rooms for the five-agent sample team", () => {
    const agents = sampleTeam();
    const { office, characters, issues } = generateOffice(agents);

    expect(issues).toEqual([]);
    expect(office.rooms.map((room) => room.name)).toEqual([
      "Manager Office",
      "Research Room",
      "Development Room",
      "Review Room",
      "QA Room",
      "Meeting Room",
    ]);
    expect(roomOf(office, "coder")?.category).toBe("development");
    expect(roomOf(office, "tester")?.category).toBe("testing");
    expectValidLayout(office, agents);

    expect(characters).toHaveLength(5);
    for (const character of characters) {
      expect(deskOf(office, character.agentId)?.seat).toEqual({ x: character.x, y: character.y });
    }
  });

  it("is deterministic", () => {
    expect(generateOffice(sampleTeam())).toEqual(generateOffice(sampleTeam()));
  });

  it.each([3, 20, 30])("generates a valid office for %i agents", (count) => {
    const agents = teamOf(count);
    const started = performance.now();
    const { office, issues } = generateOffice(agents);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(issues).toEqual([]);
    expectValidLayout(office, agents);
  });

  it("sizes rooms by agent count and gives the meeting room a seat for everyone", () => {
    const small = generateOffice(teamOf(3)).office;
    const large = generateOffice(teamOf(20)).office;
    const area = (office: Office, id: string) => {
      const bounds = office.rooms.find((room) => room.id === id)?.bounds;
      return bounds ? bounds.width * bounds.height : 0;
    };
    expect(area(large, "room-development")).toBeGreaterThan(area(small, "room-development"));
    const chairs = large.furniture.filter((item) => item.roomId === "room-meeting" && item.type === "chair");
    expect(chairs.length).toBeGreaterThanOrEqual(16);
  });

  it("keeps every walkable seat and door connected through the corridors", () => {
    const { office } = generateOffice(teamOf(20));
    const grid = buildWalkGrid(office);
    const reachable = reachableFrom(grid, { x: 0, y: 0 });
    for (const room of office.rooms) {
      expect(reachable[room.door.y * office.width + room.door.x]).toBe(1);
      expect(isWalkable(grid, room.bounds.x, room.bounds.y)).toBe(false);
    }
    for (const desk of office.desks) {
      expect(reachable[desk.seat.y * office.width + desk.seat.x]).toBe(1);
      expect(isWalkable(grid, desk.x, desk.y)).toBe(false);
    }
  });

  it("returns an empty office when there are no agents", () => {
    const { office, characters } = generateOffice([]);
    expect(office.rooms).toEqual([]);
    expect(characters).toEqual([]);
  });

  it("rejects invalid relationships", () => {
    const agents = sampleTeam().map((agent) =>
      agent.id === "orchestrator" ? { ...agent, parentAgentId: "coder" } : agent,
    );
    expect(() => generateOffice(agents)).toThrow(OfficeGenerationError);
  });
});

describe("incremental regeneration", () => {
  const base = () => {
    const agents = sampleTeam();
    return { agents, office: generateOffice(agents).office };
  };
  const extra = (id: string, role: string): Agent =>
    buildTeam([{ id, name: id, role }])[0] as Agent;

  it("seats an added agent at a free desk without moving anything", () => {
    const { agents, office } = base();
    const next = [...agents, extra("coder-2", "Developer")];
    const result = generateOffice(next, { previous: office });

    expect(result.office.rooms.map((room) => room.bounds)).toEqual(office.rooms.map((room) => room.bounds));
    for (const agent of agents) expect(deskOf(result.office, agent.id)).toEqual(deskOf(office, agent.id));
    expect(deskOf(result.office, "coder-2")?.roomId).toBe("room-development");
    expect(result.office.layoutVersion).toBe(office.layoutVersion + 1);
    expectValidLayout(result.office, next);
  });

  it("creates a new room for a new category and leaves existing rooms in place", () => {
    const { agents, office } = base();
    const next = [...agents, extra("artist", "Illustrator")];
    const result = generateOffice(next, { previous: office });

    for (const room of office.rooms) {
      expect(result.office.rooms.find((candidate) => candidate.id === room.id)?.bounds).toEqual(room.bounds);
    }
    expect(roomOf(result.office, "artist")?.name).toBe("General Office");
    expectValidLayout(result.office, next);
  });

  it("grows a room that runs out of desks and stays valid", () => {
    const { agents, office } = base();
    const next = [...agents, ...["d2", "d3", "d4", "d5"].map((id) => extra(id, "Developer"))];
    const result = generateOffice(next, { previous: office });

    expect(result.office.rooms.find((room) => room.id === "room-development")?.assignedAgentIds).toHaveLength(5);
    expect(result.office.rooms.find((room) => room.id === "room-management")?.bounds).toEqual(
      office.rooms.find((room) => room.id === "room-management")?.bounds,
    );
    expectValidLayout(result.office, next);
  });

  it("removes an agent, frees its desk and drops its now-empty room", () => {
    const { agents, office } = base();
    const next = removeAgent(agents, "reviewer", NOW);
    const result = generateOffice(next, { previous: office });

    expect(result.office.rooms.some((room) => room.id === "room-review")).toBe(false);
    expect(result.office.desks.some((desk) => desk.agentId === "reviewer")).toBe(false);
    expect(deskOf(result.office, "coder")).toEqual(deskOf(office, "coder"));
    expectValidLayout(result.office, next);
  });

  it("re-parents the reports of a removed agent", () => {
    const next = removeAgent(sampleTeam(), "orchestrator", NOW);
    expect(next.every((agent) => agent.parentAgentId === undefined)).toBe(true);
    expect(generateOffice(next).issues).toEqual([]);
  });

  it("moves an agent to another room when its role changes", () => {
    const { agents, office } = base();
    const next = agents.map((agent) => (agent.id === "reviewer" ? { ...agent, role: "Developer" } : agent));
    const result = generateOffice(next, { previous: office });

    expect(roomOf(result.office, "reviewer")?.id).toBe("room-development");
    expect(deskOf(result.office, "coder")).toEqual(deskOf(office, "coder"));
    expectValidLayout(result.office, next);
  });

  it("keeps a locked room where the user put it, even on a fresh layout", () => {
    const { agents, office } = base();
    const moved: Office = {
      ...office,
      width: office.width + 40,
      rooms: office.rooms.map((room) =>
        room.id === "room-research"
          ? {
              ...room,
              locked: true,
              bounds: { ...room.bounds, x: room.bounds.x + 30 },
              door: { ...room.door, x: room.door.x + 30 },
            }
          : room,
      ),
      desks: office.desks.map((desk) =>
        desk.roomId === "room-research"
          ? { ...desk, x: desk.x + 30, seat: { ...desk.seat, x: desk.seat.x + 30 } }
          : desk,
      ),
      furniture: office.furniture.map((item) =>
        item.roomId === "room-research" ? { ...item, x: item.x + 30 } : item,
      ),
    };
    const expected = moved.rooms.find((room) => room.id === "room-research");

    for (const mode of ["incremental", "fresh"] as const) {
      const result = generateOffice(agents, { previous: moved, mode });
      const research = result.office.rooms.find((room) => room.id === "room-research");
      expect(research?.bounds).toEqual(expected?.bounds);
      expect(research?.locked).toBe(true);
      expect(result.issues).toEqual([]);
      expectValidLayout(result.office, agents);
    }
  });

  it("drops unlocked positions on a fresh layout", () => {
    const { agents, office } = base();
    const grown = generateOffice([...agents, extra("artist", "Illustrator")], { previous: office }).office;
    const fresh = generateOffice(agents, { previous: grown, mode: "fresh" }).office;
    expect(fresh.rooms.map((room) => room.bounds)).toEqual(office.rooms.map((room) => room.bounds));
  });
});
