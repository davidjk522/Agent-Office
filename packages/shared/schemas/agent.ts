import { z } from "zod";
import { AGENT_ACTIONS, AGENT_SOURCES, AGENT_STATUSES, MAX_AGENTS } from "../constants/index";

export const IdSchema = z
  .string()
  .trim()
  .min(1, "id is required")
  .max(64, "id must be at most 64 characters")
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "id may only contain letters, digits, '.', '_', ':' and '-'");

export const AgentSourceSchema = z.enum(AGENT_SOURCES);
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export const AgentActionSchema = z.enum(AGENT_ACTIONS);

const NameSchema = z.string().trim().min(1, "required").max(80);
const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "color must look like #a1b2c3");

export const AgentAppearanceSchema = z.object({
  characterId: z.string().min(1).max(64),
  color: ColorSchema.optional(),
});

export const AgentSchema = z.object({
  id: IdSchema,
  name: NameSchema,
  role: NameSchema,
  source: AgentSourceSchema,
  parentAgentId: IdSchema.optional(),
  responsibilities: z.array(z.string().trim().min(1).max(200)).max(50),
  tools: z.array(z.string().trim().min(1).max(100)).max(100),
  status: AgentStatusSchema,
  currentTaskId: z.string().min(1).max(128).optional(),
  appearance: AgentAppearanceSchema,
  /** True for agents registered automatically from observed events rather than by the user. */
  discovered: z.boolean().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

/** What a user supplies when importing or editing an agent; runtime fields are derived. */
export const AgentInputSchema = z.object({
  id: IdSchema,
  name: NameSchema,
  role: NameSchema,
  source: AgentSourceSchema.default("custom"),
  parentAgentId: IdSchema.nullish().transform((value) => value ?? undefined),
  responsibilities: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  tools: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  appearance: AgentAppearanceSchema.partial().optional(),
});

/** Accepts `{ "agents": [...] }` or a bare array of agents. */
export const AgentConfigFileSchema = z.preprocess(
  (value) => (Array.isArray(value) ? { agents: value } : value),
  z.object({
    agents: z.array(AgentInputSchema).max(MAX_AGENTS, `at most ${MAX_AGENTS} agents are supported`),
  }),
);
