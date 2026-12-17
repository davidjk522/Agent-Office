import {
  CORRIDOR_WIDTH,
  MAX_DESKS_PER_ROOM,
  OFFICE_MARGIN,
  ROOM_CATEGORIES,
  ROOM_NAMES,
  type Agent,
  type Bounds,
  type CharacterState,
  type Desk,
  type Furniture,
  type Office,
  type Point,
  type Room,
  type RoomCategory,
} from "@agent-office/shared";
import { validateAgentRelationships } from "../agents/validateAgents";
import { hasErrors, type Issue } from "../issues";
import { classifyRole } from "./classifyRole";
import { findFreeSpot, placeOnGrid, tooClose } from "./layout";
import { meetingSeatsFor, planMeetingRoom, planWorkRoom, type RoomPlan } from "./roomPlanner";
import { validateOffice } from "./validateOffice";

export type GenerateOptions = {
  branches?: ReadonlyMap<string, string>;
  worktrees?: readonly string[];
  /** The current office. Its rooms, desks and positions are preserved where possible. */
  previous?: Office;
  /**
   * "incremental" (default) keeps every existing room that still fits its agents.
   * "fresh" lays the office out again and keeps only locked rooms.
   */
  mode?: "incremental" | "fresh";
  officeId?: string;
  officeName?: string;
};

export type GenerationResult = {
  office: Office;
  /** One character per agent, placed at its assigned desk. */
  characters: CharacterState[];
  /** Room category chosen for each agent id. */
  categories: Record<string, RoomCategory>;
  issues: Issue[];
};

export class OfficeGenerationError extends Error {
  constructor(readonly issues: Issue[]) {
    super(issues.map((issue) => issue.message).join(" "));
    this.name = "OfficeGenerationError";
  }
}

type Draft = {
  id: string;
  name: string;
  category: RoomCategory;
  locked: boolean;
  userModified?: boolean;
  plan: RoomPlan;
  /** Agent seated at each desk of the plan, by desk index. */
  seating: (string | undefined)[];
  /** Where the room was before; kept unless something more important needs the space. */
  preferred?: Point;
  /** Placement priority: 0 locked, 1 unchanged, 2 resized, 3 new. */
  rank: number;
};

const EMPTY_OFFICE = { width: 16, height: 10 };

/** The first room of a category is `room-<category>`; further ones get a number. */
export const roomIdFor = (category: RoomCategory, index = 1) => (index === 1 ? `room-${category}` : `room-${category}-${index}`);
export const roomIndexOf = (roomId: string, category: RoomCategory) => Number(roomId.slice(`room-${category}-`.length)) || 1;
export const roomNameFor = (category: RoomCategory, index: number) => (index === 1 ? ROOM_NAMES[category] : `${ROOM_NAMES[category]} ${index}`);

type RoomGroup = { id: string; index: number; room?: Room; agentIds: string[]; deskCount: number };

/**
 * Decides which room of a category each agent sits in. Agents stay in the room they are in,
 * newcomers take free desks first, then rooms that can still grow, and only then a new room.
 */
function assignRooms(category: RoomCategory, agentIds: readonly string[], rooms: readonly Room[], previous?: Office): RoomGroup[] {
  const wanted = new Set(agentIds);
  const groups: RoomGroup[] = rooms
    .map((room) => ({
      id: room.id,
      index: roomIndexOf(room.id, category),
      room,
      agentIds: room.assignedAgentIds.filter((id) => wanted.has(id)),
      deskCount: previous?.desks.filter((desk) => desk.roomId === room.id).length ?? 0,
    }))
    .sort((a, b) => a.index - b.index);

  const seated = new Set(groups.flatMap((group) => group.agentIds));
  const waiting = agentIds.filter((id) => !seated.has(id));
  const fill = (group: RoomGroup, limit: number) => {
    while (waiting.length > 0 && group.agentIds.length < limit) group.agentIds.push(waiting.shift() as string);
  };
  for (const group of groups) fill(group, Math.min(group.deskCount, MAX_DESKS_PER_ROOM));
  // A locked room is the user's: it is never rebuilt to make space, so it only offers the desks it has.
  for (const group of groups) fill(group, group.room?.locked ? group.deskCount : MAX_DESKS_PER_ROOM);

  if (waiting.length > 0) {
    // Spread the rest evenly instead of leaving one nearly empty room at the end.
    const size = Math.ceil(waiting.length / Math.ceil(waiting.length / MAX_DESKS_PER_ROOM));
    const used = new Set(groups.map((group) => group.index));
    for (let index = 1; waiting.length > 0; index++) {
      if (used.has(index)) continue;
      groups.push({ id: roomIdFor(category, index), index, agentIds: waiting.splice(0, size), deskCount: 0 });
    }
  }
  return groups.filter((group) => group.agentIds.length > 0 || group.room?.locked).sort((a, b) => a.index - b.index);
}

function planFromPrevious(room: Room, previous: Office): { plan: RoomPlan; seating: (string | undefined)[] } {
  const { x, y, width, height } = room.bounds;
  const desks = previous.desks.filter((desk) => desk.roomId === room.id);
  return {
    plan: {
      width,
      height,
      door: { x: room.door.x - x, y: room.door.y - y },
      desks: desks.map((desk) => ({
        x: desk.x - x,
        y: desk.y - y,
        width: desk.width,
        height: desk.height,
        seat: { x: desk.seat.x - x, y: desk.seat.y - y },
      })),
      furniture: previous.furniture
        .filter((item) => item.roomId === room.id)
        .map((item) => ({
          type: item.type,
          x: item.x - x,
          y: item.y - y,
          width: item.width,
          height: item.height,
          solid: item.solid,
          ...(item.rotation !== undefined ? { rotation: item.rotation } : {}),
          ...(item.userPlaced ? { userPlaced: true } : {}),
        })),
    },
    seating: desks.map((desk) => desk.agentId),
  };
}

/** Agents already seated keep their desk; everyone else takes the first free desk. */
function seatAgents(current: readonly (string | undefined)[], agentIds: readonly string[]): (string | undefined)[] {
  const wanted = new Set(agentIds);
  const seated = new Set<string>();
  const kept = current.map((agentId) => {
    if (agentId === undefined || !wanted.has(agentId) || seated.has(agentId)) return undefined;
    seated.add(agentId);
    return agentId;
  });
  const waiting = agentIds.filter((agentId) => !seated.has(agentId));
  return kept.map((agentId) => agentId ?? waiting.shift());
}

/**
 * Generates the office for a team: classifies roles, creates one room per role category plus a
 * meeting room, lays the rooms out on a tile grid and seats every agent at a desk.
 * The result is fully deterministic for a given input.
 */
export function generateOffice(agents: readonly Agent[], options: GenerateOptions = {}): GenerationResult {
  const relationshipIssues = validateAgentRelationships(agents);
  if (hasErrors(relationshipIssues)) throw new OfficeGenerationError(relationshipIssues);

  const { previous, mode = "incremental" } = options;
  const issues: Issue[] = [];

  const reusableRooms = (previous?.rooms ?? []).filter((room) => mode === "incremental" || room.locked);
  const categories: Record<string, RoomCategory> = {};
  const grouped = new Map<RoomCategory, string[]>();
  const projects = new Map((options.worktrees ?? []).map((branch) => [branch, [] as string[]]));
  for (const agent of agents) {
    // A room the user assigned the agent to wins over the room its role would pick.
    const assignedRoom = reusableRooms.find(
      (room) => room.id === previous?.assignments?.[agent.id] && room.assignedAgentIds.includes(agent.id),
    );
    const branch = options.branches?.get(agent.id);
    const assignedBranch = assignedRoom && [...projects.keys()].find((name) =>
      assignedRoom.id.startsWith(`worktree:${encodeURIComponent(name)}:`));
    const project = assignedRoom ? assignedBranch : branch;
    if (project && projects.has(project)) {
      projects.get(project)!.push(agent.id);
      categories[agent.id] = "general";
      continue;
    }
    const category = assignedRoom?.category ?? classifyRole(agent).category;
    categories[agent.id] = category;
    grouped.set(category, [...(grouped.get(category) ?? []), agent.id]);
  }

  const activeRooms = [...projects.keys()].map((branch) => `worktree:${encodeURIComponent(branch)}:`);
  const reusable = (category: RoomCategory): Room[] => reusableRooms.filter((room) =>
    room.category === category && (!room.id.startsWith("worktree:") ||
      (room.locked && !activeRooms.some((prefix) => room.id.startsWith(prefix)))));

  const drafts: Draft[] = [];
  for (const category of ROOM_CATEGORIES) {
    const groups: RoomGroup[] =
      category === "meeting"
        ? [{ id: roomIdFor(category), index: 1, agentIds: [], deskCount: 0, ...(reusable(category)[0] ? { room: reusable(category)[0] as Room } : {}) }]
        : assignRooms(category, grouped.get(category) ?? [], reusable(category), previous);

    for (const group of groups) {
      const existing = group.room;
      const kept = existing && previous ? planFromPrevious(existing, previous) : undefined;
      const base = {
        id: group.id,
        name: existing?.name ?? roomNameFor(category, group.index),
        category,
        locked: existing?.locked ?? false,
        ...(existing?.userModified ? { userModified: true } : {}),
        ...(existing ? { preferred: { x: existing.bounds.x, y: existing.bounds.y } } : {}),
      };
      const unchangedRank = existing?.locked ? 0 : 1;
      const rebuiltRank = existing?.locked ? 0 : existing ? 2 : 3;

      if (category === "meeting") {
        if (agents.length === 0 && projects.size === 0 && !existing?.locked) continue;
        const seatsNeeded = meetingSeatsFor(agents.length);
        const seatsAvailable = kept?.plan.furniture.filter((item) => item.type === "chair").length ?? 0;
        if (kept && (seatsAvailable >= seatsNeeded || existing?.locked)) {
          drafts.push({ ...base, plan: kept.plan, seating: [], rank: unchangedRank });
        } else {
          drafts.push({ ...base, plan: planMeetingRoom(seatsNeeded), seating: [], rank: rebuiltRank });
        }
        continue;
      }

      const agentIds = group.agentIds;
      if (kept && kept.plan.desks.length >= agentIds.length) {
        drafts.push({ ...base, plan: kept.plan, seating: seatAgents(kept.seating, agentIds), rank: unchangedRank });
      } else {
        const plan = planWorkRoom(category, agentIds.length);
        drafts.push({
          ...base,
          plan,
          seating: seatAgents(plan.desks.map(() => undefined), agentIds),
          rank: rebuiltRank,
        });
      }
    }
  }

  for (const [branch, ids] of projects) {
    const prefix = `worktree:${encodeURIComponent(branch)}:`;
    const rooms = reusableRooms.filter((room) => room.id.startsWith(prefix));
    const locked = rooms.filter((room) => room.locked);
    const seated = new Set(locked.flatMap((room) => room.assignedAgentIds));
    const waiting = ids.filter((id) => !seated.has(id));
    for (const room of locked) {
      const kept = planFromPrevious(room, previous!);
      const occupants = room.assignedAgentIds.filter((id) => ids.includes(id));
      occupants.push(...waiting.splice(0, kept.seating.length - occupants.length));
      drafts.push({ id: room.id, name: room.name, category: room.category, locked: true, userModified: room.userModified,
        plan: kept.plan, seating: seatAgents(kept.seating, occupants), preferred: room.bounds, rank: 0 });
    }
    for (let i = 0; waiting.length || (!locked.length && i === 0); i += MAX_DESKS_PER_ROOM) {
      const id = `${prefix}${i}`;
      const existing = rooms.find((room) => room.id === id);
      if (existing?.locked) continue;
      const occupants = waiting.splice(0, MAX_DESKS_PER_ROOM);
      const plan = planWorkRoom("general", Math.max(1, occupants.length));
      drafts.push({
        id,
        name: branch.slice(0, 80), category: "general", plan, locked: false,
        seating: seatAgents(plan.desks.map(() => undefined), occupants),
        preferred: existing?.bounds, rank: existing ? 1 : 3,
      });
    }
  }
  const origins = new Map<string, Point>();
  if (drafts.every((draft) => draft.preferred === undefined)) {
    placeOnGrid(drafts.map((draft) => draft.plan)).forEach((origin, index) => {
      const draft = drafts[index];
      if (draft) origins.set(draft.id, origin);
    });
  } else {
    const scanWidth = Math.max(
      previous?.width ?? 0,
      ...drafts.map((draft) => draft.plan.width + OFFICE_MARGIN * 2),
    );
    const placed: Bounds[] = [];
    for (const draft of [...drafts].sort((a, b) => a.rank - b.rank)) {
      const size = { width: draft.plan.width, height: draft.plan.height };
      let origin = draft.preferred;
      if (origin) {
        const wanted = { ...origin, ...size };
        if (placed.some((other) => tooClose(wanted, other, CORRIDOR_WIDTH))) {
          if (draft.locked) {
            issues.push({
              severity: "warning",
              code: "locked-room-moved",
              message: `Locked room "${draft.name}" had to move because it no longer fits where it was.`,
            });
          }
          origin = undefined;
        }
      }
      origin ??= findFreeSpot(size, placed, scanWidth);
      origins.set(draft.id, origin);
      placed.push({ ...origin, ...size });
    }
  }

  const rooms: Room[] = [];
  const desks: Desk[] = [];
  const furniture: Furniture[] = [];
  for (const draft of drafts) {
    const origin = origins.get(draft.id) ?? { x: OFFICE_MARGIN, y: OFFICE_MARGIN };
    rooms.push({
      id: draft.id,
      name: draft.name,
      category: draft.category,
      bounds: { x: origin.x, y: origin.y, width: draft.plan.width, height: draft.plan.height },
      assignedAgentIds: draft.seating.filter((agentId): agentId is string => agentId !== undefined),
      door: { x: origin.x + draft.plan.door.x, y: origin.y + draft.plan.door.y },
      locked: draft.locked,
      ...(draft.userModified ? { userModified: true } : {}),
    });
    draft.plan.desks.forEach((desk, index) => {
      const agentId = draft.seating[index];
      desks.push({
        id: `${draft.id}-desk-${index + 1}`,
        roomId: draft.id,
        x: origin.x + desk.x,
        y: origin.y + desk.y,
        width: desk.width,
        height: desk.height,
        seat: { x: origin.x + desk.seat.x, y: origin.y + desk.seat.y },
        ...(agentId !== undefined ? { agentId } : {}),
      });
    });
    const counters = new Map<string, number>();
    for (const item of draft.plan.furniture) {
      const count = (counters.get(item.type) ?? 0) + 1;
      counters.set(item.type, count);
      furniture.push({
        id: `${draft.id}-${item.type}-${count}`,
        roomId: draft.id,
        type: item.type,
        x: origin.x + item.x,
        y: origin.y + item.y,
        width: item.width,
        height: item.height,
        solid: item.solid,
        ...(item.rotation !== undefined ? { rotation: item.rotation } : {}),
        ...(item.userPlaced ? { userPlaced: true } : {}),
      });
    }
  }

  const office: Office = {
    id: options.officeId ?? previous?.id ?? "office-main",
    name: options.officeName ?? previous?.name ?? "Agent Office",
    width: Math.max(EMPTY_OFFICE.width, ...rooms.map((room) => room.bounds.x + room.bounds.width + OFFICE_MARGIN)),
    height: Math.max(EMPTY_OFFICE.height, ...rooms.map((room) => room.bounds.y + room.bounds.height + OFFICE_MARGIN)),
    rooms,
    desks,
    furniture,
    layoutVersion: (previous?.layoutVersion ?? 0) + 1,
  };
  // Manual assignments survive as long as the agent still sits in that room.
  const assignments = Object.fromEntries(
    Object.entries(previous?.assignments ?? {}).filter(([agentId, roomId]) =>
      rooms.some((room) => room.id === roomId && room.assignedAgentIds.includes(agentId)),
    ),
  );
  if (Object.keys(assignments).length > 0) office.assignments = assignments;

  const seatByAgent = new Map(desks.flatMap((desk) => (desk.agentId ? [[desk.agentId, desk.seat] as const] : [])));
  const characters: CharacterState[] = agents.flatMap((agent) => {
    const seat = seatByAgent.get(agent.id);
    return seat
      ? [{ agentId: agent.id, x: seat.x, y: seat.y, action: "sitting", direction: "down", animationQueue: [] }]
      : [];
  });

  issues.push(...validateOffice(office, agents));
  return { office, characters, categories, issues };
}
