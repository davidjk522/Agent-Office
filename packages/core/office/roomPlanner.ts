import { MAX_DESKS_PER_ROOM, type FurnitureRotation, type FurnitureType, type Point, type RoomCategory } from "@agent-office/shared";

/** A room described in coordinates relative to its own top-left wall tile. */
export type RoomPlan = {
  width: number;
  height: number;
  door: Point;
  desks: PlanDesk[];
  furniture: PlanFurniture[];
};

export type PlanDesk = { x: number; y: number; width: number; height: number; seat: Point };

export type PlanFurniture = {
  type: FurnitureType;
  x: number;
  y: number;
  width: number;
  height: number;
  solid: boolean;
  rotation?: FurnitureRotation;
  userPlaced?: boolean;
};

const CATEGORY_PROP: Record<Exclude<RoomCategory, "meeting">, FurnitureType> = {
  management: "cabinet",
  research: "bookshelf",
  development: "server-rack",
  review: "bookshelf",
  testing: "server-rack",
  general: "water-cooler",
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Desks a work room is built with: one spare so a new agent has a seat, up to the room limit. */
export function deskCapacityFor(agentCount: number): number {
  return Math.max(agentCount, Math.min(MAX_DESKS_PER_ROOM, Math.max(2, agentCount + 1)));
}

/**
 * Work room: desk stations in a grid. Each station is 3x3 tiles (aisle row, seat row, desk row;
 * two desk tiles plus a gap column), so every seat is reachable from the aisle above it and the
 * bottom row stays clear for the door.
 */
export function planWorkRoom(category: Exclude<RoomCategory, "meeting">, agentCount: number): RoomPlan {
  const capacity = deskCapacityFor(agentCount);
  const cols = clamp(Math.ceil(Math.sqrt(capacity * 1.5)), 2, 6);
  const rows = Math.ceil(capacity / cols);
  const innerWidth = cols * 3 + 1;
  const innerHeight = rows * 3 + 1;

  const desks: PlanDesk[] = [];
  const furniture: PlanFurniture[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * 3 + 2;
      const seatY = row * 3 + 2;
      desks.push({ x, y: seatY + 1, width: 2, height: 1, seat: { x, y: seatY } });
      furniture.push({ type: "chair", x, y: seatY, width: 1, height: 1, solid: false });
      furniture.push({ type: "desk", x, y: seatY + 1, width: 2, height: 1, solid: true });
    }
  }
  furniture.push({ type: CATEGORY_PROP[category], x: 1, y: 1, width: 1, height: 1, solid: true });
  furniture.push({ type: "plant", x: innerWidth, y: 1, width: 1, height: 1, solid: true });

  const width = innerWidth + 2;
  const height = innerHeight + 2;
  return { width, height, door: { x: Math.floor(width / 2), y: height - 1 }, desks, furniture };
}

/** Seats a meeting room is built with for a team of the given size. */
export function meetingSeatsFor(agentCount: number): number {
  return clamp(2 * Math.ceil(agentCount / 2), 4, 16);
}

/** Meeting room: one long table with a row of chairs on each long side. */
export function planMeetingRoom(seats: number): RoomPlan {
  const perSide = Math.max(2, Math.ceil(seats / 2));
  const innerWidth = perSide + 4;
  const innerHeight = 6;

  const furniture: PlanFurniture[] = [
    { type: "table", x: 3, y: 3, width: perSide, height: 2, solid: true },
  ];
  for (let i = 0; i < perSide; i++) {
    furniture.push({ type: "chair", x: 3 + i, y: 2, width: 1, height: 1, solid: false });
    furniture.push({ type: "chair", x: 3 + i, y: 5, width: 1, height: 1, solid: false });
  }
  furniture.push({ type: "whiteboard", x: 1, y: 1, width: 2, height: 1, solid: true });
  furniture.push({ type: "coffee", x: innerWidth, y: innerHeight, width: 1, height: 1, solid: true });
  // The shared machinery stands against the wall by the door, clear of the door itself.
  furniture.push({ type: "conveyor", x: 1, y: innerHeight, width: 3, height: 1, solid: true });
  furniture.push({ type: "plant", x: innerWidth, y: 1, width: 1, height: 1, solid: true });

  const width = innerWidth + 2;
  const height = innerHeight + 2;
  return { width, height, door: { x: Math.floor(width / 2), y: height - 1 }, desks: [], furniture };
}
