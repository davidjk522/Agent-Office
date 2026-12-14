import type { Agent, Bounds, Office } from "@agent-office/shared";
import type { Issue } from "../issues";
import { tooClose } from "./layout";
import { buildWalkGrid, isWalkable, reachableFrom } from "./walkGrid";

const error = (code: string, message: string, agentId?: string): Issue => ({
  severity: "error",
  code,
  message,
  ...(agentId !== undefined ? { agentId } : {}),
});

const inside = (inner: Bounds, outer: Bounds) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/**
 * Checks the structural guarantees of an office layout: rooms do not overlap, objects do not
 * overlap, every agent has exactly one desk, and every door and seat is reachable on foot.
 */
export function validateOffice(office: Office, agents: readonly Agent[]): Issue[] {
  const issues: Issue[] = [];
  const whole: Bounds = { x: 0, y: 0, width: office.width, height: office.height };
  const roomsById = new Map(office.rooms.map((room) => [room.id, room]));

  office.rooms.forEach((room, index) => {
    if (!inside(room.bounds, whole)) {
      issues.push(error("room-out-of-bounds", `Room "${room.name}" extends outside the office.`));
    }
    for (const other of office.rooms.slice(index + 1)) {
      if (tooClose(room.bounds, other.bounds, 0)) {
        issues.push(error("room-overlap", `Rooms "${room.name}" and "${other.name}" overlap.`));
      }
    }
  });

  const occupied = new Map<number, string>();
  for (const item of office.furniture) {
    const room = roomsById.get(item.roomId);
    const interior = room && {
      x: room.bounds.x + 1,
      y: room.bounds.y + 1,
      width: room.bounds.width - 2,
      height: room.bounds.height - 2,
    };
    if (!interior || !inside(item, interior)) {
      issues.push(error("furniture-outside-room", `Furniture "${item.id}" is not inside its room.`));
      continue;
    }
    if (!item.solid) continue;
    for (let dy = 0; dy < item.height; dy++) {
      for (let dx = 0; dx < item.width; dx++) {
        const key = (item.y + dy) * office.width + item.x + dx;
        const other = occupied.get(key);
        if (other !== undefined) {
          issues.push(error("furniture-overlap", `Furniture "${item.id}" overlaps "${other}".`));
        }
        occupied.set(key, item.id);
      }
    }
  }

  const deskByAgent = new Map<string, string>();
  for (const desk of office.desks) {
    if (desk.agentId === undefined) continue;
    if (deskByAgent.has(desk.agentId)) {
      issues.push(error("agent-multiple-desks", `Agent "${desk.agentId}" has more than one desk.`, desk.agentId));
    }
    deskByAgent.set(desk.agentId, desk.id);
  }
  const agentIds = new Set(agents.map((agent) => agent.id));
  for (const agent of agents) {
    if (!deskByAgent.has(agent.id)) {
      issues.push(error("agent-without-desk", `Agent "${agent.id}" has no desk.`, agent.id));
    }
  }
  for (const agentId of deskByAgent.keys()) {
    if (!agentIds.has(agentId)) {
      issues.push(error("desk-unknown-agent", `A desk is assigned to unknown agent "${agentId}".`));
    }
  }

  const grid = buildWalkGrid(office);
  const firstRoom = office.rooms[0];
  if (firstRoom) {
    const reachable = reachableFrom(grid, firstRoom.door);
    const isReachable = (x: number, y: number) => reachable[y * office.width + x] === 1;
    for (const room of office.rooms) {
      if (!isWalkable(grid, room.door.x, room.door.y) || !isReachable(room.door.x, room.door.y)) {
        issues.push(error("door-unreachable", `The entrance of "${room.name}" cannot be reached.`));
      }
    }
    for (const desk of office.desks) {
      if (!isReachable(desk.seat.x, desk.seat.y)) {
        issues.push(error("desk-unreachable", `Desk "${desk.id}" cannot be reached.`));
      }
    }
    for (const item of office.furniture) {
      if (item.type === "chair" && !isReachable(item.x, item.y)) {
        issues.push(error("seat-unreachable", `Seat "${item.id}" cannot be reached.`));
      }
    }
  }

  return issues;
}
