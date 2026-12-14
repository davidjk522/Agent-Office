export const HOOK_SCRIPT_NAME = "agent-office-hook.cjs";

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
setTimeout(done, 2500);
process.on("uncaughtException", done);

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
