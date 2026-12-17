import { z } from "zod";
import {
  AGENT_EVENT_TYPES,
  CONNECTION_TYPES,
  EVENT_CONFIDENCES,
  SESSION_STATUSES,
  TASK_STATUSES,
} from "../constants/index";
import { AgentSourceSchema, IdSchema } from "./agent";
import { DEFAULT_ENVIRONMENT_SETTINGS, EnvironmentSettingsSchema } from "./environment";

export const AgentEventTypeSchema = z.enum(AGENT_EVENT_TYPES);

/**
 * The common event format. Payload keys used across the app (all optional): toolName, toolUseId,
 * filePath, command, query, url, pattern, description, error, toAgentId, toAgentIds, fromAgentId,
 * parentAgentId, delegatedBy, kind, agentName, agentRole, status, notificationType, message,
 * taskTitle, summary, attribution, workspace, simulated.
 */
export const AgentEventSchema = z.object({
  id: z.string().min(1),
  gitCommitHash: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  /** The floor (project) the event belongs to; absent on the first floor. */
  floorNumber: z.number().int().min(1).max(99).optional(),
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

export const WORKLOAD_LEVELS = ["idle", "low", "moderate", "high", "overloaded"] as const;

/** How the workload score is computed. Every number can be changed in the settings. */
export const WorkloadConfigSchema = z.object({
  /** Points per running task, per running tool call, and per task waiting to start. */
  taskWeight: z.number().min(0).max(100),
  toolWeight: z.number().min(0).max(100),
  pendingWeight: z.number().min(0).max(100),
  /** The lowest score of each level. */
  thresholds: z.object({
    low: z.number().min(0).max(100),
    moderate: z.number().min(0).max(100),
    high: z.number().min(0).max(100),
    overloaded: z.number().min(0).max(100),
  }),
  /** How often an unchanged workload is written to the history. */
  sampleIntervalSeconds: z.number().int().min(15).max(3600),
});

/** An agent's activity-based workload. It is an estimate from observed events, not a resource measurement. */
export const AgentWorkloadSchema = z.object({
  agentId: z.string().min(1),
  activeTaskCount: z.number().int().nonnegative(),
  pendingTaskCount: z.number().int().nonnegative(),
  activeToolCount: z.number().int().nonnegative(),
  /** How long the oldest running task has been running. Shown for information; not part of the score. */
  currentTaskDurationMs: z.number().nonnegative(),
  /** 0 to 100. */
  estimatedWorkload: z.number().min(0).max(100),
  workloadLevel: z.enum(WORKLOAD_LEVELS),
  updatedAt: z.number().int().nonnegative(),
  /**
   * observed: every count comes from explicit start and end events. estimated: something had to
   * be assumed. unknown: nothing has been observed about this agent, so there is no value.
   */
  confidence: z.enum(["observed", "estimated", "unknown"]),
});

export const SettingsSchema = z.object({
  dailyBudgetUsd: z.number().positive().max(1_000_000).optional(),
  /** The local time of day ("HH:MM", 24-hour) at which the daily briefing is written; none when absent. */
  briefingTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  /** Events older than this are deleted. */
  retentionDays: z.number().int().min(1).max(365),
  /** Upper bound on stored events; the oldest are deleted first. */
  maxEvents: z.number().int().min(100).max(1_000_000),
  /** When off, only structural event fields are stored (no paths, commands or messages). */
  storeEventDetails: z.boolean(),
  /** How long a discovered agent stays in the office after it goes offline. */
  discoveredAgentTtlSeconds: z.number().int().min(10).max(86_400),
  workload: WorkloadConfigSchema,
  environment: EnvironmentSettingsSchema,
});

export const DEFAULT_SETTINGS: z.infer<typeof SettingsSchema> = {
  retentionDays: 14,
  maxEvents: 50_000,
  storeEventDetails: true,
  discoveredAgentTtlSeconds: 120,
  workload: {
    taskWeight: 30,
    toolWeight: 10,
    pendingWeight: 5,
    thresholds: { low: 1, moderate: 31, high: 61, overloaded: 86 },
    sampleIntervalSeconds: 300,
  },
  environment: DEFAULT_ENVIRONMENT_SETTINGS,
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
