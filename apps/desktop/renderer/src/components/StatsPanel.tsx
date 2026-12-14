import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentStats, StatsReport } from "@agent-office/core";
import { useOfficeStore } from "../store/officeStore";
import { CompanyDashboard } from "./CompanyDashboard";
import { nameResolver } from "./FeedPanel";

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const count = (value: number, singular: string, plural = `${singular}s`) => `${value} ${value === 1 ? singular : plural}`;

function AgentCard({ stats, name }: { stats: AgentStats; name: string }) {
  const tasks = [
    stats.tasksStarted > 0 ? `${stats.tasksStarted} started` : "",
    stats.tasksCompleted > 0 ? `${stats.tasksCompleted} completed` : "",
    stats.tasksFailed > 0 ? `${stats.tasksFailed} failed` : "",
  ].filter(Boolean);

  return (
    <li className="stat-card" data-agent-id={stats.agentId}>
      <button type="button" className="link" onClick={() => useOfficeStore.getState().selectAgent(stats.agentId)}>
        {name}
      </button>
      <dl>
        <div>
          <dt>Events</dt>
          <dd>{stats.events}</dd>
        </div>
        <div>
          <dt>Tool calls</dt>
          <dd>
            {stats.toolCalls}
            {stats.toolFailures > 0 && <span className="bad"> ({stats.toolFailures} failed)</span>}
          </dd>
        </div>
        <div>
          <dt>Tasks</dt>
          <dd>{tasks.length > 0 ? tasks.join(", ") : "none"}</dd>
        </div>
        <div>
          <dt>Files edited</dt>
          <dd>{stats.filesEdited}</dd>
        </div>
        <div>
          <dt>Delegations</dt>
          <dd>{stats.delegationsSent}</dd>
        </div>
        <div>
          <dt title="Sum of pauses shorter than a minute between this agent's events">Active (est.)</dt>
          <dd>{duration(stats.activeMs)}</dd>
        </div>
        {stats.topTools.length > 0 && (
          <div>
            <dt>Most used</dt>
            <dd>{stats.topTools.map((tool) => `${tool.name} ×${tool.count}`).join(", ")}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}

/** Per-agent numbers computed from the stored event history. */
export function StatsPanel() {
  const agents = useOfficeStore((state) => state.agents);
  const [report, setReport] = useState<StatsReport | null>(null);
  const nameOf = useMemo(() => nameResolver(agents), [agents]);
  const refresh = useCallback(async () => setReport(await useOfficeStore.getState().loadStats()), []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!report) return <p className="hint">Loading…</p>;

  return (
    <div className="stack" data-testid="stats">
      <CompanyDashboard />
      <section className="stack">
        <div className="row spread">
          <h2>Statistics</h2>
          <button type="button" onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
        {report.totalEvents === 0 ? (
          <p className="hint">No events are stored yet.</p>
        ) : (
          <p data-testid="stats-summary">
            {count(report.totalEvents, "stored event")} from {count(report.agents.length, "agent")}
            {report.from !== null && report.to !== null ? `, covering ${duration(report.to - report.from)}` : ""}.
          </p>
        )}
        {(report.unattributedEvents > 0 || report.simulatedEvents > 0) && (
          <p className="hint">
            {report.unattributedEvents > 0 && `${count(report.unattributedEvents, "event")} could not be attributed to an agent. `}
            {report.simulatedEvents > 0 && `${count(report.simulatedEvents, "event")} came from the mock generator and are included below.`}
          </p>
        )}
      </section>
      <ul className="stat-list">
        {report.agents.map((stats) => (
          <AgentCard key={stats.agentId} stats={stats} name={nameOf(stats.agentId)} />
        ))}
      </ul>
    </div>
  );
}
