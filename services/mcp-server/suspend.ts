import { execFile, execFileSync, type ChildProcess } from "node:child_process";

/** Signals a POSIX child directly; on Windows returns the PowerShell arguments that suspend or resume it. */
function plan(child: ChildProcess, pause: boolean): string[] | null {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) throw new Error("The managed process has exited.");
  if (process.platform !== "win32") {
    if (!child.kill(pause ? "SIGSTOP" : "SIGCONT")) throw new Error("The signal could not be delivered.");
    return null;
  }
  const method = pause ? "NtSuspendProcess" : "NtResumeProcess";
  return ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = "Stop"
    $child = Get-Process -Id ${child.pid}
    $handle = $child.Handle
    $entry = Get-CimInstance Win32_Process -Filter "ProcessId = ${child.pid}"
    if ($entry.ParentProcessId -ne ${process.pid} -or $child.HasExited) { throw "Child no longer managed" }
    Add-Type -Namespace Office -Name Child -MemberDefinition '[DllImport("ntdll.dll")] public static extern int ${method}(IntPtr handle);'
    if ([Office.Child]::${method}($handle) -ne 0) { throw "Process control failed" }
  `];
}

/** Never accept a PID from the network. Only control this process's own live child. */
export function setSuspended(child: ChildProcess, pause: boolean): void {
  const args = plan(child, pause);
  if (args) execFileSync("powershell.exe", args, { windowsHide: true, timeout: 15000 });
}

/** The same, without blocking the caller's event loop while Windows does it. */
export function setSuspendedAsync(child: ChildProcess, pause: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const args = plan(child, pause);
      if (!args) return resolve();
      execFile("powershell.exe", args, { windowsHide: true, timeout: 15000 }, (error) =>
        error ? reject(new Error("The process could not be paused or resumed.")) : resolve());
    } catch (error) {
      reject(error);
    }
  });
}
