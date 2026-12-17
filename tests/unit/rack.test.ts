import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { HOOK_PROGRESS_SOURCE, HOOK_SCRIPT_NAME } from "@agent-office/adapters/claude-code/hook-script";
import { installHooks } from "@agent-office/adapters/claude-code/installer";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import {
  describeEvent, EMPTY_RACK, isLongRun, MemoryStorage, metricLabel, OfficeEngine, parseProgress, reduceRack, type Progress, type Rack,
} from "@agent-office/core";
import { startEventServer } from "@agent-office/local-event-server";
import type { AgentEvent } from "@agent-office/shared";
import type { Graphics } from "pixi.js";
import { HardwareMonitor, NVIDIA_SMI, NVIDIA_SMI_ARGS, parseNvidiaSmi } from "../../apps/desktop/electron/hardware";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";
import {
  drawRackActivity, drawSignboard, RACK_SPRITE_RISE, rackIsHot, SIGNBOARD_HEIGHT, SIGNBOARD_MIN_WIDTH, SIGNBOARD_TEXT_COLOR, signboardText, signboardTextColor, signboardTextWidth,
} from "../../apps/desktop/renderer/src/game/rackArt";
import { NOW } from "./helpers";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const event = (type: AgentEvent["type"], agentId: string | undefined, payload: AgentEvent["payload"] = {}, more: Partial<AgentEvent> = {}): AgentEvent => ({
  id: randomUUID(), source: "custom", sourceSessionId: "s", type, ...(agentId ? { agentId } : {}), payload, timestamp: NOW, confidence: "observed", ...more,
});

/** Outputs and what they say. An empty object means the output says nothing the office may show. */
const OUTPUTS: ReadonlyArray<readonly [name: string, output: string, expected: Progress]> = [
  ["a tqdm bar with a postfix", "Training:  45%|████▌     | 45/100 [00:10<00:12,  4.5it/s, loss=0.31]", { progressPercent: 45, liveMetricLabel: "loss: 0.31" }],
  ["the latest of several bars drawn over each other", "  0%|          | 0/50\r 10%|█         | 5/50\r100%|██████████| 50/50 [00:03<00:00]\n", { progressPercent: 100 }],
  ["an epoch counter and metrics", "Epoch 3/10\nLoss: 0.042 | Acc: 94.2%", { progressPercent: 30, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%" }],
  ["a bar wins over a counter", "Epoch 1/3:  50%|█████     | 5/10", { progressPercent: 50 }],
  ["a step counter in words", "Step 250 of 1000 | lr: 1e-4", { progressPercent: 25, liveMetricLabel: "lr: 1e-4" }],
  ["a bracketed counter and a detection metric", "[Epoch 2/4] mAP: 0.52", { progressPercent: 50, liveMetricLabel: "mAP: 0.52" }],
  ["Keras", "Epoch 3/10\n500/500 [====] - 12s - loss: 0.3 - accuracy: 0.9 - val_loss: 0.4", { progressPercent: 30, liveMetricLabel: "loss: 0.3 | accuracy: 0.9 | val_loss: 0.4" }],
  ["a printed dictionary with long floats", "{'loss': 0.6931471824645996, 'learning_rate': 5e-05, 'epoch': 1.0}", { liveMetricLabel: "loss: 0.6931 | learning_rate: 5e-05" }],
  ["metrics without a colon", "epoch 1: val_acc 0.85\nepoch 2: val_acc 0.91 loss=0.31\n", { liveMetricLabel: "val_acc: 0.91 | loss: 0.31" }],
  ["names of two words", "Train Loss: 0.5 Test Acc: 88.1%", { liveMetricLabel: "Train Loss: 0.5 | Test Acc: 88.1%" }],
  ["colored output", "\x1b[1mEpoch 1/4\x1b[0m \x1b[32mLoss: 0.25\x1b[0m\n\x1b[A\x1b[2K 25%|██▌       |", { progressPercent: 25, liveMetricLabel: "Loss: 0.25" }],
  ["the latest value of each metric, in the order they first appeared", "loss: 0.9 acc: 0.1\nloss: 0.5\nacc: 0.4\nloss: 0.2", { liveMetricLabel: "loss: 0.2 | acc: 0.4" }],
  ["a loss that is not a number any more", "loss: nan", { liveMetricLabel: "loss: nan" }],
  ["as many metrics as fit", "loss: 0.1, acc: 0.2, f1: 0.3, precision: 0.4, recall: 0.5, auc: 0.6", { liveMetricLabel: "loss: 0.1 | acc: 0.2 | f1: 0.3 | precision: 0.4" }],
  ["only the end of a long output", `acc: 0.5\n${"x\n".repeat(15_000)}loss: 0.1`, { liveMetricLabel: "loss: 0.1" }],
  ["two kinds of counter do not say which is the run's progress", "Epoch 2/5 Step 40/500 loss 0.5", { liveMetricLabel: "loss: 0.5" }],
  ["a counter past its end", "Epoch 12/10", {}],
  ["a percentage past its end", "150%|███████████████|", {}],
  ["a percentage without a bar", "Downloading model: 45% complete", {}],
  ["a number with a unit or more dots", "loss: 0.5s\nacc: 1.2.3\nloss: 1,234", {}],
  ["a name and a number on different lines", "Final loss\n0.25\nEpoch\n3/10", {}],
  ["a date and a fraction", "Epoch 2024/05/01\npage 3/10\n3/10 tests passed", {}],
  ["text that only looks like a metric", "password: 1234\nport 8080\ntoken=12345678\nError: 3 files failed\nLoss of connection: 3 retries\naccepted: 5\nloss: high\nrecall 5 items\nmy-loss: 3\n?loss=3", {}],
  ["nothing", "", {}],
];

describe("progress and metrics in a run's output", () => {
  it.each(OUTPUTS)("reads %s", (_name, output, expected) => {
    expect(parseProgress(output)).toEqual(expected);
  });

  it("applies the same rules inside the Claude Code hook", () => {
    const inHook = new Function(`${HOOK_PROGRESS_SOURCE}\nreturn parseProgress;`)() as (output: string) => Progress;
    for (const [, output] of OUTPUTS) expect(inHook(output)).toEqual(parseProgress(output));
  });

  it("keeps a label short and made of metric names and numbers only", () => {
    const label = metricLabel(Array.from({ length: 40 }, (_, index) => `val_loss_${index % 9 + 1}: 0.${index}`).join(" ")) ?? "";
    expect(label.length).toBeGreaterThan(0);
    expect(label.length).toBeLessThanOrEqual(60);
    expect(label).toMatch(/^[A-Za-z0-9_ .:|%-]+$/);
    expect(metricLabel("ETA 5 min; api_key: 12345; see https://example.com/?loss=1")).toBeUndefined();
  });

  it("knows a long run from other commands", () => {
    const long = [
      "python train.py", "python3 -u tools/train_net.py --cfg a.yaml", "cd ml && uv run python scripts/run_eval.py", "python -m torch.distributed.run main.py",
      "python -m scripts.finetune", "accelerate launch run.py", "pytest --benchmark-only", "cargo bench", "npm run benchmark", "pnpm bench", "./scripts/train.sh",
      "bash eval.sh", "make train", "go test ./... -bench .", "npm test", "cargo build --release",
    ];
    const short = [
      "cat train.py", "git add eval.py", "python retrieval.py", "python -m pip install trainer", "pip install accelerate", "npm install", "echo training",
      "python manage.py migrate", "python -c 'import train'", "npm run trainer", "ls benchmarks", undefined, 42,
    ];
    expect(long.filter((command) => !isLongRun(command))).toEqual([]);
    expect(short.filter((command) => isLongRun(command))).toEqual([]);
  });
});

describe("rack reducer", () => {
  const run = (...events: AgentEvent[]) => events.reduce(reduceRack, EMPTY_RACK);
  const start = (more: AgentEvent["payload"] = {}, agent = "ann") => event("tool.started", agent, { toolName: "Bash", toolUseId: "t1", command: "python train.py --epochs 10", ...more });

  it("follows a long run from its start to its result", () => {
    const before: Rack = { isTrainingOrBenchmarking: false, cpuPercent: 40, gpuVramPercent: 90, progressPercent: 100, liveMetricLabel: "Loss: 1", command: "old", endedAt: 5, failed: true };
    const running = reduceRack(before, start());
    expect(running).toEqual({
      isTrainingOrBenchmarking: true, cpuPercent: 40, gpuVramPercent: 90, command: "python train.py --epochs 10", agentId: "ann", toolUseId: "t1",
      startedAt: NOW, session: "custom:s", origin: "tool",
    });
    // Another call of the same agent, or the same call of nobody, is not its end.
    expect(reduceRack(running, event("tool.completed", "ann", { toolName: "Bash", toolUseId: "t2" }))).toBe(running);
    expect(reduceRack(running, event("tool.completed", "bo", { toolName: "Bash", toolUseId: "t1" }))).toBe(running);
    const done = reduceRack(running, event("tool.completed", "ann", { toolUseId: "t1", exitCode: 0, progressPercent: 100, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%" }, { timestamp: NOW + 60_000 }));
    expect(done).toMatchObject({ isTrainingOrBenchmarking: false, progressPercent: 100, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%", endedAt: NOW + 60_000, failed: false, command: "python train.py --epochs 10", cpuPercent: 40 });
    // What ended stays ended.
    expect(reduceRack(done, event("tool.completed", "ann", { toolUseId: "t1", progressPercent: 5 }))).toBe(done);
  });

  it("tells a failed run and a call that never ran from a finished one", () => {
    expect(run(start(), event("tool.failed", "ann", { toolUseId: "t1", error: "CUDA out of memory" }))).toMatchObject({ isTrainingOrBenchmarking: false, failed: true });
    expect(run(start(), event("tool.completed", "ann", { toolUseId: "t1", exitCode: 2 }))).toMatchObject({ isTrainingOrBenchmarking: false, failed: true });
    const rejected = run(start(), event("tool.completed", "ann", { toolUseId: "t1", skipped: true, progressPercent: 50 }));
    expect(rejected).toMatchObject({ isTrainingOrBenchmarking: false, endedAt: NOW });
    expect(rejected).not.toHaveProperty("failed");
    expect(rejected).not.toHaveProperty("progressPercent");
  });

  it("starts only for a long command of a command tool, and never shows a secret", () => {
    expect(run(event("tool.started", "ann", { toolName: "Bash", command: "git status" }))).toBe(EMPTY_RACK);
    expect(run(event("tool.started", "ann", { toolName: "Read", command: "python train.py" }))).toBe(EMPTY_RACK);
    expect(run(event("tool.started", "ann", { command: "python train.py" }))).toBe(EMPTY_RACK);
    const secret = run(start({ command: `python train.py --api-key sk-${"a".repeat(24)}` }));
    expect(secret.command).toContain("[REDACTED]");
    expect(secret.command).not.toContain("aaaa");
  });

  it("ends a run without a call id with the same agent's command, not with its other tools", () => {
    const running = run(event("tool.started", "ann", { toolName: "Bash", command: "npm run benchmark" }));
    expect(running).toMatchObject({ isTrainingOrBenchmarking: true, origin: "tool" });
    expect(running).not.toHaveProperty("toolUseId");
    expect(reduceRack(running, event("tool.completed", "ann", { toolName: "Read", filePath: "a.ts" }))).toBe(running);
    expect(reduceRack(running, event("tool.completed", "ann", { toolName: "Bash", command: "git status" }))).toBe(running);
    expect(reduceRack(running, event("tool.completed", "bo", { toolName: "Bash", command: "npm run benchmark" }))).toBe(running);
    expect(reduceRack(running, event("tool.completed", "ann", { toolName: "Bash", command: "npm run benchmark" }))).toMatchObject({ isTrainingOrBenchmarking: false, failed: false });
  });

  it("takes live values from telemetry and nothing that is not a value", () => {
    const running = run(start());
    const live = reduceRack(running, event("telemetry.updated", "ann", { progressPercent: 45.26, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%" }));
    expect(live).toMatchObject({ isTrainingOrBenchmarking: true, progressPercent: 45.3, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%", toolUseId: "t1" });
    // A script that reports without saying who it is belongs to the run in progress; another agent does not.
    expect(reduceRack(live, event("telemetry.updated", undefined, { progressPercent: 50 }))).toMatchObject({ progressPercent: 50, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%" });
    expect(reduceRack(live, event("telemetry.updated", "bo", { progressPercent: 99 }))).toBe(live);
    for (const payload of [{ progressPercent: 140 }, { progressPercent: -1 }, { progressPercent: "45" }, { liveMetricLabel: "ETA 5 min, password: hunter2" }, { liveMetricLabel: 7 }, {}]) {
      expect(reduceRack(live, event("telemetry.updated", "ann", payload))).toBe(live);
    }
    expect(reduceRack(live, event("telemetry.updated", "ann", { liveMetricLabel: "ignore me; loss=0.01 and more words" })).liveMetricLabel).toBe("loss: 0.01");
    // Values for a run the office does not know to be running are not shown.
    expect(run(event("telemetry.updated", "ann", { progressPercent: 45 }))).toBe(EMPTY_RACK);
    expect(run(event("telemetry.updated", "ann", { running: false, progressPercent: 45 }))).toBe(EMPTY_RACK);
  });

  it("follows a run that reports itself, from running to finished", () => {
    const office = { sourceSessionId: "office" };
    const started = run(event("telemetry.updated", undefined, { running: true, command: "npm run benchmark", progressPercent: 0 }, office));
    expect(started).toEqual({ isTrainingOrBenchmarking: true, command: "npm run benchmark", startedAt: NOW, origin: "telemetry", progressPercent: 0 });
    const again = reduceRack(started, event("telemetry.updated", undefined, { running: true, command: "npm run benchmark", progressPercent: 60 }, { ...office, timestamp: NOW + 5000 }));
    expect(again).toMatchObject({ startedAt: NOW, progressPercent: 60 });
    // Another command is another run, and it starts from nothing.
    expect(reduceRack(again, event("telemetry.updated", undefined, { running: true, command: "cargo bench" }, { ...office, timestamp: NOW + 6000 })))
      .toEqual({ isTrainingOrBenchmarking: true, command: "cargo bench", startedAt: NOW + 6000, origin: "telemetry" });
    expect(reduceRack(again, event("telemetry.updated", undefined, { running: false, liveMetricLabel: "f1: 0.8" }, { ...office, timestamp: NOW + 9000 })))
      .toMatchObject({ isTrainingOrBenchmarking: false, endedAt: NOW + 9000, progressPercent: 60, liveMetricLabel: "f1: 0.8" });

    // An agent that says its training is running keeps using tools meanwhile.
    const own = run(event("telemetry.updated", "ann", { running: true, command: "python train.py" }));
    expect(reduceRack(own, event("tool.completed", "ann", { toolName: "Bash", command: "python train.py" }))).toBe(own);
    expect(reduceRack(own, event("agent.stopped", "ann"))).toMatchObject({ isTrainingOrBenchmarking: false });
  });

  it("ends the run with its agent's session, and ignores simulated activity", () => {
    const running = run(start());
    expect(reduceRack(running, event("session.ended", "bo", {}, { sourceSessionId: "other" }))).toBe(running);
    expect(reduceRack(running, event("turn.completed", "ann"))).toBe(running);
    expect(reduceRack(running, event("session.ended", "ann", {}, { timestamp: NOW + 1 }))).toMatchObject({ isTrainingOrBenchmarking: false, endedAt: NOW + 1 });
    expect(reduceRack(running, event("agent.stopped", "ann"))).toMatchObject({ isTrainingOrBenchmarking: false });
    // The end of the session ends the run of a subagent that was part of it.
    expect(reduceRack(running, event("session.ended", "lead"))).toMatchObject({ isTrainingOrBenchmarking: false });
    expect(reduceRack(running, event("agent.stopped", "lead"))).toBe(running);

    for (const simulated of [start({ simulated: true }), event("telemetry.updated", undefined, { running: true, simulated: true })]) expect(run(simulated)).toBe(EMPTY_RACK);
    for (const simulated of [event("tool.completed", "ann", { toolUseId: "t1", simulated: true }), event("session.ended", "ann", { simulated: true })]) {
      expect(reduceRack(running, simulated)).toBe(running);
    }
  });

  it("leaves measurements to the hardware monitor, in the engine too", () => {
    const measured: Rack = { ...EMPTY_RACK, cpuPercent: 12, gpuUtilizationPercent: 80, gpuVramPercent: 91 };
    const claims = { cpuPercent: 99, gpuUtilizationPercent: 1, gpuVramPercent: 1 };
    const after = [start(claims), event("telemetry.updated", "ann", { progressPercent: 10, ...claims }), event("tool.completed", "ann", { toolUseId: "t1", ...claims })].reduce(reduceRack, measured);
    expect(after).toMatchObject({ cpuPercent: 12, gpuUtilizationPercent: 80, gpuVramPercent: 91, progressPercent: 10, isTrainingOrBenchmarking: false });

    const engine = new OfficeEngine(new MemoryStorage());
    engine.load();
    engine.registerAgent({ id: "ann", name: "Ann", role: "Developer" });
    engine.execute({ type: "updateSettings", settings: { storeEventDetails: false } });
    engine.setHardware({ cpuPercent: 37 });
    engine.ingest(start());
    engine.ingest(event("tool.completed", "ann", { toolName: "Bash", toolUseId: "t1", progressPercent: 100, liveMetricLabel: "Loss: 0.042" }));
    expect(engine.getState().rack).toMatchObject({ isTrainingOrBenchmarking: false, cpuPercent: 37, progressPercent: 100, liveMetricLabel: "Loss: 0.042" });
    // With event details off the stored event keeps the number, not the text read from the output.
    const stored = engine.queryEvents({ order: "asc" }).find((item) => item.type === "tool.completed");
    expect(stored?.payload).toMatchObject({ toolName: "Bash", toolUseId: "t1", progressPercent: 100 });
    expect(stored?.payload).not.toHaveProperty("liveMetricLabel");
  });

  it("describes telemetry in the feed", () => {
    const line = (payload: AgentEvent["payload"]) => describeEvent(event("telemetry.updated", "ann", payload), (id) => id);
    expect(line({ progressPercent: 45.2, liveMetricLabel: "Loss: 0.042" })).toBe("Run progress: 45% · Loss: 0.042");
    expect(line({ running: true, command: "python train.py" })).toBe("Run started: python train.py");
    expect(line({ running: false, progressPercent: 100 })).toBe("Run finished: 100%");
    expect(line({})).toBe("Run progress");
  });
});

describe("Claude Code hook and adapter", () => {
  const adapter = createClaudeCodeAdapter();
  const hook = (extra: Record<string, unknown>) => ({ hook_event_name: "PostToolUse", session_id: "0a1b2c3d-4e5f", tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "python train.py" }, ...extra });
  const payloadOf = (raw: unknown) => {
    const result = adapter.normalize(raw, NOW);
    if (!result.ok) throw new Error(result.error);
    return result.items[0]?.event.payload;
  };

  it("maps the hook's two derived values, and drops one that does not fit rather than the event", () => {
    expect(payloadOf(hook({ progress_percent: 45, metric_label: "Loss: 0.042 | Acc: 94.2%" }))).toMatchObject({ progressPercent: 45, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%", command: "python train.py" });
    const odd = payloadOf(hook({ progress_percent: 250, metric_label: 5 }));
    expect(odd).toMatchObject({ toolName: "Bash", toolUseId: "toolu_1" });
    expect(odd).not.toHaveProperty("progressPercent");
    expect(odd).not.toHaveProperty("liveMetricLabel");
  });

  it("sends only the percentage and the label out of the Claude Code process", async () => {
    const dir = path.resolve("node_modules", ".cache", "agent-office-tests", `rack-${randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true });
    cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }));
    const home = path.join(dir, "home");
    installHooks({ settingsPath: path.join(dir, "claude", "settings.json"), hookDir: path.join(home, "hooks") }, NOW);
    const host = new OfficeHost(new MemoryStorage(), [createCustomAdapter(), createClaudeCodeAdapter()]);
    const server = await startEventServer({ backend: host.backend(), token: "hook-token", port: 0 });
    cleanup.push(async () => {
      await server.close();
      host.dispose();
    });
    writeFileSync(path.join(home, "connection.json"), JSON.stringify({ port: server.port, token: "hook-token" }));

    const send = (input: unknown) => new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(home, "hooks", HOOK_SCRIPT_NAME)], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", reject);
      child.on("close", resolve);
      child.stdin.on("error", () => undefined);
      child.stdin.end(JSON.stringify(input));
    });
    const stdout = `Using dataset /home/u/private-data\nwandb key: super-secret-value\nTraining:  45%|████▌     | 45/100 [00:10<00:12, loss=0.31]\nEpoch 3 Loss: 0.042 | Acc: 94.2%\n`;
    expect(await send(hook({ hook_event_name: "PreToolUse" }))).toBe(0);
    expect(await send(hook({ tool_response: { stdout, stderr: "", exitCode: 0 } }))).toBe(0);

    const stored = host.engine.queryEvents({ order: "asc" });
    expect(stored.map((item) => item.type)).toEqual(["tool.started", "tool.completed"]);
    expect(stored[1]?.payload).toMatchObject({ progressPercent: 45, liveMetricLabel: "loss: 0.042 | Acc: 94.2%", exitCode: 0 });
    expect(JSON.stringify(stored)).not.toMatch(/super-secret-value|private-data|wandb/);
    expect(host.engine.getState().rack).toMatchObject({ isTrainingOrBenchmarking: false, progressPercent: 45, liveMetricLabel: "loss: 0.042 | Acc: 94.2%", command: "python train.py", failed: false });
  }, 30_000);
});

describe("rack and signboard drawing", () => {
  type Shape = { kind: "rect" | "circle" | "line"; x: number; y: number; width?: number; height?: number; color?: number };
  /** Stands in for a Pixi Graphics: remembers every shape with the color it was filled or stroked in. */
  function canvas() {
    const shapes: Shape[] = [];
    let open: Shape[] = [];
    const paint = (style: number | { color: number }) => {
      shapes.push(...open.map((shape) => ({ ...shape, color: typeof style === "number" ? style : style.color })));
      open = [];
      return g;
    };
    const g = {
      rect: (x: number, y: number, width: number, height: number) => (open.push({ kind: "rect", x, y, width, height }), g),
      circle: (x: number, y: number, radius: number) => (open.push({ kind: "circle", x, y, width: radius }), g),
      moveTo: (x: number, y: number) => (open.push({ kind: "line", x, y }), g),
      lineTo: () => g,
      fill: paint,
      stroke: paint,
    };
    return { g: g as unknown as Graphics, shapes };
  }
  const draw = (rack: Rack, now: number) => {
    const { g, shapes } = canvas();
    drawRackActivity(g, 32, 48, rack, now);
    return shapes;
  };
  const board = (rack: Rack, now: number, width = 106) => {
    const { g, shapes } = canvas();
    drawSignboard(g, 10, 20, width, rack, now);
    return shapes;
  };
  const running: Rack = { isTrainingOrBenchmarking: true };

  it("leaves an idle rack alone, flickers its lights during a run, and spins the fan only when this computer is hot", () => {
    expect(draw(EMPTY_RACK, 1000)).toEqual([]);
    expect(draw({ ...EMPTY_RACK, cpuPercent: 85, gpuVramPercent: 85, gpuUtilizationPercent: 100 }, 1000)).toEqual([]);

    const lights = draw(running, 0);
    expect(lights).toHaveLength(15);
    expect(lights.every((shape) => shape.kind === "rect" && shape.width === 1 && shape.height === 1 && shape.x >= 32 && shape.x < 48)).toBe(true);
    expect(draw(running, 90).map((shape) => [shape.x, shape.color])).not.toEqual(lights.map((shape) => [shape.x, shape.color]));

    for (const hot of [{ ...EMPTY_RACK, cpuPercent: 86 }, { ...EMPTY_RACK, gpuVramPercent: 97 }]) {
      const shapes = draw(hot, 0);
      const blades = (list: Shape[]) => list.filter((shape) => shape.kind === "line").map((shape) => [shape.x, shape.y]);
      expect(shapes.filter((shape) => shape.kind === "circle")).toHaveLength(2);
      expect(blades(shapes)).toHaveLength(2);
      expect(blades(draw(hot, 50))).not.toEqual(blades(shapes));
      // Heat rises above the top of the sprite, which stands ten pixels taller than its tile.
      expect(shapes.filter((shape) => shape.kind === "rect" && shape.y < 48 - RACK_SPRITE_RISE).length).toBeGreaterThanOrEqual(3);
      expect(shapes.some((shape) => shape.width === 1 && shape.height === 1 && shape.color === 0xc9ffd9)).toBe(false);
    }
    expect(rackIsHot({ ...EMPTY_RACK, gpuUtilizationPercent: 100 })).toBe(false);
  });

  it("fills the board's gauge to the reported progress and never invents a level", () => {
    const gauge = (shapes: Shape[]) => shapes.filter((shape) => shape.kind === "rect" && shape.y === 20 + SIGNBOARD_HEIGHT - 6 && shape.height === 3);
    // Track and fill: half of the hundred pixels between the board's edges.
    expect(gauge(board({ ...running, progressPercent: 50 }, 300)).map((shape) => [shape.x, shape.width])).toEqual([[13, 100], [13, 50]]);
    // Every other moment the front of the level is lit.
    expect(gauge(board({ ...running, progressPercent: 50 }, 600)).map((shape) => [shape.x, shape.width])).toEqual([[13, 100], [13, 50], [62, 1]]);
    expect(gauge(board({ ...running, progressPercent: 0 }, 600)).map((shape) => shape.width)).toEqual([100]);
    expect(gauge(board({ ...EMPTY_RACK, progressPercent: 100 }, 600)).map((shape) => shape.width)).toEqual([100, 100]);
    // A run that does not say how far it is gets a travelling light, not a level.
    const [, light] = gauge(board(running, 0));
    const [, later] = gauge(board(running, 440));
    expect(light).toMatchObject({ width: 5 });
    expect(later?.x).not.toBe(light?.x);
    // Nothing running and nothing known: the frame, the screen, the lamp and an empty track.
    const idle = board(EMPTY_RACK, 0);
    expect(gauge(idle)).toHaveLength(1);
    expect(idle).toHaveLength(5);
    expect(board(EMPTY_RACK, 0, 10).find((shape) => shape.width === SIGNBOARD_MIN_WIDTH)).toBeDefined();
  });

  it("puts into words what the board shows", () => {
    const full: Rack = { ...running, progressPercent: 45.4, liveMetricLabel: "Loss: 0.042 | Acc: 94.2%" };
    expect(signboardText(full)).toBe("45% · Loss: 0.042 | Acc: 94.2%");
    expect(signboardText({ ...running, progressPercent: 45 })).toBe("45%");
    expect(signboardText({ ...running, liveMetricLabel: "Loss: 0.042" })).toBe("Loss: 0.042");
    expect(signboardText(running)).toBe("");
    expect(signboardText(EMPTY_RACK)).toBe("");
    // On a narrow board whole metrics are left out rather than cut in two.
    expect(signboardText(full, 20)).toBe("45% · Loss: 0.042");
    expect(signboardText(full, 10)).toBe("45%");
    expect(signboardText(full, 2)).toBe("");
    expect(signboardTextColor(full)).toBe(SIGNBOARD_TEXT_COLOR);
    expect(signboardTextColor({ ...full, isTrainingOrBenchmarking: false })).not.toBe(SIGNBOARD_TEXT_COLOR);
    expect(signboardTextWidth(106)).toBe(93);
  });
});

describe("hardware monitor", () => {
  const cores = (busy: number, idle: number) => [1, 2].map(() => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }));
  const missing = () => Promise.reject(Object.assign(new Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" }));

  function setup(exec: (file: string, args: readonly string[], options: { timeout: number }) => Promise<string>, busy = { value: false }) {
    let time = NOW;
    let load = cores(100, 900);
    const reports: unknown[] = [];
    const calls: Array<{ file: string; args: readonly string[]; timeout: number }> = [];
    const monitor = new HardwareMonitor((hardware) => reports.push(hardware), () => busy.value, {
      now: () => time,
      cpus: () => load,
      exec: (file, args, options) => {
        calls.push({ file, args, timeout: options.timeout });
        return exec(file, args, options);
      },
    });
    cleanup.push(() => monitor.dispose());
    /** Two seconds later, with this much more busy and idle processor time on every core. */
    const tick = (moreBusy = 0, moreIdle = 0) => {
      time += 2000;
      const before = load[0]?.times ?? { user: 0, idle: 0 };
      load = cores(before.user + moreBusy, before.idle + moreIdle);
      return monitor.tick();
    };
    return { monitor, reports, calls, tick, busy };
  }

  it("measures the processor between two readings and leaves the graphics card unknown without nvidia-smi", async () => {
    const { monitor, reports, calls, tick, busy } = setup(missing);
    await monitor.tick();
    // One reading is not a measurement yet.
    expect(reports).toEqual([]);
    await tick(50, 150);
    expect(reports).toEqual([{ cpuPercent: 25, gpuUtilizationPercent: undefined, gpuVramPercent: undefined }]);
    // The program was looked for once, and is not looked for again however long or busy it gets.
    busy.value = true;
    for (let round = 0; round < 40; round++) await tick(50, 150);
    expect(calls).toEqual([{ file: NVIDIA_SMI, args: NVIDIA_SMI_ARGS, timeout: expect.any(Number) }]);
    expect(calls[0]?.timeout).toBeGreaterThan(0);
    expect(reports).toHaveLength(1);
  });

  it("reports only a change of a percentage point or more", async () => {
    const { monitor, reports, tick } = setup(missing);
    await monitor.tick();
    await tick(500, 1500);
    await tick(508, 1492);
    await tick(492, 1508);
    expect(reports).toHaveLength(1);
    await tick(522, 1478);
    await tick(2000, 0);
    // A reading without any processor time in it says nothing new.
    await tick(0, 0);
    expect(reports.map((report) => (report as { cpuPercent: number }).cpuPercent)).toEqual([25, 26, 100]);
  });

  it("asks the busiest graphics card every two seconds during a run and every thirty otherwise", async () => {
    let output = "45, 2048, 8192\r\n90, 4096, 8192\r\n";
    const { monitor, reports, calls, tick, busy } = setup(() => Promise.resolve(output));
    await monitor.tick();
    expect(reports).toEqual([{ cpuPercent: undefined, gpuUtilizationPercent: 90, gpuVramPercent: 50 }]);
    for (let round = 0; round < 14; round++) await tick(50, 150);
    expect(calls).toHaveLength(1);
    await tick(50, 150);
    expect(calls).toHaveLength(2);

    busy.value = true;
    output = "97, 7800, 8192\n";
    await tick(50, 150);
    await tick(50, 150);
    expect(calls).toHaveLength(4);
    expect(reports.at(-1)).toEqual({ cpuPercent: 25, gpuUtilizationPercent: 97, gpuVramPercent: 95 });
    busy.value = false;
    for (let round = 0; round < 14; round++) await tick(50, 150);
    expect(calls).toHaveLength(4);
  });

  it("does not keep asking a card that fails to answer, and drops its stale values", async () => {
    let fail = false;
    const { monitor, reports, calls, tick, busy } = setup(() => (fail ? Promise.reject(Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" })) : Promise.resolve("60, 1024, 4096")));
    busy.value = true;
    await monitor.tick();
    expect(reports.at(-1)).toMatchObject({ gpuUtilizationPercent: 60, gpuVramPercent: 25 });
    fail = true;
    await tick(50, 150);
    expect(reports.at(-1)).toEqual({ cpuPercent: 25, gpuUtilizationPercent: undefined, gpuVramPercent: undefined });
    for (let round = 0; round < 14; round++) await tick(50, 150);
    expect(calls).toHaveLength(2);
    fail = false;
    await tick(50, 150);
    expect(calls).toHaveLength(3);
    expect(reports.at(-1)).toMatchObject({ gpuUtilizationPercent: 60, gpuVramPercent: 25 });
    await tick(50, 150);
    expect(calls).toHaveLength(4);
  });

  it("reads what nvidia-smi prints, also when the driver leaves a field out", () => {
    expect(parseNvidiaSmi("45, 2048, 8192\n")).toEqual({ gpuUtilizationPercent: 45, gpuVramPercent: 25 });
    expect(parseNvidiaSmi("[N/A], 1024, 4096\n")).toEqual({ gpuVramPercent: 25 });
    expect(parseNvidiaSmi("30, [N/A], [N/A]\n10, 4000, 4096\n")).toEqual({ gpuUtilizationPercent: 30 });
    expect(parseNvidiaSmi("50, 100, 1000\n50, 900, 1000\n")).toEqual({ gpuUtilizationPercent: 50, gpuVramPercent: 90 });
    expect(parseNvidiaSmi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.\n")).toEqual({});
    expect(parseNvidiaSmi("")).toEqual({});
  });

  it("measures every two seconds once started, until it is disposed", async () => {
    vi.useFakeTimers();
    let now = NOW;
    let asked = 0;
    const monitor = new HardwareMonitor(() => undefined, () => true, {
      now: () => now,
      cpus: () => cores(1, 1),
      exec: () => {
        asked++;
        return Promise.resolve("10, 1, 2");
      },
    });
    cleanup.push(() => monitor.dispose());
    monitor.start();
    monitor.start();
    expect(asked).toBe(1);
    for (let round = 0; round < 3; round++) {
      now += 2000;
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(asked).toBe(4);
    monitor.dispose();
    now += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toBe(4);
  });
});
