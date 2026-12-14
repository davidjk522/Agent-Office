import {
  CORRIDOR_WIDTH,
  DECOR_TYPES,
  MIN_ROOM_SIZE,
  OFFICE_MARGIN,
  type Agent,
  type Bounds,
  type Desk,
  type Furniture,
  type FurnitureRotation,
  type FurnitureType,
  type LayoutMetadata,
  type Office,
  type Room,
  type RoomCategory,
} from "@agent-office/shared";
import { FURNITURE_CATALOG, footprintOf } from "./furnitureCatalog";
import { roomIdFor, roomIndexOf, roomNameFor } from "./generateOffice";
import { tooClose } from "./layout";
import { validateOffice } from "./validateOffice";

export type EditResult = { ok: true; office: Office } | { ok: false; error: string };

const MIN_OFFICE = { width: 16, height: 10 };
const fail = (error: string): EditResult => ({ ok: false, error });

const interiorOf = (room: Room): Bounds => ({
  x: room.bounds.x + 1,
  y: room.bounds.y + 1,
  width: room.bounds.width - 2,
  height: room.bounds.height - 2,
});
const contains = (outer: Bounds, inner: Bounds) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const overlaps = (a: Bounds, b: Bounds) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const roomAround = (office: Office, bounds: Bounds) => office.rooms.find((room) => contains(interiorOf(room), bounds));

/** How the generator treats a room or a piece of furniture. */
export function layoutMetadata(object: Room | Furniture): LayoutMetadata {
  if ("bounds" in object) {
    return { generated: !object.userModified, userModified: object.userModified === true, locked: object.locked };
  }
  // Furniture has no lock of its own: it is kept together with its locked room.
  return { generated: !object.userPlaced, userModified: object.userPlaced === true, locked: object.userPlaced === true };
}

/** The desk record a desk or chair sprite belongs to, if it is part of a workstation. */
export function workstationOf(office: Office, item: Furniture): Desk | undefined {
  if (item.type === "desk") return office.desks.find((desk) => desk.x === item.x && desk.y === item.y);
  if (item.type === "chair") return office.desks.find((desk) => desk.seat.x === item.x && desk.seat.y === item.y);
  return undefined;
}

/** Marks rooms as the user's own, so regeneration keeps them and what is in them. */
function claim(rooms: readonly Room[], ...roomIds: Array<string | undefined>): Room[] {
  return rooms.map((room) => (roomIds.includes(room.id) ? { ...room, locked: true, userModified: true } : room));
}

/** Recomputes the office size, bumps the version and checks that the layout still works. */
function finish(office: Office, agents: readonly Agent[]): EditResult {
  const next: Office = {
    ...office,
    width: Math.max(MIN_OFFICE.width, ...office.rooms.map((room) => room.bounds.x + room.bounds.width + OFFICE_MARGIN)),
    height: Math.max(MIN_OFFICE.height, ...office.rooms.map((room) => room.bounds.y + room.bounds.height + OFFICE_MARGIN)),
    layoutVersion: office.layoutVersion + 1,
  };
  const problem = validateOffice(next, agents).find((issue) => issue.severity === "error");
  if (!problem) return { ok: true, office: next };
  // The usual cause: something was put where it cuts a desk or a doorway off.
  return fail(/reached/.test(problem.message) ? "That would block the way to a desk or a door." : problem.message);
}

/** Checks that `bounds` is free of other furniture and of seats, ignoring the pieces in `except`. */
function blockedBy(office: Office, bounds: Bounds, except: ReadonlySet<string>): string | null {
  for (const item of office.furniture) {
    if (!except.has(item.id) && overlaps(bounds, item)) return "Something is already there.";
  }
  return null;
}

function uniqueId(office: Office, prefix: string): string {
  const taken = new Set([...office.furniture.map((item) => item.id), ...office.desks.map((desk) => desk.id)]);
  for (let index = 1; ; index++) {
    if (!taken.has(`${prefix}-u${index}`)) return `${prefix}-u${index}`;
  }
}

function roomSpacingProblem(office: Office, bounds: Bounds, exceptRoomId?: string): string | null {
  if (bounds.x < OFFICE_MARGIN || bounds.y < OFFICE_MARGIN) {
    return "A room has to stay inside the office, with space for a corridor around it.";
  }
  const neighbour = office.rooms.find((room) => room.id !== exceptRoomId && tooClose(bounds, room.bounds, CORRIDOR_WIDTH));
  return neighbour ? `Too close to "${neighbour.name}": rooms need a corridor between them.` : null;
}

/**
 * Moves a room, with everything in it, so its top-left wall tile is at (x, y). The room becomes
 * locked so later regeneration keeps it there. Fails when the move would break the layout.
 */
export function moveRoom(office: Office, agents: readonly Agent[], roomId: string, x: number, y: number): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return fail("That room no longer exists.");
  if (!Number.isInteger(x) || !Number.isInteger(y)) return fail("Rooms snap to the grid.");
  const bounds = { ...room.bounds, x, y };
  const spacing = roomSpacingProblem(office, bounds, roomId);
  if (spacing) return fail(spacing);

  const dx = x - room.bounds.x;
  const dy = y - room.bounds.y;
  return finish(
    {
      ...office,
      rooms: office.rooms.map((candidate) =>
        candidate.id === roomId
          ? { ...candidate, bounds, door: { x: candidate.door.x + dx, y: candidate.door.y + dy }, locked: true }
          : candidate,
      ),
      desks: office.desks.map((desk) =>
        desk.roomId === roomId ? { ...desk, x: desk.x + dx, y: desk.y + dy, seat: { x: desk.seat.x + dx, y: desk.seat.y + dy } } : desk,
      ),
      furniture: office.furniture.map((item) => (item.roomId === roomId ? { ...item, x: item.x + dx, y: item.y + dy } : item)),
    },
    agents,
  );
}

/** Creates an empty room of the given kind. It belongs to the user, so it is locked from the start. */
export function createRoom(office: Office, agents: readonly Agent[], category: RoomCategory, bounds: Bounds): EditResult {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger)) return fail("Rooms snap to the grid.");
  if (bounds.width < MIN_ROOM_SIZE || bounds.height < MIN_ROOM_SIZE) {
    return fail(`A room has to be at least ${MIN_ROOM_SIZE} by ${MIN_ROOM_SIZE} tiles.`);
  }
  if (category === "meeting" && office.rooms.some((room) => room.category === "meeting")) {
    return fail("The office already has a meeting room.");
  }
  const spacing = roomSpacingProblem(office, bounds);
  if (spacing) return fail(spacing);

  const used = new Set(office.rooms.filter((room) => room.category === category).map((room) => roomIndexOf(room.id, category)));
  let index = 1;
  while (used.has(index) || office.rooms.some((room) => room.id === roomIdFor(category, index))) index++;
  const room: Room = {
    id: roomIdFor(category, index),
    name: roomNameFor(category, index),
    category,
    bounds,
    assignedAgentIds: [],
    door: { x: bounds.x + Math.floor(bounds.width / 2), y: bounds.y + bounds.height - 1 },
    locked: true,
    userModified: true,
  };
  return finish({ ...office, rooms: [...office.rooms, room] }, agents);
}

/** Moves a room's walls. Everything inside has to still fit; the door stays on the bottom wall. */
export function resizeRoom(office: Office, agents: readonly Agent[], roomId: string, bounds: Bounds): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return fail("That room no longer exists.");
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger)) return fail("Rooms snap to the grid.");
  if (bounds.width < MIN_ROOM_SIZE || bounds.height < MIN_ROOM_SIZE) {
    return fail(`A room has to be at least ${MIN_ROOM_SIZE} by ${MIN_ROOM_SIZE} tiles.`);
  }
  const spacing = roomSpacingProblem(office, bounds, roomId);
  if (spacing) return fail(spacing);

  const resized: Room = {
    ...room,
    bounds,
    door: { x: Math.min(bounds.x + bounds.width - 2, Math.max(bounds.x + 1, room.door.x)), y: bounds.y + bounds.height - 1 },
    locked: true,
    userModified: true,
  };
  const interior = interiorOf(resized);
  const inside = [
    ...office.furniture.filter((item) => item.roomId === roomId),
    ...office.desks.filter((desk) => desk.roomId === roomId).map((desk) => ({ ...desk.seat, width: 1, height: 1 })),
  ].every((item) => contains(interior, item));
  if (!inside) return fail("The furniture in this room would no longer fit. Move or remove it first.");

  return finish({ ...office, rooms: office.rooms.map((candidate) => (candidate.id === roomId ? resized : candidate)) }, agents);
}

/**
 * Changes what kind of room this is. The room gets a new id for its new kind, and the agents in
 * it are recorded as assigned there, so the generator does not move them back by role.
 */
export function setRoomCategory(office: Office, agents: readonly Agent[], roomId: string, category: RoomCategory): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return fail("That room no longer exists.");
  if (room.category === category) return { ok: true, office };
  if (room.category === "meeting" || category === "meeting") return fail("The meeting room cannot be turned into another kind of room, or the other way round.");

  let index = 1;
  while (office.rooms.some((candidate) => candidate.id === roomIdFor(category, index))) index++;
  const id = roomIdFor(category, index);
  const hadDefaultName = room.name === roomNameFor(room.category, roomIndexOf(room.id, room.category));
  const assignments = Object.fromEntries(
    Object.entries(office.assignments ?? {}).map(([agentId, assigned]) => [agentId, assigned === roomId ? id : assigned]),
  );
  for (const agentId of room.assignedAgentIds) assignments[agentId] = id;

  return finish(
    {
      ...office,
      rooms: office.rooms.map((candidate) =>
        candidate.id === roomId
          ? { ...candidate, id, category, name: hadDefaultName ? roomNameFor(category, index) : candidate.name, locked: true, userModified: true }
          : candidate,
      ),
      desks: office.desks.map((desk) => (desk.roomId === roomId ? { ...desk, roomId: id } : desk)),
      furniture: office.furniture.map((item) => (item.roomId === roomId ? { ...item, roomId: id } : item)),
      assignments,
    },
    agents,
  );
}

/** Removes an empty room. A room with agents in it has to be emptied first. */
export function removeRoom(office: Office, agents: readonly Agent[], roomId: string): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return fail("That room no longer exists.");
  if (room.assignedAgentIds.length > 0) return fail("Agents work in this room. Assign them to another room first.");
  return finish(
    {
      ...office,
      rooms: office.rooms.filter((candidate) => candidate.id !== roomId),
      desks: office.desks.filter((desk) => desk.roomId !== roomId),
      furniture: office.furniture.filter((item) => item.roomId !== roomId),
    },
    agents,
  );
}

/** Seats an agent at a free desk of a room the user chose, instead of the room its role picks. */
export function assignAgentToRoom(office: Office, agents: readonly Agent[], agentId: string, roomId: string): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return fail("That room no longer exists.");
  if (!agents.some((agent) => agent.id === agentId)) return fail("That agent no longer exists.");
  if (room.assignedAgentIds.includes(agentId)) return { ok: true, office };
  const free = office.desks.find((desk) => desk.roomId === roomId && desk.agentId === undefined);
  if (!free) return fail(`"${room.name}" has no free desk. Add a desk there first.`);

  return finish(
    {
      ...office,
      rooms: claim(office.rooms, roomId).map((candidate) => ({
        ...candidate,
        assignedAgentIds:
          candidate.id === roomId
            ? [...candidate.assignedAgentIds, agentId]
            : candidate.assignedAgentIds.filter((id) => id !== agentId),
      })),
      desks: office.desks.map((desk) => {
        if (desk.id === free.id) return { ...desk, agentId };
        if (desk.agentId !== agentId) return desk;
        const { agentId: _moved, ...vacated } = desk;
        return vacated;
      }),
      assignments: { ...office.assignments, [agentId]: roomId },
    },
    agents,
  );
}

/**
 * Places a new piece of furniture with its top-left tile at (x, y). Furniture goes inside a room
 * and snaps to the grid. A desk is a workstation: it comes with a chair on the tile above it.
 */
export function placeFurniture(
  office: Office,
  agents: readonly Agent[],
  type: FurnitureType,
  x: number,
  y: number,
  rotation: FurnitureRotation = 0,
): EditResult {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return fail("Furniture snaps to the grid.");
  const spec = FURNITURE_CATALOG[type];
  const turned = spec.rotatable ? rotation : 0;
  const { width, height } = footprintOf(type, turned);
  // A workstation also needs the tile above the desk's left end, for the chair.
  const parts: Bounds[] = type === "desk" ? [{ x, y, width, height }, { x, y: y - 1, width: 1, height: 1 }] : [{ x, y, width, height }];
  const room = roomAround(office, parts[0] as Bounds);
  if (!room || !parts.every((part) => contains(interiorOf(room), part))) {
    return fail("Furniture has to be placed inside a room, clear of the walls.");
  }
  for (const part of parts) {
    const blocked = blockedBy(office, part, new Set());
    if (blocked) return fail(blocked);
  }

  const placed: Furniture = {
    id: uniqueId(office, `${room.id}-${type}`),
    roomId: room.id,
    type,
    x,
    y,
    width,
    height,
    solid: spec.solid,
    ...(turned !== 0 ? { rotation: turned } : {}),
    userPlaced: true,
  };
  const furniture = [...office.furniture, placed];
  const desks = [...office.desks];
  if (type === "desk") {
    const chair: Furniture = { ...placed, id: uniqueId({ ...office, furniture }, `${room.id}-chair`), type: "chair", y: y - 1, width: 1, height: 1, solid: false };
    furniture.push(chair);
    desks.push({ id: uniqueId(office, `${room.id}-desk`), roomId: room.id, x, y, width, height, seat: { x, y: y - 1 } });
  }
  return finish({ ...office, rooms: claim(office.rooms, room.id), desks, furniture }, agents);
}

/** Moves a piece of furniture. A desk or its chair moves the whole workstation, within its room. */
export function moveFurniture(office: Office, agents: readonly Agent[], furnitureId: string, x: number, y: number): EditResult {
  const item = office.furniture.find((candidate) => candidate.id === furnitureId);
  if (!item) return fail("That piece of furniture no longer exists.");
  if (!Number.isInteger(x) || !Number.isInteger(y)) return fail("Furniture snaps to the grid.");
  const dx = x - item.x;
  const dy = y - item.y;
  if (dx === 0 && dy === 0) return { ok: true, office };

  const desk = workstationOf(office, item);
  const moving = desk
    ? office.furniture.filter(
        (candidate) =>
          (candidate.type === "desk" && candidate.x === desk.x && candidate.y === desk.y) ||
          (candidate.type === "chair" && candidate.x === desk.seat.x && candidate.y === desk.seat.y),
      )
    : [item];
  const ids = new Set(moving.map((candidate) => candidate.id));
  const targets = moving.map((candidate) => ({ ...candidate, x: candidate.x + dx, y: candidate.y + dy }));

  const room = roomAround(office, {
    x: Math.min(...targets.map((target) => target.x)),
    y: Math.min(...targets.map((target) => target.y)),
    width: Math.max(...targets.map((target) => target.x + target.width)) - Math.min(...targets.map((target) => target.x)),
    height: Math.max(...targets.map((target) => target.y + target.height)) - Math.min(...targets.map((target) => target.y)),
  });
  if (!room) return fail("Furniture has to stay inside a room, clear of the walls.");
  if (desk && room.id !== desk.roomId) return fail("A desk stays in its room. Place a new desk in the other room instead.");
  for (const target of targets) {
    const blocked = blockedBy(office, target, ids);
    if (blocked) return fail(blocked);
  }

  return finish(
    {
      ...office,
      rooms: claim(office.rooms, room.id, item.roomId),
      desks: office.desks.map((candidate) =>
        candidate.id === desk?.id
          ? { ...candidate, x: candidate.x + dx, y: candidate.y + dy, seat: { x: candidate.seat.x + dx, y: candidate.seat.y + dy } }
          : candidate,
      ),
      furniture: office.furniture.map((candidate) =>
        ids.has(candidate.id) ? { ...candidate, x: candidate.x + dx, y: candidate.y + dy, roomId: room.id, userPlaced: true } : candidate,
      ),
    },
    agents,
  );
}

/** Turns a piece of furniture a quarter turn clockwise, around its top-left tile. */
export function rotateFurniture(office: Office, agents: readonly Agent[], furnitureId: string): EditResult {
  const item = office.furniture.find((candidate) => candidate.id === furnitureId);
  if (!item) return fail("That piece of furniture no longer exists.");
  if (!FURNITURE_CATALOG[item.type].rotatable) return fail(`A ${FURNITURE_CATALOG[item.type].label.toLowerCase()} cannot be rotated.`);

  const rotation = (((item.rotation ?? 0) + 90) % 360) as FurnitureRotation;
  const turned: Furniture = { ...item, width: item.height, height: item.width, rotation, userPlaced: true };
  const room = roomAround(office, turned);
  if (!room) return fail("There is not enough room to turn it here.");
  const blocked = blockedBy(office, turned, new Set([item.id]));
  if (blocked) return fail("There is not enough room to turn it here.");

  return finish(
    {
      ...office,
      rooms: claim(office.rooms, room.id),
      furniture: office.furniture.map((candidate) => (candidate.id === furnitureId ? { ...turned, roomId: room.id } : candidate)),
    },
    agents,
  );
}

/** Removes a piece of furniture. A desk an agent sits at cannot be removed. */
export function removeFurniture(office: Office, agents: readonly Agent[], furnitureId: string): EditResult {
  const item = office.furniture.find((candidate) => candidate.id === furnitureId);
  if (!item) return fail("That piece of furniture no longer exists.");
  const desk = workstationOf(office, item);
  if (desk?.agentId !== undefined) {
    const name = agents.find((agent) => agent.id === desk.agentId)?.name ?? desk.agentId;
    return fail(`${name} works at this desk. Assign the agent to another room first.`);
  }

  const removed = (candidate: Furniture) =>
    candidate.id === furnitureId ||
    (desk !== undefined &&
      ((candidate.type === "desk" && candidate.x === desk.x && candidate.y === desk.y) ||
        (candidate.type === "chair" && candidate.x === desk.seat.x && candidate.y === desk.seat.y)));
  return finish(
    {
      ...office,
      rooms: claim(office.rooms, item.roomId),
      desks: office.desks.filter((candidate) => candidate.id !== desk?.id),
      furniture: office.furniture.filter((candidate) => !removed(candidate)),
    },
    agents,
  );
}

const isDecor = (type: FurnitureType) => (DECOR_TYPES as readonly FurnitureType[]).includes(type);

/** Swaps one single-tile decoration for another kind. Desks, chairs and tables cannot be changed. */
export function setFurnitureType(office: Office, furnitureId: string, type: FurnitureType): EditResult {
  const item = office.furniture.find((candidate) => candidate.id === furnitureId);
  if (!item) return fail("That piece of furniture no longer exists.");
  if (!isDecor(item.type) || !isDecor(type) || item.width !== 1 || item.height !== 1) {
    return fail("Only decorations can be changed.");
  }
  return {
    ok: true,
    office: {
      ...office,
      rooms: claim(office.rooms, item.roomId),
      furniture: office.furniture.map((candidate) => (candidate.id === furnitureId ? { ...candidate, type, userPlaced: true } : candidate)),
      layoutVersion: office.layoutVersion + 1,
    },
  };
}
