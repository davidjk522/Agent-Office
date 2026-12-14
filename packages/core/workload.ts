import type { AgentEvent, AgentWorkload, WorkloadConfig, WorkloadLevel } from "@agent-office/shared";

/** A tool call whose end was never reported stops counting after this long. */
export const STALE_TOOL_MS = 10 * 60_000;
/** Tasks of an agent that has been silent this long stop counting: their end was probably missed. */
export const STALE_AGENT_MS = 30 * 60_000;

export type WorkloadCounts = { activeTaskCount: number; activeToolCount: number; pendingTaskCount: number };

/**
 * The workload score: a transparent heuristic over what the agent is observed to be doing.
 * It is not a measurement of CPU, memory, tokens or reasoning effort, and time passing does not
 * change it.
 */
export function scoreWorkload(counts: WorkloadCounts, config: WorkloadConfig): number {
  const raw =
    counts.activeTaskCount * config.taskWeight +
    counts.activeToolCount * config.toolWeight +
    counts.pendingTaskCount * config.pendingWeight;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export function workloadLevel(score: number, thresholds: WorkloadConfig["thresholds"]): WorkloadLevel {
  if (score >= thresholds.overloaded) return "overloaded";
  if (score >= thresholds.high) return "high";
  if (score >= thresholds.moderate) return "moderate";
  if (score >= thresholds.low) return "low";
  return "idle";
}

type Tracked = {
  /** Running tasks and when each started. */
  tasks: Map<string, number>;
  /** Tasks created for the agent that have not started. */
  created: Set<string>;
  /** Running tool calls and when each started. */
  tools: Map<string, number>;
  /** Tasks the user assigned in Agent Office that the agent has not started. */
  assigned: number;
  lastEventAt: number;
  /** True once something had to be assumed (a missing id, a missing end event). */
  assumed: boolean;
};

/**
 * Derives each agent's workload from its events: which tasks and tool calls have started and
 * not ended. Nothing is counted for an agent until one of its events has been seen.
 */
export class WorkloadTracker {
  private readonly agents = new Map<string, Tracked>();
  /** Assigned-task counts of agents nothing has been observed about yet. */
  private readonly pendingOnly = new Map<string, number>();
  private anonymous = 0;

  constructor(private readonly now: () => number = Date.now) {}

  handleEvent(event: AgentEvent): void {
    const agentId = event.agentId;
    if (agentId === undefined) return;
    const tracked = this.track(agentId);
    tracked.lastEventAt = event.timestamp;
    const toolUseId = typeof event.payload.toolUseId === "string" ? event.payload.toolUseId : undefined;

    switch (event.type) {
      case "task.created":
        if (event.taskId !== undefined && !tracked.tasks.has(event.taskId)) tracked.created.add(event.taskId);
        break;
      case "task.started": {
        const id = event.taskId ?? this.anonymousId(tracked);
        tracked.created.delete(id);
        tracked.tasks.set(id, event.timestamp);
        break;
      }
      case "task.completed":
      case "task.failed":
        if (event.taskId !== undefined) {
          tracked.tasks.delete(event.taskId);
          tracked.created.delete(event.taskId);
        } else this.dropNewest(tracked, tracked.tasks);
        break;
      case "turn.completed":
        // The turn is over, so nothing it started can still be running.
        if (event.taskId !== undefined) tracked.tasks.delete(event.taskId);
        else for (const id of [...tracked.tasks.keys()]) if (id.startsWith("turn:")) tracked.tasks.delete(id);
        tracked.tools.clear();
        break;
      case "tool.started":
        tracked.tools.set(toolUseId ?? this.anonymousId(tracked), event.timestamp);
        break;
      case "tool.completed":
      case "tool.failed":
        if (toolUseId !== undefined) tracked.tools.delete(toolUseId);
        else this.dropNewest(tracked, tracked.tools);
        break;
      case "session.ended":
      case "agent.stopped":
        tracked.tasks.clear();
        tracked.created.clear();
        tracked.tools.clear();
        break;
    }
  }

  /** Tasks the user assigned to the agent that it has not started yet. */
  setAssignedPending(agentId: string, count: number): void {
    const tracked = this.agents.get(agentId);
    // An assignment alone is not an observation of the agent, so it does not start tracking it.
    if (tracked) tracked.assigned = count;
    else if (count > 0) this.pendingOnly.set(agentId, count);
    if (count === 0) this.pendingOnly.delete(agentId);
  }

  forget(agentId: string): void {
    this.agents.delete(agentId);
    this.pendingOnly.delete(agentId);
  }

  workload(agentId: string, config: WorkloadConfig): AgentWorkload {
    const now = this.now();
    const tracked = this.agents.get(agentId);
    if (!tracked) {
      return {
        agentId,
        activeTaskCount: 0,
        pendingTaskCount: this.pendingOnly.get(agentId) ?? 0,
        activeToolCount: 0,
        currentTaskDurationMs: 0,
        estimatedWorkload: 0,
        workloadLevel: "idle",
        updatedAt: now,
        confidence: "unknown",
      };
    }

    for (const [id, startedAt] of tracked.tools) {
      if (now - startedAt > STALE_TOOL_MS) {
        tracked.tools.delete(id);
        tracked.assumed = true;
      }
    }
    if (tracked.tasks.size > 0 && now - tracked.lastEventAt > STALE_AGENT_MS) {
      tracked.tasks.clear();
      tracked.tools.clear();
      tracked.assumed = true;
    }

    const counts = {
      activeTaskCount: tracked.tasks.size,
      activeToolCount: tracked.tools.size,
      pendingTaskCount: tracked.created.size + tracked.assigned,
    };
    const estimatedWorkload = scoreWorkload(counts, config);
    const oldest = Math.min(...tracked.tasks.values());
    return {
      agentId,
      ...counts,
      currentTaskDurationMs: tracked.tasks.size > 0 ? Math.max(0, now - oldest) : 0,
      estimatedWorkload,
      workloadLevel: workloadLevel(estimatedWorkload, config.thresholds),
      updatedAt: tracked.lastEventAt,
      confidence: tracked.assumed ? "estimated" : "observed",
    };
  }

  private track(agentId: string): Tracked {
    let tracked = this.agents.get(agentId);
    if (!tracked) {
      tracked = { tasks: new Map(), created: new Set(), tools: new Map(), assigned: this.pendingOnly.get(agentId) ?? 0, lastEventAt: 0, assumed: false };
      this.agents.set(agentId, tracked);
      this.pendingOnly.delete(agentId);
    }
    return tracked;
  }

  private anonymousId(tracked: Tracked): string {
    tracked.assumed = true;
    return `anonymous-${++this.anonymous}`;
  }

  /** An end event without an id is taken to end whatever started last. */
  private dropNewest(tracked: Tracked, running: Map<string, number>): void {
    const newest = [...running.keys()].at(-1);
    if (newest === undefined) return;
    running.delete(newest);
    tracked.assumed = true;
  }
}

export type TeamWorkload = {
  /** Mean workload of the agents whose workload is known; null when none is. */
  average: number | null;
  highest: AgentWorkload | null;
  overloaded: number;
  idle: number;
  unknown: number;
  /** How many agents are at each level (agents with unknown workload are not included). */
  distribution: Record<WorkloadLevel, number>;
};

export function summarizeTeamWorkload(workloads: readonly AgentWorkload[]): TeamWorkload {
  const known = workloads.filter((workload) => workload.confidence !== "unknown");
  const distribution: Record<WorkloadLevel, number> = { idle: 0, low: 0, moderate: 0, high: 0, overloaded: 0 };
  for (const workload of known) distribution[workload.workloadLevel]++;
  const highest = known.reduce<AgentWorkload | null>(
    (best, workload) => (workload.estimatedWorkload > 0 && (!best || workload.estimatedWorkload > best.estimatedWorkload) ? workload : best),
    null,
  );
  return {
    average: known.length === 0 ? null : Math.round(known.reduce((sum, workload) => sum + workload.estimatedWorkload, 0) / known.length),
    highest,
    overloaded: distribution.overloaded,
    idle: distribution.idle,
    unknown: workloads.length - known.length,
    distribution,
  };
}

export type WorkloadSample = { agentId: string; timestamp: number; workload: number; level: WorkloadLevel };

/** A change is recorded at most this often; a busy agent would otherwise fill the history. */
export const MIN_SAMPLE_GAP_MS = 15_000;

/**
 * Decides when a workload value is worth storing: when it changed (but not more often than
 * `MIN_SAMPLE_GAP_MS`), and otherwise once per sampling interval.
 */
export class WorkloadSampler {
  private readonly last = new Map<string, { at: number; workload: number }>();

  sample(workloads: readonly AgentWorkload[], now: number, intervalMs: number): WorkloadSample[] {
    const samples: WorkloadSample[] = [];
    for (const workload of workloads) {
      if (workload.confidence === "unknown") continue;
      const previous = this.last.get(workload.agentId);
      const elapsed = previous ? now - previous.at : Number.POSITIVE_INFINITY;
      const changed = !previous || previous.workload !== workload.estimatedWorkload;
      if (!(changed && elapsed >= MIN_SAMPLE_GAP_MS) && elapsed < intervalMs) continue;
      this.last.set(workload.agentId, { at: now, workload: workload.estimatedWorkload });
      samples.push({ agentId: workload.agentId, timestamp: now, workload: workload.estimatedWorkload, level: workload.workloadLevel });
    }
    return samples;
  }

  forget(agentId: string): void {
    this.last.delete(agentId);
  }
}
