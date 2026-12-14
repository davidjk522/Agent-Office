import { useMemo, useState } from "react";
import { describeEvent } from "@agent-office/core";
import { AGENT_EVENT_TYPES, type Agent, type AgentEvent } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { CollaborationView } from "./CollaborationView";

const UNATTRIBUTED = "__unattributed__";
const VISIBLE_ROWS = 300;

export const formatTime = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });

export function nameResolver(agents: readonly Agent[]): (agentId: string) => string {
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return (agentId) => names.get(agentId) ?? agentId;
}

/** One line of the feed. */
export function EventRow({ event, nameOf }: { event: AgentEvent; nameOf: (agentId: string) => string }) {
  const { agentId } = event;
  return (
    <li className={`event event-${event.type.replace(/\./g, "-")}`} data-event-type={event.type}>
      <time>{formatTime(event.timestamp)}</time>
      {agentId !== undefined ? (
        <button type="button" className="link" onClick={() => useOfficeStore.getState().selectAgent(agentId)}>
          {nameOf(agentId)}
        </button>
      ) : (
        <span className="muted" title="No session or instrumentation says which agent did this">
          Unattributed
        </span>
      )}
      <span className="event-text">
        {describeEvent(event, nameOf)}
        {event.confidence === "inferred" && (
          <span className="tag" title="Derived by Agent Office, not reported by the source">
            inferred
          </span>
        )}
        {event.payload.simulated === true && (
          <span className="tag" title="Produced by the mock event generator">
            sim
          </span>
        )}
      </span>
    </li>
  );
}

/** The Activity Feed: incoming events, newest first, filtered by agent and event type. */
export function FeedPanel() {
  const [view, setView] = useState<"events" | "collaboration">("events");
  return (
    <div className="stack">
      <div className="segmented" role="tablist" aria-label="Feed view">
        <button type="button" role="tab" aria-selected={view === "events"} className={view === "events" ? "active" : ""} onClick={() => setView("events")}>
          All events
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "collaboration"}
          className={view === "collaboration" ? "active" : ""}
          onClick={() => setView("collaboration")}
        >
          Collaboration
        </button>
      </div>
      {view === "events" ? <EventsView /> : <CollaborationView />}
    </div>
  );
}

function EventsView() {
  const events = useOfficeStore((state) => state.events);
  const agents = useOfficeStore((state) => state.agents);
  const agentFilter = useOfficeStore((state) => state.feedAgent);
  const setAgentFilter = (feedAgent: string) => useOfficeStore.setState({ feedAgent });
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [replayRange, setReplayRange] = useState("300000");
  const [replayMessage, setReplayMessage] = useState<string | null>(null);
  const nameOf = useMemo(() => nameResolver(agents), [agents]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const rows: AgentEvent[] = [];
    for (let index = events.length - 1; index >= 0 && rows.length < VISIBLE_ROWS; index--) {
      const event = events[index] as AgentEvent;
      if (agentFilter === UNATTRIBUTED ? event.agentId !== undefined : agentFilter !== "" && event.agentId !== agentFilter) continue;
      if (typeFilter !== "" && event.type !== typeFilter) continue;
      if (needle !== "") {
        const haystack = `${event.agentId ? nameOf(event.agentId) : ""} ${describeEvent(event, nameOf)}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      rows.push(event);
    }
    return rows;
  }, [events, agentFilter, typeFilter, search, nameOf]);

  return (
    <div className="stack">
      <section className="stack">
        <div className="row spread">
          <h2>Activity</h2>
          <span className="row">
            <select aria-label="Replay range" value={replayRange} onChange={(event) => setReplayRange(event.target.value)}>
              <option value="300000">Last 5 minutes</option>
              <option value="1800000">Last 30 minutes</option>
              <option value="7200000">Last 2 hours</option>
              <option value="0">Everything stored</option>
            </select>
            <button
              type="button"
              title="Watch the office replay this period"
              onClick={() =>
                void useOfficeStore
                  .getState()
                  .startReplay(replayRange === "0" ? null : Number(replayRange))
                  .then(setReplayMessage)
              }
            >
              Replay
            </button>
          </span>
        </div>
        {replayMessage && <p className="hint">{replayMessage}</p>}
        <div className="filters">
          <select aria-label="Filter by agent" value={agentFilter} onChange={(event) => setAgentFilter(event.target.value)}>
            <option value="">All agents</option>
            <option value={UNATTRIBUTED}>Unattributed</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
          <select aria-label="Filter by event type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
            <option value="">All events</option>
            {AGENT_EVENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <input
            aria-label="Search events"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </section>

      {visible.length === 0 ? (
        <p className="hint">
          {events.length === 0
            ? "No events yet. Connect an integration or start the mock activity in Setup."
            : "No events match these filters."}
        </p>
      ) : (
        <ol className="event-list" data-testid="event-list">
          {visible.map((event) => (
            <EventRow key={event.id} event={event} nameOf={nameOf} />
          ))}
        </ol>
      )}
    </div>
  );
}
