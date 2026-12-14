import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { classifyRole, type EngineCommand } from "@agent-office/core";
import { MAX_CONFIG_BYTES, ROOM_NAMES, type Agent } from "@agent-office/shared";
import sampleTeam from "../../../../../examples/sample-team.json";
import { useOfficeStore, type ActionResult } from "../store/officeStore";
import { AgentForm } from "./AgentForm";

const run = (command: EngineCommand) => useOfficeStore.getState().run(command);

type Editing = { mode: "add" } | { mode: "edit"; agentId: string } | null;

/** Agents in hierarchy order (parents before their reports) with their depth in the tree. */
function hierarchy(agents: readonly Agent[]): Array<{ agent: Agent; depth: number }> {
  const ids = new Set(agents.map((agent) => agent.id));
  const children = new Map<string | undefined, Agent[]>();
  for (const agent of agents) {
    const parent = agent.parentAgentId !== undefined && ids.has(agent.parentAgentId) ? agent.parentAgentId : undefined;
    children.set(parent, [...(children.get(parent) ?? []), agent]);
  }
  const ordered: Array<{ agent: Agent; depth: number }> = [];
  const visit = (parent: string | undefined, depth: number) => {
    for (const agent of children.get(parent) ?? []) {
      ordered.push({ agent, depth });
      visit(agent.id, depth + 1);
    }
  };
  visit(undefined, 0);
  return ordered;
}

export function TeamPanel() {
  const agents = useOfficeStore((state) => state.agents);
  const selectedAgentIds = useOfficeStore((state) => state.selectedAgentIds);
  const [errors, setErrors] = useState<string[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [editing, setEditing] = useState<Editing>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const tree = useMemo(() => hierarchy(agents), [agents]);

  const report = (result: ActionResult): boolean => {
    setErrors(result.ok ? [] : result.errors);
    return result.ok;
  };

  const importText = async (text: string): Promise<boolean> => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      setErrors([`This is not valid JSON: ${error instanceof Error ? error.message : String(error)}`]);
      return false;
    }
    return report(await run({ type: "importConfig", raw }));
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_CONFIG_BYTES) {
      setErrors([`"${file.name}" is too large to be an agent configuration.`]);
      return;
    }
    await importText(await file.text());
  };

  const editedAgent = editing?.mode === "edit" ? agents.find((agent) => agent.id === editing.agentId) : undefined;

  return (
    <div className="stack">
      <section className="stack">
        <h2>Import team</h2>
        <div className="row">
          <button type="button" onClick={() => fileInput.current?.click()}>
            JSON file…
          </button>
          <button type="button" onClick={() => setPasteOpen((open) => !open)}>
            Paste JSON
          </button>
          <button type="button" onClick={() => void run({ type: "importConfig", raw: sampleTeam }).then(report)}>
            Sample team
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="config-file-input"
            onChange={(event) => void importFile(event)}
          />
        </div>
        {pasteOpen && (
          <div className="stack">
            <textarea
              rows={8}
              spellCheck={false}
              placeholder='{ "agents": [ { "id": "coder", "name": "Coding Agent", "role": "Developer" } ] }'
              aria-label="Agent configuration JSON"
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={pasted.trim() === ""}
                onClick={() => {
                  void importText(pasted).then((imported) => {
                    if (!imported) return;
                    setPasted("");
                    setPasteOpen(false);
                  });
                }}
              >
                Import
              </button>
            </div>
          </div>
        )}
        {agents.length > 0 && <p className="hint">Importing replaces the current team.</p>}
      </section>

      {errors.length > 0 && (
        <ul className="errors" role="alert" data-testid="team-errors">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}

      <section className="stack">
        <div className="row spread">
          <h2>Agents</h2>
          <button type="button" onClick={() => setEditing({ mode: "add" })}>
            Add agent
          </button>
        </div>

        {editing?.mode === "add" && (
          <AgentForm
            agents={agents}
            onCancel={() => setEditing(null)}
            onSubmit={async (input) => {
              const result = await run({ type: "saveAgent", input });
              if (result.ok) setEditing(null);
              return result;
            }}
          />
        )}

        {agents.length === 0 && editing === null && <p className="hint">No agents yet.</p>}

        <ul className="agent-list" data-testid="agent-list">
          {tree.map(({ agent, depth }) =>
            editedAgent?.id === agent.id ? (
              <li key={agent.id}>
                <AgentForm
                  agents={agents}
                  agent={agent}
                  onCancel={() => setEditing(null)}
                  onSubmit={async (input) => {
                    const result = await run({ type: "saveAgent", input, originalId: agent.id });
                    if (result.ok) setEditing(null);
                    return result;
                  }}
                />
              </li>
            ) : (
              <li
                key={agent.id}
                className={selectedAgentIds.includes(agent.id) ? "agent selected" : "agent"}
                style={{ marginLeft: depth * 14 }}
                data-agent-id={agent.id}
              >
                <button
                  type="button"
                  className="agent-main"
                  title="Shift-click to select several"
                  onClick={(event) => useOfficeStore.getState().selectAgent(agent.id, event.shiftKey || event.ctrlKey || event.metaKey)}
                >
                  <strong>{agent.name}</strong>
                  <span>
                    {agent.role} · {ROOM_NAMES[classifyRole(agent).category]}
                    {agent.discovered ? " · discovered" : ""}
                  </span>
                </button>
                <button type="button" title={`Edit ${agent.name}`} onClick={() => setEditing({ mode: "edit", agentId: agent.id })}>
                  Edit
                </button>
                <button
                  type="button"
                  title={`Remove ${agent.name}`}
                  onClick={() => void run({ type: "removeAgent", agentId: agent.id }).then(report)}
                >
                  Remove
                </button>
              </li>
            ),
          )}
        </ul>
      </section>
    </div>
  );
}
