import {
  createRoom,
  footprintOf,
  moveFurniture,
  moveRoom,
  placeFurniture,
  resizeRoom,
  type EngineCommand,
} from "@agent-office/core";
import { MIN_ROOM_SIZE, type Bounds, type Furniture, type Office, type Point, type Room } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import type { BuildHandler } from "./OfficeCanvas";

type Edges = { left: boolean; right: boolean; top: boolean; bottom: boolean };
type Drag =
  | { kind: "furniture"; id: string; grab: Point; origin: Point; target: Bounds; valid: boolean }
  | { kind: "room-move"; id: string; grab: Point; origin: Point; target: Bounds; valid: boolean }
  | { kind: "room-resize"; id: string; edges: Edges; start: Bounds; target: Bounds; valid: boolean }
  | { kind: "new-room"; start: Point; target: Bounds; valid: boolean };

const inside = (bounds: Bounds, tile: Point) =>
  tile.x >= bounds.x && tile.x < bounds.x + bounds.width && tile.y >= bounds.y && tile.y < bounds.y + bounds.height;
const sameBounds = (a: Bounds, b: Bounds) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The piece of furniture on a tile; a solid piece wins over a rug lying under it. */
export function furnitureAt(office: Office, tile: Point): Furniture | undefined {
  return office.furniture.filter((item) => inside(item, tile)).sort((a, b) => Number(b.solid) - Number(a.solid))[0];
}

const roomAt = (office: Office, tile: Point): Room | undefined => office.rooms.find((room) => inside(room.bounds, tile));

/**
 * Turns pointer gestures in build mode into layout edits. Every preview is validated with the
 * same pure functions the engine applies, so what is shown as valid is what will be accepted.
 */
export function createBuildHandler(showGhost: (bounds: Bounds | null, valid: boolean) => void): BuildHandler {
  let drag: Drag | null = null;
  const state = () => useOfficeStore.getState();
  const say = (message: string | null) => state().setBuild({ message });
  const commit = (command: EngineCommand) =>
    void state()
      .run(command)
      .then((result) => say(result.ok ? null : result.errors.join(" ")));

  return {
    down(tile) {
      const { office, agents, build } = state();
      if (!office) return false;

      if (build.tool === "place") {
        const result = placeFurniture(office, agents, build.furnitureType, tile.x, tile.y, build.rotation);
        if (result.ok) commit({ type: "placeFurniture", furnitureType: build.furnitureType, x: tile.x, y: tile.y, rotation: build.rotation });
        else say(result.error);
        return true;
      }
      if (build.tool === "delete") {
        const item = furnitureAt(office, tile);
        if (item) commit({ type: "removeFurniture", furnitureId: item.id });
        return true;
      }
      if (build.tool === "room") {
        drag = { kind: "new-room", start: tile, target: { ...tile, width: 1, height: 1 }, valid: false };
        return true;
      }

      const item = furnitureAt(office, tile);
      if (item) {
        state().setBuild({ selection: { kind: "furniture", id: item.id }, message: null });
        drag = {
          kind: "furniture",
          id: item.id,
          grab: { x: tile.x - item.x, y: tile.y - item.y },
          origin: { x: item.x, y: item.y },
          target: { x: item.x, y: item.y, width: item.width, height: item.height },
          valid: true,
        };
        return true;
      }
      const room = roomAt(office, tile);
      if (!room) {
        state().setBuild({ selection: null, message: null });
        return false;
      }
      state().setBuild({ selection: { kind: "room", id: room.id }, message: null });
      const { x, y, width, height } = room.bounds;
      const edges: Edges = { left: tile.x === x, right: tile.x === x + width - 1, top: tile.y === y, bottom: tile.y === y + height - 1 };
      const onDoor = tile.x === room.door.x && tile.y === room.door.y;
      // Grabbing a wall moves that wall; grabbing the floor moves the whole room.
      drag =
        (edges.left || edges.right || edges.top || edges.bottom) && !onDoor
          ? { kind: "room-resize", id: room.id, edges, start: room.bounds, target: room.bounds, valid: true }
          : { kind: "room-move", id: room.id, grab: { x: tile.x - x, y: tile.y - y }, origin: { x, y }, target: room.bounds, valid: true };
      return true;
    },

    move(tile) {
      const { office, agents, build } = state();
      if (!drag || !office) return;

      if (drag.kind === "furniture" || drag.kind === "room-move") {
        const x = tile.x - drag.grab.x;
        const y = tile.y - drag.grab.y;
        if (x === drag.target.x && y === drag.target.y) return;
        drag.target = { ...drag.target, x, y };
        const unmoved = x === drag.origin.x && y === drag.origin.y;
        const result = drag.kind === "furniture" ? moveFurniture(office, agents, drag.id, x, y) : moveRoom(office, agents, drag.id, x, y);
        drag.valid = unmoved || result.ok;
        showGhost(unmoved ? null : drag.target, drag.valid);
        return;
      }

      if (drag.kind === "room-resize") {
        const { start, edges } = drag;
        const right = start.x + start.width;
        const bottom = start.y + start.height;
        const x = edges.left ? Math.min(tile.x, right - MIN_ROOM_SIZE) : start.x;
        const y = edges.top ? Math.min(tile.y, bottom - MIN_ROOM_SIZE) : start.y;
        const target = {
          x,
          y,
          width: edges.left ? right - x : edges.right ? Math.max(MIN_ROOM_SIZE, tile.x - start.x + 1) : start.width,
          height: edges.top ? bottom - y : edges.bottom ? Math.max(MIN_ROOM_SIZE, tile.y - start.y + 1) : start.height,
        };
        if (sameBounds(target, drag.target)) return;
        drag.target = target;
        drag.valid = sameBounds(target, start) || resizeRoom(office, agents, drag.id, target).ok;
        showGhost(sameBounds(target, start) ? null : target, drag.valid);
        return;
      }

      const target = {
        x: Math.min(drag.start.x, tile.x),
        y: Math.min(drag.start.y, tile.y),
        width: Math.abs(tile.x - drag.start.x) + 1,
        height: Math.abs(tile.y - drag.start.y) + 1,
      };
      drag.target = target;
      drag.valid = createRoom(office, agents, build.roomCategory, target).ok;
      showGhost(target, drag.valid);
    },

    up(_tile, cancelled) {
      const finished = drag;
      drag = null;
      showGhost(null, true);
      if (!finished || cancelled) return;
      const { office, agents, build } = state();
      const { target } = finished;

      switch (finished.kind) {
        case "furniture":
          if (finished.valid && (target.x !== finished.origin.x || target.y !== finished.origin.y)) {
            commit({ type: "moveFurniture", furnitureId: finished.id, x: target.x, y: target.y });
          }
          return;
        case "room-move":
          if (finished.valid && (target.x !== finished.origin.x || target.y !== finished.origin.y)) {
            commit({ type: "moveRoom", roomId: finished.id, x: target.x, y: target.y });
          }
          return;
        case "room-resize":
          if (finished.valid && !sameBounds(target, finished.start)) commit({ type: "resizeRoom", roomId: finished.id, bounds: target });
          return;
        case "new-room": {
          // Say why a rejected room was rejected; a plain click is not an attempt.
          if (finished.valid) commit({ type: "createRoom", category: build.roomCategory, bounds: target });
          else if (office && target.width + target.height > 2) {
            const result = createRoom(office, agents, build.roomCategory, target);
            say(result.ok ? null : result.error);
          }
        }
      }
    },

    hover(tile) {
      const { office, agents, build } = state();
      if (drag || !office) return;
      if (build.tool !== "place") {
        showGhost(null, true);
        return;
      }
      const size = footprintOf(build.furnitureType, build.rotation);
      // A desk comes with a chair on the tile above it.
      const extra = build.furnitureType === "desk" ? 1 : 0;
      showGhost(
        { x: tile.x, y: tile.y - extra, width: size.width, height: size.height + extra },
        placeFurniture(office, agents, build.furnitureType, tile.x, tile.y, build.rotation).ok,
      );
    },
  };
}
