import path from "node:path";
import { app, BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCopilotAdapter } from "@agent-office/adapters/copilot";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { createOpenMeteoProvider, MemoryStorage, type EngineStorage } from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import { Integrations } from "./integrations";
import { CHANNELS } from "./ipc/channels";
import { OfficeHost } from "./officeHost";

// Lets tests and side-by-side installs use an isolated data directory.
const userDataOverride = process.env.AGENT_OFFICE_USER_DATA;
if (userDataOverride) app.setPath("userData", path.resolve(userDataOverride));

const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const FLUSH_INTERVAL_MS = 2000;
const SWEEP_INTERVAL_MS = 5000;
const PRUNE_INTERVAL_MS = 30 * 60_000;

let mainWindow: BrowserWindow | null = null;
let store: OfficeStore | null = null;
let host: OfficeHost | null = null;
const integrations = new Integrations();
const timers: Array<ReturnType<typeof setInterval>> = [];

function openStorage(): { storage: EngineStorage; notice: string | null } {
  try {
    store = new OfficeStore(path.join(app.getPath("userData"), "agent-office.sqlite"));
    return { storage: store, notice: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`The local database could not be opened: ${reason}`);
    return {
      storage: new MemoryStorage(),
      notice: `The local database could not be opened, so nothing will be saved this session: ${reason}`,
    };
  }
}

function send(channel: string, value: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value);
}

function registerIpc(officeHost: OfficeHost): void {
  const trusted = (event: IpcMainInvokeEvent) => mainWindow !== null && event.sender === mainWindow.webContents;
  const handle = <T>(channel: string, fallback: T, handler: (payload: unknown) => T) => {
    ipcMain.handle(channel, (event, payload: unknown) => (trusted(event) ? handler(payload) : fallback));
  };

  ipcMain.handle(CHANNELS.init, (event) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return officeHost.connect(
      {
        state: (update) => send(CHANNELS.state, update),
        events: (events) => send(CHANNELS.events, events),
        notice: (message) => send(CHANNELS.notice, message),
        control: (state) => send(CHANNELS.controlState, state),
        weather: (state) => send(CHANNELS.weather, state),
      },
      integrations.serverStatus(),
    );
  });
  handle(CHANNELS.command, { ok: false, errors: ["Untrusted sender."] }, (payload) => officeHost.engine.execute(payload));
  handle(CHANNELS.queryEvents, [], (payload) => officeHost.engine.queryEvents(payload));
  handle(CHANNELS.mock, { running: false }, (payload) => officeHost.mockControl(payload));
  handle(CHANNELS.control, { status: "failed", message: "Untrusted sender." }, (payload) => officeHost.control.request(payload));
  handle(CHANNELS.workloadHistory, [], (payload) => officeHost.engine.workloadHistory(payload));
  ipcMain.handle(CHANNELS.refreshWeather, async (event) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    await officeHost.weather.refresh(true);
    return officeHost.weather.getState();
  });
  ipcMain.handle(CHANNELS.stats, (event) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return officeHost.engine.stats();
  });
  ipcMain.handle(CHANNELS.claude, (event, payload: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return integrations.claude(payload);
  });
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#23202e",
    title: "Agent Office",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!devServerUrl || !url.startsWith(devServerUrl)) event.preventDefault();
  });

  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(path.join(__dirname, "../renderer/index.html"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    const { storage, notice } = openStorage();
    // Tests point the app at a local stand-in so they never depend on the real weather service.
    const weatherUrl = process.env.AGENT_OFFICE_WEATHER_URL;
    const weather = createOpenMeteoProvider(
      weatherUrl ? (url, init) => fetch(url.replace(/^https:\/\/[^/]+/, weatherUrl), init) : undefined,
    );
    const officeHost = new OfficeHost(storage, [createCustomAdapter(), createClaudeCodeAdapter(), createCopilotAdapter()], notice, weather);
    host = officeHost;
    officeHost.engine.pruneEvents();
    timers.push(
      setInterval(() => officeHost.engine.flush(), FLUSH_INTERVAL_MS),
      setInterval(() => {
        officeHost.engine.sweep();
        officeHost.tick();
      }, SWEEP_INTERVAL_MS),
      setInterval(() => officeHost.engine.pruneEvents(), PRUNE_INTERVAL_MS),
    );

    // A failed server start is reported in the window; the office itself still works.
    await integrations.start(officeHost.backend());
    registerIpc(officeHost);
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    for (const timer of timers.splice(0)) clearInterval(timer);
    void integrations.stop();
    host?.dispose();
    host = null;
    store?.close();
    store = null;
  });
}
