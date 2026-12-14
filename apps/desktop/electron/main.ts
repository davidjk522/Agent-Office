import path from "node:path";
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { OfficeStore } from "@agent-office/storage";
import { registerStateIpc } from "./ipc/state";

// Lets tests and side-by-side installs use an isolated data directory.
const userDataOverride = process.env.AGENT_OFFICE_USER_DATA;
if (userDataOverride) app.setPath("userData", path.resolve(userDataOverride));

const devServerUrl = process.env.VITE_DEV_SERVER_URL;

let mainWindow: BrowserWindow | null = null;
let store: OfficeStore | null = null;
let storeError: string | null = null;

function openStore(): void {
  try {
    store = new OfficeStore(path.join(app.getPath("userData"), "agent-office.sqlite"));
  } catch (error) {
    storeError = `The local database could not be opened: ${error instanceof Error ? error.message : String(error)}`;
    console.error(storeError);
  }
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

  void app.whenReady().then(() => {
    openStore();
    registerStateIpc(
      ipcMain,
      () => store,
      (event) => mainWindow !== null && event.sender === mainWindow.webContents,
      () => storeError,
    );
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    store?.close();
    store = null;
  });
}
