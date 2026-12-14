import { OfficeSnapshotSchema, type OfficeSnapshot } from "@agent-office/shared";
import type { PreloadApi } from "../../electron/ipc/channels";

declare global {
  interface Window {
    agentOffice?: PreloadApi;
  }
}

/** How the renderer reaches persistence. The game and UI never talk to Electron directly. */
export interface PersistenceBridge {
  readonly kind: "electron" | "browser";
  /** Resolves to the saved state, or null when there is none. Rejects when it cannot be read. */
  loadState(): Promise<OfficeSnapshot | null>;
  saveState(snapshot: OfficeSnapshot): Promise<void>;
}

function electronBridge(api: PreloadApi): PersistenceBridge {
  return {
    kind: "electron",
    async loadState() {
      const result = await api.loadState();
      if (result.error) throw new Error(result.error);
      return result.snapshot;
    },
    async saveState(snapshot) {
      const result = await api.saveState(snapshot);
      if (!result.ok) throw new Error(result.error);
    },
  };
}

const STORAGE_KEY = "agent-office:snapshot";

/** Used only when the renderer runs in a plain browser (Vite dev server without Electron). */
function browserBridge(): PersistenceBridge {
  return {
    kind: "browser",
    async loadState() {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      return stored === null ? null : OfficeSnapshotSchema.parse(JSON.parse(stored));
    },
    async saveState(snapshot) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    },
  };
}

export function createBridge(): PersistenceBridge {
  return window.agentOffice ? electronBridge(window.agentOffice) : browserBridge();
}
