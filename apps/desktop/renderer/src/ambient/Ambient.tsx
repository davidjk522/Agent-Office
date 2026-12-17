import { useEffect } from "react";
import { create } from "zustand";
import type { QuietState, WidgetMode } from "../../../electron/ipc/ambient";
import { activeConcept, useOfficeStore } from "../store/officeStore";
import { projectWidget, readSettings, type AmbientSettings } from "./model";
import { startSoundscape } from "./soundscape";

const STORAGE_KEY = "agent-office.ambient";
function loadSettings() {
  try {
    return readSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return readSettings(null);
  }
}

const useSettings = create<{ options: AmbientSettings; quiet: QuietState }>(() => ({
  options: loadSettings(),
  quiet: "checking",
}));

function change(patch: Partial<AmbientSettings>) {
  const options = { ...useSettings.getState().options, ...patch };
  useSettings.setState({ options });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    useOfficeStore.setState({ notice: "Ambient preferences could not be saved. They will only apply this session." });
  }
}

export function useAmbient() {
  const options = useSettings((state) => state.options);
  useEffect(() => {
    const ambient = window.agentOffice?.ambient;
    if (!ambient) return;
    let previousWidget = "";
    const publish = () => {
      const { agents, office, signals, hydrated, concepts } = useOfficeStore.getState();
      if (!hydrated) return;
      const widget = { ...projectWidget(options, agents, office?.desks ?? [], signals), concept: activeConcept(concepts) };
      const key = JSON.stringify(widget);
      if (key !== previousWidget) ambient.publish(widget);
      previousWidget = key;
    };
    publish();
    if (options.mode === "off") return;
    const unsubscribe = useOfficeStore.subscribe((state, previous) => {
      if (state.hydrated !== previous.hydrated || state.agents !== previous.agents ||
          state.concepts !== previous.concepts || state.signals !== previous.signals || state.office !== previous.office) publish();
    });
    const stop = ambient.onOpenAgent((agentId) => {
      const state = useOfficeStore.getState();
      if (!state.agents.some((agent) => agent.id === agentId)) return;
      if (state.replay || state.capsule) state.stopReplay();
      state.selectAgent(agentId);
      useOfficeStore.setState({ interaction: { kind: "agent", agentId } });
    });
    return () => {
      unsubscribe();
      stop();
    };
  }, [options]);

  useEffect(() => {
    if (!options.sound || !window.agentOffice) return;
    return startSoundscape(window.agentOffice, options.autoMute, (quiet) => useSettings.setState({ quiet }));
  }, [options.sound, options.autoMute]);
}

const QUIET_LABEL: Record<QuietState, string> = {
  checking: "Checking Windows…",
  quiet: "Faded out while the microphone is in use or a window is fullscreen.",
  clear: "Auto-mute is active.",
  unavailable: "Windows status unavailable. Auto-mute is inactive.",
};

export function AmbientControls() {
  const { options, quiet } = useSettings();
  const agents = useOfficeStore((state) => state.agents);
  const focusId = agents.find((a) => a.id === options.focusId)?.id ?? agents[0]?.id;
  return (
    <section className="stack" data-testid="ambient-settings">
      <h2>Ambient mode</h2>
      <label>
        Desktop widget
        <select value={options.mode} onChange={(event) => change({ mode: event.target.value as WidgetMode, focusId: focusId ?? "" })}>
          <option value="off">Off</option>
          <option value="strip">Corridor strip · 600 × 120</option>
          <option value="focus">Focus desk · 180 × 180</option>
        </select>
      </label>
      {options.mode === "focus" && focusId && (
        <label>
          Focus agent
          <select value={focusId} onChange={(event) => change({ focusId: event.target.value })}>
            {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        </label>
      )}
      {options.mode !== "off" && (
        <p className="hint">
          {agents.length ? "Click a character or approval bubble to open the agent. The rest is click-through."
            : "The widget appears when you have at least one agent."}
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={options.sound} onChange={(event) => change({ sound: event.target.checked })} />
        Soundscape · weather, typing and alerts
      </label>
      {options.sound && (
        <>
          <label className="check">
            <input type="checkbox" checked={options.autoMute} onChange={(event) => change({ autoMute: event.target.checked })} />
            Fade for microphone use or fullscreen (Windows)
          </label>
          {options.autoMute && <p className="hint">{QUIET_LABEL[quiet]} Checks are local. No audio is recorded.</p>}
        </>
      )}
    </section>
  );
}
