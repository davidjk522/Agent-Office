import path from "node:path";
import { BrowserWindow, ipcMain, screen, type IpcMainEvent } from "electron";
import { CHANNELS } from "./ipc/channels";
import { widgetBounds, type WidgetState } from "./ipc/ambient";
import { monitorQuiet } from "./monitorQuiet";

/** The main renderer owns live state. The widget gets a display-only projection, never a second host connection. */
export function attachAmbient(main: BrowserWindow, devServerUrl?: string): void {
  let widget: BrowserWindow | null = null;
  let current: WidgetState = { mode: "off", agents: [] };
  let stopMonitor: (() => void) | undefined;
  const area = () => screen.getDisplayMatching(main.getBounds()).workArea;
  const position = () => {
    if (widget && current.mode !== "off") widget.setBounds(widgetBounds(current.mode, area()));
  };
  const closeWidget = () => {
    widget?.destroy();
    widget = null;
  };
  const publish = (event: IpcMainEvent, next: WidgetState) => {
    if (event.sender !== main.webContents || !next || !Array.isArray(next.agents)) return;
    if (next.mode !== "off" && next.mode !== "strip" && next.mode !== "focus") return;
    const changedMode = next.mode !== current.mode;
    current = next;
    if (current.mode === "off" || !current.agents.length) return closeWidget();
    if (widget) {
      if (changedMode) position();
      widget.webContents.send(CHANNELS.ambientWidget, current);
      return;
    }

    const win = new BrowserWindow({
      ...widgetBounds(current.mode, area()),
      alwaysOnTop: true,
      transparent: true,
      frame: false,
      resizable: false,
      hasShadow: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    widget = win;
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.once("closed", () => {
      if (widget === win) widget = null;
    });
    const loading = devServerUrl
      ? win.loadURL(new URL("#ambient", devServerUrl).href)
      : win.loadFile(path.join(__dirname, "../renderer/index.html"), { hash: "ambient" });
    void loading.catch(() => {
      if (widget !== win) return;
      closeWidget();
      main.webContents.send(CHANNELS.notice, "The ambient widget could not be opened.");
    });
  };
  const ready = (event: IpcMainEvent) => {
    if (!widget || event.sender !== widget.webContents) return;
    widget.webContents.send(CHANNELS.ambientWidget, current);
    widget.showInactive();
  };
  const hitTest = (event: IpcMainEvent, interactive: boolean) => {
    if (!widget || event.sender !== widget.webContents) return;
    if (interactive === true) widget.setIgnoreMouseEvents(false);
    else widget.setIgnoreMouseEvents(true, { forward: true });
  };
  const open = (event: IpcMainEvent, id: string) => {
    if (event.sender !== widget?.webContents || !current.agents.some((agent) => agent.id === id)) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    main.webContents.send(CHANNELS.ambientOpen, id);
  };
  const monitor = (event: IpcMainEvent, enabled: boolean) => {
    if (event.sender !== main.webContents) return;
    stopMonitor?.();
    stopMonitor = enabled === true ? monitorQuiet((state) => main.webContents.send(CHANNELS.ambientQuiet, state)) : undefined;
  };
  const reset = () => {
    stopMonitor?.();
    stopMonitor = undefined;
    closeWidget();
  };

  ipcMain.on(CHANNELS.ambientWidget, publish);
  ipcMain.on(CHANNELS.ambientReady, ready);
  ipcMain.on(CHANNELS.ambientHitTest, hitTest);
  ipcMain.on(CHANNELS.ambientOpen, open);
  ipcMain.on(CHANNELS.ambientMonitor, monitor);
  screen.on("display-metrics-changed", position);
  screen.on("display-removed", position);
  main.on("moved", position);
  main.webContents.on("did-start-loading", reset);
  main.webContents.on("render-process-gone", reset);
  main.once("closed", () => {
    reset();
    ipcMain.off(CHANNELS.ambientWidget, publish);
    ipcMain.off(CHANNELS.ambientReady, ready);
    ipcMain.off(CHANNELS.ambientHitTest, hitTest);
    ipcMain.off(CHANNELS.ambientOpen, open);
    ipcMain.off(CHANNELS.ambientMonitor, monitor);
    screen.off("display-metrics-changed", position);
    screen.off("display-removed", position);
  });
}
