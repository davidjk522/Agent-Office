import type { AgentEvent, FurnitureType } from "@agent-office/shared";
import type { Onboarding } from "./onboarding";

export type Worktree = { path: string; alias?: string; branch: string; head?: string; conflict: boolean };
export type AgentSignal = {
  pid?: number;
  managed?: boolean;
  approval?: AgentEvent;
  paused?: boolean;
  contextUsageRatio?: number;
  tokensUsedSession?: number;
  estimatedCostUsd?: number;
  consecutiveErrors?: number;
  result?: "success" | "failure";
  error?: AgentEvent;
  handoff?: AgentEvent;
  /** The latest review this agent gave or received. */
  review?: AgentEvent;
  /** How far a new session got with reading the project before changing it. */
  onboarding?: Onboarding;
  branch?: string;
  conflict?: boolean;
};
export type Usage = { day: string; cost?: number; tokens?: number; totals: Record<string, { cost?: number; tokens?: number }> };
export const TROPHIES = ["gold-keyboard", "safety-sign", "monstera"] as const satisfies readonly FurnitureType[];
export type Trophy = typeof TROPHIES[number];

export function riskOf(payload: Record<string, unknown>): boolean {
  return /^(WebFetch|WebSearch)$/i.test(String(payload.toolName)) ||
    /(?:^|[\s;&|])(?:rm|rmdir|del|remove-item|curl|wget|invoke-webrequest)\b|\bgit\s+push\b.*(?:--force|-f\b)|\b(?:npm|pnpm|yarn|pip3?|bun)\s+(?:i|install|add)\b/i.test(String(payload.command ?? ""));
}

export function budgetLevel(spent?: number, budget?: number) {
  if (spent === undefined || !budget) return "unknown";
  return spent > budget * 0.9 ? "saving" : spent >= budget * 0.7 ? "warning" : "normal";
}

const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
export const localDay = (time: number) => new Date(time).toDateString();

/** Accumulate deltas of cumulative session meters, not the sum of repeated reports. */
export function account(usage: Usage, event: AgentEvent): void {
  if (event.payload.simulated || !event.agentId || localDay(event.timestamp) !== usage.day) return;
  const key = JSON.stringify([event.source, event.sourceSessionId, event.agentId]);
  const totals = usage.totals[key] ?? {};
  for (const field of ["cost", "tokens"] as const) {
    const value = count(event.payload[field === "cost" ? "estimatedCostUsd" : "tokensUsedSession"]);
    if (value === undefined || (field === "tokens" && !Number.isSafeInteger(value))) continue;
    const before = totals[field] ?? 0;
    if (value < before) continue;
    usage[field] = (usage[field] ?? 0) + value - before;
    totals[field] = value;
    usage.totals[key] = totals;
  }
}

export function reduceSignal(previous: AgentSignal, event: AgentEvent): AgentSignal {
  const p = event.payload;
  const next: AgentSignal = event.type === "session.started" ? {} : { ...previous };
  const ratio = count(p.contextUsageRatio);
  const tokens = count(p.tokensUsedSession);
  if (ratio !== undefined && ratio <= 1) next.contextUsageRatio = ratio;
  if (tokens !== undefined && Number.isSafeInteger(tokens)) next.tokensUsedSession = tokens;
  if (count(p.estimatedCostUsd) !== undefined) next.estimatedCostUsd = Number(p.estimatedCostUsd);
  if (event.type === "session.started" && (p.kind === "PTY_MANAGED" || p.kind === "APP_MANAGED") &&
    typeof p.pid === "number" && Number.isSafeInteger(p.pid)) {
    next.managed = true;
    next.pid = p.pid;
  }
  const warning = (event.type === "tool.started" && p.risk) ||
    (event.type === "notification.received" && p.notificationType === "permission_prompt");
  if (event.type === "approval.required" || (warning && previous.approval?.type !== "approval.required")) next.approval = event;
  if (event.type === "approval.resolved" && next.approval?.payload.requestId === p.requestId) delete next.approval;
  if (event.type === "agent.paused") next.paused = true;
  if (event.type === "review.completed") next.review = event;
  if (event.type === "agent.resumed") next.paused = false;
  if (event.type === "session.ended" || event.type === "agent.stopped") {
    delete next.approval;
    delete next.paused;
    delete next.pid;
    delete next.managed;
  }
  // A tool the user rejected or interrupted has no outcome to show.
  if (!p.skipped && (event.type === "tool.failed" || event.type === "tool.completed" || typeof p.exitCode === "number")) {
    const failed = event.type === "tool.failed" || (typeof p.exitCode === "number" && p.exitCode !== 0);
    next.result = failed ? "failure" : "success";
    next.consecutiveErrors = failed ? (next.consecutiveErrors ?? 0) + 1 : 0;
    if (failed) next.error = event;
    if (next.approval && next.approval.type !== "approval.required" &&
      (!next.approval.payload.toolUseId || p.toolUseId === next.approval.payload.toolUseId)) delete next.approval;
  }
  return next;
}
