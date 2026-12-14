import type { MockTrigger } from "@agent-office/core";
import { useOfficeStore } from "../store/officeStore";

const TRIGGERS: ReadonlyArray<readonly [MockTrigger, string]> = [
  ["task.started", "Start task"],
  ["tool.read", "Read"],
  ["tool.edit", "Edit"],
  ["tool.bash", "Run command"],
  ["tool.search", "Search"],
  ["tool.failed", "Tool fails"],
  ["waiting", "Wait"],
  ["task.completed", "Complete task"],
  ["task.failed", "Fail task"],
  ["delegation", "Delegate"],
  ["meeting", "Call meeting"],
];

/** Simulated activity, for trying the office without a connected integration. */
export function MockSection() {
  const agents = useOfficeStore((state) => state.agents);
  const selectedAgentId = useOfficeStore((state) => state.selectedAgentId);
  const running = useOfficeStore((state) => state.mockRunning);
  const selected = agents.find((agent) => agent.id === selectedAgentId);
  const { mock } = useOfficeStore.getState();

  return (
    <section className="stack">
      <h2>Mock activity</h2>
      <p className="hint">
        Simulated events drive the office the same way real ones do. They are marked “sim” in the feed.
      </p>
      <div className="row">
        <button
          type="button"
          className={running ? "" : "primary"}
          disabled={agents.length === 0}
          onClick={() => void mock({ action: running ? "stop" : "start" })}
        >
          {running ? "Stop mock activity" : "Start mock activity"}
        </button>
      </div>
      {selected ? (
        <>
          <p className="hint">Trigger one event for {selected.name}:</p>
          <div className="row" data-testid="mock-triggers">
            {TRIGGERS.map(([trigger, label]) => (
              <button key={trigger} type="button" onClick={() => void mock({ action: "trigger", trigger, agentId: selected.id })}>
                {label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="hint">Select an agent to trigger single events for it.</p>
      )}
    </section>
  );
}

export function SetupPanel() {
  return (
    <div className="stack">
      <MockSection />
    </div>
  );
}
