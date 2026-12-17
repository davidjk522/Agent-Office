import { useState } from "react";
import { replay } from "../game/replay";
import { simulation } from "../game/simulation";
import type { AgentEvent } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

const SPEEDS = [1, 2, 4, 5, 16, 60];

/** Transport controls shown over the office while a recorded history is being replayed. */
export function ReplayBar() {
  const status = useOfficeStore((state) => state.replay);
  const capsule = useOfficeStore((state) => state.capsule);
  const [compare, setCompare] = useState(false);
  if (!status) return null;
  const span = Math.max(1, status.to - status.from);
  const jump = async (event: AgentEvent) => {
    try {
      const snapshot = await window.agentOffice!.capsule(event.timestamp, event.gitCommitHash);
      if (!replay.commits.includes(event)) return;
      if (!snapshot) throw new Error("No retained snapshot for that commit.");
      useOfficeStore.setState({ capsule: snapshot });
      replay.restore(snapshot, event);
      setCompare(true);
    } catch (error) { useOfficeStore.setState({ notice: String(error) }); }
  };
  const seek = (fraction: number) => {
    if (capsule) {
      const { office, floorAgents: agents } = useOfficeStore.getState();
      useOfficeStore.setState({ capsule: null });
      simulation.sync(office, agents);
    }
    replay.seek(fraction);
  };

  return (
    <div className="replay-bar" role="region" aria-label="Replay" data-testid="replay-bar">
      <strong className="badge">Replay</strong>
      <button type="button" onClick={() => {
        if (capsule && status.played === status.total) seek(0);
        replay.setPlaying(!status.playing);
      }}>
        {status.playing ? "Pause" : "Play"}
      </button>
      <div className="scrubber">
      {replay.commits.map((event) => (
        <button key={event.id} className="commit-pin" title={`${event.payload.branch ?? ""} ${event.gitCommitHash}`}
          aria-label={`Commit ${event.gitCommitHash?.slice(0, 8)}`}
          style={{left: `${100 * (event.timestamp - status.from) / span}%`}} onClick={() => void jump(event)}>◆</button>
      ))}
      <input
        type="range"
        aria-label="Position"
        min={0}
        max={1000}
        value={Math.round(((status.time - status.from) / span) * 1000)}
        onChange={(event) => seek(Number(event.target.value) / 1000)}
      />
      </div>
      {capsule && <button onClick={() => setCompare(!compare)}>Compare</button>}
      {capsule && compare && <section className="capsule-compare" data-testid="capsule-compare">
        <h2>CLAUDE.md · {capsule.branch}</h2><h2>Diff · {capsule.commit?.slice(0, 8)}</h2>
        <pre>{capsule.markdown ?? "Not recorded"}</pre><pre>{capsule.diff ?? "Not recorded"}</pre>
      </section>}
      <span className="replay-time" data-testid="replay-progress">
        {formatTime(status.time)} · {status.played}/{status.total}
      </span>
      <select aria-label="Speed" value={status.speed} onChange={(event) => replay.setSpeed(Number(event.target.value))}>
        {SPEEDS.map((speed) => (
          <option key={speed} value={speed}>
            {speed}×
          </option>
        ))}
      </select>
      <button type="button" onClick={() => useOfficeStore.getState().stopReplay()}>
        Back to live
      </button>
    </div>
  );
}
