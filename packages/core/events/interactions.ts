import type { AgentEvent } from "@agent-office/shared";

/** One agent reaching out to others, as far as an event shows it. */
export type Interaction = {
  from: string;
  to: string[];
  /** A meeting is a message to several agents at once. */
  kind: "delegates" | "communicates" | "meeting";
};

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Reads the runtime interaction out of an event, or null when the event is not one. */
export function interactionOf(event: AgentEvent): Interaction | null {
  const agentId = event.agentId;
  if (agentId === undefined) return null;
  const p = event.payload;
  const between = (from: string | undefined, to: string, kind: Interaction["kind"]): Interaction | null =>
    from !== undefined && from !== to ? { from, to: [to], kind } : null;

  switch (event.type) {
    case "handoff":
      return p.messageHandoff ? null : between(agentId, text(p.toAgentId) ?? agentId, "delegates");
    case "agent.spawned":
      return between(text(p.parentAgentId), agentId, "delegates");
    case "task.started":
      return between(text(p.delegatedBy), agentId, "delegates");
    case "agent.message.received":
      return between(text(p.fromAgentId), agentId, "communicates");
    case "agent.message.sent": {
      const single = text(p.toAgentId);
      if (single) return between(agentId, single, p.kind === "delegation" ? "delegates" : "communicates");
      const many = Array.isArray(p.toAgentIds)
        ? p.toAgentIds.filter((id): id is string => typeof id === "string" && id !== agentId)
        : [];
      if (many.length === 0) return null;
      return { from: agentId, to: many, kind: many.length > 1 ? "meeting" : "communicates" };
    }
    default:
      return null;
  }
}
