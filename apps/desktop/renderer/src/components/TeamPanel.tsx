import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { classifyRole, type EngineCommand } from "@agent-office/core";
import { MAX_CONFIG_BYTES, ROOM_NAMES, type Agent } from "@agent-office/shared";
import sampleTeam from "../../../../../examples/sample-team.json";
import { activeConcept, useOfficeStore, type ActionResult } from "../store/officeStore";
import { characterPreviewUrl } from "../game/assets/placeholderAtlas";
import { ConceptSection } from "./ConceptSection";

const run = (command: EngineCommand) => useOfficeStore.getState().run(command);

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
  const concept = useOfficeStore((state) => activeConcept(state.concepts));
  const agentFloors = useOfficeStore((state) => state.agentFloors);
  const floorCount = useOfficeStore((state) => state.floors.length);
  const selectedAgentIds = useOfficeStore((state) => state.selectedAgentIds);
  const [errors, setErrors] = useState<string[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState("");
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
        {agents.length > 0 && <p className="hint">Importing replaces the team without changing project instructions.</p>}
      </section>

      {errors.length > 0 && (
        <ul className="errors" role="alert" data-testid="team-errors">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}

      <ConceptSection />

      <section className="stack">
        <div className="row spread">
          <h2>Character roster · {agents.length}</h2>
          <button type="button" className="primary" onClick={() => useOfficeStore.setState({ editor: { mode: "create" } })}>
            Add agent
          </button>
        </div>

        {agents.length === 0 && <p className="hint">No agents yet.</p>}

        <ul className="agent-list" data-testid="agent-list">
          {tree.map(({ agent, depth }) => (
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
                  <img src={characterPreviewUrl(agent.appearance.characterId, agent.appearance.color, "down", 0, agent.appearance.custom, concept)} alt="" width={32} height={48} />
                  <strong>{agent.name}</strong>
                  <span>
                    {agent.role} · {ROOM_NAMES[classifyRole(agent).category]}
                    {agent.discovered ? " · discovered" : ""}
                    {floorCount > 1 ? ` · ${agentFloors[agent.id] ?? 1}F` : ""}
                  </span>
                </button>
                <button type="button" title={`Edit ${agent.name}`} onClick={() => useOfficeStore.setState({ editor: { mode: "edit", agent } })}>
                  Edit
                </button>
                <button
                  type="button"
                  title={`Remove ${agent.name}`}
                  onClick={() => useOfficeStore.setState({ editor: { mode: "remove", agent } })}
                >
                  Remove
                </button>
              </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
