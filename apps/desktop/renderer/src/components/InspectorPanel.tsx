import type { ReactNode } from "react";
import { useOfficeStore } from "../store/officeStore";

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
  const selectedAgentId = useOfficeStore((state) => state.selectedAgentId);
  const agent = agents.find((candidate) => candidate.id === selectedAgentId);

  if (!agent) return <p className="hint">Click a character in the office to inspect it.</p>;

  const parent = agents.find((candidate) => candidate.id === agent.parentAgentId);
  const reports = agents.filter((candidate) => candidate.parentAgentId === agent.id);
  const room = office?.rooms.find((candidate) => candidate.assignedAgentIds.includes(agent.id));
  const link = (id: string, name: string) => (
    <button key={id} type="button" className="link" onClick={() => useOfficeStore.getState().selectAgent(id)}>
      {name}
    </button>
  );

  return (
    <div className="stack" data-testid="inspector">
      <div>
        <h2>{agent.name}</h2>
        <p className="muted">
          {agent.role} · {agent.id}
        </p>
      </div>
      <dl className="fields">
        <Field label="Status">
          <span className={`status status-${agent.status}`}>{agent.status}</span>
        </Field>
        <Field label="Current task">
          {agent.currentTaskId ?? <span className="muted">None</span>}
        </Field>
        <Field label="Room">{room?.name ?? <span className="muted">Unassigned</span>}</Field>
        <Field label="Source">{agent.source}</Field>
        <Field label="Reports to">{parent ? link(parent.id, parent.name) : <span className="muted">Nobody</span>}</Field>
        <Field label="Direct reports">
          {reports.length === 0 ? (
            <span className="muted">None</span>
          ) : (
            <span className="chips">{reports.map((report) => link(report.id, report.name))}</span>
          )}
        </Field>
        <Field label="Responsibilities">
          <Chips items={agent.responsibilities} empty="None listed" />
        </Field>
        <Field label="Tools">
          <Chips items={agent.tools} empty="None listed" />
        </Field>
      </dl>
      <p className="hint">
        No session or events have been observed for this agent. Live activity arrives with the event integrations.
      </p>
    </div>
  );
}
