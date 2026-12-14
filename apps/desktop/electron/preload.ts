import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { CHANNELS, type PreloadApi } from "./ipc/channels";

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: PreloadApi = {
  init: () => ipcRenderer.invoke(CHANNELS.init),
  command: (command) => ipcRenderer.invoke(CHANNELS.command, command),
  queryEvents: (query) => ipcRenderer.invoke(CHANNELS.queryEvents, query),
  mock: (command) => ipcRenderer.invoke(CHANNELS.mock, command),
  claude: (command) => ipcRenderer.invoke(CHANNELS.claude, command),
  stats: () => ipcRenderer.invoke(CHANNELS.stats),
  control: (request) => ipcRenderer.invoke(CHANNELS.control, request),
  onControl: (listener) => subscribe(CHANNELS.controlState, listener),
  workloadHistory: (agentId) => ipcRenderer.invoke(CHANNELS.workloadHistory, agentId),
  onWeather: (listener) => subscribe(CHANNELS.weather, listener),
  refreshWeather: () => ipcRenderer.invoke(CHANNELS.refreshWeather),
  onState: (listener) => subscribe(CHANNELS.state, listener),
  onEvents: (listener) => subscribe(CHANNELS.events, listener),
  onNotice: (listener) => subscribe(CHANNELS.notice, listener),
};

contextBridge.exposeInMainWorld("agentOffice", api);
