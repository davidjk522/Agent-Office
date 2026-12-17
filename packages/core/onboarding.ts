import type { AgentEvent } from "@agent-office/shared";
import { classifyTool, type ToolKind } from "./events/tools";

/** A read of a key document that has started and has not reported how it ended. */
type PendingRead = { call: string; toolName: string; doc: string };

/** Whether a new session read the project's key documents before it started changing files. */
export type Onboarding = {
  completed: boolean;
  readDocsCount: number;
  /** The key documents read so far. */
  docs: string[];
  /** The session edited a file before it had read enough. */
  warned: boolean;
  /** Reads in progress: a document counts once its read has succeeded. Absent when there are none. */
  pending?: PendingRead[];
};
export type OnboardingChange = {
  /** Undefined for an agent whose session start was never seen: nothing is claimed about it. */
  state?: Onboarding;
  completed?: boolean;
  skipped?: boolean;
};

/** A session that has read this many different key documents knows the project. */
export const ONBOARDING_DOCS = 2;
const MAX_PENDING = 20;
/** A session that picks up an earlier conversation is not new: it already has what it read then. */
const CONTINUED = new Set(["resume", "compact"]);

const KEY_NAMES = /^(?:claude\.md|agents\.md|package\.json|tsconfig\.json|pyproject\.toml|cargo\.toml|go\.mod|requirements\.txt|dockerfile|makefile)$/;
/** README*, CONTRIBUTING*, ARCHITECTURE* and DESIGN*: the word, then nothing or a separator. */
const KEY_PREFIXES = /^(?:readme|contributing|architecture|design)(?:[._-].*)?$/;
const TEXT_EXTENSIONS = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "org"]);
/** Other projects' files: the README of a dependency says nothing about this project. */
const DEPENDENCY_FOLDERS = new Set(["node_modules", "site-packages", "vendor", ".venv", "venv"]);
const WILDCARD = /[*?[\]{}]/;

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/**
 * The path, with forward slashes, when it names one of a project's key documents: CLAUDE.md,
 * AGENTS.md, README*, CONTRIBUTING*, ARCHITECTURE*, DESIGN*, a Markdown file under a `docs`
 * folder, or core configuration. Names are compared without regard to case.
 */
export function keyDocument(file: string): string | undefined {
  const path = file.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  const name = segments.at(-1)?.toLowerCase();
  if (!name) return undefined;
  const folders = segments.slice(0, -1).map((segment) => segment.toLowerCase());
  if (folders.some((folder) => DEPENDENCY_FOLDERS.has(folder))) return undefined;
  const extension = name.includes(".") ? (name.split(".").pop() ?? "") : undefined;
  const key = KEY_NAMES.test(name) ||
    (KEY_PREFIXES.test(name) && (extension === undefined || TEXT_EXTENSIONS.has(extension))) ||
    (folders.includes("docs") && name.endsWith(".md"));
  return key ? path.slice(-240) : undefined;
}

/** The key document a glob or search pattern names outright; a pattern with a wildcard in the file name names none. */
function namedByPattern(pattern: string): string | undefined {
  const segments = pattern.trim().replaceAll("\\.", ".").replaceAll("\\", "/").split("/").filter((segment) => segment !== "" && segment !== ".");
  const name = segments.at(-1);
  if (!name || /[*?[\]{}()|^$+\s]/.test(name)) return undefined;
  return keyDocument(segments.filter((segment) => !WILDCARD.test(segment)).join("/"));
}

/** The key document a read or search tool call is about, if any. */
function documentOf(payload: AgentEvent["payload"], kind: ToolKind): string | undefined {
  for (const value of [payload.filePath, payload.path]) {
    const doc = keyDocument(text(value) ?? "");
    if (doc) return doc;
  }
  if (kind !== "search") return undefined;
  for (const value of [payload.pattern, payload.glob]) {
    const doc = namedByPattern(text(value) ?? "");
    if (doc) return doc;
  }
  return undefined;
}

/** One file spelled two ways (relative and absolute, or in another case) is one document. */
function sameDocument(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

function warn(state: Onboarding): OnboardingChange {
  return state.warned ? { state } : { state: { ...state, warned: true }, skipped: true };
}

function count(state: Onboarding, doc: string): OnboardingChange {
  if (state.docs.some((known) => sameDocument(known, doc))) return { state };
  const docs = [...state.docs, doc];
  if (docs.length < ONBOARDING_DOCS) return { state: { ...state, docs, readDocsCount: docs.length } };
  const { pending: _done, ...rest } = state;
  return { state: { ...rest, docs, readDocsCount: docs.length, completed: true }, completed: true };
}

function without(state: Onboarding, read: PendingRead): Onboarding {
  const { pending = [], ...rest } = state;
  const left = pending.filter((item) => item !== read);
  return left.length > 0 ? { ...rest, pending: left } : rest;
}

/**
 * Follows a new session until it has read two different key documents of the project.
 *
 * - `session.started` begins it, unless the session resumes or compacts an earlier conversation.
 *   An agent whose session start was not seen has no state: nothing is claimed about it.
 * - A read or search tool counts its document when the call succeeds, not when it starts, so a
 *   read that failed or was rejected teaches nothing. A `file.read` event counts as well.
 * - An edit tool that names a file (or a `file.edited` event) before that is reported once as
 *   `skipped` and sets `warned`. Tools without a file, such as a to-do list, are not edits.
 * - Reading enough afterwards still completes it, exactly once. Simulated events change nothing.
 */
export function reduceOnboarding(state: Onboarding | undefined, event: AgentEvent): OnboardingChange {
  const { payload } = event;
  if (payload.simulated) return state ? { state } : {};
  if (event.type === "session.started") {
    return CONTINUED.has(String(payload.sessionSource)) ? {} : { state: { completed: false, readDocsCount: 0, docs: [], warned: false } };
  }
  if (!state) return {};
  if (state.completed) return { state };

  const toolName = text(payload.toolName) ?? "";
  const kind = classifyTool(toolName);
  const reads = kind === "read" || kind === "search";
  const edits = kind === "edit" && text(payload.filePath) !== undefined;
  const call = text(payload.toolUseId) ?? "";
  const mine = (read: PendingRead) => (call !== "" ? read.call === call : read.call === "" && read.toolName === toolName);

  switch (event.type) {
    case "tool.started": {
      if (edits) return warn(state);
      const doc = reads ? documentOf(payload, kind) : undefined;
      if (!doc) return { state };
      const pending = [...(state.pending ?? []).filter((read) => !mine(read)), { call, toolName, doc }].slice(-MAX_PENDING);
      return { state: { ...state, pending } };
    }
    case "tool.completed":
    case "tool.failed": {
      const started = state.pending?.find(mine);
      const rest = started ? without(state, started) : state;
      const failed = event.type === "tool.failed" || payload.skipped || payload.interrupted === true ||
        (typeof payload.exitCode === "number" && payload.exitCode !== 0);
      if (failed) return { state: rest };
      if (edits) return warn(rest);
      const doc = started?.doc ?? (reads ? documentOf(payload, kind) : undefined);
      return doc ? count(rest, doc) : { state: rest };
    }
    case "file.read": {
      const doc = keyDocument(text(payload.filePath) ?? "");
      return doc ? count(state, doc) : { state };
    }
    case "file.edited":
      return text(payload.filePath) ? warn(state) : { state };
    default:
      return { state };
  }
}