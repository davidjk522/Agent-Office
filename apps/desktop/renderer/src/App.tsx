import { useEffect, useState } from "react";
import { useAmbient } from "./ambient/Ambient";
import { AmbientWidget } from "./ambient/Widget";
import { AgentContextMenu } from "./components/AgentContextMenu";
import { AgentForm } from "./components/AgentForm";
import { Elevator } from "./components/Elevator";
import { Interactions, SignalHud } from "./components/Interactions";
import { MailHud } from "./components/Mailbox";
import { BriefingHud } from "./components/Briefing";
import sampleTeam from "../../../../examples/sample-team.json";
import { TopHud } from "./components/environment/Hud";
import { FeedPanel } from "./components/FeedPanel";
import { InspectorPanel } from "./components/InspectorPanel";
import { OfficePanel } from "./components/OfficePanel";
import { ReplayBar } from "./components/ReplayBar";
import { SetupPanel } from "./components/SetupPanel";
import { StatsPanel } from "./components/StatsPanel";
import { TeamPanel } from "./components/TeamPanel";
import { OfficeView } from "./game/OfficeView";
import { useOfficeStore, type PanelTab } from "./store/officeStore";

const PANEL_WIDTH = 400;
const TABS = [
  ["team", "Team"],
  ["inspector", "Agent"],
  ["feed", "Feed"],
  ["office", "Office"],
  ["stats", "Stats"],
  ["setup", "Setup"],
] as const satisfies ReadonlyArray<readonly [PanelTab, string]>;

export function App() {
  return window.location.hash === "#ambient" ? <AmbientWidget /> : <MainOffice />;
}

function MainOffice() {
  useAmbient();
  const hydrated = useOfficeStore((state) => state.hydrated);
  const agentCount = useOfficeStore((state) => state.agents.length);
  const floorEmpty = useOfficeStore((state) => state.floorAgents.length === 0);
  const selectedAgentId = useOfficeStore((state) => state.selectedAgentId);
  const notice = useOfficeStore((state) => state.notice);
  const replaying = useOfficeStore((state) => state.replay !== null);
  const building = useOfficeStore((state) => state.build.active);
  const editor = useOfficeStore((state) => state.editor);
  const characterMessage = useOfficeStore((state) => state.characterMessage);
  const [panelOpen, setPanelOpen] = useState(true);
  const tab = useOfficeStore((state) => state.tab);
  const setTab = useOfficeStore.getState().openTab;

  useEffect(() => {
    void useOfficeStore.getState().hydrate();
  }, []);

  useEffect(() => {
    if (!characterMessage) return;
    const timer = setTimeout(() => useOfficeStore.setState({ characterMessage: null }), 3500);
    return () => clearTimeout(timer);
  }, [characterMessage]);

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
        <TopHud />
        {replaying ? <button className="badge" onClick={() => useOfficeStore.getState().stopReplay()}>Viewing history · Return to present</button> : <SignalHud />}
        <MailHud />
        <BriefingHud />
        {building && <strong className="badge">Build mode</strong>}
      </header>

      <Elevator />

      <div className="replay-dock" style={{ right: panelOpen ? PANEL_WIDTH : 0 }}>
        <ReplayBar />
      </div>

      {hydrated && !replaying && agentCount === 0 && (
        <section className="empty-state" style={{ right: panelOpen ? PANEL_WIDTH : 0 }}>
          <div className="card">
            <h2>Your office is empty</h2>
            <p>Create your first character or import a team. Each agent gets a desk and a room for their role.</p>
            <button type="button" className="primary" onClick={() => useOfficeStore.setState({ editor: { mode: "create" } })}>
              Create character
            </button>
            <button
              type="button"
              onClick={() => void useOfficeStore.getState().run({ type: "importConfig", raw: sampleTeam })}
            >
              Load sample team
            </button>
          </div>
        </section>
      )}

      {hydrated && !replaying && agentCount > 0 && floorEmpty && (
        <div className="floor-empty" style={{ right: panelOpen ? PANEL_WIDTH : 0 }} data-testid="floor-empty">
          Nobody works on this floor yet. Agents appear here when they work in this floor's project.
        </div>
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
                disabled={replaying && id !== "feed"}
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

      <AgentContextMenu />
      <Interactions />
      {editor && <AgentForm editor={editor} />}
      {characterMessage && !notice && <div className="notice character-message" role="status">{characterMessage}</div>}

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
