import { describe, expect, it } from "vitest";
import { parseAgentConfig, pickCharacterId, validateAgentRelationships } from "@agent-office/core";
import { CHARACTER_IDS } from "@agent-office/shared";
import { loadSampleConfig, NOW, sampleTeam } from "./helpers";

const parse = (raw: unknown) => parseAgentConfig(raw, { now: NOW });
const messages = (raw: unknown) => {
  const result = parse(raw);
  return result.ok ? [] : result.issues.map((issue) => issue.message);
};

describe("parseAgentConfig", () => {
  it("imports the sample team and fills in defaults", () => {
    const result = parse(loadSampleConfig());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(5);
    expect(result.value[1]).toMatchObject({
      id: "researcher",
      source: "custom",
      parentAgentId: "orchestrator",
      status: "unknown",
      createdAt: NOW,
    });
    expect(CHARACTER_IDS).toContain(result.value[1]?.appearance.characterId);
  });

  it("accepts a bare array and a null parent", () => {
    const result = parse([{ id: "solo", name: "Solo", role: "Developer", parentAgentId: null }]);
    expect(result.ok && result.value[0]?.parentAgentId).toBe(undefined);
  });

  it("keeps runtime state of agents that already exist", () => {
    const existing = sampleTeam().map((agent) => ({ ...agent, status: "working" as const, createdAt: 5 }));
    const result = parseAgentConfig(loadSampleConfig(), { now: NOW, existing });
    expect(result.ok && result.value[0]).toMatchObject({ status: "working", createdAt: 5, updatedAt: NOW });
  });

  it("reports malformed configurations with the path of the problem", () => {
    expect(messages("nope")).not.toEqual([]);
    expect(messages({ agents: [{ id: "a", name: "A" }] }).join()).toContain("agents[0].role");
    expect(messages({ agents: [{ id: "bad id!", name: "A", role: "Dev" }] }).join()).toContain("agents[0].id");
    expect(messages({ agents: [{ id: "a", name: "A", role: "Dev", tools: "Bash" }] }).join()).toContain(
      "agents[0].tools",
    );
  });

  it("rejects duplicate ids, unknown parents, self-parents and cycles", () => {
    const agent = (id: string, parentAgentId?: string) => ({ id, name: id, role: "Developer", parentAgentId });
    expect(messages([agent("a"), agent("a")]).join()).toContain("more than once");
    expect(messages([agent("a", "ghost")]).join()).toContain("does not exist");
    expect(messages([agent("a", "a")]).join()).toContain("own parent");
    expect(messages([agent("a", "c"), agent("b", "a"), agent("c", "b")]).join()).toContain("cycle");
  });
});

describe("validateAgentRelationships", () => {
  it("accepts a valid hierarchy", () => {
    expect(validateAgentRelationships(sampleTeam())).toEqual([]);
  });
});

describe("pickCharacterId", () => {
  it("is stable for an id and spreads agents over several sprites", () => {
    expect(pickCharacterId("coder")).toBe(pickCharacterId("coder"));
    const picked = new Set(Array.from({ length: 40 }, (_, index) => pickCharacterId(`agent-${index}`)));
    expect(picked.size).toBeGreaterThan(4);
  });
});
