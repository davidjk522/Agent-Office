import type { AgentEvent } from "@agent-office/shared";
import { redactText } from "./events/redact";
import { classifyTool } from "./events/tools";
import { isVerification } from "./workfloor";

/** A long run (training, evaluation, benchmark, build) and what this computer is doing meanwhile. */
export type Rack = {
  isTrainingOrBenchmarking: boolean;
  gpuUtilizationPercent?: number;
  gpuVramPercent?: number;
  cpuPercent?: number;
  /** 0 to 100, read from a progress bar in the run's output. */
  progressPercent?: number;
  /** The latest metrics the output reported, for example "Loss: 0.042 | Acc: 94.2%". */
  liveMetricLabel?: string;
  command?: string;
  agentId?: string;
  toolUseId?: string;
  startedAt?: number;
  /** When the last run ended; absent while one is in progress. */
  endedAt?: number;
  /** Whether the last run failed; absent while it runs and when its outcome was not reported. */
  failed?: boolean;
  /** The source and session the run belongs to, so that the end of that session ends it. */
  session?: string;
  /** How the office learned of the run: from a tool call, or from what an agent or the app reported. */
  origin?: "tool" | "telemetry";
};
export type Hardware = Pick<Rack, "gpuUtilizationPercent" | "gpuVramPercent" | "cpuPercent">;
export const EMPTY_RACK: Rack = { isTrainingOrBenchmarking: false };
/** Processor or graphics memory use above this counts as running hot. */
export const RACK_HOT_PERCENT = 85;

/** What a run's output says about how far it is. A field is absent when the output does not say. */
export type Progress = { progressPercent?: number; liveMetricLabel?: string };

/** Only the end of an output is read: the latest values are there. */
const PROGRESS_TAIL = 20_000;
export const METRIC_LABEL_LENGTH = 60;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
/** A tqdm bar: a percentage directly followed by the bar, as in `45%|████▌     |`. A bare percentage is not progress. */
const BAR = /(?<![\w.])(\d{1,3}(?:\.\d+)?)%\|/g;
/** A named counter, as in `Epoch 3/10`, `step 40 of 500` or `Iter [12/90]`. Name and numbers share a line. */
const COUNTER = /(?<![\w./-])(epoch|step|iter(?:ation)?|batch)(?:es|s)?[ \t]*[:=#]?[ \t]*[[(]?[ \t]*(\d{1,9})[ \t]*(?:\/|of)[ \t]*(\d{1,9})(?![\w/]|\.\d)/gi;
/**
 * A metric name is put together from these words only, so a label can never carry other text
 * from the output: a name such as `password` or `port` is simply not a metric.
 */
const QUALIFIER = "train(?:ing)?|val(?:id(?:ation)?)?|eval|test|dev|avg|mean|best|final|running|total|epoch|step|top[15]|cls|box|bbox|mask|reg|obj|ce|kl|macro|micro|weighted";
const STEM = "loss|acc(?:uracy)?|f1|precision|recall|auc|auroc|map|miou|iou|bleu|rouge|ppl|perplexity|lr|learning[_ ]rate|mse|mae|rmse|wer|cer|psnr|ssim|reward|dice|nll";
const METRIC_NAME = `(?:(?:${QUALIFIER})[_\\-./ ]){0,2}(?:${STEM})(?:[_\\-./@](?:${QUALIFIER}|${STEM}|score|[1-9l])){0,2}`;
const METRIC_VALUE = String.raw`[-+]?(?:\d{1,12}(?:\.\d{1,18})?|\.\d{1,18})(?:e[-+]?\d{1,3})?%?|nan|inf`;
const METRIC = new RegExp(String.raw`(?<![\w.\-/@?&])(${METRIC_NAME})["']?([ \t]*[:=][ \t]*|[ \t]+)(${METRIC_VALUE})(?![\w%]|[.,]\d)`, "gi");

/** A number as the output printed it, or with four significant digits when it printed many more. */
function shortValue(raw: string): string {
  const value = raw.replace(/^\+/, "").toLowerCase();
  if (value.length <= 8) return value;
  const percent = value.endsWith("%");
  return `${Number(Number(percent ? value.slice(0, -1) : value).toPrecision(4))}${percent ? "%" : ""}`;
}

/**
 * The latest value of each metric a text reports, as one short label such as
 * `Loss: 0.042 | Acc: 94.2%`. Metrics keep the order they first appeared in, and as many as fit
 * are shown. Without a colon or an equals sign only losses and accuracies count (`val_acc 0.91`).
 */
export function metricLabel(output: string): string | undefined {
  const latest = new Map<string, { name: string; value: string }>();
  for (const [, written = "", separator = "", value = ""] of output.matchAll(METRIC)) {
    const name = written.replace(/\s+/g, " ");
    if (name.length > 24 || (!/[:=]/.test(separator) && !/loss|acc/i.test(name))) continue;
    const key = name.toLowerCase();
    latest.set(key, { name: latest.get(key)?.name ?? name, value: shortValue(value) });
  }
  let label = "";
  for (const { name, value } of latest.values()) {
    const next = `${label}${label ? " | " : ""}${name}: ${value}`;
    if (next.length > METRIC_LABEL_LENGTH) break;
    label = next;
  }
  return label || undefined;
}

/**
 * Reads how far a run is from its output: the latest tqdm bar, or, when there is no bar and the
 * output counts only one kind of thing (only epochs, or only steps), the latest `Epoch 3/10`.
 * Two kinds of counter do not say which one is the run's progress, so then nothing is claimed.
 * The same rules run inside the Claude Code hook (`HOOK_PROGRESS_SOURCE`); keep the two alike.
 */
export function parseProgress(output: string): Progress {
  let tail = output;
  if (output.length > PROGRESS_TAIL) {
    tail = output.slice(-PROGRESS_TAIL);
    // The cut may have gone through a line, and half a name is another name.
    const firstBreak = tail.search(/[\r\n]/);
    if (firstBreak >= 0) tail = tail.slice(firstBreak + 1);
  }
  // Colors and cursor movements are not part of what the run printed.
  tail = tail.replace(ANSI, "");
  let percent: number | undefined;
  for (const [, shown] of tail.matchAll(BAR)) {
    if (Number(shown) <= 100) percent = Number(shown);
  }
  if (percent === undefined) {
    const kinds = new Set<string>();
    let last: RegExpMatchArray | undefined;
    for (const match of tail.matchAll(COUNTER)) {
      kinds.add((match[1] ?? "").toLowerCase().slice(0, 4));
      last = match;
    }
    const done = Number(last?.[2]);
    const total = Number(last?.[3]);
    if (kinds.size === 1 && total >= 1 && done <= total) percent = (done / total) * 100;
  }
  const liveMetricLabel = metricLabel(tail);
  return {
    ...(percent !== undefined ? { progressPercent: Math.round(percent * 10) / 10 } : {}),
    ...(liveMetricLabel ? { liveMetricLabel } : {}),
  };
}

/** A word in a script's name that says what the script does. `retrieval.py` does not evaluate anything. */
const RUN_WORD = String.raw`(?<![A-Za-z])(?:train(?:ing|er)?|pretrain(?:ing)?|fine[-_]?tun(?:e|ing)|eval(?:uate|uation)?|bench(?:mark)?s?)(?![A-Za-z])`;
const RUN_SCRIPT = String.raw`(?:[\w.-]+[/\\])*[\w.-]*?${RUN_WORD}[\w.-]*`;
const TRAINING = new RegExp([
  // A script or module started by an interpreter: `python train.py`, `uv run tools/run_eval.py`, `bash scripts/train.sh`.
  String.raw`\b(?:python[\d.]*(?:\.exe)?|uv\s+run(?:\s+python[\d.]*)?|bash|sh|zsh|pwsh)(?:\s+-[A-Za-z]+)*\s+(?:-m\s+)?(?:\.[/\\])?${RUN_SCRIPT}(?=$|[\s"';&|])`,
  String.raw`(?:^|[;&|]\s*)\.[/\\]${RUN_SCRIPT}(?=$|[\s"';&|])`,
  String.raw`\bpython[\d.]*(?:\.exe)?(?:\s+-[A-Za-z]+)*\s+-m\s+(?:torch|accelerate|lightning|pytorch_lightning|tensorflow|keras|timeit|pyperf)\b`,
  String.raw`\baccelerate\s+launch\b`,
  String.raw`\b(?:torchrun|deepspeed|hyperfine)\s`,
  String.raw`\bpytest\b.*\s--benchmark`,
  String.raw`\bcargo\s+(?:\+\S+\s+)?bench\b`,
  String.raw`\bgo\s+test\b.*\s-bench\b`,
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:bench(?:mark)?s?|train|eval(?:uate)?)(?![\w-])`,
  String.raw`\bmake\s+(?:train|bench(?:mark)?|eval(?:uate)?)\b`,
  String.raw`\basv\s+run\b`,
].join("|"), "i");

/** True for a command that takes long enough to watch: training, evaluation, benchmarks, and builds and tests. */
export const isLongRun = (command: unknown): command is string =>
  typeof command === "string" && (TRAINING.test(command) || isVerification(command));

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const percentOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value * 10) / 10 : undefined;
/** A label from outside is read again by the rules above, so only metric names and numbers get through. */
const labelOf = (value: unknown): string | undefined => (typeof value === "string" ? metricLabel(value.slice(0, 400)) : undefined);
const commandOf = (value: unknown): string | undefined => {
  const command = text(value);
  return command === undefined ? undefined : redactText(command, 200);
};

function withValues(rack: Rack, payload: AgentEvent["payload"]): Rack {
  const progressPercent = percentOf(payload.progressPercent);
  const liveMetricLabel = labelOf(payload.liveMetricLabel);
  if (progressPercent === undefined && liveMetricLabel === undefined) return rack;
  return { ...rack, ...(progressPercent !== undefined ? { progressPercent } : {}), ...(liveMetricLabel !== undefined ? { liveMetricLabel } : {}) };
}

/** A new run keeps the measurements and nothing else: the last run's progress is not this one's. */
function started(rack: Rack, event: AgentEvent, origin: NonNullable<Rack["origin"]>, command: string | undefined, toolUseId?: string): Rack {
  return {
    isTrainingOrBenchmarking: true,
    ...(rack.gpuUtilizationPercent !== undefined ? { gpuUtilizationPercent: rack.gpuUtilizationPercent } : {}),
    ...(rack.gpuVramPercent !== undefined ? { gpuVramPercent: rack.gpuVramPercent } : {}),
    ...(rack.cpuPercent !== undefined ? { cpuPercent: rack.cpuPercent } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(event.agentId ? { agentId: event.agentId } : {}),
    ...(toolUseId ? { toolUseId } : {}),
    ...(event.sourceSessionId !== "office" ? { session: `${event.source}:${event.sourceSessionId}` } : {}),
    startedAt: event.timestamp,
    origin,
  };
}

function ended(rack: Rack, at: number, failed?: boolean): Rack {
  const { failed: _before, ...rest } = rack;
  return { ...rest, isTrainingOrBenchmarking: false, endedAt: at, ...(failed !== undefined ? { failed } : {}) };
}

/**
 * Follows one long run at a time from the events about it; the run started last is the one
 * shown. Measurements of this computer are never changed here: they come from `setHardware`.
 */
export function reduceRack(rack: Rack, event: AgentEvent): Rack {
  const { payload, agentId } = event;
  if (payload.simulated) return rack;
  const running = rack.isTrainingOrBenchmarking;

  switch (event.type) {
    case "tool.started": {
      const command = text(payload.command);
      if (!isLongRun(command) || classifyTool(text(payload.toolName) ?? "") !== "command") return rack;
      return started(rack, event, "tool", commandOf(command), text(payload.toolUseId));
    }
    case "tool.completed":
    case "tool.failed": {
      // A run an agent reported itself ends when the agent says so, not when one of its tools does.
      if (!running || rack.origin !== "tool" || rack.agentId !== agentId) return rack;
      if (rack.toolUseId) {
        if (rack.toolUseId !== payload.toolUseId) return rack;
      } else {
        const tool = text(payload.toolName);
        const command = commandOf(payload.command);
        if ((tool !== undefined && classifyTool(tool) !== "command") || (command !== undefined && command !== rack.command)) return rack;
      }
      // A call the user rejected or interrupted is over, and has no result to take.
      if (payload.skipped) return ended(rack, event.timestamp);
      const failed = event.type === "tool.failed" || (typeof payload.exitCode === "number" && payload.exitCode !== 0);
      return ended(withValues(rack, payload), event.timestamp, failed);
    }
    case "telemetry.updated": {
      const command = commandOf(payload.command);
      const sameOwner = !agentId || !rack.agentId || agentId === rack.agentId;
      const same = running && sameOwner && (command === undefined || command === rack.command);
      if (payload.running === true && !same) return withValues(started(rack, event, "telemetry", command), payload);
      // Values for a run the office does not know to be running are not shown.
      if (!same) return rack;
      const next = withValues(rack, payload);
      return payload.running === false ? ended(next, event.timestamp) : next;
    }
    case "session.ended":
    case "agent.stopped": {
      if (!running) return rack;
      const itsSession = event.type === "session.ended" && rack.session === `${event.source}:${event.sourceSessionId}`;
      return (agentId !== undefined && agentId === rack.agentId) || itsSession ? ended(rack, event.timestamp) : rack;
    }
    default:
      return rack;
  }
}