import {
  CORRIDOR_WIDTH,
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
  plan: RoomPlan;
  /** Agent seated at each desk of the plan, by desk index. */
  seating: (string | undefined)[];
  /** Where the room was before; kept unless something more important needs the space. */
  preferred?: Point;
  /** Placement priority: 0 locked, 1 unchanged, 2 resized, 3 new. */
  rank: number;
};

const EMPTY_OFFICE = { width: 16, height: 10 };

const roomIdFor = (category: RoomCategory) => `room-${category}`;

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

  const categories: Record<string, RoomCategory> = {};
  const grouped = new Map<RoomCategory, string[]>();
  for (const agent of agents) {
    const { category } = classifyRole(agent);
    categories[agent.id] = category;
    grouped.set(category, [...(grouped.get(category) ?? []), agent.id]);
  }

  const reusable = (category: RoomCategory): Room | undefined => {
    const room = previous?.rooms.find((candidate) => candidate.id === roomIdFor(category));
    return room && (mode === "incremental" || room.locked) ? room : undefined;
  };

  const drafts: Draft[] = [];
  for (const category of ROOM_CATEGORIES) {
    const existing = reusable(category);
    const kept = existing && previous ? planFromPrevious(existing, previous) : undefined;
    const base = {
      id: roomIdFor(category),
      name: existing?.name ?? ROOM_NAMES[category],
      category,
      locked: existing?.locked ?? false,
      ...(existing ? { preferred: { x: existing.bounds.x, y: existing.bounds.y } } : {}),
    };
    const unchangedRank = existing?.locked ? 0 : 1;
    const rebuiltRank = existing?.locked ? 0 : existing ? 2 : 3;

    if (category === "meeting") {
      if (agents.length === 0 && !existing?.locked) continue;
      const seatsNeeded = meetingSeatsFor(agents.length);
      const seatsAvailable = kept?.plan.furniture.filter((item) => item.type === "chair").length ?? 0;
      if (kept && seatsAvailable >= seatsNeeded) {
        drafts.push({ ...base, plan: kept.plan, seating: [], rank: unchangedRank });
      } else {
        drafts.push({ ...base, plan: planMeetingRoom(seatsNeeded), seating: [], rank: rebuiltRank });
      }
      continue;
    }

    const agentIds = grouped.get(category) ?? [];
    if (agentIds.length === 0 && !existing?.locked) continue;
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
