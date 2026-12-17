import type { Agent, Desk } from "@agent-office/shared";
import type { PictureConcept } from "../characterConcepts";

export type WidgetMode = "off" | "strip" | "focus";
export type WidgetAgent = Pick<Agent, "id" | "name" | "appearance" | "status"> & {
  approval: boolean;
  paused: boolean;
  desk?: Pick<Desk, "width" | "height">;
};
/** What the characters are drawn as. */
export type ActiveConcept = "classic" | "claude" | PictureConcept;
export type WidgetState = { mode: WidgetMode; agents: WidgetAgent[]; concept?: ActiveConcept };
export type QuietState = "checking" | "quiet" | "clear" | "unavailable";

export type AmbientApi = {
  publish(state: WidgetState): void;
  onWidget(listener: (state: WidgetState) => void): () => void;
  hitTest(interactive: boolean): void;
  openAgent(id: string): void;
  onOpenAgent(listener: (id: string) => void): () => void;
  monitor(enabled: boolean): void;
  onQuiet(listener: (state: QuietState) => void): () => void;
};

export function widgetBounds(mode: Exclude<WidgetMode, "off">, area: Electron.Rectangle) {
  const width = mode === "focus" ? 180 : 600;
  const height = mode === "focus" ? 180 : 120;
  const x = area.x + Math.round((area.width - width) * (mode === "focus" ? 1 : 0.5));
  return { x, y: area.y + area.height - height, width, height };
}
