import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  defaultClaudeSettingsPath,
  hookStatus,
  installHooks,
  uninstallHooks,
  type HookPaths,
} from "@agent-office/adapters/claude-code/installer";
import { startEventServer, type EventServer, type ServerBackend } from "@agent-office/local-event-server";
import { DEFAULT_SERVER_PORT } from "@agent-office/shared";
import type { ClaudeStatus, IntegrationCommand, ServerStatus } from "./ipc/channels";

/**
 * Owns what connects Agent Office to the outside: the local event server, the connection file
 * that tells hook scripts and extensions how to reach it, and the Claude Code hook installer.
 */
export class Integrations {
  /** Shared folder for the connection file and hook script; other tools look here. */
  readonly home = path.resolve(process.env.AGENT_OFFICE_HOME ?? path.join(homedir(), ".agent-office"));
  private readonly connectionFile = path.join(this.home, "connection.json");
  private readonly token = randomBytes(32).toString("hex");
  private server: EventServer | null = null;
  private serverError: string | null = null;

  async start(backend: ServerBackend): Promise<void> {
    const preferred = Number(process.env.AGENT_OFFICE_PORT ?? DEFAULT_SERVER_PORT);
    try {
      this.server = await startEventServer({
        backend,
        token: this.token,
        port: Number.isInteger(preferred) && preferred >= 0 && preferred < 65536 ? preferred : DEFAULT_SERVER_PORT,
      });
      mkdirSync(this.home, { recursive: true });
      writeFileSync(
        this.connectionFile,
        `${JSON.stringify({ port: this.server.port, token: this.token, pid: process.pid }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
    } catch (error) {
      this.serverError = error instanceof Error ? error.message : String(error);
      console.error(`The local event server could not start: ${this.serverError}`);
    }
  }

  serverStatus(): ServerStatus {
    return {
      running: this.server !== null,
      port: this.server?.port ?? null,
      error: this.serverError,
      connectionFile: this.connectionFile,
    };
  }

  claude(raw: unknown): ClaudeStatus {
    const paths: HookPaths = {
      settingsPath: path.resolve(process.env.AGENT_OFFICE_CLAUDE_SETTINGS ?? defaultClaudeSettingsPath()),
      hookDir: path.join(this.home, "hooks"),
    };
    const action = (raw as Partial<IntegrationCommand> | null)?.action;
    if (action !== "install" && action !== "uninstall") return hookStatus(paths);

    const result = action === "install" ? installHooks(paths) : uninstallHooks(paths);
    const status = hookStatus(paths);
    if (!result.ok) return { ...status, error: result.error };
    const done = action === "install" ? "Hooks installed." : "Hooks removed.";
    return {
      ...status,
      message:
        result.changed === 0
          ? "Nothing needed to change."
          : `${done}${result.backupPath ? ` Your previous settings were saved to ${result.backupPath}.` : ""}`,
    };
  }

  async stop(): Promise<void> {
    try {
      // Only remove the connection file if it is still ours; another instance may have replaced it.
      const current = JSON.parse(readFileSync(this.connectionFile, "utf8")) as { token?: string };
      if (current.token === this.token) rmSync(this.connectionFile, { force: true });
    } catch {
      // No connection file to clean up.
    }
    await this.server?.close();
    this.server = null;
  }
}
