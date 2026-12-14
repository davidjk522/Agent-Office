import { useMemo } from "react";
import { summarizeTeamWorkload } from "@agent-office/core";
import { WORKLOAD_LEVELS } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { nameResolver } from "./FeedPanel";
import { LEVEL_LABELS } from "./WorkloadSection";

/** Team-wide workload: the average, who carries the most, and how the team is spread over the levels. */
export function CompanyDashboard() {
  const agents = useOfficeStore((state) => state.agents);
  const workloads = useOfficeStore((state) => state.workloads);
  const summary = useMemo(() => summarizeTeamWorkload(agents.flatMap((agent) => workloads.get(agent.id) ?? [])), [agents, workloads]);
  const nameOf = useMemo(() => nameResolver(agents), [agents]);
  const known = agents.length - summary.unknown;

  return (
    <section className="stack" data-testid="company-dashboard">
      <h2>Company workload</h2>
      {known === 0 ? (
        <p className="hint">No agent activity has been observed yet, so there is no workload to show.</p>
      ) : (
        <>
          <dl className="fields">
            <div className="field">
              <dt>Average</dt>
              <dd data-testid="average-workload">{summary.average}%</dd>
            </div>
            <div className="field">
              <dt>Highest</dt>
              <dd>
                {summary.highest ? (
                  <button type="button" className="link" onClick={() => useOfficeStore.getState().selectAgent(summary.highest?.agentId ?? null)}>
                    {nameOf(summary.highest.agentId)} at {summary.highest.estimatedWorkload}%
                  </button>
                ) : (
                  <span className="muted">Nobody is working</span>
                )}
              </dd>
            </div>
            <div className="field">
              <dt>Overloaded</dt>
              <dd data-testid="overloaded-count">{summary.overloaded}</dd>
            </div>
            <div className="field">
              <dt>Idle</dt>
              <dd>{summary.idle}</dd>
            </div>
          </dl>
          <ul className="distribution" aria-label="Agents per workload level">
            {WORKLOAD_LEVELS.map((level) => (
              <li key={level} className={`level-${level}`}>
                <span>{LEVEL_LABELS[level]}</span>
                <span className="gauge-bar">
                  <span style={{ width: `${(summary.distribution[level] / known) * 100}%` }} />
                </span>
                <span>{summary.distribution[level]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {summary.unknown > 0 && (
        <p className="hint">
          {summary.unknown} {summary.unknown === 1 ? "agent has" : "agents have"} no observed activity and {summary.unknown === 1 ? "is" : "are"} left
          out.
        </p>
      )}
    </section>
  );
}
