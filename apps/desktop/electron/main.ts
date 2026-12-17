import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCopilotAdapter } from "@agent-office/adapters/copilot";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { createOpenMeteoProvider, MemoryStorage, RACK_HOT_PERCENT, type EngineStorage, type Hardware } from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import { attachAmbient } from "./ambient";
import { Integrations } from "./integrations";
import { CharacterStudio, generateInstructions } from "./instructions";
import { ProjectRequest } from "./projectBridge";
import { Building, FloorRequest } from "./building";
import { CharacterConcepts } from "./characterConcepts";
import { ClaudeRunner, RunnerRequest } from "./claudeRunner";
import { MailboxRequest } from "./mailbox";
import { HardwareMonitor } from "./hardware";
import { pathToFileURL } from "node:url";
import { z } from "zod";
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

function registerIpc(officeHost: OfficeHost, storage: EngineStorage): void {
  const studio = new CharacterStudio(officeHost.engine, storage);
  // One floor per project; `project` and `mailbox` always stand for the floor on show.
  const building = new Building(officeHost, storage, app.getPath("userData"), (message) => send(CHANNELS.notice, message),
    (snapshot) => send(CHANNELS.mailboxUpdate, snapshot), (update) => send(CHANNELS.briefingUpdate, update));
  app.once("before-quit", () => building.dispose());
  building.start();
  const project = building.projectOnShow();
  const mailbox = building.mailboxOnShow();
  const runner = new ClaudeRunner(officeHost, storage, (agentId) => building.rootFor(agentId), (update) => send(CHANNELS.runnerUpdate, update));
  // Before the engine is flushed, so the sessions' endings are part of what is saved.
  app.once("before-quit", () => runner.dispose());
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
  handle(CHANNELS.characterChange, { ok: false, errors: ["Untrusted sender."] }, (payload) => studio.change(payload));
  ipcMain.handle(CHANNELS.project, async (event, raw: unknown) => {
    if (!trusted(event) || !mainWindow) throw new Error("Untrusted sender.");
    const request = ProjectRequest.parse(raw);
    switch (request.action) {
      case "connect": {
        const pick = await dialog.showOpenDialog(mainWindow, { title: "Project for shared CLAUDE.md and Git history", properties: ["openDirectory"] });
        if (!pick.canceled && pick.filePaths[0]) {
          const taken = building.floorOf(pick.filePaths[0]);
          if (taken !== undefined) throw new Error(`That project is already on floor ${taken}.`);
          try {
            await project.connect(pick.filePaths[0]);
          } finally {
            building.sync();
          }
        }
        break;
      }
      case "disconnect":
        await project.connect("");
        building.sync();
        break;
      case "refresh": await project.refresh(); break;
      case "terminal": await shell.openExternal("vscode://agent-office.agent-office-vscode/terminal"); break;
      case "focus":
        if (!project.root) throw new Error("Connect the project in Setup to open it in VS Code.");
        await shell.openExternal(`vscode://file${pathToFileURL(project.root).pathname}`);
        break;
      case "save": return { root: project.root, board: project.board(request) };
      case "read": return { root: project.root, board: project.board() };
      case "check": return { root: project.root, check: project.checkPlan() };
      case "runCheck": project.runCheck(request.command); break;
      case "stopCheck": project.stopCheck(); break;
    }
    return { root: project.root };
  });
  handle(CHANNELS.capsule, null, (raw) => {
    const { timestamp, commit } = z.object({ timestamp: z.number().int().nonnegative(), commit: z.string().optional() }).parse(raw);
    return storage.loadCapsule(timestamp, commit);
  });
  handle(CHANNELS.instructionLink, null, (id) => studio.link(id));
  ipcMain.handle(CHANNELS.floor, async (event, raw: unknown) => {
    if (!trusted(event) || !mainWindow) throw new Error("Untrusted sender.");
    const request = FloorRequest.parse(raw);
    switch (request.action) {
      case "view": building.view(request.floor); break;
      case "add": {
        // A floor is a project, so it starts with choosing one.
        const pick = await dialog.showOpenDialog(mainWindow, { title: "Project for the new floor", properties: ["openDirectory"] });
        const folder = pick.canceled ? undefined : pick.filePaths[0];
        if (!folder) break;
        const taken = building.floorOf(folder);
        if (taken !== undefined) throw new Error(`That project is already on floor ${taken}.`);
        const number = building.add();
        try {
          await project.connect(folder);
        } catch (error) {
          await building.remove(number);
          throw error;
        }
        building.sync();
        break;
      }
      case "remove": await building.remove(request.floor); break;
      case "moveAgent": {
        const moved = officeHost.engine.moveAgent(request.agentId, request.floor);
        if (!moved.ok) throw new Error(moved.errors.join(" "));
        break;
      }
    }
  });
  ipcMain.handle(CHANNELS.runner, async (event, raw: unknown) => {
    if (!trusted(event) || !mainWindow) throw new Error("Untrusted sender.");
    const request = RunnerRequest.parse(raw);
    switch (request.action) {
      case "folder": {
        // Claude Code may change files there, so the folder only ever comes from this dialog.
        const pick = await dialog.showOpenDialog(mainWindow, { title: "Folder Claude Code works in", properties: ["openDirectory"] });
        if (!pick.canceled && pick.filePaths[0]) runner.setFolder(request.agentId, pick.filePaths[0]);
        break;
      }
      case "start": runner.start(request.agentId, request.mode, request.resume); break;
      case "interrupt": runner.interrupt(request.agentId); break;
      case "stop": await runner.stop(request.agentId); break;
    }
    return runner.snapshot();
  });
  ipcMain.handle(CHANNELS.mailbox, (event, raw: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return mailbox.handle(MailboxRequest.parse(raw));
  });
  // --- Daily briefing (start) ---
  // One per floor, kept by the building; this stands for the one of the floor on show.
  const briefing = building.briefingOnShow();
  ipcMain.handle(CHANNELS.briefing, (event, raw: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return briefing.handle(raw);
  });
  // --- Daily briefing (end) ---
  const concepts = new CharacterConcepts(app.getPath("userData"));
  ipcMain.handle(CHANNELS.concepts, (event, raw: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return concepts.handle(raw);
  });
  // This computer's load, for the server racks: often while something runs, rarely otherwise.
  const racksBusy = () => officeHost.engine.getState().floors.some((floor) => officeHost.engine.getState(floor.floorNumber).rack.isTrainingOrBenchmarking);
  let shown: Hardware = {};
  const hardware = new HardwareMonitor((measured) => {
    // While nothing runs, small movements are not worth redrawing the office for.
    const moved = (["cpuPercent", "gpuUtilizationPercent", "gpuVramPercent"] as const).some((key) => {
      const before = shown[key], after = measured[key];
      if (before === undefined || after === undefined) return before !== after;
      return Math.abs(after - before) >= 5 || (before > RACK_HOT_PERCENT) !== (after > RACK_HOT_PERCENT);
    });
    if (!moved && !racksBusy()) return;
    shown = measured;
    officeHost.engine.setHardware(measured);
  }, racksBusy);
  app.once("before-quit", () => hardware.dispose());
  hardware.start();
  ipcMain.handle(CHANNELS.pickProject, async (event) => {
    if (!trusted(event) || !mainWindow) throw new Error("Untrusted sender.");
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: "Choose the project for CLAUDE.md",
      properties: ["openDirectory"],
    });
    return canceled || !filePaths[0] ? null : studio.choose(filePaths[0]);
  });
  ipcMain.handle(CHANNELS.draft, (event, job: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted sender.");
    return generateInstructions(job);
  });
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
  attachAmbient(window, devServerUrl);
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
    registerIpc(officeHost, storage);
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
