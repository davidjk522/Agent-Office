import { useMemo } from "react";
import { interactionOf, type Interaction } from "@agent-office/core";
import type { AgentConnection, AgentEvent } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { formatTime, nameResolver } from "./FeedPanel";

const VERBS: Record<Interaction["kind"], string> = {
  delegates: "delegated to",
  communicates: "messaged",
  meeting: "met with",
};
const CONNECTION_VERBS: Record<AgentConnection["type"], string> = {
  delegates: "delegates to",
  communicates: "talks to",
  collaborates: "works with",
  reports_to: "reports to",
};
const VISIBLE_ROWS = 200;

/** Who worked with whom, in order: the runtime side of the team, as opposed to its hierarchy. */
export function CollaborationView() {
  const events = useOfficeStore((state) => state.events);
  const agents = useOfficeStore((state) => state.agents);
  const tasks = useOfficeStore((state) => state.tasks);
  const connections = useOfficeStore((state) => state.connections);
  const nameOf = useMemo(() => nameResolver(agents), [agents]);
  const select = (agentId: string) => useOfficeStore.getState().selectAgent(agentId);

  const timeline = useMemo(() => {
    const rows: Array<{ event: AgentEvent; interaction: Interaction }> = [];
    for (let index = events.length - 1; index >= 0 && rows.length < VISIBLE_ROWS; index--) {
      const event = events[index] as AgentEvent;
      const interaction = interactionOf(event);
      if (interaction) rows.push({ event, interaction });
    }
    return rows;
  }, [events]);

  const activeTasks = tasks.filter((task) => task.status === "active");
  const ranked = [...connections].sort((a, b) => (b.lastInteractionAt ?? 0) - (a.lastInteractionAt ?? 0));
  const agentLink = (agentId: string) => (
    <button key={agentId} type="button" className="link" onClick={() => select(agentId)}>
      {nameOf(agentId)}
    </button>
  );

  return (
    <div className="stack" data-testid="collaboration">
      <section className="stack">
        <h2>Tasks in progress</h2>
        {activeTasks.length === 0 ? (
          <p className="hint">No task is in progress.</p>
        ) : (
          <ul className="plain-list">
            {activeTasks.map((task) => (
              <li key={task.id}>
                {task.agentId ? agentLink(task.agentId) : <span className="muted">Unassigned</span>}{" "}
                {task.title ?? task.id}
                <span className="muted"> since {formatTime(task.startedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack">
        <h2>Timeline</h2>
        {timeline.length === 0 ? (
          <p className="hint">No delegation or conversation has been observed yet.</p>
        ) : (
          <ol className="event-list" data-testid="collaboration-timeline">
            {timeline.map(({ event, interaction }) => (
              <li key={event.id} className={`event link-${interaction.kind}`}>
                <time>{formatTime(event.timestamp)}</time>
                <span>
                  {agentLink(interaction.from)} {VERBS[interaction.kind]} {interaction.to.map(agentLink)}
                </span>
                {typeof event.payload.taskTitle === "string" && <span className="event-text muted">{event.payload.taskTitle}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="stack">
        <h2>Runtime connections</h2>
        {ranked.length === 0 ? (
          <p className="hint">None yet.</p>
        ) : (
          <ul className="plain-list">
            {ranked.map((connection) => (
              <li key={connection.id} className={`connection connection-${connection.type}`}>
                {agentLink(connection.fromAgentId)} {CONNECTION_VERBS[connection.type]} {agentLink(connection.toAgentId)}
                <span className="muted"> ×{connection.interactionCount ?? 1}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">
          These come from observed activity. The reporting hierarchy is configuration, not activity: turn on Hierarchy
          in the office to see it.
        </p>
      </section>
    </div>
  );
}
