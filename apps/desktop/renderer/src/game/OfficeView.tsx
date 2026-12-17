import { useEffect, useRef, useState } from "react";
import type { CharacterView } from "@agent-office/core";
import { activeConcept, agentsOnShow, useOfficeStore } from "../store/officeStore";
import { createPlaceholderAtlas } from "./assets/placeholderAtlas";
import { createBuildHandler } from "./build";
import { previewEnvironmentAt, startEnvironment } from "./environment/environmentController";
import { activeLinks, type Link } from "./links";
import { mailDropTarget } from "./mailDrop";
import { OfficeCanvas, type OfficeCanvasStats } from "./OfficeCanvas";
import { replay, type ReplayStatus } from "./replay";
import { simulation } from "./simulation";

declare global {
  interface Window {
    /** Read-only view of what the game is showing; used by end-to-end tests. */
    __agentOfficeDebug?: {
      stats(): OfficeCanvasStats | null;
      character(agentId: string): CharacterView | null;
      /** When the event with this id reached the simulation (epoch ms), if it has. */
      appliedAt(eventId: string): number | null;
      links(): readonly Link[];
      roomRect(roomId: string): { x: number; y: number; width: number; height: number } | null;
      replay(): ReplayStatus | null;
      /** Shows the office as at another moment (epoch ms); null returns to the present. */
      previewTime(timestamp: number | null): void;
    };
  }
}

/** Hosts the PixiJS office and keeps it in sync with the store. */
export function OfficeView({ rightInset }: { rightInset: number }) {
  const showLinks = useOfficeStore((state) => state.showLinks);
  const showHierarchy = useOfficeStore((state) => state.showHierarchy);
  const showWorkload = useOfficeStore((state) => state.showWorkload);
  const floor = useOfficeStore((state) => state.floor);
  const lastFloor = useRef(floor);
  const [slide, setSlide] = useState<"up" | "down" | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<OfficeCanvas | null>(null);
  const insetRef = useRef(rightInset);
  insetRef.current = rightInset;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    const atlas = createPlaceholderAtlas();

    void OfficeCanvas.create(host, {
      atlas,
      onSelectAgent: (agentId, additive) => useOfficeStore.getState().selectAgent(agentId, additive),
      interact: (interaction) => {
        if (replay.active) return;
        if (interaction.kind === "mail") useOfficeStore.setState({ mailOpen: true });
        else if (interaction.kind === "briefing") useOfficeStore.setState({ briefingOpen: true });
        else useOfficeStore.setState({ interaction });
      },
      drop: async (agentId, action, loungeId) => {
        if (replay.active) return;
        const result = await useOfficeStore.getState().sendControl({ agentId, action, loungeId });
        if (result.status === "requested") useOfficeStore.setState({ characterMessage: `${action} sent · waiting for agent` });
        else useOfficeStore.setState({ notice: result.message ?? result.status });
      },
      onSelectBox: (agentIds) => useOfficeStore.getState().selectAgents(agentIds),
      onContext: ({ agentId, tile, clientX, clientY }) => {
        if (replay.active) return;
        const store = useOfficeStore.getState();
        if (agentId !== null) {
          if (!store.selectedAgentIds.includes(agentId)) store.selectAgent(agentId);
          useOfficeStore.setState({ contextMenu: { agentId, x: clientX, y: clientY } });
          return;
        }
        // A right click on the floor sends the selected characters there. Presentation only.
        if (store.selectedAgentIds.length > 0 && !replay.active) simulation.commandMove(store.selectedAgentIds, tile);
      },
      frame: (deltaMs) => {
        if (replay.active) replay.advance(deltaMs);
        else simulation.update(deltaMs);
        return simulation.views();
      },
      build: createBuildHandler((bounds, valid) => canvasRef.current?.showGhost(bounds, valid)),
      links: () => activeLinks.active(),
    }).then((canvas) => {
      if (disposed) {
        canvas.destroy();
        return;
      }
      canvasRef.current = canvas;
      canvas.setRightInset(insetRef.current);

      const sync = () => {
        const state = useOfficeStore.getState();
        const { selectedAgentIds, showLinks, showHierarchy, build, workloads, showWorkload, environment, capsule } = state;
        const office = (capsule?.state ?? state).office;
        const agents = agentsOnShow(state);
        atlas.setConcept(activeConcept(state.concepts));
        canvas.setEnvironment(environment);
        canvas.setBuildMode(build.active);
        canvas.setOverlay({ links: showLinks, hierarchy: showHierarchy });
        canvas.setOffice(office);
        canvas.setAgents(agents);
        canvas.setBriefingReady(!replay.active && Boolean(state.briefing?.ready));
        if (replay.active) {
          canvas.setSignals({
            signals: replay.signals, usage: replay.usage, worktrees: replay.worktrees, locks: replay.locks, pipeline: replay.pipeline,
            bugs: replay.bugs, rack: replay.rack,
            // A snapshot from before the project was surveyed has no interior to show.
            interior: capsule?.state.interior ?? null, settings: capsule?.state.settings ?? state.settings,
          });
        } else {
          canvas.setSignals(state, state.boost?.day === state.usage.day ? state.boost.amount : undefined,
            state.mailbox?.items.filter((item) => !item.isRead).length ?? 0);
        }
        canvas.setWorkloads(capsule ? new Map(capsule.state.workloads.map((w) => [w.agentId, w])) : workloads, showWorkload);
        canvas.setSelected(selectedAgentIds);
      };
      sync();
      unsubscribe = useOfficeStore.subscribe(sync);
      window.__agentOfficeDebug = {
        stats: () => canvas.getStats(),
        character: (agentId) => simulation.view(agentId) ?? null,
        appliedAt: (eventId) => useOfficeStore.getState().appliedAt.get(eventId) ?? null,
        links: () => activeLinks.active(),
        roomRect: (roomId) => canvas.roomRect(roomId),
        replay: () => replay.status(),
        previewTime: (timestamp) => previewEnvironmentAt(timestamp),
      };
    });

    return () => {
      disposed = true;
      unsubscribe?.();
      canvasRef.current?.destroy();
      canvasRef.current = null;
      delete window.__agentOfficeDebug;
    };
  }, []);

  useEffect(() => {
    canvasRef.current?.setRightInset(rightInset);
  }, [rightInset]);

  useEffect(() => startEnvironment(), []);

  useEffect(() => {
    // The elevator ride: the new floor slides in from the direction travelled.
    if (floor === lastFloor.current) return;
    setSlide(floor > lastFloor.current ? "up" : "down");
    lastFloor.current = floor;
    const timer = setTimeout(() => setSlide(null), 360);
    return () => clearTimeout(timer);
  }, [floor]);

  return (
    <>
      <div ref={hostRef} className={slide ? `office-canvas slide-${slide}` : "office-canvas"} data-testid="office-canvas"
        {...mailDropTarget((x, y) => canvasRef.current?.agentAtClient(x, y) ?? null)} />
      <div className="camera-controls" aria-label="Camera">
        <button type="button" title="Zoom in" onClick={() => canvasRef.current?.zoomBy(1.25)}>
          +
        </button>
        <button type="button" title="Zoom out" onClick={() => canvasRef.current?.zoomBy(0.8)}>
          −
        </button>
        <button type="button" title="Fit office to window" onClick={() => canvasRef.current?.fit()}>
          Fit
        </button>
        <button
          type="button"
          className={showLinks ? "toggle on" : "toggle"}
          aria-pressed={showLinks}
          title="Show delegation and messages as they happen"
          onClick={() => useOfficeStore.setState({ showLinks: !showLinks })}
        >
          <span className="swatch live" /> Activity
        </button>
        <button
          type="button"
          className={showHierarchy ? "toggle on" : "toggle"}
          aria-pressed={showHierarchy}
          title="Show who reports to whom"
          onClick={() => useOfficeStore.setState({ showHierarchy: !showHierarchy })}
        >
          <span className="swatch org" /> Hierarchy
        </button>
        <button
          type="button"
          className={showWorkload ? "toggle on" : "toggle"}
          aria-pressed={showWorkload}
          title="Show each agent's estimated workload above its character"
          onClick={() => useOfficeStore.setState({ showWorkload: !showWorkload })}
        >
          <span className="swatch load" /> Workload
        </button>
      </div>
    </>
  );
}
