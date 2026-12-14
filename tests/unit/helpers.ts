import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Agent, AgentInput } from "@agent-office/shared";
import { parseAgentConfig } from "@agent-office/core";

export const NOW = 1_700_000_000_000;

export function loadSampleConfig(): unknown {
  const path = fileURLToPath(new URL("../../examples/sample-team.json", import.meta.url));
  return JSON.parse(readFileSync(path, "utf8"));
}

export function buildTeam(inputs: AgentInput[], existing?: readonly Agent[]): Agent[] {
  const result = parseAgentConfig({ agents: inputs }, { now: NOW, ...(existing ? { existing } : {}) });
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join("; "));
  return result.value;
}

export function sampleTeam(): Agent[] {
  return buildTeam((loadSampleConfig() as { agents: AgentInput[] }).agents);
}

const ROLES = ["Manager", "Developer", "Researcher", "Tester", "Reviewer", "Designer"];

/** A team of `count` agents: one manager, the rest spread over the other roles. */
export function teamOf(count: number): Agent[] {
  return buildTeam(
    Array.from({ length: count }, (_, index) => ({
      id: `agent-${index + 1}`,
      name: `Agent ${index + 1}`,
      role: index === 0 ? "Manager" : (ROLES[1 + ((index - 1) % (ROLES.length - 1))] ?? "Developer"),
      ...(index === 0 ? {} : { parentAgentId: "agent-1" }),
    })),
  );
}
