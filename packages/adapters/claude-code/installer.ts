import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOOK_SCRIPT_NAME, HOOK_SCRIPT_SOURCE } from "./hookScript";

/** The hook events Agent Office registers for. */
export const INSTALLED_HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "Notification",
  "Stop",
  "StopFailure",
  "TaskCreated",
  "TaskCompleted",
] as const;

export type HookPaths = {
  /** The Claude Code settings file to edit, normally `~/.claude/settings.json`. */
  settingsPath: string;
  /** Where the hook script is written. `connection.json` is expected one level up. */
  hookDir: string;
};

export type HookStatus = {
  settingsPath: string;
  settingsExists: boolean;
  /** True when every Agent Office hook is registered and the script exists. */
  installed: boolean;
  registeredEvents: string[];
  error?: string;
};

export type HookChange =
  | { ok: true; changed: number; backupPath: string | null }
  | { ok: false; error: string };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

export function defaultClaudeSettingsPath(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "settings.json");
}

/** True for a hook handler that Agent Office installed (identified by the script file name). */
function isAgentOfficeHandler(handler: unknown): boolean {
  if (!isObject(handler)) return false;
  const parts = [handler.command, ...(Array.isArray(handler.args) ? handler.args : [])];
  return parts.some((part) => typeof part === "string" && part.includes(HOOK_SCRIPT_NAME));
}

function createHandler(scriptPath: string): Json {
  const script = scriptPath.replace(/\\/g, "/");
  // `async` keeps Claude Code from waiting on the hook. Shell form works on every Claude Code
  // version; exec form is only needed for paths a shell would reinterpret.
  const common = { type: "command", async: true, timeout: 5 };
  return /^[\w .:/~@()+,=-]+$/.test(script)
    ? { ...common, command: `node "${script}"` }
    : { ...common, command: "node", args: [script] };
}

function readSettings(settingsPath: string): { settings: Json; exists: boolean } | { error: string } {
  if (!existsSync(settingsPath)) return { settings: {}, exists: false };
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, ""));
    if (!isObject(parsed)) return { error: "The Claude Code settings file does not contain a JSON object." };
    if (parsed.hooks !== undefined && !isObject(parsed.hooks)) {
      return { error: 'The "hooks" entry in the Claude Code settings file is not an object.' };
    }
    return { settings: parsed, exists: true };
  } catch (error) {
    return { error: `The Claude Code settings file could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function backup(settingsPath: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const backupPath = `${settingsPath}.agent-office-backup-${stamp}`;
  copyFileSync(settingsPath, backupPath);
  return backupPath;
}

function writeSettings(settingsPath: string, settings: Json): void {
  mkdirSync(path.dirname(settingsPath), { recursive: true });
  const temporary = `${settingsPath}.agent-office-tmp`;
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  renameSync(temporary, settingsPath);
}

function registeredEvents(settings: Json): string[] {
  const hooks = isObject(settings.hooks) ? settings.hooks : {};
  return Object.entries(hooks)
    .filter(
      ([, groups]) =>
        Array.isArray(groups) &&
        groups.some((group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isAgentOfficeHandler)),
    )
    .map(([event]) => event);
}

export function hookStatus(paths: HookPaths): HookStatus {
  const read = readSettings(paths.settingsPath);
  const base = { settingsPath: paths.settingsPath, settingsExists: existsSync(paths.settingsPath) };
  if ("error" in read) return { ...base, installed: false, registeredEvents: [], error: read.error };
  const events = registeredEvents(read.settings);
  const scriptExists = existsSync(path.join(paths.hookDir, HOOK_SCRIPT_NAME));
  return {
    ...base,
    installed: scriptExists && INSTALLED_HOOK_EVENTS.every((event) => events.includes(event)),
    registeredEvents: events,
  };
}

/**
 * Registers the Agent Office hook for every supported event. Existing hooks are left as they
 * are, nothing is registered twice, and the settings file is backed up before it is changed.
 */
export function installHooks(paths: HookPaths, now: number = Date.now()): HookChange {
  try {
    const read = readSettings(paths.settingsPath);
    if ("error" in read) return { ok: false, error: read.error };

    mkdirSync(paths.hookDir, { recursive: true });
    const scriptPath = path.join(paths.hookDir, HOOK_SCRIPT_NAME);
    writeFileSync(scriptPath, HOOK_SCRIPT_SOURCE, "utf8");

    const settings = read.settings;
    const hooks: Json = isObject(settings.hooks) ? settings.hooks : {};
    const handler = createHandler(scriptPath);
    let changed = 0;

    for (const event of INSTALLED_HOOK_EVENTS) {
      const existing = hooks[event];
      if (existing !== undefined && !Array.isArray(existing)) {
        return { ok: false, error: `The "${event}" hooks in the Claude Code settings file are not a list.` };
      }
      const groups: unknown[] = existing ?? [];
      let found = false;
      for (const group of groups) {
        if (!isObject(group) || !Array.isArray(group.hooks)) continue;
        group.hooks = group.hooks.map((candidate: unknown) => {
          if (!isAgentOfficeHandler(candidate)) return candidate;
          // Already registered: keep one entry and make sure it points at the current script.
          if (found) return null;
          found = true;
          if (JSON.stringify(candidate) !== JSON.stringify(handler)) changed++;
          return handler;
        }).filter((candidate: unknown) => candidate !== null);
      }
      if (!found) {
        groups.push({ hooks: [handler] });
        changed++;
      }
      hooks[event] = groups;
    }

    if (changed === 0) return { ok: true, changed: 0, backupPath: null };
    const backupPath = read.exists ? backup(paths.settingsPath, now) : null;
    settings.hooks = hooks;
    writeSettings(paths.settingsPath, settings);
    return { ok: true, changed, backupPath };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Removes only what `installHooks` added. Hooks from other tools are not touched. */
export function uninstallHooks(paths: HookPaths, now: number = Date.now()): HookChange {
  try {
    const read = readSettings(paths.settingsPath);
    if ("error" in read) return { ok: false, error: read.error };
    rmSync(path.join(paths.hookDir, HOOK_SCRIPT_NAME), { force: true });

    const settings = read.settings;
    if (!isObject(settings.hooks)) return { ok: true, changed: 0, backupPath: null };
    const hooks = settings.hooks;
    let changed = 0;

    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue;
      const kept = groups.flatMap((group: unknown) => {
        if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
        const remaining = group.hooks.filter((candidate: unknown) => !isAgentOfficeHandler(candidate));
        const removed = group.hooks.length - remaining.length;
        if (removed === 0) return [group];
        changed += removed;
        // A group that only existed for our hook goes away with it.
        return remaining.length === 0 ? [] : [{ ...group, hooks: remaining }];
      });
      if (kept.length === 0 && groups.length > 0) delete hooks[event];
      else hooks[event] = kept;
    }

    if (changed === 0) return { ok: true, changed: 0, backupPath: null };
    const backupPath = backup(paths.settingsPath, now);
    if (Object.keys(hooks).length === 0) delete settings.hooks;
    writeSettings(paths.settingsPath, settings);
    return { ok: true, changed, backupPath };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
