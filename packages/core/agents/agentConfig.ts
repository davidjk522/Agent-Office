import {
  AgentConfigFileSchema,
  AgentInputSchema,
  CHARACTER_IDS,
  type Agent,
  type ParsedAgentInput,
} from "@agent-office/shared";
import { hasErrors, type Issue } from "../issues";
import { validateAgentRelationships } from "./validateAgents";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

type SchemaIssue = { path: ReadonlyArray<PropertyKey>; message: string };

function toIssues(schemaIssues: readonly SchemaIssue[]): Issue[] {
  return schemaIssues.map((issue) => {
    const where = issue.path
      .map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`))
      .join("")
      .replace(/^\./, "");
    return {
      severity: "error",
      code: "invalid-config",
      message: where ? `${where}: ${issue.message}` : issue.message,
    };
  });
}

/** Deterministically picks a character sprite for an agent id. */
export function pickCharacterId(agentId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < agentId.length; i++) {
    hash ^= agentId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return CHARACTER_IDS[(hash >>> 0) % CHARACTER_IDS.length] ?? CHARACTER_IDS[0];
}

/**
 * Builds a full agent from a validated definition. Runtime state (status, task, creation time)
 * is carried over from `existing`; a new agent starts as "unknown" because nothing has been
 * observed about it yet.
 */
export function buildAgent(input: ParsedAgentInput, now: number, existing?: Agent): Agent {
  // A definition that states an appearance decides the color and the custom look (including "none").
  const { color, custom } = input.appearance ?? existing?.appearance ?? {};
  return {
    id: input.id,
    name: input.name,
    role: input.role,
    ...(input.jobDescription ? { jobDescription: input.jobDescription } : {}),
    source: input.source,
    ...(input.parentAgentId !== undefined ? { parentAgentId: input.parentAgentId } : {}),
    responsibilities: [...input.responsibilities],
    tools: [...input.tools],
    status: existing?.status ?? "unknown",
    ...(existing?.currentTaskId !== undefined ? { currentTaskId: existing.currentTaskId } : {}),
    appearance: {
      characterId:
        input.appearance?.characterId ?? existing?.appearance.characterId ?? pickCharacterId(input.id),
      ...(color !== undefined ? { color } : {}),
      ...(custom !== undefined ? { custom: { ...custom } } : {}),
    },
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** Parses and validates a whole agent configuration (`{ agents: [...] }` or a bare array). */
export function parseAgentConfig(
  raw: unknown,
  options: { now: number; existing?: readonly Agent[] },
): ParseResult<Agent[]> {
  const parsed = AgentConfigFileSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: toIssues(parsed.error.issues) };

  const existing = new Map((options.existing ?? []).map((agent) => [agent.id, agent]));
  const agents = parsed.data.agents.map((input) => buildAgent(input, options.now, existing.get(input.id)));
  const issues = validateAgentRelationships(agents);
  return hasErrors(issues) ? { ok: false, issues } : { ok: true, value: agents };
}

/** Parses a single agent definition without checking its relationships. */
export function parseAgentInput(raw: unknown): ParseResult<ParsedAgentInput> {
  const parsed = AgentInputSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, issues: toIssues(parsed.error.issues) };
}

/** Removes an agent; its direct reports are handed to the removed agent's own parent. */
export function removeAgent(agents: readonly Agent[], agentId: string, now: number): Agent[] {
  const removed = agents.find((agent) => agent.id === agentId);
  if (!removed) return [...agents];

  return agents
    .filter((agent) => agent.id !== agentId)
    .map((agent) => {
      if (agent.parentAgentId !== agentId) return agent;
      const { parentAgentId: _dropped, ...rest } = agent;
      return {
        ...rest,
        ...(removed.parentAgentId !== undefined ? { parentAgentId: removed.parentAgentId } : {}),
        updatedAt: now,
      };
    });
}
