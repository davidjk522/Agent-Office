import {
  CORRIDOR_WIDTH,
  DECOR_TYPES,
  OFFICE_MARGIN,
  type Agent,
  type FurnitureType,
  type Office,
} from "@agent-office/shared";
import { tooClose } from "./layout";
import { validateOffice } from "./validateOffice";

export type EditResult = { ok: true; office: Office } | { ok: false; error: string };

const MIN_OFFICE = { width: 16, height: 10 };

/**
 * Moves a room, with everything in it, so its top-left wall tile is at (x, y). The room becomes
 * locked so later regeneration keeps it there. Fails when the move would break the layout.
 */
export function moveRoom(office: Office, agents: readonly Agent[], roomId: string, x: number, y: number): EditResult {
  const room = office.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return { ok: false, error: "That room no longer exists." };
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < OFFICE_MARGIN || y < OFFICE_MARGIN) {
    return { ok: false, error: "A room has to stay inside the office, with space for a corridor around it." };
  }

  const dx = x - room.bounds.x;
  const dy = y - room.bounds.y;
  const bounds = { ...room.bounds, x, y };
  for (const other of office.rooms) {
    if (other.id !== roomId && tooClose(bounds, other.bounds, CORRIDOR_WIDTH)) {
      return { ok: false, error: `Too close to "${other.name}": rooms need a corridor between them.` };
    }
  }

  const rooms = office.rooms.map((candidate) =>
    candidate.id === roomId
      ? { ...candidate, bounds, door: { x: candidate.door.x + dx, y: candidate.door.y + dy }, locked: true }
      : candidate,
  );
  const moved: Office = {
    ...office,
    rooms,
    desks: office.desks.map((desk) =>
      desk.roomId === roomId
        ? { ...desk, x: desk.x + dx, y: desk.y + dy, seat: { x: desk.seat.x + dx, y: desk.seat.y + dy } }
        : desk,
    ),
    furniture: office.furniture.map((item) => (item.roomId === roomId ? { ...item, x: item.x + dx, y: item.y + dy } : item)),
    // The office grows and shrinks with its rooms.
    width: Math.max(MIN_OFFICE.width, ...rooms.map((candidate) => candidate.bounds.x + candidate.bounds.width + OFFICE_MARGIN)),
    height: Math.max(MIN_OFFICE.height, ...rooms.map((candidate) => candidate.bounds.y + candidate.bounds.height + OFFICE_MARGIN)),
    layoutVersion: office.layoutVersion + 1,
  };

  const problem = validateOffice(moved, agents).find((issue) => issue.severity === "error");
  return problem ? { ok: false, error: problem.message } : { ok: true, office: moved };
}

const isDecor = (type: FurnitureType) => (DECOR_TYPES as readonly FurnitureType[]).includes(type);

/** Swaps one single-tile decoration for another kind. Desks, chairs and tables cannot be changed. */
export function setFurnitureType(office: Office, furnitureId: string, type: FurnitureType): EditResult {
  const item = office.furniture.find((candidate) => candidate.id === furnitureId);
  if (!item) return { ok: false, error: "That piece of furniture no longer exists." };
  if (!isDecor(item.type) || !isDecor(type) || item.width !== 1 || item.height !== 1) {
    return { ok: false, error: "Only decorations can be changed." };
  }
  return {
    ok: true,
    office: {
      ...office,
      furniture: office.furniture.map((candidate) => (candidate.id === furnitureId ? { ...candidate, type } : candidate)),
      layoutVersion: office.layoutVersion + 1,
    },
  };
}
