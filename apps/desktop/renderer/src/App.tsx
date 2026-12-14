import { useEffect, useState } from "react";
import sampleTeam from "../../../../examples/sample-team.json";
import { FeedPanel } from "./components/FeedPanel";
import { InspectorPanel } from "./components/InspectorPanel";
import { OfficePanel } from "./components/OfficePanel";
import { ReplayBar } from "./components/ReplayBar";
import { SetupPanel } from "./components/SetupPanel";
import { StatsPanel } from "./components/StatsPanel";
import { TeamPanel } from "./components/TeamPanel";
import { OfficeView } from "./game/OfficeView";
import { useOfficeStore } from "./store/officeStore";

const PANEL_WIDTH = 400;
const TABS = [
  ["team", "Team"],
  ["inspector", "Agent"],
  ["feed", "Feed"],
  ["office", "Office"],
  ["stats", "Stats"],
  ["setup", "Setup"],
] as const;
type Tab = (typeof TABS)[number][0];

export function App() {
  const hydrated = useOfficeStore((state) => state.hydrated);
  const agentCount = useOfficeStore((state) => state.agents.length);
  const roomCount = useOfficeStore((state) => state.office?.rooms.length ?? 0);
  const selectedAgentId = useOfficeStore((state) => state.selectedAgentId);
  const notice = useOfficeStore((state) => state.notice);
  const replaying = useOfficeStore((state) => state.replay !== null);
  const editLayout = useOfficeStore((state) => state.editLayout);
  const [panelOpen, setPanelOpen] = useState(true);
  const [tab, setTab] = useState<Tab>("team");

  useEffect(() => {
    void useOfficeStore.getState().hydrate();
  }, []);

  useEffect(() => {
    // Building up a multi-selection should not pull the user away from what they are doing.
    if (selectedAgentId === null || useOfficeStore.getState().selectedAgentIds.length !== 1) return;
    setTab("inspector");
    setPanelOpen(true);
  }, [selectedAgentId]);

  return (
    <div className="app">
      <OfficeView rightInset={panelOpen ? PANEL_WIDTH : 0} />

      <header className="hud">
        <h1>Agent Office</h1>
        <span data-testid="team-summary">
          {agentCount} {agentCount === 1 ? "agent" : "agents"} · {roomCount} {roomCount === 1 ? "room" : "rooms"}
        </span>
        {replaying && <strong className="badge">Replay</strong>}
        {editLayout && <strong className="badge">Editing layout</strong>}
      </header>

      <div className="replay-dock" style={{ right: panelOpen ? PANEL_WIDTH : 0 }}>
        <ReplayBar />
      </div>

      {hydrated && agentCount === 0 && (
        <section className="empty-state" style={{ right: panelOpen ? PANEL_WIDTH : 0 }}>
          <div className="card">
            <h2>Your office is empty</h2>
            <p>Import an agent team and the office builds itself: rooms, desks and a character for every agent.</p>
            <button
              type="button"
              className="primary"
              onClick={() => void useOfficeStore.getState().run({ type: "importConfig", raw: sampleTeam })}
            >
              Load sample team
            </button>
          </div>
        </section>
      )}

      <button
        type="button"
        className="panel-toggle"
        style={{ right: panelOpen ? PANEL_WIDTH : 0 }}
        title={panelOpen ? "Hide panel" : "Show panel"}
        aria-expanded={panelOpen}
        onClick={() => setPanelOpen((open) => !open)}
      >
        {panelOpen ? "›" : "‹"}
      </button>

      {panelOpen && (
        <aside className="side-panel" style={{ width: PANEL_WIDTH }}>
          <nav className="tabs" role="tablist">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "active" : ""}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="panel-body">
            {tab === "team" && <TeamPanel />}
            {tab === "inspector" && <InspectorPanel />}
            {tab === "feed" && <FeedPanel />}
            {tab === "office" && <OfficePanel />}
            {tab === "stats" && <StatsPanel />}
            {tab === "setup" && <SetupPanel />}
          </div>
        </aside>
      )}

      {notice && (
        <div className="notice" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={() => useOfficeStore.getState().dismissNotice()}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
