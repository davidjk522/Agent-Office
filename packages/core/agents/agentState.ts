import { AgentStatusSchema, type AgentEvent, type AgentStatus } from "@agent-office/shared";

/** Notification types that mean the agent cannot continue until someone responds. */
const BLOCKING_NOTIFICATIONS = new Set([
  "permission_prompt",
  "idle_prompt",
  "elicitation_dialog",
  "elicitation_url_dialog",
  "agent_needs_input",
]);

/** The status an agent has after one of its events. Shared by the engine and the simulation. */
export function nextStatus(current: AgentStatus, event: AgentEvent): AgentStatus {
  switch (event.type) {
    case "session.started":
      return current === "working" ? current : "idle";
    case "session.ended":
    case "agent.stopped":
      return "offline";
    case "task.started":
    case "tool.started":
    case "tool.completed":
    case "file.read":
    case "file.edited":
    case "terminal.executed":
    case "agent.spawned":
    case "agent.message.sent":
    case "agent.message.received":
      return "working";
    case "tool.failed":
    case "task.failed":
      return "error";
    case "task.completed":
      return "completed";
    case "turn.completed":
      return "idle";
    case "approval.required":
    case "agent.paused":
    case "agent.waiting":
    case "file.lock.contended":
      return "waiting";
    case "agent.resumed":
    case "approval.resolved":
      return current === "waiting" ? "idle" : current;
    case "notification.received":
      return BLOCKING_NOTIFICATIONS.has(String(event.payload.notificationType)) ? "waiting" : current;
    case "agent.status.changed": {
      const parsed = AgentStatusSchema.safeParse(event.payload.status);
      return parsed.success ? parsed.data : current;
    }
    default:
      return current;
  }
}
