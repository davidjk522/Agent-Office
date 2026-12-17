import type { AgentEvent } from "@agent-office/shared";
import { redactText } from "./events/redact";

/** A failure an agent keeps running into, shown as a creature by its desk until the same command succeeds. */
export const BUG_TYPES = ["SYNTAX_GEAR", "NETWORK_SIGNAL", "MEMORY_SLIME", "GENERIC_BUG"] as const;
export type BugMonsterType = (typeof BUG_TYPES)[number];
export type BugMonster = {
  bugId: string;
  targetAgentId: string;
  type: BugMonsterType;
  /** What makes two failures the same bug: the kind of error and its normalized first line. */
  errorSignature: string;
  occurrenceCount: number;
  spawnedAt: number;
  command?: string;
  toolName?: string;
  /** The latest failures, oldest first. Kept in memory only. */
  attempts: { at: number; error: string }[];
  /** The agent that came over to help once the bug kept coming back. */
  helperAgentId?: string;
};
export type BugChange = {
  bugs: BugMonster[];
  /** A failure seen for the first time. */
  spawned?: BugMonster;
  /** A known failure that happened again. */
  repeated?: BugMonster;
  /** Bugs whose command finally succeeded. */
  resolved?: BugMonster[];
};
/** A bug that came back this many times calls for help. */
export const COLLAB_AT = 3;

/** The office remembers this many bugs; past it, the one seen longest ago is dropped. */
export const MAX_BUGS = 30;
/** How many of a bug's latest failures are kept, and how much of each error. */
export const MAX_ATTEMPTS = 5;
const ATTEMPT_ERROR_LENGTH = 500;
const SIGNATURE_LINE_LENGTH = 160;

/** What each kind of bug is called. */
export const BUG_LABELS: Record<BugMonsterType, string> = {
  SYNTAX_GEAR: "Syntax or type error",
  NETWORK_SIGNAL: "Network error",
  MEMORY_SLIME: "Out of memory",
  GENERIC_BUG: "Test or runtime failure",
};

const MEMORY: readonly RegExp[] = [
  /out\s?of\s?memory|\bOOM\b|\bENOMEM\b|\bMemoryError\b|cannot allocate memory|bad_alloc|allocation failed|heap limit/i,
  // A process the system killed says so at the start of a line, or after its process id.
  /\bSIGKILL\b|(?:^|[\r\n]|\d\s+)\s*Killed\b/,
];
const NETWORK: readonly RegExp[] = [
  /\bE(?:CONNREFUSED|CONNRESET|CONNABORTED|TIMEDOUT|NOTFOUND|AI_AGAIN|HOSTUNREACH|NETUNREACH|HOSTDOWN|NETDOWN|SOCKETTIMEDOUT)\b|\bcode E[45]\d\d\b/,
  /\bconnect(?:ion)?\s+(?:was\s+)?(?:refused|reset|timed out|closed|aborted)|\b(?:Connection|Connect|Network|DNS)Error\b|getaddrinfo|could not resolve (?:host|hostname|proxy)|name or service not known|temporary failure in name resolution|no such host|\bDNS\b|network (?:is )?unreachable|network error|fetch failed|failed to fetch|socket hang up|certificate (?:has expired|verify failed)|self[- ]signed certificate/i,
  // "timeout" and "timed out", but not a file or folder that happens to be called timeout.
  /\b(?:[a-z]*time[\s-]?out(?:error|exception)?|timed[\s-]out)\b(?![\\/-]|\.\w)/i,
  /\b(?:HTTP(?:\/\d(?:\.\d)?)?|HTTP error|status(?: code)?|response code)\s*[:=]?\s*[45]\d\d\b|\b[45]\d\d (?:Bad Request|Unauthorized|Forbidden|Not Found|Request Timeout|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)\b/i,
];
const SYNTAX: readonly RegExp[] = [
  /\b(?:TypeError|SyntaxError|ReferenceError|NameError|IndentationError|TabError|ImportError|ModuleNotFoundError|ParseError|CompileError)\b/,
  /\berror TS\d+|\berror\[E\d+\]|\berror CS\d+|\berror C\d{4}\b/,
  /cannot find (?:name|module|symbol|type|namespace)|is not assignable to|is not defined|does not exist on type|has no exported member|unexpected (?:token|identifier|end of (?:input|file|json)|indent|character|keyword|eof|reserved word)|unterminated (?:string|template|regular expression|comment)|invalid syntax|syntax error|parse error|parsing error|type error|type mismatch|mismatched types|compil(?:e|ation|er) error|compilation failed|failed to compile|could not compile|undefined reference to|undeclared (?:identifier|variable|name)|unresolved (?:import|reference)|expected expression|declaration or statement expected/i,
];
/** What a failed command was for, when its error text does not say what went wrong. */
const COMPILE_COMMAND = /\b(?:tsc|typecheck|type-check|mypy|pyright|javac|rustc|cargo\s+(?:check|build)|go\s+(?:build|vet))\b/i;
const NETWORK_COMMAND = /\b(?:curl|wget|ping|nslookup|invoke-webrequest|invoke-restmethod)\b/i;

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/**
 * Sorts a failure by its error text. Memory and network trouble are looked for first, because
 * they often arrive wrapped in a TypeError. Without a telling error the failed command decides.
 */
export function classifyError(error: string | undefined, command?: string): BugMonsterType {
  if (error) {
    const says = (patterns: readonly RegExp[]) => patterns.some((pattern) => pattern.test(error));
    if (says(MEMORY)) return "MEMORY_SLIME";
    if (says(NETWORK)) return "NETWORK_SIGNAL";
    if (says(SYNTAX)) return "SYNTAX_GEAR";
  }
  if (command && COMPILE_COMMAND.test(command)) return "SYNTAX_GEAR";
  if (command && NETWORK_COMMAND.test(command)) return "NETWORK_SIGNAL";
  return "GENERIC_BUG";
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
/** Lines of an error output that say nothing about the error: exit codes, echoed commands, stack frames, rules. */
const NOISE = /^(?:exit(?:ed with)? code:? -?\d+\.?|command failed(?: with exit code -?\d+)?:?.*|traceback \(most recent call last\):?|[>$] .*|at .+|file ".*", line \d+.*|[\^~\-=*_\s\u23af]{3,}|npm (?:err!|error|warn)(?: (?:code|errno|syscall|path|command|lifecycle|a complete log)\b.*)?|error:?|stderr:?|stdout:?)$/i;
const TELLING = /error|exception|fail|fatal|panic|denied|refused|not found|cannot|can't|could not|unable|timed? ?out|killed|invalid|unexpected|unresolved|out of memory/i;
const ERROR_CODE = /\bE[A-Z]{4,}\b/;

/** The first line of an error output that names the error, skipping exit codes, echoed commands and stack frames. */
export function firstErrorLine(error: string): string {
  const lines = error.split(/\r?\n/, 400).map((line) => line.replace(ANSI, "").trim()).filter((line) => line !== "");
  const candidates = lines.filter((line) => !NOISE.test(line));
  return candidates.find((line) => TELLING.test(line) || ERROR_CODE.test(line)) ?? candidates[0] ?? lines[0] ?? "";
}

/**
 * Makes the same error read the same wherever it happened: quoted values, addresses, paths,
 * line and column positions, hex and numbers are collapsed.
 */
export function normalizeError(line: string): string {
  return line
    .replace(ANSI, "")
    .replace(/(?<![A-Za-z0-9])(?:'[^'\n]{0,200}'|"[^"\n]{0,200}"|`[^`\n]{0,200}`|[\u2018\u201c][^\u2019\u201d\n]{0,200}[\u2019\u201d])(?![A-Za-z0-9])/g, "<q>")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)\]]+/gi, "<url>")
    .replace(/(?:[A-Za-z]:)?(?:\.{0,2}[\\/])?(?:[\w.@~+-]+[\\/])+[\w.@~+-]*/g, "<path>")
    // A bare file name in front of a position: "auth.test.ts:12:5", "main.rs(3,1)".
    .replace(/[\w.@-]+\.[A-Za-z]\w{0,5}(?=[:(]\d)/g, "<path>")
    .replace(/\b0x[0-9a-f]+\b/gi, "#")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, "#")
    .replace(/\d+(?:[.,:]\d+)*/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What makes two failures the same bug: the kind of error and its normalized first telling line.
 * A failure that reported no error text is told apart by its command, or else by its tool.
 */
export function errorSignature(type: BugMonsterType, error: string | undefined, command?: string, toolName?: string): string {
  const line = (error ? normalizeError(firstErrorLine(error)) : "") || command?.replace(/\s+/g, " ") || (toolName ? `${toolName} failed` : "failed");
  return `${type}: ${line.slice(0, SIGNATURE_LINE_LENGTH)}`;
}

/** The part of a signature that reads as a sentence: the normalized error line without the kind. */
export const signatureLine = (signature: string): string => signature.replace(/^[A-Z_]+: /, "");

/**
 * The command and tool of each tool call in progress, by agent and call: some sources name the
 * command only when a call starts, not when it ends.
 */
export type OpenCalls = Map<string, { command?: string; toolName?: string }>;
const MAX_OPEN_CALLS = 500;
/** Used when the caller keeps no memory of its own. An engine may pass its own instead. */
const SHARED_CALLS: OpenCalls = new Map();

/** A command as it is remembered and compared: as reported, with secrets blanked. */
const commandOf = (value: unknown): string | undefined => {
  const command = text(value)?.trim();
  return command ? redactText(command, 300) : undefined;
};

const fnv = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
};
const lastSeen = (bug: BugMonster): number => bug.attempts.at(-1)?.at ?? bug.spawnedAt;

/**
 * Follows the failures of tool runs. A failure is a `tool.failed`, or a finished tool or terminal
 * command that reports a non-zero exit code; a call that never ran or that the user interrupted is
 * neither a failure nor a success.
 *
 * - The first failure with a signature spawns a bug for that agent; the same signature again
 *   makes it come back. A bug remembers the command and tool of its latest failure.
 * - A bug is fixed when its agent successfully completes the same command or, for a bug without
 *   a command, the same tool. A command that succeeds fixes every bug of that agent that remembers
 *   it, whatever their errors were: the run that produced all of them now passes.
 * - Bugs outlive the session they appeared in. Simulated events create none.
 */
export function reduceBugs(bugs: BugMonster[], event: AgentEvent, calls: OpenCalls = SHARED_CALLS): BugChange {
  const { agentId, payload } = event;
  if (!agentId || payload.simulated) return { bugs };
  const callId = text(payload.toolUseId);
  const key = callId ? `${agentId}\n${callId}` : undefined;

  if (event.type === "tool.started") {
    const command = commandOf(payload.command);
    const toolName = text(payload.toolName);
    if (key && (command || toolName)) {
      calls.delete(key);
      calls.set(key, { ...(command ? { command } : {}), ...(toolName ? { toolName } : {}) });
      const oldest = calls.size > MAX_OPEN_CALLS ? calls.keys().next().value : undefined;
      if (oldest !== undefined) calls.delete(oldest);
    }
    return { bugs };
  }
  if (event.type !== "tool.completed" && event.type !== "tool.failed" && event.type !== "terminal.executed") return { bugs };

  const started = key ? calls.get(key) : undefined;
  if (key) calls.delete(key);
  if (payload.skipped || payload.interrupted === true) return { bugs };
  const command = commandOf(payload.command) ?? started?.command;
  const toolName = text(payload.toolName) ?? started?.toolName;
  const exitCode = typeof payload.exitCode === "number" && Number.isInteger(payload.exitCode) ? payload.exitCode : undefined;
  const failed = event.type === "tool.failed" || (exitCode !== undefined && exitCode !== 0);

  if (!failed) {
    // A terminal command that did not say how it ended proves nothing.
    if (event.type === "terminal.executed" && exitCode === undefined) return { bugs };
    const fixed = (bug: BugMonster) => bug.targetAgentId === agentId &&
      (bug.command !== undefined ? bug.command === command : bug.toolName !== undefined && bug.toolName === toolName);
    const resolved = bugs.filter(fixed);
    return resolved.length === 0 ? { bugs } : { bugs: bugs.filter((bug) => !fixed(bug)), resolved };
  }

  // Secrets are blanked before anything is remembered or told apart.
  const reported = text(payload.error)?.trim();
  const error = reported ? redactText(reported, 4000) : undefined;
  const type = classifyError(error, command);
  const signature = errorSignature(type, error, command, toolName);
  const attempt = { at: event.timestamp, error: redactText(error ?? (exitCode !== undefined ? `Exit code ${exitCode}` : ""), ATTEMPT_ERROR_LENGTH) };
  const seen = { ...(command ? { command } : {}), ...(toolName ? { toolName } : {}) };

  const known = bugs.find((bug) => bug.targetAgentId === agentId && bug.errorSignature === signature);
  if (known) {
    const repeated: BugMonster = { ...known, ...seen, occurrenceCount: known.occurrenceCount + 1, attempts: [...known.attempts, attempt].slice(-MAX_ATTEMPTS) };
    return { bugs: bugs.map((bug) => (bug === known ? repeated : bug)), repeated };
  }

  let bugId = `bug-${fnv(`${agentId}\n${signature}`)}-${Math.max(0, Math.trunc(event.timestamp)).toString(36)}`;
  while (bugs.some((bug) => bug.bugId === bugId)) bugId += "x";
  const spawned: BugMonster = { bugId, targetAgentId: agentId, type, errorSignature: signature, occurrenceCount: 1, spawnedAt: event.timestamp, ...seen, attempts: [attempt] };
  const next = [...bugs, spawned];
  while (next.length > MAX_BUGS) {
    // The newcomer stays; of the others, the one that has not been seen for the longest goes.
    let oldest = 0;
    for (let index = 1; index < next.length - 1; index++) {
      if (lastSeen(next[index] as BugMonster) < lastSeen(next[oldest] as BugMonster)) oldest = index;
    }
    next.splice(oldest, 1);
  }
  return { bugs: next, spawned };
}