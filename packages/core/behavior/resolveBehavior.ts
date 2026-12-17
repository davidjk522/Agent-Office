import type { AgentAction, AgentEvent } from "@agent-office/shared";
import { classifyTool } from "../events/tools";
import type { FsmState } from "./fsm";

/** Higher priorities survive when the animation queue overflows. */
export const PRIORITY = { low: 0, normal: 1, high: 2 } as const;

/** Where an action is performed; without a target it happens at the agent's own desk. */
export type BehaviorTarget =
  | { kind: "agent"; agentId: string }
  | { kind: "meeting"; slot: number }
  /** The nearest bookshelf; the agent's own desk when the office has none. */
  | { kind: "bookshelf" };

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
  /** Done together with the other behaviors of the event that say so: it starts once all of them have arrived. */
  together?: boolean;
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
  if (event.type === "handoff" && event.payload.messageHandoff) return [];
  if (event.type === "git.merge") {
    return strings(event.payload.participants).map((agentId, slot) => ({
      agentId, action: "celebrating", state: "celebrating", priority: PRIORITY.high,
      minMs: 3000, maxMs: 3000, target: { kind: "meeting", slot },
    }));
  }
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
    case "session.started":
      // A new session reads up on the project first. One that continues an earlier conversation does not.
      if (p.sessionSource === "resume" || p.sessionSource === "compact") return [];
      return [{ ...work("reading", PRIORITY.normal, 1500, 4000), target: { kind: "bookshelf" } }];
    case "tool.started": {
      const kind = classifyTool(text(p.toolName) ?? "");
      // Until it has read enough, a newcomer does its reading and searching at the bookshelf.
      if (p.onboarding === true && (kind === "read" || kind === "search")) {
        return [{ ...work("reading", PRIORITY.normal, 500, 6000), target: { kind: "bookshelf" } }];
      }
      return [work(TOOL_ACTIONS[kind], PRIORITY.normal, 500, 6000)];
    }
    case "onboarding.completed":
      // Cheered where the reading was done; see Simulation.handleEvent.
      return [{ agentId, action: "celebrating", state: "celebrating", priority: PRIORITY.normal, minMs: 1200, maxMs: 1800 }];
    case "bug.collab": {
      // The helper walks over, and the two look at the problem together for a few seconds.
      const stuck = text(p.toAgentId);
      if (!stuck || stuck === agentId) return [];
      const debug = (who: string, priority: number): Behavior => ({ agentId: who, action: "debugging", state: "debugging", priority, minMs: 3000, maxMs: 5000, together: true });
      return [{ ...debug(agentId, PRIORITY.normal), target: { kind: "agent", agentId: stuck } }, debug(stuck, PRIORITY.high)];
    }
    case "bug.resolved":
      return [{ agentId, action: "celebrating", state: "celebrating", priority: PRIORITY.normal, minMs: 1200, maxMs: 1800 }];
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
    case "handoff":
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
    case "approval.required":
    case "agent.waiting":
      return [{ agentId, action: "waiting", state: "waiting", priority: PRIORITY.normal, minMs: 800, maxMs: 3000 }];
    case "file.lock.contended": {
      // Queue up at the desk of whoever is editing the file.
      const owner = text(p.ownerAgentId);
      return [{
        agentId, action: "waiting", state: "waiting", priority: PRIORITY.normal, minMs: 1500, maxMs: 8000,
        ...(owner && owner !== agentId ? { target: { kind: "agent" as const, agentId: owner } } : {}),
      }];
    }
    case "review.completed": {
      const author = text(p.toAgentId);
      const cheer = (who: string): Behavior => ({ agentId: who, action: "celebrating", state: "celebrating", priority: PRIORITY.high, minMs: 1200, maxMs: 1800 });
      if (p.verdict === "PASS") return author && author !== agentId ? [cheer(agentId), cheer(author)] : [cheer(agentId)];
      // A rejection sends the author back to the problem.
      return author && author !== agentId
        ? [{ agentId: author, action: "debugging", state: "debugging", priority: PRIORITY.high, minMs: 2000, maxMs: 3500 }]
        : [];
    }
    case "env.scan.updated":
      return [];
    default:
      // Status and notification events change the agent's status, not its animation.
      return [];
  }
}
