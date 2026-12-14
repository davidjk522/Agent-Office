import { replay } from "../game/replay";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

const SPEEDS = [1, 4, 16, 60];

/** Transport controls shown over the office while a recorded history is being replayed. */
export function ReplayBar() {
  const status = useOfficeStore((state) => state.replay);
  if (!status) return null;
  const span = Math.max(1, status.to - status.from);

  return (
    <div className="replay-bar" role="region" aria-label="Replay" data-testid="replay-bar">
      <strong className="badge">Replay</strong>
      <button type="button" onClick={() => replay.setPlaying(!status.playing)}>
        {status.playing ? "Pause" : "Play"}
      </button>
      <input
        type="range"
        aria-label="Position"
        min={0}
        max={1000}
        value={Math.round(((status.time - status.from) / span) * 1000)}
        onChange={(event) => replay.seek(Number(event.target.value) / 1000)}
      />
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
