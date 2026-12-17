export const HOOK_SCRIPT_NAME = "agent-office-hook.cjs";

/**
 * How the hook reads a run's progress and metrics from a command's output, as plain JavaScript:
 * the same rules as `parseProgress` in `packages/core/rack.ts` (a test compares the two). Kept
 * apart from the script so that it can be run on its own.
 */
export const HOOK_PROGRESS_SOURCE = String.raw`
const QUALIFIER = "train(?:ing)?|val(?:id(?:ation)?)?|eval|test|dev|avg|mean|best|final|running|total|epoch|step|top[15]|cls|box|bbox|mask|reg|obj|ce|kl|macro|micro|weighted";
const STEM = "loss|acc(?:uracy)?|f1|precision|recall|auc|auroc|map|miou|iou|bleu|rouge|ppl|perplexity|lr|learning[_ ]rate|mse|mae|rmse|wer|cer|psnr|ssim|reward|dice|nll";
const METRIC_NAME = "(?:(?:" + QUALIFIER + ")[_\\-./ ]){0,2}(?:" + STEM + ")(?:[_\\-./@](?:" + QUALIFIER + "|" + STEM + "|score|[1-9l])){0,2}";
const METRIC_VALUE = "[-+]?(?:\\d{1,12}(?:\\.\\d{1,18})?|\\.\\d{1,18})(?:e[-+]?\\d{1,3})?%?|nan|inf";
const METRIC = new RegExp("(?<![\\w.\\-/@?&])(" + METRIC_NAME + ")[\"']?([ \\t]*[:=][ \\t]*|[ \\t]+)(" + METRIC_VALUE + ")(?![\\w%]|[.,]\\d)", "gi");
const BAR = /(?<![\w.])(\d{1,3}(?:\.\d+)?)%\|/g;
const COUNTER = /(?<![\w./-])(epoch|step|iter(?:ation)?|batch)(?:es|s)?[ \t]*[:=#]?[ \t]*[[(]?[ \t]*(\d{1,9})[ \t]*(?:\/|of)[ \t]*(\d{1,9})(?![\w/]|\.\d)/gi;

function shortValue(raw) {
  const value = raw.replace(/^\+/, "").toLowerCase();
  if (value.length <= 8) return value;
  const percent = value.endsWith("%");
  return String(Number(Number(percent ? value.slice(0, -1) : value).toPrecision(4))) + (percent ? "%" : "");
}

function metricLabel(output) {
  const latest = new Map();
  for (const match of output.matchAll(METRIC)) {
    const name = match[1].replace(/\s+/g, " ");
    if (name.length > 24 || (!/[:=]/.test(match[2]) && !/loss|acc/i.test(name))) continue;
    const key = name.toLowerCase();
    latest.set(key, { name: latest.has(key) ? latest.get(key).name : name, value: shortValue(match[3]) });
  }
  let label = "";
  for (const metric of latest.values()) {
    const next = label + (label ? " | " : "") + metric.name + ": " + metric.value;
    if (next.length > 60) break;
    label = next;
  }
  return label || undefined;
}

function parseProgress(output) {
  let tail = output;
  if (output.length > 20000) {
    tail = output.slice(-20000);
    const firstBreak = tail.search(/[\r\n]/);
    if (firstBreak >= 0) tail = tail.slice(firstBreak + 1);
  }
  tail = tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  let percent;
  for (const match of tail.matchAll(BAR)) {
    if (Number(match[1]) <= 100) percent = Number(match[1]);
  }
  if (percent === undefined) {
    const kinds = new Set();
    let last;
    for (const match of tail.matchAll(COUNTER)) {
      kinds.add(match[1].toLowerCase().slice(0, 4));
      last = match;
    }
    if (kinds.size === 1 && Number(last[3]) >= 1 && Number(last[2]) <= Number(last[3])) percent = (Number(last[2]) / Number(last[3])) * 100;
  }
  const result = {};
  if (percent !== undefined) result.progressPercent = Math.round(percent * 10) / 10;
  const liveMetricLabel = metricLabel(tail);
  if (liveMetricLabel) result.liveMetricLabel = liveMetricLabel;
  return result;
}
`;

/**
 * The script Claude Code runs for every hook. It is installed as a standalone file, so it uses
 * only Node built-ins. It forwards a minimal summary of the event (never the prompt text, tool
 * output or file contents), prints nothing and always exits 0, so it cannot change a permission
 * decision or block Claude Code, whether or not Agent Office is running.
 */
export const HOOK_SCRIPT_SOURCE = String.raw`"use strict";
// Agent Office hook for Claude Code. Installed and removed by the Agent Office app.
const fs = require("fs");
const http = require("http");
const path = require("path");

const done = () => process.exit(0);
// A session Agent Office started reports through the app itself.
if (process.env.AGENT_OFFICE_MANAGED) done();
setTimeout(done, 2500);
process.on("uncaughtException", done);
${HOOK_PROGRESS_SOURCE}
const KEEP = [
  "hook_event_name", "session_id", "prompt_id", "cwd", "agent_id", "agent_type", "tool_name",
  "tool_use_id", "is_interrupt", "source", "model", "reason", "notification_type", "title",
  "task_id", "task_subject", "teammate_name",
];
const TOOL_INPUT = [
  "file_path", "notebook_path", "path", "command", "query", "url", "pattern", "description",
  "subagent_type",
];
const MAX_INPUT = 8 * 1024 * 1024;

let raw = "";
let truncated = false;
process.stdin.setEncoding("utf8");
process.stdin.on("error", done);
process.stdin.on("data", (chunk) => {
  if (raw.length + chunk.length > MAX_INPUT) truncated = true;
  else raw += chunk;
});
process.stdin.on("end", () => {
  if (truncated) return done();
  let input;
  let connection;
  try {
    input = JSON.parse(raw);
    connection = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "connection.json"), "utf8"));
  } catch (error) {
    return done();
  }
  if (!input || typeof input !== "object" || !connection || !connection.port || !connection.token) return done();

  const event = {};
  for (const key of KEEP) {
    const value = input[key];
    if (typeof value === "string") event[key] = value.slice(0, 300);
    else if (typeof value === "boolean") event[key] = value;
  }
  if (input.tool_input && typeof input.tool_input === "object") {
    event.tool_input = {};
    for (const key of TOOL_INPUT) {
      const value = input.tool_input[key];
      if (typeof value === "string") event.tool_input[key] = value.slice(0, 300);
    }
  }
  if (typeof input.error === "string") event.error = input.error.slice(0, 300);
  const exitCode = input.tool_response?.exitCode ?? input.tool_response?.exit_code;
  if (Number.isInteger(exitCode)) event.exit_code = exitCode;
  // For build and test runs the office shows how many lines passed or failed. Only the two
  // numbers leave this process, never the output.
  const output = input.tool_response && typeof input.tool_response === "object"
    ? [input.tool_response.stdout, input.tool_response.stderr].filter((part) => typeof part === "string").join("\n")
    : "";
  if (output && event.tool_input && event.tool_input.command) {
    let passed = 0;
    let failed = 0;
    for (const line of output.split("\n", 20000)) {
      if (/\bFAIL(?:ED|URE)?\b|[✗✕×]|^\s*not ok\b|\bError:/.test(line)) failed++;
      else if (/\bPASS(?:ED)?\b|[✓✔]|^\s*ok\b|\bok$/.test(line)) passed++;
    }
    event.pass_count = passed;
    event.fail_count = failed;
    // How far a long run got and its latest metrics: a number and a short label of metric names
    // and numbers, worked out here so that the output stays in this process.
    const progress = parseProgress(output);
    if (progress.progressPercent !== undefined) event.progress_percent = progress.progressPercent;
    if (progress.liveMetricLabel) event.metric_label = progress.liveMetricLabel;
  }
  if (typeof input.message === "string") event.message = input.message.slice(0, 200);
  if (typeof input.prompt === "string") event.prompt_length = input.prompt.length;

  const body = JSON.stringify(event);
  const request = http.request(
    {
      host: "127.0.0.1",
      port: connection.port,
      path: "/events/claude",
      method: "POST",
      timeout: 1500,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        authorization: "Bearer " + connection.token,
      },
    },
    (response) => {
      response.resume();
      response.on("end", done);
    },
  );
  request.on("timeout", () => request.destroy());
  request.on("error", done);
  request.end(body);
});
`;
