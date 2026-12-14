import { z } from "zod";
import {
  AGENT_EVENT_TYPES,
  CONNECTION_TYPES,
  EVENT_CONFIDENCES,
  SESSION_STATUSES,
  TASK_STATUSES,
} from "../constants/index";
import { AgentSourceSchema, IdSchema } from "./agent";

export const AgentEventTypeSchema = z.enum(AGENT_EVENT_TYPES);

/**
 * The common event format. Payload keys used across the app (all optional): toolName, toolUseId,
 * filePath, command, query, url, pattern, description, error, toAgentId, toAgentIds, fromAgentId,
 * parentAgentId, delegatedBy, kind, agentName, agentRole, status, notificationType, message,
 * taskTitle, summary, attribution, workspace, simulated.
 */
export const AgentEventSchema = z.object({
  id: z.string().min(1),
  source: AgentSourceSchema,
  sourceSessionId: z.string().min(1),
  agentId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  type: AgentEventTypeSchema,
  timestamp: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.unknown()),
  confidence: z.enum(EVENT_CONFIDENCES),
});

export const AgentSessionSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  sourceSessionId: z.string().min(1),
  workspacePath: z.string().optional(),
  status: z.enum(SESSION_STATUSES),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
});

/** `delegates`, `communicates` and `collaborates` are observed at runtime; `reports_to` is organizational. */
export const AgentConnectionSchema = z.object({
  id: z.string().min(1),
  fromAgentId: z.string().min(1),
  toAgentId: z.string().min(1),
  type: z.enum(CONNECTION_TYPES),
  lastInteractionAt: z.number().int().nonnegative().optional(),
  interactionCount: z.number().int().nonnegative().optional(),
});

export const TaskSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1).optional(),
  title: z.string().max(200).optional(),
  status: z.enum(TASK_STATUSES),
  source: AgentSourceSchema,
  sourceSessionId: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
});

export const SettingsSchema = z.object({
  /** Events older than this are deleted. */
  retentionDays: z.number().int().min(1).max(365),
  /** Upper bound on stored events; the oldest are deleted first. */
  maxEvents: z.number().int().min(100).max(1_000_000),
  /** When off, only structural event fields are stored (no paths, commands or messages). */
  storeEventDetails: z.boolean(),
  /** How long a discovered agent stays in the office after it goes offline. */
  discoveredAgentTtlSeconds: z.number().int().min(10).max(86_400),
});

export const DEFAULT_SETTINGS: z.infer<typeof SettingsSchema> = {
  retentionDays: 14,
  maxEvents: 50_000,
  storeEventDetails: true,
  discoveredAgentTtlSeconds: 120,
};

export const EventQuerySchema = z.object({
  since: z.number().int().nonnegative().optional(),
  until: z.number().int().nonnegative().optional(),
  agentId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100_000).optional(),
  order: z.enum(["asc", "desc"]).optional(),
});

/** An agent an adapter learned about from its source, to be registered automatically. */
export const DiscoveredAgentSchema = z.object({
  id: IdSchema,
  name: z.string().trim().min(1).max(80),
  role: z.string().trim().min(1).max(80),
  source: AgentSourceSchema,
  parentAgentId: IdSchema.optional(),
});
