import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS, type PreloadApi } from "./ipc/channels";

const api: PreloadApi = {
  loadState: () => ipcRenderer.invoke(CHANNELS.loadState),
  saveState: (snapshot) => ipcRenderer.invoke(CHANNELS.saveState, snapshot),
};

contextBridge.exposeInMainWorld("agentOffice", api);
