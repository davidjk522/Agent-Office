import { useEffect, useState } from "react";
import type { AgentStatus } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";
import { formatDuration } from "./WorkloadSection";

/** The kind of time an agent's current status adds to, matching the engine's time tracker. */
function runningBucket(status: AgentStatus): "active" | "waiting" | "idle" | null {
  if (status === "working") return "active";
  if (status === "waiting") return "waiting";
  if (status === "offline" || status === "unknown") return null;
  return "idle";
}

/** How long the agent's session has lasted and how that time divides into work, waiting and idle. */
export function TimeSection({ agentId }: { agentId: string }) {
  const metrics = useOfficeStore((state) => state.timeMetrics.get(agentId));
  const status = useOfficeStore((state) => state.agents.find((agent) => agent.id === agentId)?.status ?? "unknown");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!metrics || metrics.sessionStartedAt === undefined) {
    return (
      <section className="stack">
        <h2>Time</h2>
        <p className="hint">No session has been observed for this agent, so there is no time to report.</p>
      </section>
    );
  }

  // The engine reports durations as of its last update; time has kept running in the current state since.
  const running = Math.max(0, now - metrics.asOf);
  const bucket = runningBucket(status);
  const active = metrics.activeWorkDurationMs + (bucket === "active" ? running : 0);
  const waiting = metrics.waitingDurationMs + (bucket === "waiting" ? running : 0);
  const idle = metrics.idleDurationMs + (bucket === "idle" ? running : 0);

  return (
    <section className="stack" data-testid="time-section">
      <h2>Time</h2>
      <dl className="fields">
        <div className="field">
          <dt>Session</dt>
          <dd>
            {formatDuration(active + waiting + idle)} <span className="muted">since {formatTime(metrics.sessionStartedAt)}</span>
          </dd>
        </div>
        <div className="field">
          <dt>Working</dt>
          <dd data-testid="time-working">{formatDuration(active)}</dd>
        </div>
        <div className="field">
          <dt>Waiting</dt>
          <dd>{formatDuration(waiting)}</dd>
        </div>
        <div className="field">
          <dt>Idle</dt>
          <dd>{formatDuration(idle)}</dd>
        </div>
        {metrics.lastActivityAt !== undefined && (
          <div className="field">
            <dt>Last activity</dt>
            <dd>{formatTime(metrics.lastActivityAt)}</dd>
          </div>
        )}
      </dl>
      <p className="hint">Measured between the agent&apos;s observed status changes. Time offline is not part of a session.</p>
    </section>
  );
}
