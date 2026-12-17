import { useEffect, useState } from "react";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";
import { formatDuration } from "./WorkloadSection";

const MEASURES = [
  ["cpuPercent", "CPU"],
  ["gpuUtilizationPercent", "GPU"],
  ["gpuVramPercent", "VRAM"],
] as const;

/**
 * What the server rack stands for: how busy this computer is, and the long run (training,
 * benchmark, build or test) in progress or seen last. Content only; it goes inside a dialog.
 */
export function RackDialog() {
  const rack = useOfficeStore((state) => state.rack);
  const by = useOfficeStore((state) => state.agents.find((agent) => agent.id === state.rack.agentId)?.name) ?? rack.agentId;
  const running = rack.isTrainingOrBenchmarking;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const seen = rack.startedAt !== undefined;
  const who = by ? ` · by ${by}` : rack.origin === "telemetry" ? " · reported without an agent" : "";
  const percent = rack.progressPercent;

  return (
    <>
      <h2>Server rack</h2>
      <div className="stack" data-testid="rack-hardware">
        {MEASURES.map(([key, label]) => {
          const value = rack[key];
          return (
            <span key={key} className={value === undefined ? "gauge unknown" : "gauge"}>
              <strong className="rack-measure">{label}</strong>
              <span className="gauge-bar" role="meter" aria-label={`${label} use`} aria-valuemin={0} aria-valuemax={100} {...(value !== undefined ? { "aria-valuenow": value } : {})}>
                {value !== undefined && <span style={{ width: `${value}%` }} />}
              </span>
              <span className="rack-value">{value === undefined ? "not measured" : `${Math.round(value)}%`}</span>
            </span>
          );
        })}
      </div>

      <h2>{running ? "Run in progress" : seen ? "Last run" : "Long runs"}</h2>
      {!seen ? (
        <p className="hint" data-testid="rack-run">
          No training, benchmark, build or test run has been seen yet. When an agent starts one, it appears here.
        </p>
      ) : (
        <>
          <pre>{rack.command ?? "The command was not reported."}</pre>
          <p data-testid="rack-run">
            {running
              ? `Running for ${formatDuration(Math.max(0, now - (rack.startedAt ?? now)))}, since ${formatTime(rack.startedAt ?? now)}`
              : `Started at ${formatTime(rack.startedAt ?? now)}${rack.endedAt !== undefined ? ` · ended at ${formatTime(rack.endedAt)}` : ""}${
                  rack.failed === true ? " · failed" : rack.failed === false ? " · finished" : ""
                }`}
            {who}
          </p>
          <span className={percent === undefined ? "gauge unknown" : "gauge"} data-testid="rack-progress">
            <strong className="rack-measure">Progress</strong>
            <span className="gauge-bar" role="meter" aria-label="Run progress" aria-valuemin={0} aria-valuemax={100} {...(percent !== undefined ? { "aria-valuenow": percent } : {})}>
              {percent !== undefined && <span style={{ width: `${percent}%` }} />}
            </span>
            <span className="rack-value">{percent === undefined ? "not reported" : `${Math.round(percent)}%`}</span>
          </span>
          <p data-testid="rack-metrics">{rack.liveMetricLabel ?? "The run has not reported any metrics."}</p>
        </>
      )}
      <p className="hint">
        CPU, GPU and VRAM use are measured on this computer every few seconds (GPU and VRAM through nvidia-smi, when it is
        installed); progress and metrics are read from the run&apos;s own output or from what the agent reports, and are
        never estimated.
      </p>
    </>
  );
}
