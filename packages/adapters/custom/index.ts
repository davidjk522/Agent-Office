import { z } from "zod";
import {
  AgentEventTypeSchema,
  AgentEventSchema,
  EVENT_CONFIDENCES,
  IdSchema,
  type AdapterResult,
  type EventAdapter,
  type NormalizedEvent,
} from "@agent-office/shared";

/** The body accepted by `POST /events/custom`: one event, an array, or `{ "events": [...] }`. */
export const CustomEventSchema = z.object({
  /** Optional unique id; events repeating an id are ignored. */
  id: z.string().min(1).max(128).optional(),
  gitCommitHash: AgentEventSchema.shape.gitCommitHash,
  sourceSessionId: z.string().min(1).max(128).default("custom"),
  agentId: IdSchema.optional(),
  taskId: z.string().min(1).max(128).optional(),
  type: AgentEventTypeSchema,
  /** Milliseconds since the epoch; defaults to the time of receipt. */
  timestamp: z.number().int().nonnegative().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  confidence: z.enum(EVENT_CONFIDENCES).default("observed"),
  /** Describes the agent so it can be registered if it is not known yet. */
  agent: z
    .object({
      name: z.string().trim().min(1).max(80),
      role: z.string().trim().min(1).max(80),
      parentAgentId: IdSchema.optional(),
    })
    .optional(),
});

const BatchSchema = z.array(CustomEventSchema).min(1).max(100);
const BodySchema = z.union([CustomEventSchema, BatchSchema, z.object({ events: BatchSchema })]);

export type CustomEvent = z.input<typeof CustomEventSchema>;

/** Adapter for agents that report their own events in Agent Office's format. */
export function createCustomAdapter(): EventAdapter {
  return {
    source: "custom",
    normalize(raw, now): AdapterResult {
      const parsed = BodySchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, error: "The event does not match the custom event format (type and a valid shape are required)." };
      }
      const body = parsed.data;
      const events = Array.isArray(body) ? body : "events" in body ? body.events : [body];

      const items: NormalizedEvent[] = events.map((event) => ({
        event: {
          ...(event.id !== undefined ? { id: event.id } : {}),
          ...(event.gitCommitHash ? { gitCommitHash: event.gitCommitHash } : {}),
          source: "custom",
          sourceSessionId: event.sourceSessionId,
          ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
          ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
          type: event.type,
          timestamp: event.timestamp ?? now,
          payload: event.payload,
          confidence: event.confidence,
        },
        ...(event.agent && event.agentId !== undefined
          ? { agents: [{ id: event.agentId, source: "custom" as const, ...event.agent }] }
          : {}),
      }));
      return { ok: true, items };
    },
  };
}
