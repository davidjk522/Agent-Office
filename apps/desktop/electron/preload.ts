import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { CHANNELS, type PreloadApi } from "./ipc/channels";

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: PreloadApi = {
  ambient: {
    publish: (state) => ipcRenderer.send(CHANNELS.ambientWidget, state),
    onWidget: (listener) => {
      const stop = subscribe(CHANNELS.ambientWidget, listener);
      ipcRenderer.send(CHANNELS.ambientReady);
      return stop;
    },
    hitTest: (interactive) => ipcRenderer.send(CHANNELS.ambientHitTest, interactive),
    openAgent: (id) => ipcRenderer.send(CHANNELS.ambientOpen, id),
    onOpenAgent: (listener) => subscribe(CHANNELS.ambientOpen, listener),
    monitor: (enabled) => ipcRenderer.send(CHANNELS.ambientMonitor, enabled),
    onQuiet: (listener) => subscribe(CHANNELS.ambientQuiet, listener),
  },
  init: () => ipcRenderer.invoke(CHANNELS.init),
  command: (command) => ipcRenderer.invoke(CHANNELS.command, command),
  characterChange: (change) => ipcRenderer.invoke(CHANNELS.characterChange, change),
  instructionLink: (id) => ipcRenderer.invoke(CHANNELS.instructionLink, id),
  project: (request) => ipcRenderer.invoke(CHANNELS.project, request),
  capsule: (timestamp, commit) => ipcRenderer.invoke(CHANNELS.capsule, { timestamp, commit }),
  pickProject: () => ipcRenderer.invoke(CHANNELS.pickProject),
  draft: (job) => ipcRenderer.invoke(CHANNELS.draft, job),
  queryEvents: (query) => ipcRenderer.invoke(CHANNELS.queryEvents, query),
  mock: (command) => ipcRenderer.invoke(CHANNELS.mock, command),
  claude: (command) => ipcRenderer.invoke(CHANNELS.claude, command),
  floor: (request) => ipcRenderer.invoke(CHANNELS.floor, request),
  runner: (request) => ipcRenderer.invoke(CHANNELS.runner, request),
  onRunner: (listener) => subscribe(CHANNELS.runnerUpdate, listener),
  mailbox: (request) => ipcRenderer.invoke(CHANNELS.mailbox, request),
  onMailbox: (listener) => subscribe(CHANNELS.mailboxUpdate, listener),
  briefing: (request) => ipcRenderer.invoke(CHANNELS.briefing, request),
  onBriefing: (listener) => subscribe(CHANNELS.briefingUpdate, listener),
  concepts: (request) => ipcRenderer.invoke(CHANNELS.concepts, request),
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
