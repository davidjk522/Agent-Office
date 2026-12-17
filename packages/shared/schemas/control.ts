import { z } from "zod";
import { IdSchema } from "./agent";

export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TaskPrioritySchema = z.enum(TASK_PRIORITIES);

export const USER_TASK_STATUSES = ["pending", "assigned", "running", "completed", "failed", "cancelled"] as const;

/** A task the user gave to an agent from Agent Office. */
export const UserTaskSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  description: z.string().min(1).max(10_000),
  priority: TaskPrioritySchema,
  /**
   * pending: waiting for the agent to pick it up. assigned: the agent accepted it.
   * running, completed, failed: as reported by the agent. cancelled: withdrawn before pickup.
   */
  status: z.enum(USER_TASK_STATUSES),
  createdAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  completedAt: z.number().int().nonnegative().optional(),
});

/** What a connected integration can actually do for one agent. */
export const AgentCapabilitiesSchema = z.object({
  canAssignTask: z.boolean(),
  canPause: z.boolean(),
  canResume: z.boolean(),
  canDelegate: z.boolean(),
  canJoinMeeting: z.boolean(),
  canResolveApproval: z.boolean().optional(),
  canCompact: z.boolean().optional(),
  /** Why the unsupported operations are unsupported, in words for the user. */
  reason: z.string().optional(),
});

export const COMMAND_KINDS = ["assignTask", "pause", "resume", "joinMeeting", "resolveApproval", "compact"] as const;
export const CommandKindSchema = z.enum(COMMAND_KINDS);

/**
 * requested: sent, no answer yet. accepted, running, completed, failed: what the agent reported.
 * unsupported: the integration cannot do this, so nothing was sent.
 */
export const COMMAND_STATUSES = ["requested", "accepted", "running", "completed", "failed", "unsupported"] as const;
export const CommandStatusSchema = z.enum(COMMAND_STATUSES);

/** One command the user issued, and how far it got. */
export const AgentCommandSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  kind: CommandKindSchema,
  requestId: IdSchema.optional(),
  loungeId: z.string().optional(),
  decision: z.enum(["APPROVE", "REJECT", "RETRY"]).optional(),
  status: CommandStatusSchema,
  message: z.string().optional(),
  taskId: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

/** What an agent may report about a command it received. */
export const CommandReportSchema = z.object({
  status: z.enum(["accepted", "running", "completed", "failed"]),
  message: z.string().max(500).optional(),
});

export const CommandPollSchema = z.object({
  /** The command kinds this agent is able to carry out. Polling is how an agent says it listens. */
  supports: z.array(CommandKindSchema).max(COMMAND_KINDS.length).default(["assignTask"]),
});

/** A request from the window to control an agent. */
export const ControlRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("assignTask"), agentId: IdSchema, description: z.string().trim().min(1).max(10_000), priority: TaskPrioritySchema }),
  z.object({ action: z.literal("pause"), agentId: IdSchema, loungeId: z.string().min(1).max(300).optional() }),
  z.object({ action: z.literal("resume"), agentId: IdSchema }),
  z.object({ action: z.literal("compact"), agentId: IdSchema }),
  z.object({
    action: z.literal("resolveApproval"), agentId: IdSchema, requestId: IdSchema,
    decision: z.enum(["APPROVE", "REJECT", "RETRY"]), overrideInstruction: z.string().trim().min(1).max(2000).optional(),
  }),
  z.object({ action: z.literal("sendToMeeting"), agentIds: z.array(IdSchema).min(1).max(50) }),
  z.object({ action: z.literal("setPriority"), taskId: z.string().min(1), priority: TaskPrioritySchema }),
  z.object({ action: z.literal("cancelTask"), taskId: z.string().min(1) }),
]);
