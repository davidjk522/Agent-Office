import { z } from "zod";
import { DIRECTIONS, FURNITURE_TYPES, ROOM_CATEGORIES } from "../constants/index";
import { AgentActionSchema, AgentSchema } from "./agent";

const Tile = z.number().int().nonnegative();
const Size = z.number().int().positive();

export const PointSchema = z.object({ x: Tile, y: Tile });
export const BoundsSchema = z.object({ x: Tile, y: Tile, width: Size, height: Size });

export const RoomCategorySchema = z.enum(ROOM_CATEGORIES);
export const FurnitureTypeSchema = z.enum(FURNITURE_TYPES);
export const DirectionSchema = z.enum(DIRECTIONS);

/** All coordinates are absolute tile coordinates; `bounds` includes the room's walls. */
export const RoomSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  category: RoomCategorySchema,
  bounds: BoundsSchema,
  assignedAgentIds: z.array(z.string().min(1)),
  /** The gap in the room's wall. */
  door: PointSchema,
  /** A locked room keeps its position when the office is regenerated. */
  locked: z.boolean(),
});

export const DeskSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  x: Tile,
  y: Tile,
  width: Size,
  height: Size,
  /** The tile the assigned agent sits on. */
  seat: PointSchema,
  agentId: z.string().min(1).optional(),
});

export const FurnitureSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  type: FurnitureTypeSchema,
  x: Tile,
  y: Tile,
  width: Size,
  height: Size,
  /** Solid furniture blocks movement. */
  solid: z.boolean(),
});

export const OfficeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  width: Size,
  height: Size,
  rooms: z.array(RoomSchema),
  desks: z.array(DeskSchema),
  furniture: z.array(FurnitureSchema),
  layoutVersion: z.number().int().positive(),
});

export const CharacterStateSchema = z.object({
  agentId: z.string().min(1),
  x: z.number(),
  y: z.number(),
  targetX: z.number().optional(),
  targetY: z.number().optional(),
  action: AgentActionSchema,
  direction: DirectionSchema,
  animationQueue: z.array(AgentActionSchema),
});

/** Everything needed to restore the office after a restart. */
export const OfficeSnapshotSchema = z.object({
  agents: z.array(AgentSchema),
  office: OfficeSchema,
  characters: z.array(CharacterStateSchema),
});
