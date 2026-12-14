import { z } from "zod";
import {
  AGENT_EVENT_TYPES,
  CONNECTION_TYPES,
  EVENT_CONFIDENCES,
  SESSION_STATUSES,
} from "../constants/index";
import { AgentSourceSchema } from "./agent";

export const AgentEventTypeSchema = z.enum(AGENT_EVENT_TYPES);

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

export const AgentConnectionSchema = z.object({
  id: z.string().min(1),
  fromAgentId: z.string().min(1),
  toAgentId: z.string().min(1),
  type: z.enum(CONNECTION_TYPES),
  lastInteractionAt: z.number().int().nonnegative().optional(),
});
