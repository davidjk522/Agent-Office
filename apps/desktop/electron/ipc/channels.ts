import type { OfficeSnapshot } from "@agent-office/shared";

export const CHANNELS = {
  loadState: "office-state:load",
  saveState: "office-state:save",
} as const;

export type LoadStateResult = { snapshot: OfficeSnapshot | null; error?: string };
export type SaveStateResult = { ok: true } | { ok: false; error: string };

/** The API the preload script exposes to the renderer as `window.agentOffice`. */
export type PreloadApi = {
  loadState(): Promise<LoadStateResult>;
  saveState(snapshot: OfficeSnapshot): Promise<SaveStateResult>;
};
