import type { Agent } from "@agent-office/shared";
import type { Issue } from "../issues";

/** Checks ids and the parent/child hierarchy. Returns an empty list when the team is valid. */
export function validateAgentRelationships(agents: readonly Agent[]): Issue[] {
  const issues: Issue[] = [];
  const byId = new Map<string, Agent>();

  for (const agent of agents) {
    if (byId.has(agent.id)) {
      issues.push({
        severity: "error",
        code: "duplicate-id",
        message: `Agent id "${agent.id}" is used more than once.`,
        agentId: agent.id,
      });
      continue;
    }
    byId.set(agent.id, agent);
  }

  for (const agent of byId.values()) {
    const parentId = agent.parentAgentId;
    if (parentId === undefined) continue;
    if (parentId === agent.id) {
      issues.push({
        severity: "error",
        code: "self-parent",
        message: `Agent "${agent.id}" cannot be its own parent.`,
        agentId: agent.id,
      });
    } else if (!byId.has(parentId)) {
      issues.push({
        severity: "error",
        code: "unknown-parent",
        message: `Agent "${agent.id}" refers to parent "${parentId}", which does not exist.`,
        agentId: agent.id,
      });
    }
  }

  const reported = new Set<string>();
  for (const agent of byId.values()) {
    const path = new Set<string>([agent.id]);
    let current = agent;
    for (;;) {
      const parentId = current.parentAgentId;
      const parent = parentId === undefined || parentId === current.id ? undefined : byId.get(parentId);
      if (!parent) break;
      if (path.has(parent.id)) {
        if (parent.id === agent.id && !reported.has(agent.id)) {
          for (const id of path) reported.add(id);
          issues.push({
            severity: "error",
            code: "parent-cycle",
            message: `Agents ${[...path].map((id) => `"${id}"`).join(" -> ")} form a parent cycle.`,
            agentId: agent.id,
          });
        }
        break;
      }
      path.add(parent.id);
      current = parent;
    }
  }

  return issues;
}
