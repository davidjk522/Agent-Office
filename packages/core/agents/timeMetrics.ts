import type { AgentStatus } from "@agent-office/shared";

/** How an agent's observed time divides up. Durations are measured between status changes. */
export type AgentTimeMetrics = {
  agentId: string;
  /** When the agent was first seen in its current session. */
  sessionStartedAt?: number;
  /** Time since the session started, excluding time spent offline. */
  totalSessionDurationMs: number;
  activeWorkDurationMs: number;
  waitingDurationMs: number;
  idleDurationMs: number;
  lastActivityAt?: number;
  /** The moment these durations were computed for; time keeps running in the current state after it. */
  asOf: number;
};

type Bucket = "active" | "waiting" | "idle" | null;
type Tracked = { sessionStartedAt: number; active: number; waiting: number; idle: number; bucket: Bucket; since: number; lastActivityAt: number };

/** Which kind of time a status is. Offline and unknown time is not part of a session. */
function bucketOf(status: AgentStatus): Bucket {
  if (status === "working") return "active";
  if (status === "waiting") return "waiting";
  if (status === "offline" || status === "unknown") return null;
  return "idle";
}

/**
 * Measures how long each agent spends working, waiting and idle, from the moments its status
 * changes. Only time between observed transitions is counted, so a session is never counted as
 * work just because it is open.
 */
export class AgentTimeTracker {
  private readonly agents = new Map<string, Tracked>();

  /** Records the agent's status at `at`. Call on every event, whether or not the status changed. */
  observe(agentId: string, status: AgentStatus, at: number): void {
    const bucket = bucketOf(status);
    let tracked = this.agents.get(agentId);
    if (!tracked) {
      if (bucket === null) return;
      tracked = { sessionStartedAt: at, active: 0, waiting: 0, idle: 0, bucket, since: at, lastActivityAt: at };
      this.agents.set(agentId, tracked);
      return;
    }

    this.settle(tracked, at);
    tracked.lastActivityAt = at;
    // Coming back from offline starts a new session.
    if (tracked.bucket === null && bucket !== null) {
      tracked.sessionStartedAt = at;
      tracked.active = tracked.waiting = tracked.idle = 0;
    }
    tracked.bucket = bucket;
    tracked.since = at;
  }

  metrics(agentId: string, now: number): AgentTimeMetrics {
    const tracked = this.agents.get(agentId);
    if (!tracked) return { agentId, totalSessionDurationMs: 0, activeWorkDurationMs: 0, waitingDurationMs: 0, idleDurationMs: 0, asOf: now };
    const running = Math.max(0, now - tracked.since);
    const active = tracked.active + (tracked.bucket === "active" ? running : 0);
    const waiting = tracked.waiting + (tracked.bucket === "waiting" ? running : 0);
    const idle = tracked.idle + (tracked.bucket === "idle" ? running : 0);
    return {
      agentId,
      sessionStartedAt: tracked.sessionStartedAt,
      totalSessionDurationMs: active + waiting + idle,
      activeWorkDurationMs: active,
      waitingDurationMs: waiting,
      idleDurationMs: idle,
      lastActivityAt: tracked.lastActivityAt,
      asOf: now,
    };
  }

  forget(agentId: string): void {
    this.agents.delete(agentId);
  }

  private settle(tracked: Tracked, at: number): void {
    const elapsed = Math.max(0, at - tracked.since);
    if (tracked.bucket !== null) tracked[tracked.bucket] += elapsed;
  }
}
