import { useEffect, useState } from "react";
import type { MockTrigger } from "@agent-office/core";
import type { ClaudeStatus } from "../../../electron/ipc/channels";
import { EnvironmentSettings } from "./environment/EnvironmentSettings";
import { ProjectSettings } from "./Interactions";
import { BriefingSettings } from "./Briefing";
import { BuildingSettings } from "./Elevator";
import { AmbientControls } from "../ambient/Ambient";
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

/** The local event server and the Claude Code hooks. */
function IntegrationSection() {
  const server = useOfficeStore((state) => state.server);
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (action: "status" | "install" | "uninstall") => {
    setBusy(true);
    setClaude(await useOfficeStore.getState().claude(action));
    setBusy(false);
  };
  useEffect(() => {
    void act("status");
  }, []);

  return (
    <>
      <section className="stack">
        <h2>Event server</h2>
        {server?.running ? (
          <p data-testid="server-status">Listening on 127.0.0.1:{server.port}, this computer only.</p>
        ) : (
          <p className="errors" data-testid="server-status">
            Not running{server?.error ? `: ${server.error}` : "."} Integrations cannot deliver events.
          </p>
        )}
        <p className="hint">
          Integrations find the port and access token in {server?.connectionFile ?? "the connection file"}.
        </p>
      </section>

      <section className="stack">
        <h2>Claude Code</h2>
        <p data-testid="claude-status">
          {claude === null
            ? "Checking…"
            : claude.installed
              ? "Hooks are installed. New Claude Code sessions appear in the office."
              : claude.registeredEvents.length > 0
                ? "Hooks are partly installed. Install again to repair them."
                : "Hooks are not installed."}
        </p>
        <div className="row">
          <button type="button" className="primary" disabled={busy} onClick={() => void act("install")}>
            {claude?.installed ? "Reinstall hooks" : "Install hooks"}
          </button>
          <button
            type="button"
            disabled={busy || !claude || claude.registeredEvents.length === 0}
            onClick={() => void act("uninstall")}
          >
            Remove hooks
          </button>
        </div>
        {claude?.message && <p className="hint">{claude.message}</p>}
        {claude?.error && <p className="errors">{claude.error}</p>}
        <p className="hint">
          Adds Agent Office entries to {claude?.settingsPath ?? "your Claude Code settings"} and leaves your other hooks
          alone. The hook only reports what happens (tool names, file paths, commands); it never sends prompt text or
          file contents and cannot block or change what Claude Code does. Requires Node.js on your PATH.
        </p>
      </section>

      <section className="stack">
        <h2>VS Code and Copilot</h2>
        <p className="hint">
          The Agent Office extension (apps/vscode-extension) reports file edits and saves, terminal activity and
          diagnostics. VS Code does not say who made a change, so these appear as Unattributed; nothing about
          Copilot&apos;s internal activity is available or invented.
        </p>
        <p className="hint">
          Agents that call the Agent Office MCP tools (reportTaskStarted, reportTaskCompleted, reportDelegation) report
          their own work, and those events are attributed to the agent id they give.
        </p>
      </section>
    </>
  );
}

/** What is stored, and for how long. */
function PrivacySection() {
  const settings = useOfficeStore((state) => state.settings);
  const [cleared, setCleared] = useState(false);
  const update = (change: Partial<typeof settings>) =>
    void useOfficeStore.getState().run({ type: "updateSettings", settings: change });
  const bounded = (value: string, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(Number(value)) || min));

  return (
    <section className="stack">
      <h2>Privacy and history</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.storeEventDetails}
          onChange={(event) => update({ storeEventDetails: event.target.checked })}
        />
        Store event details (file paths, commands, messages)
      </label>
      <p className="hint">
        Event text and diffs are filtered for common credentials. Connected projects also save the full, unredacted
        CLAUDE.md locally. Turn this off to omit text and diffs from new history. Office layouts, project paths,
        Git revisions and usage metrics are still saved.
      </p>
      <label className="inline-field">
        Keep events for
        <input
          type="number"
          min={1}
          max={365}
          value={settings.retentionDays}
          onChange={(event) => update({ retentionDays: bounded(event.target.value, 1, 365) })}
        />
        days
      </label>
      <label className="inline-field">
        Remove finished discovered agents after
        <input
          type="number"
          min={10}
          max={86400}
          value={settings.discoveredAgentTtlSeconds}
          onChange={(event) => update({ discoveredAgentTtlSeconds: bounded(event.target.value, 10, 86400) })}
        />
        seconds
      </label>
      <div className="row">
        <button
          type="button"
          onClick={() =>
            void useOfficeStore
              .getState()
              .run({ type: "clearEvents" })
              .then((result) => {
                setCleared(result.ok);
                if (result.ok) useOfficeStore.setState({ events: [] });
              })
          }
        >
          Delete stored event history
        </button>
        {cleared && <span className="hint">Deleted.</span>}
      </div>
    </section>
  );
}

/** The numbers behind the workload gauge. */
function WorkloadSettings() {
  const config = useOfficeStore((state) => state.settings.workload);
  const save = (change: Partial<typeof config>) =>
    void useOfficeStore.getState().run({ type: "updateSettings", settings: { workload: { ...config, ...change } } });
  const percent = (value: string) => Math.min(100, Math.max(0, Math.round(Number(value)) || 0));
  const weight = (key: "taskWeight" | "toolWeight" | "pendingWeight", label: string) => (
    <label className="inline-field">
      {label}
      <input type="number" min={0} max={100} aria-label={label} value={config[key]} onChange={(event) => save({ [key]: percent(event.target.value) })} />
    </label>
  );
  const threshold = (key: keyof typeof config.thresholds, label: string) => (
    <label className="inline-field">
      {label} from
      <input
        type="number"
        min={0}
        max={100}
        aria-label={`${label} threshold`}
        value={config.thresholds[key]}
        onChange={(event) => save({ thresholds: { ...config.thresholds, [key]: percent(event.target.value) } })}
      />
      %
    </label>
  );

  return (
    <section className="stack">
      <h2>Workload scoring</h2>
      <p className="hint">
        Workload = running tasks x task points + running tool calls x tool points + waiting tasks x waiting points,
        capped at 100. It is an estimate from observed activity, not a measurement of CPU, memory or tokens.
      </p>
      {weight("taskWeight", "Points per running task")}
      {weight("toolWeight", "Points per running tool call")}
      {weight("pendingWeight", "Points per waiting task")}
      {threshold("low", "Low")}
      {threshold("moderate", "Moderate")}
      {threshold("high", "High")}
      {threshold("overloaded", "Overloaded")}
      <label className="inline-field">
        Record history at least every
        <input
          type="number"
          min={15}
          max={3600}
          value={config.sampleIntervalSeconds}
          onChange={(event) => save({ sampleIntervalSeconds: Math.min(3600, Math.max(15, Math.round(Number(event.target.value)) || 15)) })}
        />
        seconds
      </label>
    </section>
  );
}

export function SetupPanel() {
  return (
    <div className="stack">
      <IntegrationSection />
      <BuildingSettings />
      <ProjectSettings />
      <BriefingSettings />
      <EnvironmentSettings />
      <AmbientControls />
      <MockSection />
      <WorkloadSettings />
      <PrivacySection />
    </div>
  );
}
