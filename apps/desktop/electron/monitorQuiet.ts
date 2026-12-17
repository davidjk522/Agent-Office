import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import type { QuietState } from "./ipc/ambient";

// One local helper while auto-mute is enabled. No capture, window titles, or process names.
// A fullscreen window is a conservative proxy: Windows cannot always identify media playback.
const WINDOWS_CHECK = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class QuietCheck {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public int size; public Rect monitor, work; public int flags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref Info info);
  public static bool FullScreen() {
    IntPtr window = GetForegroundWindow();
    Rect rect;
    Info info = new Info { size = Marshal.SizeOf(typeof(Info)) };
    return window != IntPtr.Zero && window != GetShellWindow() && GetWindowRect(window, out rect)
      && GetMonitorInfo(MonitorFromWindow(window, 2), ref info) && rect.Equals(info.monitor);
  }
}
'@
function MicActive {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone'
  if (Test-Path -LiteralPath $key) {
    foreach ($app in Get-ChildItem -LiteralPath $key -Recurse) {
      if ($app.GetValue('LastUsedTimeStart', 0) -gt 0 -and $app.GetValue('LastUsedTimeStop', -1) -eq 0) {
        return $true
      }
    }
  }
  return $false
}
while ($null -ne [Console]::ReadLine()) {
  if ([QuietCheck]::FullScreen() -or (MicActive)) { 'quiet' } else { 'clear' }
}
`;

export function monitorQuiet(report: (state: QuietState) => void): () => void {
  if (process.platform !== "win32" || !process.env.SystemRoot) {
    report("unavailable");
    return () => {};
  }
  const executable = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_CHECK], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let last: QuietState = "checking";
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearInterval(poll);
    clearTimeout(timeout);
    child.kill();
  };
  const failed = () => {
    if (stopped) return;
    stop();
    report("unavailable");
  };
  const poll = setInterval(() => child.stdin.write("\n"), 2500);
  const timeout = setTimeout(failed, 12000);
  child.on("error", failed);
  child.on("exit", failed);
  child.stdin.on("error", failed);
  createInterface({ input: child.stdout }).on("line", (state) => {
    if (stopped || (state !== "quiet" && state !== "clear")) return;
    timeout.refresh();
    if (state !== last) report(state);
    last = state;
  });
  child.stdin.write("\n");
  return stop;
}
