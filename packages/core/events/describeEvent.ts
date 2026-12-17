import type { AgentEvent } from "@agent-office/shared";
import { BUG_LABELS, signatureLine, type BugMonsterType } from "../bugs";
import { ONBOARDING_DOCS } from "../onboarding";
import { classifyTool } from "./tools";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const fileName = (value: unknown): string | undefined => text(value)?.split(/[\\/]/).pop();

const withDetail = (label: string, detail: string | undefined) => (detail ? `${label} ${detail}` : label);
const withReason = (label: string, detail: string | undefined) => (detail ? `${label}: ${detail}` : label);
/** " (network error)" for a bug whose kind is known. */
const bugKind = (type: unknown) => (typeof type === "string" && type in BUG_LABELS ? ` (${BUG_LABELS[type as BugMonsterType].toLowerCase()})` : "");
const bugLine = (signature: unknown) => { const line = text(signature); return line ? signatureLine(line) : undefined; };
/** How often a bug happened, when it happened more than once. */
const times = (count: unknown) => (typeof count === "number" && count > 1 ? count : undefined);

/** A short, human-readable line for the Activity Feed. `nameOf` resolves agent ids to names. */
export function describeEvent(event: AgentEvent, nameOf: (agentId: string) => string): string {
  const p = event.payload;
  const tool = text(p.toolName);
  const file = fileName(p.filePath);

  switch (event.type) {
    case "approval.required": return withReason("Approval requested", text(p.summary));
    case "approval.resolved": return withReason("Approval answered", text(p.decision));
    case "resource.updated": return "Usage reported";
    case "agent.paused": return "Paused";
    case "agent.resumed": return "Resumed";
    case "git.commit": return `Commit ${event.gitCommitHash?.slice(0, 8) ?? ""} ${text(p.branch) ?? ""}`;
    case "git.merge": return withReason("Merge", text(p.branch));
    case "git.conflict": return withReason("Merge conflict", text(p.branch));
    case "git.resolved": return withReason("Conflict resolved", text(p.branch));
    case "handoff": return `Handoff to ${nameOf(text(p.toAgentId) ?? "?")}`;
    case "whiteboard.updated": return "Shared instructions updated";
    case "command.requested": return withReason("Command sent", text(p.kind));
    case "bug.spawned": return withReason(`Ran into a bug${bugKind(p.bugType)}`, bugLine(p.signature));
    case "bug.collab":
      return `Came over to help ${nameOf(text(p.toAgentId) ?? "?")} debug${times(p.occurrences) ? ` a bug that happened ${times(p.occurrences)} times` : ""}`;
    case "bug.resolved":
      return withReason(`Fixed a bug${bugKind(p.bugType)}${times(p.occurrences) ? ` after ${times(p.occurrences)} failures` : ""}`, bugLine(p.signature));
    case "onboarding.completed":
      return typeof p.readDocsCount === "number" ? `Read up on the project: ${p.readDocsCount} key documents` : "Read the project's key documents";
    case "onboarding.skipped":
      return `Started editing before reading the project's key documents${typeof p.readDocsCount === "number" ? ` (${p.readDocsCount} of ${ONBOARDING_DOCS} read)` : ""}`;
    case "telemetry.updated": {
      const percent = typeof p.progressPercent === "number" && p.progressPercent >= 0 && p.progressPercent <= 100 ? `${Math.round(p.progressPercent)}%` : undefined;
      const values = [percent, text(p.liveMetricLabel)].filter((part) => part !== undefined).join(" · ");
      return withReason(p.running === false ? "Run finished" : p.running === true && !values ? "Run started" : "Run progress", values || text(p.command));
    }
    case "briefing.ready": {
      const commits = typeof p.commits === "number" ? `${p.commits} ${p.commits === 1 ? "commit" : "commits"}` : undefined;
      const cost = typeof p.totalCostUsd === "number" ? `$${p.totalCostUsd.toFixed(2)}` : undefined;
      return withReason("Daily briefing ready", [text(p.date), commits, cost].filter((part) => part !== undefined).join(" · ") || undefined);
    }
    case "mail.received":
      return withReason(p.kind === "GITHUB_PR_REVIEW" ? "Review requested on GitHub" : p.kind === "GITHUB_ISSUE" ? "New GitHub issue" : "Mail arrived", text(p.title));
    case "mail.assigned":
      return withReason(p.delivered === "task" ? "Given mail as a task" : p.delivered === "whiteboard" ? "Given mail on the shared whiteboard" : "Given mail", text(p.title));
    case "file.lock.contended": return `Waiting for ${nameOf(text(p.ownerAgentId) ?? "?")} to finish ${fileName(p.filePath) ?? "a file"}`;
    case "file.lock.released": return withDetail("Finished with", fileName(p.filePath) ?? "a file");
    case "review.completed": {
      const to = text(p.toAgentId);
      return withReason(`Review ${p.verdict === "PASS" ? "passed" : "rejected"}${to ? ` for ${nameOf(to)}` : ""}`, text(p.summary));
    }
    case "pipeline.result":
      return withReason(p.running === true ? "Running again" : p.exitCode === 0 ? "Check passed" : "Check failed", text(p.command));
    case "env.scan.updated":
      return typeof p.cleaned === "number" ? `Cleaned up ${p.cleaned} TODO and FIXME notes` : `Project scanned: ${Number(p.todoCount ?? 0) + Number(p.fixmeCount ?? 0)} TODO and FIXME notes`;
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
      if (p.skipped) return `${tool ?? "Tool"} did not run`;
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
