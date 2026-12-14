import type { z } from "zod";
import type {
  AgentActionSchema,
  AgentConfigFileSchema,
  AgentInputSchema,
  AgentSchema,
  AgentSourceSchema,
  AgentStatusSchema,
} from "../schemas/agent";
import type {
  AgentConnectionSchema,
  AgentEventSchema,
  AgentEventTypeSchema,
  AgentSessionSchema,
} from "../schemas/event";
import type {
  BoundsSchema,
  CharacterStateSchema,
  DeskSchema,
  DirectionSchema,
  FurnitureSchema,
  FurnitureTypeSchema,
  OfficeSchema,
  OfficeSnapshotSchema,
  PointSchema,
  RoomCategorySchema,
  RoomSchema,
} from "../schemas/office";

export type Agent = z.infer<typeof AgentSchema>;
export type AgentSource = z.infer<typeof AgentSourceSchema>;
export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type AgentAction = z.infer<typeof AgentActionSchema>;
/** An agent definition as written by a user (optional fields may be omitted). */
export type AgentInput = z.input<typeof AgentInputSchema>;
/** An agent definition after validation (defaults applied). */
export type ParsedAgentInput = z.output<typeof AgentInputSchema>;
export type AgentConfigFile = z.output<typeof AgentConfigFileSchema>;

export type AgentEvent = z.infer<typeof AgentEventSchema>;
export type AgentEventType = z.infer<typeof AgentEventTypeSchema>;
export type AgentSession = z.infer<typeof AgentSessionSchema>;
export type AgentConnection = z.infer<typeof AgentConnectionSchema>;

export type Point = z.infer<typeof PointSchema>;
export type Bounds = z.infer<typeof BoundsSchema>;
export type RoomCategory = z.infer<typeof RoomCategorySchema>;
export type FurnitureType = z.infer<typeof FurnitureTypeSchema>;
export type Direction = z.infer<typeof DirectionSchema>;
export type Room = z.infer<typeof RoomSchema>;
export type Desk = z.infer<typeof DeskSchema>;
export type Furniture = z.infer<typeof FurnitureSchema>;
export type Office = z.infer<typeof OfficeSchema>;
export type CharacterState = z.infer<typeof CharacterStateSchema>;
export type OfficeSnapshot = z.infer<typeof OfficeSnapshotSchema>;
