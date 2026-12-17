import type { AgentEvent } from "@agent-office/shared";
import { classifyTool } from "./events/tools";

/**
 * What the office shows beyond individual agents: which file each agent is editing, the build
 * or test run in progress, and what the connected project looks like. Everything here is derived
 * from events or from a scan of the project; nothing is assumed.
 */

/** One file being edited. `calls` remembers which tool call of each agent holds or waits for it. */
export type FileLock = {
  filePath: string;
  ownerAgentId: string;
  waitingAgentIds: string[];
  lockedAt: number;
  calls: Record<string, string>;
};
export type LockChange = {
  locks: FileLock[];
  /** An agent started editing a file another agent is in the middle of editing. */
  contended?: { filePath: string; ownerAgentId: string };
  /** An owner finished while others were waiting; the first of them now owns the file. */
  released?: { filePath: string; toAgentIds: string[] };
};

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
/** Two spellings of one path are one file. Windows paths ignore case. */
export const lockKey = (file: string) => (/^[a-z]:/i.test(file) ? file.toLowerCase() : file).replaceAll("\\", "/");
/** A tool call that never reported its end must not block a file forever. */
export const LOCK_TTL_MS = 10 * 60_000;

export function reduceLocks(locks: FileLock[], event: AgentEvent): LockChange {
  const { agentId, payload } = event;
  if (!agentId || payload.simulated) return { locks };
  const file = text(payload.filePath);
  const call = text(payload.toolUseId) ?? "";

  if (event.type === "tool.started") {
    if (!file || classifyTool(text(payload.toolName) ?? "") !== "edit") return { locks };
    const key = lockKey(file);
    const held = locks.find((lock) => lockKey(lock.filePath) === key);
    if (!held) {
      return { locks: [...locks, { filePath: file, ownerAgentId: agentId, waitingAgentIds: [], lockedAt: event.timestamp, calls: { [agentId]: call } }] };
    }
    const waiting = held.ownerAgentId === agentId || held.waitingAgentIds.includes(agentId) ? held.waitingAgentIds : [...held.waitingAgentIds, agentId];
    const next = { ...held, waitingAgentIds: waiting, calls: { ...held.calls, [agentId]: call } };
    return {
      locks: locks.map((lock) => (lock === held ? next : lock)),
      ...(waiting !== held.waitingAgentIds ? { contended: { filePath: held.filePath, ownerAgentId: held.ownerAgentId } } : {}),
    };
  }

  const toolEnded = event.type === "tool.completed" || event.type === "tool.failed";
  const allEnded = ["turn.completed", "task.completed", "task.failed", "session.ended", "agent.stopped"].includes(event.type);
  if (!toolEnded && !allEnded) return { locks };
  let released: LockChange["released"];
  const next: FileLock[] = [];
  for (const lock of locks) {
    const held = lock.calls[agentId];
    const sameFile = !file || lockKey(file) === lockKey(lock.filePath);
    const mine = held !== undefined && (allEnded || (call && held ? held === call : sameFile));
    if (!mine) {
      next.push(lock);
      continue;
    }
    const { [agentId]: _done, ...calls } = lock.calls;
    const waiting = lock.waitingAgentIds.filter((id) => id !== agentId);
    if (lock.ownerAgentId !== agentId) next.push({ ...lock, waitingAgentIds: waiting, calls });
    else if (waiting.length > 0) {
      const [owner, ...rest] = waiting as [string, ...string[]];
      next.push({ ...lock, ownerAgentId: owner, waitingAgentIds: rest, lockedAt: event.timestamp, calls });
      released = { filePath: lock.filePath, toAgentIds: waiting };
    }
  }
  return next.length === locks.length && next.every((lock, index) => lock === locks[index]) ? { locks } : { locks: next, ...(released ? { released } : {}) };
}

/** The build, test or lint run the office last saw. Counts stay at zero when the output was not available. */
export type Pipeline = {
  isRunning: boolean;
  command: string;
  totalItems: number;
  passedItems: number;
  failedItems: number;
  lastExitCode?: number;
  agentId?: string;
  toolUseId?: string;
  startedAt: number;
  /** Run again from the office on this computer rather than by an agent. */
  local?: boolean;
};

const VERIFICATION = new RegExp([
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|check)\b`,
  String.raw`\b(?:vitest|jest|playwright|tsc|eslint|pytest|ruff|mypy|gradle|gradlew|mvn|ctest)\b`,
  String.raw`\bcargo\s+(?:build|test|check|clippy)\b`,
  String.raw`\bgo\s+(?:build|test|vet)\b`,
  String.raw`\bdotnet\s+(?:build|test)\b`,
  String.raw`\bpython3?\s+-m\s+(?:pytest|unittest)\b`,
  String.raw`\bmake\s+(?:test|build|check|lint)\b`,
].join("|"), "i");
/** True for a command that builds, tests or lints: the kind of run the conveyor shows. */
export const isVerification = (command: unknown): command is string => typeof command === "string" && VERIFICATION.test(command);

/** Counts the lines of a build or test output that report a pass or a failure. */
export function countResults(output: string): { passed: number; failed: number } {
  let passed = 0;
  let failed = 0;
  for (const line of output.split("\n", 20_000)) {
    if (/\bFAIL(?:ED|URE)?\b|[✗✕×]|^\s*not ok\b|\bError:/.test(line)) failed++;
    else if (/\bPASS(?:ED)?\b|[✓✔]|^\s*ok\b|\bok$/.test(line)) passed++;
  }
  return { passed, failed };
}

export function reducePipeline(pipeline: Pipeline | null, event: AgentEvent): Pipeline | null {
  const { payload, agentId } = event;
  if (payload.simulated) return pipeline;
  const command = text(payload.command);
  const results = (base: Pipeline, exit: number | undefined): Pipeline => {
    const passedItems = base.passedItems + (count(payload.passCount) ?? 0);
    const failedItems = base.failedItems + (count(payload.failCount) ?? 0);
    return { ...base, isRunning: false, passedItems, failedItems, totalItems: passedItems + failedItems, ...(exit !== undefined ? { lastExitCode: exit } : {}) };
  };
  const fresh = (base: string): Pipeline => ({
    isRunning: true, command: base.slice(0, 300), totalItems: 0, passedItems: 0, failedItems: 0, startedAt: event.timestamp,
    ...(agentId ? { agentId } : {}),
  });
  const exitCode = typeof payload.exitCode === "number" && Number.isInteger(payload.exitCode) ? payload.exitCode : undefined;

  switch (event.type) {
    case "tool.started":
      if (!isVerification(command) || classifyTool(text(payload.toolName) ?? "") !== "command") return pipeline;
      return { ...fresh(command), ...(text(payload.toolUseId) ? { toolUseId: payload.toolUseId as string } : {}) };
    case "tool.completed":
    case "tool.failed": {
      if (!pipeline?.isRunning || pipeline.local || pipeline.agentId !== agentId || payload.skipped) return pipeline;
      if (pipeline.toolUseId ? pipeline.toolUseId !== payload.toolUseId : !isVerification(command)) return pipeline;
      return results(pipeline, exitCode ?? (event.type === "tool.failed" ? 1 : 0));
    }
    case "terminal.executed":
      // An editor reports a finished command in one event.
      return isVerification(command) ? results(fresh(command), exitCode) : pipeline;
    case "pipeline.result": {
      if (!command) return pipeline;
      const base = pipeline?.local && pipeline.command === command && pipeline.isRunning ? pipeline : { ...fresh(command), local: true };
      const next = results(base, exitCode);
      return payload.running === true ? { ...next, isRunning: true } : next;
    }
    default:
      return pipeline;
  }
}

export const CLEANLINESS = ["SPARKLING", "NORMAL", "DUSTY", "COBWEBS"] as const;
/** What a scan of the connected project found. */
export type Interior = {
  detectedStacks: string[];
  todoCount: number;
  fixmeCount: number;
  cleanlinessLevel: (typeof CLEANLINESS)[number];
};
/** Fewer than 10 leftover notes is spotless, 30 or more grows cobwebs. Without a count nothing is claimed. */
export function cleanlinessOf(todoCount?: number, fixmeCount?: number): Interior["cleanlinessLevel"] {
  if (todoCount === undefined || fixmeCount === undefined) return "NORMAL";
  const notes = todoCount + fixmeCount;
  return notes < 10 ? "SPARKLING" : notes < 30 ? "DUSTY" : "COBWEBS";
}
