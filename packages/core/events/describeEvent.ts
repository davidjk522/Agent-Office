import type { AgentEvent } from "@agent-office/shared";
import { classifyTool } from "./tools";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const fileName = (value: unknown): string | undefined => text(value)?.split(/[\\/]/).pop();

const withDetail = (label: string, detail: string | undefined) => (detail ? `${label} ${detail}` : label);
const withReason = (label: string, detail: string | undefined) => (detail ? `${label}: ${detail}` : label);

/** A short, human-readable line for the Activity Feed. `nameOf` resolves agent ids to names. */
export function describeEvent(event: AgentEvent, nameOf: (agentId: string) => string): string {
  const p = event.payload;
  const tool = text(p.toolName);
  const file = fileName(p.filePath);

  switch (event.type) {
    case "session.started":
      return "Session started";
    case "session.ended":
      return "Session ended";
    case "task.started":
      return withReason("Started task", text(p.taskTitle));
    case "task.created":
      return withReason("Created task", text(p.taskTitle));
    case "task.completed":
      return withReason("Completed task", text(p.taskTitle) ?? text(p.summary));
    case "task.failed":
      return withReason("Task failed", text(p.error));
    case "turn.completed":
      return "Finished responding";
    case "tool.started": {
      if (!tool) return "Started a tool";
      switch (classifyTool(tool)) {
        case "read":
          return withDetail("Reading", file ?? tool);
        case "edit":
          return withDetail("Editing", file ?? tool);
        case "command":
          return withDetail("Running", text(p.command) ?? tool);
        case "search":
          return withDetail("Searching", text(p.query) ?? text(p.pattern) ?? text(p.url) ?? `with ${tool}`);
        case "delegate":
          return withReason("Delegating", text(p.description));
        default:
          return `Using ${tool}`;
      }
    }
    case "tool.completed":
      return tool ? withDetail(`Finished ${tool}`, file) : "Finished a tool";
    case "tool.failed":
      return withReason(`${tool ?? "Tool"} failed`, text(p.error));
    case "file.read":
      return withDetail("Read", file ?? "a file");
    case "file.edited":
      return withDetail("Modified", file ?? "a file");
    case "terminal.executed":
      return withDetail("Ran", text(p.command) ?? "a terminal command");
    case "agent.spawned": {
      const parent = text(p.parentAgentId);
      return parent ? `Started by ${nameOf(parent)}` : "Joined the office";
    }
    case "agent.stopped":
      return "Finished and left";
    case "agent.message.sent": {
      const many = Array.isArray(p.toAgentIds) ? p.toAgentIds.filter((id): id is string => typeof id === "string") : [];
      if (many.length > 1) return `Called a meeting with ${many.map(nameOf).join(", ")}`;
      const to = text(p.toAgentId) ?? many[0];
      if (!to) return "Sent a message";
      return p.kind === "delegation" ? `Assigned task to ${nameOf(to)}` : `Messaged ${nameOf(to)}`;
    }
    case "agent.message.received": {
      const from = text(p.fromAgentId);
      return from ? `Received a message from ${nameOf(from)}` : "Received a message";
    }
    case "notification.received":
      return text(p.message) ?? text(p.kind) ?? text(p.notificationType) ?? "Notification";
    case "agent.waiting":
      return "Waiting for a response";
    case "agent.status.changed":
      return withReason("Status changed", text(p.status));
  }
}
