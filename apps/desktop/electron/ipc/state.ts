import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { OfficeSnapshotSchema } from "@agent-office/shared";
import type { OfficeStore } from "@agent-office/storage";
import { CHANNELS, type LoadStateResult, type SaveStateResult } from "./channels";

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Persistence IPC. `getStore` returns null when the database could not be opened; the renderer
 * then keeps working without persistence instead of crashing.
 */
export function registerStateIpc(
  ipcMain: IpcMain,
  getStore: () => OfficeStore | null,
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  storeError: () => string | null,
): void {
  const unavailable = () => storeError() ?? "The local database is not available.";

  ipcMain.handle(CHANNELS.loadState, (event): LoadStateResult => {
    if (!isTrusted(event)) return { snapshot: null, error: "Untrusted sender." };
    const store = getStore();
    if (!store) return { snapshot: null, error: unavailable() };
    try {
      return { snapshot: store.loadSnapshot() };
    } catch (error) {
      return { snapshot: null, error: `The saved office could not be read: ${describe(error)}` };
    }
  });

  ipcMain.handle(CHANNELS.saveState, (event, payload: unknown): SaveStateResult => {
    if (!isTrusted(event)) return { ok: false, error: "Untrusted sender." };
    const store = getStore();
    if (!store) return { ok: false, error: unavailable() };
    const parsed = OfficeSnapshotSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: "The office state is not valid and was not saved." };
    try {
      store.saveSnapshot(parsed.data);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: describe(error) };
    }
  });
}
