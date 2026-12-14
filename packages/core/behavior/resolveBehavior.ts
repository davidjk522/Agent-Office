import type { AgentAction, AgentEvent } from "@agent-office/shared";
import { classifyTool } from "../events/tools";
import type { FsmState } from "./fsm";

/** Higher priorities survive when the animation queue overflows. */
export const PRIORITY = { low: 0, normal: 1, high: 2 } as const;

/** Where an action is performed; without a target it happens at the agent's own desk. */
export type BehaviorTarget = { kind: "agent"; agentId: string } | { kind: "meeting"; slot: number };

export type Behavior = {
  agentId: string;
  action: AgentAction;
  state: FsmState;
  priority: number;
  /** The action is shown at least this long, even when more events are waiting. */
  minMs: number;
  /** The action ends after this long when nothing else arrives. */
  maxMs: number;
  target?: BehaviorTarget;
};

const TOOL_ACTIONS: Record<ReturnType<typeof classifyTool>, AgentAction> = {
  read: "reading",
  edit: "typing",
  command: "running_command",
  search: "searching",
  delegate: "talking",
  other: "typing",
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Converts an event into what the characters involved should do. Unattributed events do nothing. */
export function resolveBehavior(event: AgentEvent): Behavior[] {
  const agentId = event.agentId;
  if (agentId === undefined) return [];
  const p = event.payload;
  const work = (action: AgentAction, priority: number, minMs: number, maxMs: number): Behavior => ({
    agentId,
    action,
    state: "working",
    priority,
    minMs,
    maxMs,
  });
  const talk = (who: string, target: BehaviorTarget, minMs: number, maxMs: number): Behavior => ({
    agentId: who,
    action: "talking",
    state: "talking",
    priority: PRIORITY.normal,
    minMs,
    maxMs,
    target,
  });

  switch (event.type) {
    case "tool.started":
      return [work(TOOL_ACTIONS[classifyTool(text(p.toolName) ?? "")], PRIORITY.normal, 500, 6000)];
    case "tool.completed":
      return [work("reading", PRIORITY.low, 300, 900)];
    case "file.read":
      return [work("reading", PRIORITY.low, 400, 1500)];
    case "file.edited":
      return [work("typing", PRIORITY.low, 400, 1500)];
    case "terminal.executed":
      return [work("running_command", PRIORITY.normal, 500, 2500)];
    case "tool.failed":
    case "task.failed":
      return [{ agentId, action: "debugging", state: "debugging", priority: PRIORITY.high, minMs: 2500, maxMs: 5000 }];
    case "task.completed":
      return [{ agentId, action: "celebrating", state: "celebrating", priority: PRIORITY.high, minMs: 2000, maxMs: 3000 }];
    case "turn.completed":
      return [{ agentId, action: "celebrating", state: "celebrating", priority: PRIORITY.normal, minMs: 900, maxMs: 1400 }];
    case "task.started": {
      const start = work("reading", PRIORITY.normal, 600, 1200);
      const delegator = text(p.delegatedBy);
      return delegator && delegator !== agentId
        ? [talk(delegator, { kind: "agent", agentId }, 1200, 1600), start]
        : [start];
    }
    case "agent.spawned": {
      const parent = text(p.parentAgentId);
      const start = work("reading", PRIORITY.normal, 600, 1200);
      return parent && parent !== agentId ? [talk(parent, { kind: "agent", agentId }, 1200, 1600), start] : [start];
    }
    case "agent.message.sent": {
      const many = strings(p.toAgentIds);
      if (many.length > 1) {
        return [agentId, ...many.filter((id) => id !== agentId)].map((who, slot) =>
          talk(who, { kind: "meeting", slot }, 3500, 4500),
        );
      }
      const to = text(p.toAgentId) ?? many[0];
      if (!to || to === agentId) return [];
      return [talk(agentId, { kind: "agent", agentId: to }, 1200, 1600)];
    }
    case "agent.message.received":
      return [{ agentId, action: "talking", state: "talking", priority: PRIORITY.low, minMs: 500, maxMs: 1000 }];
    case "agent.waiting":
      return [{ agentId, action: "waiting", state: "waiting", priority: PRIORITY.normal, minMs: 800, maxMs: 3000 }];
    default:
      // Session, status and notification events change the agent's status, not its animation.
      return [];
  }
}
