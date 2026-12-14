import { useEffect, useRef } from "react";
import type { CharacterView } from "@agent-office/core";
import { useOfficeStore } from "../store/officeStore";
import { createPlaceholderAtlas } from "./assets/placeholderAtlas";
import { activeLinks, type Link } from "./links";
import { OfficeCanvas, type OfficeCanvasStats } from "./OfficeCanvas";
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
    };
  }
}

/** Hosts the PixiJS office and keeps it in sync with the store. */
export function OfficeView({ rightInset }: { rightInset: number }) {
  const showLinks = useOfficeStore((state) => state.showLinks);
  const showHierarchy = useOfficeStore((state) => state.showHierarchy);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<OfficeCanvas | null>(null);
  const insetRef = useRef(rightInset);
  insetRef.current = rightInset;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    void OfficeCanvas.create(host, {
      atlas: createPlaceholderAtlas(),
      onSelectAgent: (agentId) => useOfficeStore.getState().selectAgent(agentId),
      frame: (deltaMs) => {
        simulation.update(deltaMs);
        return simulation.views();
      },
      links: () => activeLinks.active(),
    }).then((canvas) => {
      if (disposed) {
        canvas.destroy();
        return;
      }
      canvasRef.current = canvas;
      canvas.setRightInset(insetRef.current);

      const sync = () => {
        const { office, agents, selectedAgentId, showLinks, showHierarchy } = useOfficeStore.getState();
        canvas.setOverlay({ links: showLinks, hierarchy: showHierarchy });
        canvas.setOffice(office);
        canvas.setAgents(agents);
        canvas.setSelected(selectedAgentId);
      };
      sync();
      unsubscribe = useOfficeStore.subscribe(sync);
      window.__agentOfficeDebug = {
        stats: () => canvas.getStats(),
        character: (agentId) => simulation.view(agentId) ?? null,
        appliedAt: (eventId) => useOfficeStore.getState().appliedAt.get(eventId) ?? null,
        links: () => activeLinks.active(),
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

  return (
    <>
      <div ref={hostRef} className="office-canvas" data-testid="office-canvas" />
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
      </div>
    </>
  );
}
