import type { Agent, AgentWorkload } from "@agent-office/shared";

export const OFFICE_ACTIVITY_LEVELS = ["quiet", "normal", "busy", "very_busy"] as const;
export type OfficeActivityLevel = (typeof OFFICE_ACTIVITY_LEVELS)[number];

export type OfficeActivity = {
  level: OfficeActivityLevel;
  /** Agents observed working right now. */
  activeAgents: number;
  totalAgents: number;
};

/**
 * How busy the company is, from what its agents are observed doing. An agent counts as active
 * while its status is "working" or it has a running task or tool call. The time of day plays
 * no part in this.
 */
export function computeOfficeActivity(agents: readonly Agent[], workloads: readonly AgentWorkload[]): OfficeActivity {
  const byAgent = new Map(workloads.map((workload) => [workload.agentId, workload]));
  let activeAgents = 0;
  let overloaded = 0;
  for (const agent of agents) {
    const workload = byAgent.get(agent.id);
    const busy = workload !== undefined && workload.confidence !== "unknown" && workload.activeTaskCount + workload.activeToolCount > 0;
    if (agent.status === "working" || busy) activeAgents++;
    if (workload?.workloadLevel === "overloaded") overloaded++;
  }

  const share = agents.length === 0 ? 0 : activeAgents / agents.length;
  let level: OfficeActivityLevel = "quiet";
  if (activeAgents > 0) {
    if (share >= 0.8 || (overloaded > 0 && overloaded * 3 >= agents.length)) level = "very_busy";
    else if (share >= 0.5) level = "busy";
    else if (share >= 0.2 || activeAgents >= 2) level = "normal";
  }
  return { level, activeAgents, totalAgents: agents.length };
}
