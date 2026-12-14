import type { Agent } from "@agent-office/shared";

export const MOCK_TRIGGERS = [
  "task.started",
  "tool.read",
  "tool.edit",
  "tool.bash",
  "tool.search",
  "tool.failed",
  "task.completed",
  "task.failed",
  "waiting",
  "delegation",
  "meeting",
] as const;
export type MockTrigger = (typeof MOCK_TRIGGERS)[number];

/** An event in the `/events/custom` format. Every mock event is marked `simulated`. */
export type MockEvent = {
  id: string;
  sourceSessionId: string;
  agentId: string;
  taskId?: string;
  type: string;
  timestamp: number;
  payload: Record<string, unknown>;
};

const FILES = ["auth.ts", "router.ts", "store.ts", "api/client.ts", "README.md", "schema.sql"];
const COMMANDS = ["npm test", "npm run build", "git status", "npm run lint"];
const QUERIES = ["OAuth refresh tokens", "SQLite WAL mode", "React 19 changes", "A* pathfinding"];
const TASKS = ["Fix login redirect", "Add export feature", "Refactor data layer", "Write unit tests", "Review pull request"];

const TOOL_TRIGGERS: Partial<Record<MockTrigger, { toolName: string; detail: (pick: Pick) => Record<string, unknown> }>> = {
  "tool.read": { toolName: "Read", detail: (pick) => ({ filePath: `src/${pick(FILES)}` }) },
  "tool.edit": { toolName: "Edit", detail: (pick) => ({ filePath: `src/${pick(FILES)}` }) },
  "tool.bash": { toolName: "Bash", detail: (pick) => ({ command: pick(COMMANDS) }) },
  "tool.search": { toolName: "WebSearch", detail: (pick) => ({ query: pick(QUERIES) }) },
};

type Pick = <T>(items: readonly T[]) => T;

/** Small deterministic generator (mulberry32) so mock runs are repeatable. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Produces simulated activity for the current team, for trying the office without an integration. */
export class MockGenerator {
  private readonly random: () => number;
  private sequence = 0;
  private readonly plans = new Map<string, MockTrigger[]>();
  private readonly taskIds = new Map<string, string>();
  /** The tool call each agent has running, so the next step can end it as a real agent would. */
  private readonly openTools = new Map<string, { toolUseId: string; toolName: string }>();
  private steps = 0;

  constructor(seed = 1) {
    this.random = createRandom(seed);
  }

  private readonly pick: Pick = (items) => items[Math.floor(this.random() * items.length)] as (typeof items)[number];

  /** Events for one explicit trigger on one agent. */
  trigger(trigger: MockTrigger, agentId: string, agents: readonly Agent[], now: number): MockEvent[] {
    const make = (type: string, payload: Record<string, unknown>, forAgent = agentId, taskId?: string): MockEvent => ({
      id: `mock-${now}-${++this.sequence}`,
      sourceSessionId: "mock",
      agentId: forAgent,
      ...(taskId !== undefined ? { taskId } : {}),
      type,
      timestamp: now,
      payload: { ...payload, simulated: true },
    });
    const others = agents.filter((agent) => agent.id !== agentId);
    const currentTask = this.taskIds.get(agentId);
    const open = this.openTools.get(agentId);
    this.openTools.delete(agentId);
    // Whatever tool was running ends before the agent does the next thing.
    const closing = open && trigger !== "tool.failed" ? [make("tool.completed", open, agentId, currentTask)] : [];
    return [...closing, ...this.produce(trigger, agentId, others, currentTask, open, make)];
  }

  private produce(
    trigger: MockTrigger,
    agentId: string,
    others: readonly Agent[],
    currentTask: string | undefined,
    open: { toolUseId: string; toolName: string } | undefined,
    make: (type: string, payload: Record<string, unknown>, forAgent?: string, taskId?: string) => MockEvent,
  ): MockEvent[] {
    switch (trigger) {
      case "task.started": {
        const taskId = `mock-task-${++this.sequence}`;
        this.taskIds.set(agentId, taskId);
        return [make("task.started", { taskTitle: this.pick(TASKS) }, agentId, taskId)];
      }
      case "task.completed":
      case "task.failed": {
        this.taskIds.delete(agentId);
        const payload = trigger === "task.failed" ? { error: "Could not finish" } : {};
        return [make(trigger, payload, agentId, currentTask)];
      }
      case "tool.failed":
        return [
          make(
            "tool.failed",
            { toolName: open?.toolName ?? "Bash", ...(open ? { toolUseId: open.toolUseId } : {}), command: "npm test", error: "2 tests failed" },
            agentId,
            currentTask,
          ),
        ];
      case "waiting":
        return [make("agent.waiting", {}, agentId, currentTask)];
      case "delegation": {
        const reports = others.filter((agent) => agent.parentAgentId === agentId);
        const target = reports.length > 0 ? this.pick(reports) : others.length > 0 ? this.pick(others) : undefined;
        if (!target) return [];
        const taskId = `mock-task-${++this.sequence}`;
        this.taskIds.set(target.id, taskId);
        const taskTitle = this.pick(TASKS);
        return [
          make("agent.message.sent", { toAgentId: target.id, kind: "delegation", taskTitle }, agentId, taskId),
          make("task.started", { taskTitle }, target.id, taskId),
        ];
      }
      case "meeting": {
        const invited = others.slice(0, 5).map((agent) => agent.id);
        return invited.length < 2 ? [] : [make("agent.message.sent", { toAgentIds: invited, kind: "meeting" })];
      }
      default: {
        const tool = TOOL_TRIGGERS[trigger];
        if (!tool) return [];
        const toolUseId = `mock-tool-${++this.sequence}`;
        this.openTools.set(agentId, { toolUseId, toolName: tool.toolName });
        return [make("tool.started", { toolName: tool.toolName, toolUseId, ...tool.detail(this.pick) }, agentId, currentTask)];
      }
    }
  }

  /** The next beat of an ongoing scenario: managers delegate, workers use tools and finish. */
  next(agents: readonly Agent[], now: number): MockEvent[] {
    if (agents.length === 0) return [];
    this.steps++;
    const ids = new Set(agents.map((agent) => agent.id));
    for (const id of this.plans.keys()) if (!ids.has(id)) this.plans.delete(id);

    const managers = agents.filter((agent) => agents.some((other) => other.parentAgentId === agent.id));
    if (managers.length > 0 && agents.length >= 4 && this.steps % 40 === 0) {
      return this.trigger("meeting", this.pick(managers).id, agents, now);
    }

    const busy = agents.filter((agent) => (this.plans.get(agent.id)?.length ?? 0) > 0);
    if (busy.length < Math.min(3, agents.length) && this.random() < 0.5) {
      const free = agents.filter((agent) => !busy.includes(agent));
      const worker = this.pick(free);
      const plan: MockTrigger[] = [];
      const toolCount = 3 + Math.floor(this.random() * 4);
      for (let i = 0; i < toolCount; i++) {
        plan.push(this.pick(["tool.read", "tool.edit", "tool.bash", "tool.search", "tool.edit"] as const));
        if (this.random() < 0.15) plan.push("tool.failed", "tool.bash");
      }
      plan.push(this.random() < 0.1 ? "task.failed" : "task.completed");
      this.plans.set(worker.id, plan);

      const manager = agents.find((agent) => agent.id === worker.parentAgentId);
      if (manager) {
        const sent = this.trigger("delegation", manager.id, [manager, worker], now);
        if (sent.length > 0) return sent;
      }
      return this.trigger("task.started", worker.id, agents, now);
    }

    if (busy.length === 0) return [];
    const worker = this.pick(busy);
    const step = this.plans.get(worker.id)?.shift();
    return step ? this.trigger(step, worker.id, agents, now) : [];
  }
}
