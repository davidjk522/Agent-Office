import { describe, expect, it } from "vitest";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  EventGateway,
  MemoryStorage,
  MIN_SAMPLE_GAP_MS,
  type EngineStorage,
  OfficeEngine,
  scoreWorkload,
  STALE_AGENT_MS,
  STALE_TOOL_MS,
  summarizeTeamWorkload,
  workloadLevel,
  WorkloadSampler,
} from "@agent-office/core";
import { OfficeStore } from "@agent-office/storage";
import { DEFAULT_SETTINGS, type AgentWorkload } from "@agent-office/shared";
import { loadSampleConfig, NOW } from "./helpers";

const CONFIG = DEFAULT_SETTINGS.workload;

function setup(storage: EngineStorage = new MemoryStorage()) {
  let now = NOW;
  const engine = new OfficeEngine(storage, () => now);
  engine.load();
  engine.execute({ type: "importConfig", raw: loadSampleConfig() });
  const gateway = new EventGateway(engine, [createCustomAdapter()], () => now);
  const send = (event: CustomEvent) => {
    const result = gateway.ingest("custom", event);
    if (!result.ok) throw new Error(result.error);
  };
  const load = (agentId: string) => engine.getState().workloads.find((workload) => workload.agentId === agentId)!;
  return { engine, send, load, storage, advance: (ms: number) => (now += ms), now: () => now };
}

describe("workload scoring", () => {
  it("uses the documented formula, capped at 100", () => {
    expect(scoreWorkload({ activeTaskCount: 0, activeToolCount: 0, pendingTaskCount: 0 }, CONFIG)).toBe(0);
    expect(scoreWorkload({ activeTaskCount: 1, activeToolCount: 1, pendingTaskCount: 2 }, CONFIG)).toBe(50);
    expect(scoreWorkload({ activeTaskCount: 5, activeToolCount: 3, pendingTaskCount: 0 }, CONFIG)).toBe(100);
    expect(scoreWorkload({ activeTaskCount: 1, activeToolCount: 0, pendingTaskCount: 0 }, { ...CONFIG, taskWeight: 50 })).toBe(50);
  });

  it.each([
    [0, "idle"],
    [1, "low"],
    [30, "low"],
    [31, "moderate"],
    [60, "moderate"],
    [61, "high"],
    [85, "high"],
    [86, "overloaded"],
    [100, "overloaded"],
  ] as const)("classifies %i%% as %s", (score, level) => {
    expect(workloadLevel(score, CONFIG.thresholds)).toBe(level);
  });

  it("honours configured thresholds", () => {
    expect(workloadLevel(50, { low: 1, moderate: 20, high: 40, overloaded: 70 })).toBe("high");
  });
});

describe("workload from events", () => {
  it("is unknown until something has been observed about the agent", () => {
    const { load } = setup();
    expect(load("coder")).toMatchObject({ confidence: "unknown", estimatedWorkload: 0, activeTaskCount: 0 });
  });

  it("shows 0% for an agent that is known to have nothing to do", () => {
    const { send, load } = setup();
    send({ type: "session.started", agentId: "coder" });
    expect(load("coder")).toMatchObject({ confidence: "observed", estimatedWorkload: 0, workloadLevel: "idle" });
  });

  it("counts one running task with its tool calls, and updates as they end", () => {
    const { send, load } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 1, estimatedWorkload: 30, workloadLevel: "low", confidence: "observed" });

    send({ type: "tool.started", agentId: "coder", taskId: "t1", payload: { toolName: "Edit", toolUseId: "u1" } });
    send({ type: "tool.started", agentId: "coder", taskId: "t1", payload: { toolName: "Bash", toolUseId: "u2" } });
    expect(load("coder")).toMatchObject({ activeToolCount: 2, estimatedWorkload: 50, workloadLevel: "moderate" });

    send({ type: "tool.completed", agentId: "coder", payload: { toolUseId: "u1" } });
    send({ type: "tool.failed", agentId: "coder", payload: { toolUseId: "u2" } });
    expect(load("coder")).toMatchObject({ activeToolCount: 0, estimatedWorkload: 30 });
  });

  it("rises with concurrent tasks up to overloaded", () => {
    const { send, load } = setup();
    for (const taskId of ["a", "b", "c"]) send({ type: "task.started", agentId: "coder", taskId });
    expect(load("coder")).toMatchObject({ activeTaskCount: 3, estimatedWorkload: 90, workloadLevel: "overloaded" });
  });

  it("no longer counts completed and failed tasks", () => {
    const { send, load } = setup();
    for (const taskId of ["a", "b", "c"]) send({ type: "task.started", agentId: "coder", taskId });
    send({ type: "task.completed", agentId: "coder", taskId: "a" });
    send({ type: "task.failed", agentId: "coder", taskId: "b" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 1, estimatedWorkload: 30 });
    send({ type: "task.completed", agentId: "coder", taskId: "c" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 0, estimatedWorkload: 0, workloadLevel: "idle" });
  });

  it("keeps pending tasks apart from running ones", () => {
    const { send, load, engine } = setup();
    send({ type: "task.created", agentId: "coder", taskId: "later" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 0, pendingTaskCount: 1, estimatedWorkload: 5, workloadLevel: "low" });

    engine.setAssignedPending(new Map([["coder", 2]]));
    expect(load("coder")).toMatchObject({ pendingTaskCount: 3, estimatedWorkload: 15 });

    send({ type: "task.started", agentId: "coder", taskId: "later" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 1, pendingTaskCount: 2, estimatedWorkload: 40 });
  });

  it("does not treat waiting as load, and does not grow with time", () => {
    const { send, load, advance } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    send({ type: "agent.waiting", agentId: "coder", taskId: "t1" });
    expect(load("coder").estimatedWorkload).toBe(30);

    send({ type: "agent.waiting", agentId: "tester" });
    expect(load("tester")).toMatchObject({ estimatedWorkload: 0, workloadLevel: "idle", confidence: "observed" });

    advance(20 * 60_000);
    expect(load("coder")).toMatchObject({ estimatedWorkload: 30, currentTaskDurationMs: 20 * 60_000 });
  });

  it("ends the turn's work when the turn completes, and everything when the session ends", () => {
    const { send, load } = setup();
    send({ type: "task.started", agentId: "coder" });
    send({ type: "tool.started", agentId: "coder", payload: { toolName: "Read", toolUseId: "u1" } });
    send({ type: "turn.completed", agentId: "coder" });
    expect(load("coder")).toMatchObject({ activeTaskCount: 0, activeToolCount: 0, estimatedWorkload: 0 });

    send({ type: "task.started", agentId: "coder", taskId: "x" });
    send({ type: "session.ended", agentId: "coder" });
    expect(load("coder").estimatedWorkload).toBe(0);
  });

  it("marks the value as estimated when ids or end events are missing", () => {
    const { send, load, advance } = setup();
    send({ type: "tool.started", agentId: "coder", payload: { toolName: "Bash" } });
    expect(load("coder")).toMatchObject({ activeToolCount: 1, confidence: "estimated" });
    send({ type: "tool.completed", agentId: "coder", payload: { toolName: "Bash" } });
    expect(load("coder").activeToolCount).toBe(0);

    send({ type: "tool.started", agentId: "tester", payload: { toolUseId: "lost" } });
    expect(load("tester").confidence).toBe("observed");
    advance(STALE_TOOL_MS + 1);
    expect(load("tester")).toMatchObject({ activeToolCount: 0, confidence: "estimated" });

    send({ type: "task.started", agentId: "reviewer", taskId: "forgotten" });
    advance(STALE_AGENT_MS + 1);
    expect(load("reviewer")).toMatchObject({ activeTaskCount: 0, estimatedWorkload: 0, confidence: "estimated" });
  });

  it("recomputes with new weights as soon as the settings change", () => {
    const { send, load, engine } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    engine.execute({ type: "updateSettings", settings: { workload: { ...CONFIG, taskWeight: 70 } } });
    expect(load("coder")).toMatchObject({ estimatedWorkload: 70, workloadLevel: "high" });
  });

  it("forgets an agent that is removed", () => {
    const { send, load, engine } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    engine.execute({ type: "removeAgent", agentId: "coder" });
    engine.execute({ type: "saveAgent", input: { id: "coder", name: "Coder", role: "Developer" } });
    expect(load("coder").confidence).toBe("unknown");
  });
});

describe("team summary", () => {
  const workload = (agentId: string, value: number, confidence: AgentWorkload["confidence"] = "observed"): AgentWorkload => ({
    agentId,
    activeTaskCount: 0,
    pendingTaskCount: 0,
    activeToolCount: 0,
    currentTaskDurationMs: 0,
    estimatedWorkload: value,
    workloadLevel: workloadLevel(value, CONFIG.thresholds),
    updatedAt: NOW,
    confidence,
  });

  it("averages only known workloads and counts the levels", () => {
    const summary = summarizeTeamWorkload([workload("a", 90), workload("b", 40), workload("c", 0), workload("d", 0, "unknown")]);
    expect(summary).toMatchObject({
      average: 43,
      overloaded: 1,
      idle: 1,
      unknown: 1,
      distribution: { idle: 1, low: 0, moderate: 1, high: 0, overloaded: 1 },
    });
    expect(summary.highest?.agentId).toBe("a");
  });

  it("has no average when nothing is known", () => {
    expect(summarizeTeamWorkload([workload("a", 0, "unknown")])).toMatchObject({ average: null, highest: null, unknown: 1 });
  });
});

describe("workload history", () => {
  it("samples on change, not more often than the minimum gap, and otherwise once per interval", () => {
    const sampler = new WorkloadSampler();
    const at = (value: number, confidence: AgentWorkload["confidence"] = "observed"): AgentWorkload[] => [
      {
        agentId: "a",
        activeTaskCount: 0,
        pendingTaskCount: 0,
        activeToolCount: 0,
        currentTaskDurationMs: 0,
        estimatedWorkload: value,
        workloadLevel: workloadLevel(value, CONFIG.thresholds),
        updatedAt: 0,
        confidence,
      },
    ];
    const interval = 300_000;
    expect(sampler.sample(at(0, "unknown"), 0, interval)).toEqual([]);
    expect(sampler.sample(at(30), 1000, interval)).toHaveLength(1);
    expect(sampler.sample(at(30), 6000, interval)).toEqual([]);
    expect(sampler.sample(at(60), 6000, interval)).toEqual([]);
    expect(sampler.sample(at(60), 1000 + MIN_SAMPLE_GAP_MS, interval)).toMatchObject([{ workload: 60, level: "moderate" }]);
    expect(sampler.sample(at(60), 200_000, interval)).toEqual([]);
    expect(sampler.sample(at(60), 1000 + MIN_SAMPLE_GAP_MS + interval, interval)).toHaveLength(1);
  });

  it("stores samples through the engine and reads them back after a restart", () => {
    const storage = new OfficeStore(":memory:");
    const { engine, send, advance } = setup(storage);
    engine.sampleWorkload();
    expect(engine.workloadHistory("coder")).toEqual([]);

    send({ type: "task.started", agentId: "coder", taskId: "t1" });
    engine.sampleWorkload();
    advance(60_000);
    send({ type: "tool.started", agentId: "coder", payload: { toolUseId: "u1" } });
    engine.sampleWorkload();
    advance(60_000);
    send({ type: "task.completed", agentId: "coder", taskId: "t1" });
    send({ type: "tool.completed", agentId: "coder", payload: { toolUseId: "u1" } });
    engine.sampleWorkload();

    expect(engine.workloadHistory("coder").map((sample) => [sample.timestamp - NOW, sample.workload, sample.level])).toEqual([
      [0, 30, "low"],
      [60_000, 40, "moderate"],
      [120_000, 0, "idle"],
    ]);
    expect(engine.workloadHistory("tester")).toEqual([]);

    const restarted = new OfficeEngine(storage, () => NOW + 120_000);
    restarted.load();
    expect(restarted.workloadHistory("coder")).toHaveLength(3);
    expect(restarted.getState().workloads.find((workload) => workload.agentId === "coder")?.confidence).toBe("unknown");
    storage.close();
  });
});
