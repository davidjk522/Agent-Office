import { z } from "zod";
import type {
  AdapterResult,
  AgentEventType,
  DiscoveredAgent,
  EventAdapter,
  NormalizedEvent,
} from "@agent-office/shared";

const short = z.string().max(400);

/**
 * The fields Agent Office reads from a Claude Code hook input. Verified against
 * https://code.claude.com/docs/en/hooks (common input fields plus the event-specific ones).
 * Everything except the event name and session id is optional, so a schema change in Claude
 * Code degrades the detail of an event rather than dropping it.
 */
export const ClaudeHookSchema = z.object({
  hook_event_name: z.string().min(1).max(64),
  session_id: z.string().min(1).max(200),
  /** Identifies the turn; shared by UserPromptSubmit, the turn's tool calls and Stop. */
  prompt_id: short.optional(),
  cwd: z.string().max(1000).optional(),
  /** Present when the event comes from inside a subagent. */
  agent_id: short.optional(),
  agent_type: short.optional(),
  tool_name: short.optional(),
  tool_use_id: short.optional(),
  exit_code: z.number().int().optional(),
  /** Counted by the hook script from the output of a command; the output itself is never sent. */
  pass_count: z.number().int().nonnegative().optional(),
  fail_count: z.number().int().nonnegative().optional(),
  /**
   * Read by the hook script from the output of a long run: how far it is, and its latest metrics
   * as a short label of metric names and numbers. A value that does not fit is dropped, not the event.
   */
  progress_percent: z.number().min(0).max(100).optional().catch(undefined),
  metric_label: z.string().max(80).optional().catch(undefined),
  tool_input: z.record(z.string(), z.unknown()).optional(),
  error: z.string().max(2000).optional(),
  is_interrupt: z.boolean().optional(),
  source: short.optional(),
  model: short.optional(),
  reason: short.optional(),
  notification_type: short.optional(),
  message: z.string().max(2000).optional(),
  title: short.optional(),
  task_id: short.optional(),
  task_subject: z.string().max(2000).optional(),
  teammate_name: short.optional(),
  /** Added by the Agent Office hook script in place of the prompt text. */
  prompt_length: z.number().int().nonnegative().optional(),
});
type ClaudeHook = z.infer<typeof ClaudeHookSchema>;

/** Hook events Agent Office understands, and the normalized event each one becomes. */
export const CLAUDE_HOOK_EVENTS: Record<string, AgentEventType> = {
  SessionStart: "session.started",
  SessionEnd: "session.ended",
  UserPromptSubmit: "task.started",
  PreToolUse: "tool.started",
  PostToolUse: "tool.completed",
  PostToolUseFailure: "tool.failed",
  SubagentStart: "agent.spawned",
  SubagentStop: "agent.stopped",
  Notification: "notification.received",
  Stop: "turn.completed",
  StopFailure: "task.failed",
  TaskCreated: "task.created",
  TaskCompleted: "task.completed",
};

const DETAIL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["file_path", "filePath"],
  ["notebook_path", "filePath"],
  ["path", "filePath"],
  ["command", "command"],
  ["query", "query"],
  ["url", "url"],
  ["pattern", "pattern"],
  ["description", "description"],
  ["subagent_type", "subagentType"],
];

/** Hooks that can legitimately fire again with the same identifiers are only deduplicated briefly. */
const REPEAT_WINDOW_MS = 1500;

const slug = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "").replace(/^[._-]+/, "");
const clip = (value: string | undefined, length: number) => (value === undefined ? undefined : value.slice(0, length));
const baseName = (path: string | undefined) => path?.split(/[\\/]/).filter(Boolean).pop();

function defined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined && value !== ""));
}

/** Stable agent id for a Claude Code session; every session is its own agent. */
export function sessionAgentId(sessionId: string): string {
  return `claude-${slug(sessionId).slice(0, 12) || "session"}`;
}

export function subagentId(sessionId: string, agentId: string): string {
  return `${sessionAgentId(sessionId)}-${slug(agentId).slice(0, 24) || "sub"}`;
}

function describeAgents(hook: ClaudeHook): { actor: string; agents: DiscoveredAgent[] } {
  const mainId = sessionAgentId(hook.session_id);
  const workspace = baseName(hook.cwd);
  const main: DiscoveredAgent = {
    id: mainId,
    name: clip(workspace ? `Claude Code (${workspace})` : "Claude Code", 80) as string,
    role: "Coding Agent",
    source: "claude-code",
  };
  if (!hook.agent_id) return { actor: mainId, agents: [main] };

  const type = clip(hook.agent_type?.trim(), 80) || "Subagent";
  const sub: DiscoveredAgent = {
    id: subagentId(hook.session_id, hook.agent_id),
    name: type,
    role: type,
    source: "claude-code",
    parentAgentId: mainId,
  };
  return { actor: sub.id, agents: [main, sub] };
}

/** The details of a tool call that are safe and useful to show: which tool, and what it targets. */
export function toolPayload(name: string | undefined, id: string | undefined, input: Record<string, unknown> | undefined): Record<string, unknown> {
  const details: Record<string, unknown> = { toolName: name, toolUseId: id };
  for (const [from, to] of DETAIL_KEYS) {
    const value = input?.[from];
    if (typeof value === "string" && details[to] === undefined) details[to] = value.slice(0, 300);
  }
  return details;
}

const toolDetails = (hook: ClaudeHook) => toolPayload(hook.tool_name, hook.tool_use_id, hook.tool_input);

/** Converts Claude Code hook inputs into normalized events. */
export function createClaudeCodeAdapter(): EventAdapter {
  return {
    source: "claude-code",
    normalize(raw, now): AdapterResult {
      const parsed = ClaudeHookSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, error: "Not a Claude Code hook input: hook_event_name and session_id are required." };
      }
      const hook = parsed.data;
      const type = CLAUDE_HOOK_EVENTS[hook.hook_event_name];
      // Hooks Agent Office has no use for are accepted and ignored rather than reported as errors.
      if (!type) return { ok: true, items: [] };

      const isSubagentLifecycle = hook.hook_event_name === "SubagentStart" || hook.hook_event_name === "SubagentStop";
      // A subagent lifecycle event without an id cannot be tied to any agent.
      if (isSubagentLifecycle && !hook.agent_id) return { ok: true, items: [] };

      const { actor, agents } = describeAgents(hook);
      const session = hook.session_id;
      let payload: Record<string, unknown> = {};
      let taskId = hook.prompt_id;
      let dedupeKey: string | undefined;
      let dedupeWindowMs: number | undefined = REPEAT_WINDOW_MS;

      switch (hook.hook_event_name) {
        case "SessionStart":
          payload = { workspace: hook.cwd, sessionSource: hook.source, model: hook.model };
          dedupeKey = `start:${hook.source ?? ""}`;
          break;
        case "SessionEnd":
          payload = { reason: hook.reason };
          dedupeKey = "end";
          break;
        case "UserPromptSubmit":
          payload = { promptLength: hook.prompt_length };
          dedupeKey = `prompt:${hook.prompt_id ?? hook.prompt_length ?? ""}`;
          break;
        case "PreToolUse":
        case "PostToolUse":
        case "PostToolUseFailure":
          payload = toolDetails(hook);
          if (hook.exit_code !== undefined) payload.exitCode = hook.exit_code;
          if (hook.pass_count !== undefined) payload.passCount = hook.pass_count;
          if (hook.fail_count !== undefined) payload.failCount = hook.fail_count;
          if (hook.progress_percent !== undefined) payload.progressPercent = hook.progress_percent;
          if (hook.metric_label) payload.liveMetricLabel = hook.metric_label;
          if (hook.hook_event_name === "PostToolUseFailure") {
            payload.error = clip(hook.error, 300);
            payload.interrupted = hook.is_interrupt;
          }
          if (hook.tool_use_id) {
            dedupeKey = `${hook.hook_event_name}:${hook.tool_use_id}`;
            dedupeWindowMs = undefined;
          }
          break;
        case "SubagentStart":
          payload = { parentAgentId: sessionAgentId(session), agentRole: hook.agent_type, workspace: hook.cwd };
          dedupeKey = `spawn:${hook.agent_id}`;
          dedupeWindowMs = undefined;
          break;
        case "SubagentStop":
          dedupeKey = `stop:${hook.agent_id}`;
          break;
        case "Notification":
          payload = { notificationType: hook.notification_type, message: clip(hook.message, 200), title: hook.title };
          dedupeKey = `notify:${hook.notification_type ?? ""}:${hook.message ?? ""}`;
          break;
        case "Stop":
          dedupeKey = `turn:${hook.prompt_id ?? ""}`;
          break;
        case "StopFailure":
          payload = { error: clip(hook.error, 300) };
          dedupeKey = `turn-failed:${hook.prompt_id ?? ""}`;
          break;
        case "TaskCreated":
        case "TaskCompleted":
          taskId = hook.task_id;
          payload = { taskTitle: clip(hook.task_subject, 200), teammate: hook.teammate_name };
          if (hook.task_id) {
            dedupeKey = `${hook.hook_event_name}:${hook.task_id}`;
            dedupeWindowMs = undefined;
          }
          break;
      }

      const item: NormalizedEvent = {
        event: {
          source: "claude-code",
          sourceSessionId: session,
          agentId: actor,
          ...(taskId ? { taskId } : {}),
          type,
          timestamp: now,
          payload: defined(payload),
          confidence: "observed",
        },
        agents,
        ...(dedupeKey !== undefined ? { dedupeKey: `${session}:${actor}:${dedupeKey}` } : {}),
        ...(dedupeWindowMs !== undefined ? { dedupeWindowMs } : {}),
      };
      return { ok: true, items: [item] };
    },
  };
}
