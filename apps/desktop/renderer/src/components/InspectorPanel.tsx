import { useMemo, type ReactNode } from "react";
import { useOfficeStore } from "../store/officeStore";
import { AgentCommands } from "./AgentCommands";
import { ClaudePanel } from "./ClaudePanel";
import { FloorSelect } from "./Elevator";
import { TimeSection } from "./TimeSection";
import { WorkloadSection } from "./WorkloadSection";
import { EventRow, formatTime, nameResolver } from "./FeedPanel";

const RECENT_EVENTS = 8;
const CONNECTION_LABELS = {
  delegates: "delegates to",
  communicates: "talks to",
  collaborates: "works with",
  reports_to: "reports to",
} as const;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const Chips = ({ items, empty }: { items: readonly string[]; empty: string }) =>
  items.length === 0 ? (
    <span className="muted">{empty}</span>
  ) : (
    <span className="chips">
      {items.map((item) => (
        <span key={item} className="chip">
          {item}
        </span>
      ))}
    </span>
  );

export function InspectorPanel() {
  const agents = useOfficeStore((state) => state.agents);
  const office = useOfficeStore((state) => state.office);
  const events = useOfficeStore((state) => state.events);
  const tasks = useOfficeStore((state) => state.tasks);
  const sessions = useOfficeStore((state) => state.sessions);
  const connections = useOfficeStore((state) => state.connections);
  const selectedAgentId = useOfficeStore((state) => state.selectedAgentId);
  const nameOf = useMemo(() => nameResolver(agents), [agents]);
  const agent = agents.find((candidate) => candidate.id === selectedAgentId);

  const recent = useMemo(
    () =>
      events
        .filter((event) => event.agentId === selectedAgentId)
        .slice(-RECENT_EVENTS)
        .reverse(),
    [events, selectedAgentId],
  );

  if (!agent) return <p className="hint">Click a character in the office to inspect it.</p>;

  const parent = agents.find((candidate) => candidate.id === agent.parentAgentId);
  const reports = agents.filter((candidate) => candidate.parentAgentId === agent.id);
  const room = office?.rooms.find((candidate) => candidate.assignedAgentIds.includes(agent.id));
  const task = tasks.find((candidate) => candidate.id === agent.currentTaskId);
  const agentSessions = sessions.filter((session) => session.agentId === agent.id).slice(-3).reverse();
  const runtime = connections
    .filter((connection) => connection.fromAgentId === agent.id || connection.toAgentId === agent.id)
    .sort((a, b) => (b.lastInteractionAt ?? 0) - (a.lastInteractionAt ?? 0));
  const link = (id: string) => (
    <button key={id} type="button" className="link" onClick={() => useOfficeStore.getState().selectAgent(id)}>
      {nameOf(id)}
    </button>
  );

  return (
    <div className="stack" data-testid="inspector">
      <div className="row spread">
        <h2>{agent.name}</h2>
        <button type="button" onClick={() => useOfficeStore.setState({ editor: { mode: "edit", agent } })}>Edit character</button>
        <button type="button" onClick={() => useOfficeStore.setState({ interaction: { kind: "agent", agentId: agent.id } })}>Inspect desk</button>
        <p className="muted">
          {agent.role} · {agent.id}
          {agent.discovered ? " · discovered from activity" : ""}
        </p>
      </div>
      <dl className="fields">
        {agent.jobDescription && <Field label="Mission"><span className="mission">{agent.jobDescription}</span></Field>}
        <Field label="Status">
          <span className={`status status-${agent.status}`} data-testid="agent-status">
            {agent.status}
          </span>
        </Field>
        <Field label="Current task">
          {agent.currentTaskId ? (task?.title ?? agent.currentTaskId) : <span className="muted">None</span>}
        </Field>
        <Field label="Room">{room?.name ?? <span className="muted">Unassigned</span>}</Field>
        <Field label="Floor"><FloorSelect agentId={agent.id} /></Field>
        <Field label="Source">{agent.source}</Field>
        <Field label="Reports to">{parent ? link(parent.id) : <span className="muted">Nobody</span>}</Field>
        <Field label="Direct reports">
          {reports.length === 0 ? (
            <span className="muted">None</span>
          ) : (
            <span className="chips">{reports.map((report) => link(report.id))}</span>
          )}
        </Field>
        <Field label="Responsibilities">
          <Chips items={agent.responsibilities} empty="None listed" />
        </Field>
        <Field label="Tools">
          <Chips items={agent.tools} empty="None listed" />
        </Field>
      </dl>

      <ClaudePanel agentId={agent.id} />

      <WorkloadSection agentId={agent.id} />

      <TimeSection agentId={agent.id} />

      <AgentCommands agentId={agent.id} />

      <section className="stack">
        <h2>Connected agents</h2>
        {runtime.length === 0 ? (
          <p className="hint">No runtime interaction observed yet.</p>
        ) : (
          <ul className="plain-list">
            {runtime.map((connection) => (
              <li key={connection.id}>
                {link(connection.fromAgentId)} {CONNECTION_LABELS[connection.type]} {link(connection.toAgentId)}
                <span className="muted">
                  {" "}
                  ×{connection.interactionCount ?? 1}
                  {connection.lastInteractionAt ? `, last ${formatTime(connection.lastInteractionAt)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack">
        <h2>Sessions</h2>
        {agentSessions.length === 0 ? (
          <p className="hint">No session observed for this agent.</p>
        ) : (
          <ul className="plain-list">
            {agentSessions.map((session) => (
              <li key={session.id}>
                <span className="chip">{session.status}</span> {session.sourceSessionId.slice(0, 12)}
                <span className="muted">
                  {" "}
                  since {formatTime(session.startedAt)}
                  {session.workspacePath ? ` · ${session.workspacePath}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack">
        <h2>Recent events</h2>
        {recent.length === 0 ? (
          <p className="hint">No events observed for this agent.</p>
        ) : (
          <ol className="event-list compact">
            {recent.map((event) => (
              <EventRow key={event.id} event={event} nameOf={nameOf} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
