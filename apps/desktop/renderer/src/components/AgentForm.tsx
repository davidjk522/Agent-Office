import { useState, type FormEvent } from "react";
import type { Agent, AgentInput } from "@agent-office/shared";
import type { ActionResult } from "../store/officeStore";

type Props = {
  agents: readonly Agent[];
  /** The agent being edited; omit to add a new one. */
  agent?: Agent;
  onSubmit(input: AgentInput): Promise<ActionResult>;
  onCancel(): void;
};

const splitList = (text: string, separator: RegExp) =>
  text
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);

export function AgentForm({ agents, agent, onSubmit, onCancel }: Props) {
  const [id, setId] = useState(agent?.id ?? "");
  const [name, setName] = useState(agent?.name ?? "");
  const [role, setRole] = useState(agent?.role ?? "");
  const [parentAgentId, setParentAgentId] = useState(agent?.parentAgentId ?? "");
  const [responsibilities, setResponsibilities] = useState(agent?.responsibilities.join("\n") ?? "");
  const [tools, setTools] = useState(agent?.tools.join(", ") ?? "");
  const [errors, setErrors] = useState<string[]>([]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const result = await onSubmit({
      id,
      name,
      role,
      source: agent?.source ?? "custom",
      parentAgentId: parentAgentId === "" ? null : parentAgentId,
      responsibilities: splitList(responsibilities, /\n/),
      tools: splitList(tools, /[,\n]/),
    });
    setErrors(result.ok ? [] : result.errors);
  };

  return (
    <form className="agent-form stack" onSubmit={(event) => void submit(event)} data-testid="agent-form">
      <label>
        Id
        <input value={id} disabled={agent !== undefined} placeholder="coder-2" onChange={(event) => setId(event.target.value)} />
      </label>
      <label>
        Name
        <input value={name} placeholder="Coding Agent" onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        Role
        <input value={role} placeholder="Developer" onChange={(event) => setRole(event.target.value)} />
      </label>
      <label>
        Reports to
        <select value={parentAgentId} onChange={(event) => setParentAgentId(event.target.value)}>
          <option value="">Nobody</option>
          {agents
            .filter((candidate) => candidate.id !== agent?.id)
            .map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Responsibilities (one per line)
        <textarea rows={3} value={responsibilities} onChange={(event) => setResponsibilities(event.target.value)} />
      </label>
      <label>
        Tools (comma separated)
        <input value={tools} placeholder="Read, Edit, Bash" onChange={(event) => setTools(event.target.value)} />
      </label>
      {errors.length > 0 && (
        <ul className="errors" role="alert">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      <div className="row">
        <button type="submit" className="primary">
          {agent ? "Save agent" : "Add agent"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
