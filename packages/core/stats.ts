import type { AgentEvent } from "@agent-office/shared";

export type AgentStats = {
  agentId: string;
  events: number;
  toolCalls: number;
  toolFailures: number;
  tasksStarted: number;
  tasksCompleted: number;
  tasksFailed: number;
  /** Distinct files the agent edited. */
  filesEdited: number;
  delegationsSent: number;
  /** The tools used most, most frequent first. */
  topTools: Array<{ name: string; count: number }>;
  /**
   * Estimated time spent working: the sum of gaps between consecutive events that are shorter
   * than `ACTIVE_GAP_MS`. It is an estimate, not a measurement.
   */
  activeMs: number;
  firstEventAt: number;
  lastEventAt: number;
};

export type StatsReport = {
  totalEvents: number;
  unattributedEvents: number;
  simulatedEvents: number;
  from: number | null;
  to: number | null;
  agents: AgentStats[];
};

/** A longer pause than this between two events is not counted as working time. */
export const ACTIVE_GAP_MS = 60_000;

type Working = AgentStats & { tools: Map<string, number>; files: Set<string> };

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Summarizes an event history per agent. `events` must be ordered oldest first. */
export function computeStats(events: readonly AgentEvent[]): StatsReport {
  const byAgent = new Map<string, Working>();
  let unattributedEvents = 0;
  let simulatedEvents = 0;

  for (const event of events) {
    if (event.payload.simulated === true) simulatedEvents++;
    const agentId = event.agentId;
    if (agentId === undefined) {
      unattributedEvents++;
      continue;
    }
    let stats = byAgent.get(agentId);
    if (!stats) {
      stats = {
        agentId,
        events: 0,
        toolCalls: 0,
        toolFailures: 0,
        tasksStarted: 0,
        tasksCompleted: 0,
        tasksFailed: 0,
        filesEdited: 0,
        delegationsSent: 0,
        topTools: [],
        activeMs: 0,
        firstEventAt: event.timestamp,
        lastEventAt: event.timestamp,
        tools: new Map(),
        files: new Set(),
      };
      byAgent.set(agentId, stats);
    }

    const gap = event.timestamp - stats.lastEventAt;
    if (gap > 0 && gap <= ACTIVE_GAP_MS) stats.activeMs += gap;
    stats.lastEventAt = Math.max(stats.lastEventAt, event.timestamp);
    stats.events++;

    const tool = text(event.payload.toolName);
    const file = text(event.payload.filePath);
    switch (event.type) {
      case "tool.started":
        stats.toolCalls++;
        if (tool) stats.tools.set(tool, (stats.tools.get(tool) ?? 0) + 1);
        if (file && tool && /edit|write/i.test(tool)) stats.files.add(file);
        break;
      case "tool.failed":
        stats.toolFailures++;
        break;
      case "file.edited":
        if (file) stats.files.add(file);
        break;
      case "task.started":
        stats.tasksStarted++;
        break;
      case "task.completed":
        stats.tasksCompleted++;
        break;
      case "task.failed":
        stats.tasksFailed++;
        break;
      case "agent.message.sent":
        if (event.payload.kind === "delegation") stats.delegationsSent++;
        break;
      case "agent.spawned": {
        const parent = text(event.payload.parentAgentId);
        const parentStats = parent ? byAgent.get(parent) : undefined;
        if (parentStats) parentStats.delegationsSent++;
        break;
      }
    }
  }

  const agents = [...byAgent.values()]
    .map(({ tools, files, ...stats }): AgentStats => ({
      ...stats,
      filesEdited: files.size,
      topTools: [...tools.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([name, count]) => ({ name, count })),
    }))
    .sort((a, b) => b.events - a.events || a.agentId.localeCompare(b.agentId));

  return {
    totalEvents: events.length,
    unattributedEvents,
    simulatedEvents,
    from: events[0]?.timestamp ?? null,
    to: events.at(-1)?.timestamp ?? null,
    agents,
  };
}
