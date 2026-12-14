import { useEffect, useState } from "react";
import type { WorkloadSample } from "@agent-office/core";
import type { AgentWorkload, WorkloadLevel } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

export const LEVEL_LABELS: Record<WorkloadLevel, string> = {
  idle: "Idle",
  low: "Low",
  moderate: "Moderate",
  high: "High",
  overloaded: "Overloaded",
};

const HISTORY_REFRESH_MS = 30_000;
const CHART = { width: 320, height: 70, pad: 4 };

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A horizontal workload bar with its percentage, or "Unknown" when there is nothing to show. */
export function WorkloadGauge({ workload }: { workload: AgentWorkload | undefined }) {
  if (!workload || workload.confidence === "unknown") {
    return (
      <span className="gauge unknown" data-testid="workload-gauge" title="No activity has been observed for this agent yet, so there is no workload to show.">
        <span className="gauge-bar" />
        <span>Unknown</span>
      </span>
    );
  }
  const detail = [
    `${workload.activeTaskCount} running ${workload.activeTaskCount === 1 ? "task" : "tasks"}`,
    `${workload.activeToolCount} running tool ${workload.activeToolCount === 1 ? "call" : "calls"}`,
    `${workload.pendingTaskCount} waiting`,
  ].join(", ");
  return (
    <span
      className={`gauge level-${workload.workloadLevel}`}
      data-testid="workload-gauge"
      title={`${detail}. Estimated from observed activity${workload.confidence === "estimated" ? "; some events were missing" : ""}.`}
    >
      <span className="gauge-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={workload.estimatedWorkload} aria-label="Workload">
        <span style={{ width: `${workload.estimatedWorkload}%` }} />
      </span>
      <span>{workload.estimatedWorkload}%</span>
    </span>
  );
}

function HistoryChart({ samples }: { samples: WorkloadSample[] }) {
  if (samples.length < 2) return <p className="hint">Not enough history yet. A value is recorded when the workload changes.</p>;
  const first = samples[0] as WorkloadSample;
  const last = samples.at(-1) as WorkloadSample;
  const span = Math.max(1, last.timestamp - first.timestamp);
  const { width, height, pad } = CHART;
  const x = (timestamp: number) => pad + ((timestamp - first.timestamp) / span) * (width - pad * 2);
  const y = (value: number) => height - pad - (value / 100) * (height - pad * 2);
  // The workload holds its value until the next sample, so the line is drawn as steps.
  const points = samples.flatMap((sample, index) => {
    const next = samples[index + 1];
    return next ? [`${x(sample.timestamp)},${y(sample.workload)}`, `${x(next.timestamp)},${y(sample.workload)}`] : [`${x(sample.timestamp)},${y(sample.workload)}`];
  });

  return (
    <figure className="history-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Workload over time" data-testid="workload-history">
        {[0, 50, 100].map((value) => (
          <line key={value} x1={pad} x2={width - pad} y1={y(value)} y2={y(value)} className="grid" />
        ))}
        <polyline points={points.join(" ")} />
      </svg>
      <figcaption>
        <span>{formatTime(first.timestamp)}</span>
        <span>
          {samples.length} samples, 0 to 100%
        </span>
        <span>{formatTime(last.timestamp)}</span>
      </figcaption>
    </figure>
  );
}

/** The inspector's workload section: the gauge, what it is made of, and how it changed. */
export function WorkloadSection({ agentId }: { agentId: string }) {
  const workload = useOfficeStore((state) => state.workloads.get(agentId));
  const [samples, setSamples] = useState<WorkloadSample[]>([]);
  const value = workload?.estimatedWorkload;

  useEffect(() => {
    let current = true;
    const load = () =>
      void useOfficeStore
        .getState()
        .loadWorkloadHistory(agentId)
        .then((history) => current && setSamples(history));
    load();
    const timer = setInterval(load, HISTORY_REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
    // Reload when the value changes: a new sample may have been recorded.
  }, [agentId, value]);

  const known = workload && workload.confidence !== "unknown";
  return (
    <section className="stack" data-testid="workload-section">
      <h2>Workload</h2>
      <WorkloadGauge workload={workload} />
      {known ? (
        <dl className="fields">
          <div className="field">
            <dt>Level</dt>
            <dd data-testid="workload-level">{LEVEL_LABELS[workload.workloadLevel]}</dd>
          </div>
          <div className="field">
            <dt>Running tasks</dt>
            <dd>{workload.activeTaskCount}</dd>
          </div>
          <div className="field">
            <dt>Waiting tasks</dt>
            <dd>{workload.pendingTaskCount}</dd>
          </div>
          <div className="field">
            <dt>Running tools</dt>
            <dd>{workload.activeToolCount}</dd>
          </div>
          <div className="field">
            <dt>Current task</dt>
            <dd>{workload.activeTaskCount > 0 ? `running for ${formatDuration(workload.currentTaskDurationMs)}` : "none"}</dd>
          </div>
        </dl>
      ) : (
        <p className="hint">Nothing has been observed about this agent yet, so its workload is not known.</p>
      )}
      <HistoryChart samples={samples} />
      <p className="hint">
        An estimate from observed activity: running tasks, running tool calls and waiting tasks. It does not measure
        CPU, memory, tokens or how hard the work is.
      </p>
    </section>
  );
}
