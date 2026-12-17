"use strict";
// Stands in for the Claude Code CLI in tests: same flags, same JSON lines on stdin and stdout.
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const session = flag("--session-id") ?? flag("--resume");
fs.writeFileSync(
  path.join(process.cwd(), "fake-claude-launch.json"),
  JSON.stringify({ args, managed: process.env.AGENT_OFFICE_MANAGED ?? null, nested: process.env.CLAUDECODE ?? null }),
);

const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const usage = { input_tokens: 850, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const assistant = (content, parent = null) => out({ type: "assistant", message: { content, usage }, parent_tool_use_id: parent });
const say = (text) => assistant([{ type: "text", text }]);
const toolResult = (id, content, failed = false, parent = null) =>
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: failed }] }, parent_tool_use_id: parent });

let turn = 0;
let cost = 0;
let finishSlow = null;
const answers = new Map();

function result(subtype, text) {
  cost += 0.01;
  out({
    type: "result",
    subtype,
    is_error: subtype !== "success",
    ...(text === undefined ? {} : { result: text }),
    total_cost_usd: cost,
    duration_ms: 1200,
    modelUsage: { "fake-model": { inputTokens: 100 * turn, outputTokens: 20 * turn, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 1000 } },
  });
}

function onPrompt(text) {
  turn++;
  out({ type: "system", subtype: "init", session_id: session, model: "fake-model" });
  if (text === "/compact") {
    out({ type: "system", subtype: "compact_boundary", compact_metadata: { post_tokens: 100 } });
    return result("success", "");
  }
  if (/write/i.test(text)) {
    const id = `toolu_write_${turn}`;
    const input = { file_path: path.join(process.cwd(), "note.txt"), content: "hi" };
    assistant([{ type: "tool_use", id, name: "Write", input }]);
    answers.set(`req-${turn}`, (response) => {
      if (response.behavior === "allow") {
        fs.writeFileSync(response.updatedInput.file_path, response.updatedInput.content);
        toolResult(id, "File created");
        say("Created note.txt");
        return result("success", "Created note.txt");
      }
      toolResult(id, response.message, true);
      say(`Not written. ${response.message}`);
      result("success", `Not written. ${response.message}`);
    });
    return out({
      type: "control_request",
      request_id: `req-${turn}`,
      request: { subtype: "can_use_tool", tool_name: "Write", display_name: "Write", input, description: "note.txt", tool_use_id: id, decision_reason: "Writing a file needs approval." },
    });
  }
  if (/slow/i.test(text)) {
    assistant([{ type: "tool_use", id: `toolu_slow_${turn}`, name: "Bash", input: { command: "sleep 600" } }]);
    finishSlow = () => result("error_during_execution");
    return;
  }
  if (/delegate/i.test(text)) {
    const task = `toolu_task_${turn}`;
    assistant([{ type: "tool_use", id: task, name: "Task", input: { subagent_type: "Explore", description: "Look around" } }]);
    assistant([{ type: "tool_use", id: `toolu_read_${turn}`, name: "Read", input: { file_path: "README.md" } }], task);
    toolResult(`toolu_read_${turn}`, "contents", false, task);
    toolResult(task, "Looked around");
    say("The subagent is done");
    return result("success", "The subagent is done");
  }
  if (/broken/i.test(text)) {
    assistant([{ type: "tool_use", id: `toolu_bash_${turn}`, name: "Bash", input: { command: "npm test" } }]);
    toolResult(`toolu_bash_${turn}`, "Exit code 1\n2 tests failed", true);
    say("The tests fail");
    return result("success", "The tests fail");
  }
  say(`Echo: ${text}`);
  result("success", `Echo: ${text}`);
}

const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "user") return onPrompt(message.message.content);
  if (message.type === "control_response") {
    const answer = answers.get(message.response.request_id);
    answers.delete(message.response.request_id);
    return answer?.(message.response.response);
  }
  if (message.type === "control_request" && message.request.subtype === "interrupt") {
    out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    const finish = finishSlow;
    finishSlow = null;
    finish?.();
  }
});
lines.on("close", () => process.exit(0));
