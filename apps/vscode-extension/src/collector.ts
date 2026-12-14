import type * as vscode from "vscode";
import type { Report } from "./client";

/**
 * The parts of the VS Code API the collector uses. All of them are stable APIs; nothing here
 * relies on proposed APIs or on Copilot internals.
 */
export type CollectorApi = {
  workspace: Pick<typeof vscode.workspace, "onDidChangeTextDocument" | "onDidSaveTextDocument" | "asRelativePath">;
  window: Pick<typeof vscode.window, "onDidOpenTerminal" | "onDidCloseTerminal" | "onDidEndTerminalShellExecution">;
  languages: Pick<typeof vscode.languages, "onDidChangeDiagnostics" | "getDiagnostics">;
  DiagnosticSeverity: Pick<typeof vscode.DiagnosticSeverity, "Error" | "Warning">;
};

export type CollectorOptions = {
  /** Edits to one file are summed up and reported once per this interval. */
  changeDebounceMs?: number;
  diagnosticsDebounceMs?: number;
  reportTerminalCommands?: boolean;
};

/**
 * Observes the workspace and reports what happened. These APIs do not say who made a change (a
 * person, Copilot or another extension), so no report from here names an agent, and no file
 * content is ever read or sent.
 */
export function startCollector(api: CollectorApi, emit: (report: Report) => void, options: CollectorOptions = {}): vscode.Disposable {
  const changeDebounceMs = options.changeDebounceMs ?? 2000;
  const diagnosticsDebounceMs = options.diagnosticsDebounceMs ?? 1500;
  const changes = new Map<string, { count: number; languageId: string; timer: ReturnType<typeof setTimeout> }>();
  let diagnosticsTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDiagnostics = "";

  const isFile = (document: vscode.TextDocument) => document.uri.scheme === "file";
  const relative = (document: vscode.TextDocument) => api.workspace.asRelativePath(document.uri, false);
  const flushChange = (path: string) => {
    const entry = changes.get(path);
    if (!entry) return;
    clearTimeout(entry.timer);
    changes.delete(path);
    emit({ kind: "document.changed", path, languageId: entry.languageId, changes: entry.count });
  };

  const subscriptions: vscode.Disposable[] = [
    api.workspace.onDidChangeTextDocument((event) => {
      if (!isFile(event.document) || event.contentChanges.length === 0) return;
      const path = relative(event.document);
      const entry = changes.get(path);
      if (entry) {
        entry.count += event.contentChanges.length;
        return;
      }
      changes.set(path, {
        count: event.contentChanges.length,
        languageId: event.document.languageId,
        timer: setTimeout(() => flushChange(path), changeDebounceMs),
      });
    }),

    api.workspace.onDidSaveTextDocument((document) => {
      if (!isFile(document)) return;
      const path = relative(document);
      flushChange(path);
      emit({ kind: "document.saved", path, languageId: document.languageId });
    }),

    api.window.onDidOpenTerminal((terminal) => emit({ kind: "terminal.opened", terminalName: terminal.name })),
    api.window.onDidCloseTerminal((terminal) => emit({ kind: "terminal.closed", terminalName: terminal.name })),

    // Requires shell integration; without it VS Code does not report executions at all.
    api.window.onDidEndTerminalShellExecution((event) => {
      emit({
        kind: "terminal.executed",
        ...(options.reportTerminalCommands === false ? {} : { command: event.execution.commandLine.value.slice(0, 300) }),
        ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
      });
    }),

    api.languages.onDidChangeDiagnostics(() => {
      if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
      diagnosticsTimer = setTimeout(() => {
        diagnosticsTimer = null;
        let errors = 0;
        let warnings = 0;
        let files = 0;
        for (const [, diagnostics] of api.languages.getDiagnostics()) {
          const relevant = diagnostics.filter(
            (item) => item.severity === api.DiagnosticSeverity.Error || item.severity === api.DiagnosticSeverity.Warning,
          );
          if (relevant.length === 0) continue;
          files++;
          errors += relevant.filter((item) => item.severity === api.DiagnosticSeverity.Error).length;
          warnings += relevant.length - relevant.filter((item) => item.severity === api.DiagnosticSeverity.Error).length;
        }
        const summary = `${errors}/${warnings}/${files}`;
        if (summary === lastDiagnostics) return;
        lastDiagnostics = summary;
        emit({ kind: "diagnostics.changed", errors, warnings, files });
      }, diagnosticsDebounceMs);
    }),
  ];

  return {
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      for (const entry of changes.values()) clearTimeout(entry.timer);
      changes.clear();
      if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
    },
  };
}
