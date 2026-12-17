import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage, OfficeEngine } from "@agent-office/core";
import { CharacterStudio, generateInstructions } from "../../apps/desktop/electron/instructions";

describe("character instructions", () => {
  let directory: string;
  let file: string;
  let studio: CharacterStudio;
  let engine: OfficeEngine;
  const save = (id: string, body: string, originalId?: string) => studio.change({
    type: "saveAgent", originalId, input: { id, name: id, role: "Developer", jobDescription: body },
    instructions: { file, body },
  });

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "office-instructions-"));
    const storage = new MemoryStorage();
    engine = new OfficeEngine(storage);
    studio = new CharacterStudio(engine, storage);
    file = studio.choose(directory);
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it("creates a missing file, keeps the other character's rules and preserves manual edits outside blocks", () => {
    expect(save("a", "First")).toEqual({ ok: true });
    const first = readFileSync(file, "utf8");
    studio.choose(directory);
    expect(save("b", "Second")).toEqual({ ok: true });
    writeFileSync(file, `\uFEFF# Heading\n${readFileSync(file, "utf8")}Manual footer`);
    expect(save("b", "Revised", "b")).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toContain("Revised");
    expect(studio.change({ type: "removeAgent", agentId: "b", keepFile: false })).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe(`\uFEFF# Heading\n${first}Manual footer`);
  });

  it("refuses to overwrite a modified section or advance the agent on a failed save", () => {
    save("review", "Review tests");
    const edited = readFileSync(file, "utf8").replace("Review tests", "Handwritten");
    writeFileSync(file, edited);
    expect(save("review", "New mission", "review").ok).toBe(false);
    expect(studio.link("review")?.body).toBe("Review tests");
    expect(engine.getState().agents[0]?.jobDescription).toBe("Review tests");
    expect(studio.change({ type: "removeAgent", agentId: "review", keepFile: false }).ok).toBe(false);
    expect(studio.change({ type: "removeAgent", agentId: "review", keepFile: true }).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(edited);
  });

  it("rejects unpicked targets, invalid agents and injected section boundaries before writing", () => {
    writeFileSync(file, "Manual");
    expect(save("a", "<!-- agent-office:b:end -->").ok).toBe(false);
    expect(save("a", "Read @private.md").ok).toBe(false);
    expect(save("a", "Missing original", "a").ok).toBe(false);
    studio.choose(path.join(directory, "other"));
    expect(save("a", "Wrong file").ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("Manual");
    expect(engine.getState().agents).toHaveLength(0);
  });

  it("does not substitute a cloud model or a fabricated draft when no local model is available", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ models: [{ name: "remote:cloud" }] }));
    vi.stubGlobal("fetch", fetch);
    await expect(generateInstructions({ role: "Reviewer", description: "Check tests" })).rejects.toThrow(/local Ollama/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
