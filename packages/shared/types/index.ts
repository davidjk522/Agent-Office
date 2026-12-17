import type { z } from "zod";
import type {
  AgentActionSchema,
  AgentConfigFileSchema,
  AgentInputSchema,
  AgentSchema,
  AgentSourceSchema,
  AgentStatusSchema,
  CustomLookSchema,
  HairStyleSchema,
} from "../schemas/agent";
import type {
  AgentCapabilitiesSchema,
  AgentCommandSchema,
  CommandKindSchema,
  CommandStatusSchema,
  TaskPrioritySchema,
  UserTaskSchema,
} from "../schemas/control";
import type { EnvironmentSettingsSchema, WeatherDataSchema, WeatherLocationSchema } from "../schemas/environment";
import type {
  AgentConnectionSchema,
  AgentEventSchema,
  AgentEventTypeSchema,
  AgentSessionSchema,
  AgentWorkloadSchema,
  DiscoveredAgentSchema,
  EventQuerySchema,
  SettingsSchema,
  TaskSchema,
  WorkloadConfigSchema,
} from "../schemas/event";
import type {
  BoundsSchema,
  CharacterStateSchema,
  DeskSchema,
  DirectionSchema,
  FurnitureSchema,
  FurnitureTypeSchema,
  LayoutMetadataSchema,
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
export type HairStyle = z.infer<typeof HairStyleSchema>;
export type CustomLook = z.infer<typeof CustomLookSchema>;
/** An agent definition as written by a user (optional fields may be omitted). */
export type AgentInput = z.input<typeof AgentInputSchema>;
/** An agent definition after validation (defaults applied). */
export type ParsedAgentInput = z.output<typeof AgentInputSchema>;
export type AgentConfigFile = z.output<typeof AgentConfigFileSchema>;

export type AgentEvent = z.infer<typeof AgentEventSchema>;
export type AgentEventType = z.infer<typeof AgentEventTypeSchema>;
export type AgentSession = z.infer<typeof AgentSessionSchema>;
export type AgentConnection = z.infer<typeof AgentConnectionSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type WorkloadConfig = z.infer<typeof WorkloadConfigSchema>;
export type AgentWorkload = z.infer<typeof AgentWorkloadSchema>;
export type WorkloadLevel = AgentWorkload["workloadLevel"];
export type EventQuery = z.infer<typeof EventQuerySchema>;
export type DiscoveredAgent = z.infer<typeof DiscoveredAgentSchema>;

export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type UserTask = z.infer<typeof UserTaskSchema>;
export type AgentCapabilities = z.infer<typeof AgentCapabilitiesSchema>;
export type CommandKind = z.infer<typeof CommandKindSchema>;
export type CommandStatus = z.infer<typeof CommandStatusSchema>;
export type AgentCommand = z.infer<typeof AgentCommandSchema>;
/** The outcome of issuing a command, as far as it is known when the call returns. */
export type CommandResult = { status: CommandStatus; message?: string; commandId?: string; taskId?: string };

export type WeatherLocation = z.infer<typeof WeatherLocationSchema>;
export type WeatherData = z.infer<typeof WeatherDataSchema>;
export type EnvironmentSettings = z.infer<typeof EnvironmentSettingsSchema>;

export type Point = z.infer<typeof PointSchema>;
export type Bounds = z.infer<typeof BoundsSchema>;
export type RoomCategory = z.infer<typeof RoomCategorySchema>;
export type FurnitureType = z.infer<typeof FurnitureTypeSchema>;
export type Direction = z.infer<typeof DirectionSchema>;
export type Room = z.infer<typeof RoomSchema>;
export type Desk = z.infer<typeof DeskSchema>;
export type Furniture = z.infer<typeof FurnitureSchema>;
export type Office = z.infer<typeof OfficeSchema>;
export type LayoutMetadata = z.infer<typeof LayoutMetadataSchema>;
export type FurnitureRotation = NonNullable<Furniture["rotation"]>;
export type CharacterState = z.infer<typeof CharacterStateSchema>;
export type OfficeSnapshot = z.infer<typeof OfficeSnapshotSchema>;

/** One event produced by an adapter, before the gateway assigns ids and removes duplicates. */
export type NormalizedEvent = {
  event: Omit<AgentEvent, "id"> & { id?: string };
  /** Agents the source identified well enough to register, parents before children. */
  agents?: DiscoveredAgent[];
  /** Events with the same key are duplicates. Defaults to the event id when the source gave one. */
  dedupeKey?: string;
  /** How long `dedupeKey` is remembered; omit when the key is unique forever. */
  dedupeWindowMs?: number;
};

export type AdapterResult = { ok: true; items: NormalizedEvent[] } | { ok: false; error: string };

/** Converts one external system's payloads into the common event format. */
export interface EventAdapter {
  readonly source: AgentSource;
  normalize(raw: unknown, now: number): AdapterResult;
}
