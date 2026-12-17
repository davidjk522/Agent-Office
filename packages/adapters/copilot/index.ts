import { z } from "zod";
import {
  IdSchema,
  type AdapterResult,
  type AgentEventType,
  type EventAdapter,
  type NormalizedEvent,
} from "@agent-office/shared";

const base = {
  /** Unique per report; repeated ids are ignored. */
  id: z.string().min(1).max(128).optional(),
  /** Identifies the VS Code window (or the instrumented agent session) the report came from. */
  sessionId: z.string().min(1).max(128),
  timestamp: z.number().int().nonnegative().optional(),
  workspace: z.string().max(1000).optional(),
};
const filePath = z.string().min(1).max(1000);
const taskId = z.string().min(1).max(128);
const note = z.string().max(2000).optional();

/**
 * What the Agent Office VS Code extension and MCP server can report.
 *
 * Workspace reports (`workspace.*`, `document.*`, `terminal.*`, `diagnostics.*`) come from
 * stable VS Code APIs that say what happened but not who did it, so they never carry an agent.
 * Instrumentation reports (`task.*`, `delegation`) are sent by an agent about itself.
 */
export const CopilotReportSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("workspace.opened") }),
  z.object({ ...base, kind: z.literal("workspace.closed") }),
  z.object({ ...base, kind: z.literal("document.changed"), path: filePath, languageId: z.string().max(64).optional(), changes: z.number().int().positive().optional() }),
  z.object({ ...base, kind: z.literal("document.saved"), path: filePath, languageId: z.string().max(64).optional() }),
  z.object({ ...base, kind: z.literal("terminal.opened"), terminalName: z.string().max(200).optional() }),
  z.object({ ...base, kind: z.literal("terminal.closed"), terminalName: z.string().max(200).optional() }),
  z.object({ ...base, kind: z.literal("terminal.executed"), command: note, exitCode: z.number().int().optional() }),
  z.object({ ...base, kind: z.literal("diagnostics.changed"), errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), files: z.number().int().nonnegative() }),
  z.object({ ...base, kind: z.literal("task.started"), agentId: IdSchema, taskId, description: note, agentName: z.string().trim().min(1).max(80).optional(), agentRole: z.string().trim().min(1).max(80).optional() }),
  z.object({ ...base, kind: z.literal("task.completed"), agentId: IdSchema, taskId, summary: note }),
  z.object({ ...base, kind: z.literal("task.failed"), agentId: IdSchema, taskId, error: note }),
  z.object({ ...base, kind: z.literal("delegation"), fromAgentId: IdSchema, toAgentId: IdSchema, taskId, description: note }),
]);
export type CopilotReport = z.input<typeof CopilotReportSchema>;

const BatchSchema = z.array(CopilotReportSchema).min(1).max(100);
const BodySchema = z.union([CopilotReportSchema, BatchSchema, z.object({ events: BatchSchema })]);

type Parsed = z.output<typeof CopilotReportSchema>;
type Mapped = { type: AgentEventType; agentId?: string; taskId?: string; payload: Record<string, unknown> };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function map(report: Parsed): Mapped {
  // Nothing in the workspace APIs says who caused these, so they are explicitly unattributed.
  const observed = (type: AgentEventType, payload: Record<string, unknown>): Mapped => ({
    type,
    payload: { ...payload, kind: report.kind, attribution: "unattributed" },
  });
  // The agent named itself through instrumentation.
  const reported = (type: AgentEventType, agentId: string, id: string, payload: Record<string, unknown>): Mapped => ({
    type,
    agentId,
    taskId: id,
    payload: { ...payload, workspace: report.workspace, attribution: "reported" },
  });

  switch (report.kind) {
    case "workspace.opened":
      return observed("session.started", { workspace: report.workspace });
    case "workspace.closed":
      return observed("session.ended", {});
    case "document.changed":
      return observed("file.edited", { filePath: report.path, languageId: report.languageId, changes: report.changes });
    case "document.saved":
      return observed("file.edited", { filePath: report.path, languageId: report.languageId });
    case "terminal.opened":
    case "terminal.closed": {
      const verb = report.kind === "terminal.opened" ? "opened" : "closed";
      return observed("notification.received", { message: `Terminal ${verb}${report.terminalName ? `: ${report.terminalName}` : ""}` });
    }
    case "terminal.executed":
      return observed("terminal.executed", { command: report.command, exitCode: report.exitCode });
    case "diagnostics.changed":
      return observed("notification.received", {
        message: `Diagnostics: ${plural(report.errors, "error")}, ${plural(report.warnings, "warning")} in ${plural(report.files, "file")}`,
        errors: report.errors,
        warnings: report.warnings,
      });
    case "task.started":
      return reported("task.started", report.agentId, report.taskId, {
        taskTitle: report.description,
        agentName: report.agentName,
        agentRole: report.agentRole,
      });
    case "task.completed":
      return reported("task.completed", report.agentId, report.taskId, { summary: report.summary });
    case "task.failed":
      return reported("task.failed", report.agentId, report.taskId, { error: report.error });
    case "delegation":
      return reported("agent.message.sent", report.fromAgentId, report.taskId, {
        toAgentId: report.toAgentId,
        kind: "delegation",
        taskTitle: report.description,
      });
  }
}

/** Converts reports from the VS Code extension and the MCP server into normalized events. */
export function createCopilotAdapter(): EventAdapter {
  return {
    source: "copilot",
    normalize(raw, now): AdapterResult {
      const parsed = BodySchema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: "The report does not match the Agent Office VS Code report format." };
      const body = parsed.data;
      const reports = Array.isArray(body) ? body : "events" in body ? body.events : [body];

      const items: NormalizedEvent[] = reports.map((report) => {
        const mapped = map(report);
        return {
          event: {
            ...(report.id !== undefined ? { id: report.id } : {}),
            source: "copilot",
            sourceSessionId: report.sessionId,
            ...(mapped.agentId !== undefined ? { agentId: mapped.agentId } : {}),
            ...(mapped.taskId !== undefined ? { taskId: mapped.taskId } : {}),
            type: mapped.type,
            timestamp: report.timestamp ?? now,
            payload: Object.fromEntries(Object.entries(mapped.payload).filter(([, value]) => value !== undefined)),
            confidence: "observed",
          },
        };
      });
      return { ok: true, items };
    },
  };
}
