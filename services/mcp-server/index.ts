import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * Agent Office MCP server. It gives an agent tools for reporting what it is doing, so the
 * agent shows up in Agent Office under the id it gives. It reports only what the agent tells
 * it; it has no access to the internal events of Copilot or any other agent runtime.
 *
 * This file depends only on Node built-ins so it can be bundled into a single script.
 */

export type PostResult = { ok: true; data?: unknown } | { ok: false; error: string };
export type Post = (path: string, body: unknown) => Promise<PostResult>;

export type McpDeps = {
  post: Post;
  /** Which Agent Office endpoint to report to. */
  source: "copilot" | "custom";
  sessionId: string;
  now(): number;
};

type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const PROTOCOL_VERSION = "2025-06-18";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

const agentId = (description: string) => ({ type: "string", description, pattern: ID_PATTERN.source });
const text = (description: string) => ({ type: "string", description });

export const TOOLS = [
  {
    name: "reportTaskStarted",
    description:
      "Tell Agent Office (a local visualization of agent activity) that an agent started a task. This only records the event; it does not start or perform the task.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: agentId("Stable id of the agent starting the task, for example \"coder\"."),
        taskId: text("Id of the task. Use the same id when reporting its completion."),
        description: text("One short sentence describing the task."),
      },
      required: ["agentId", "taskId", "description"],
    },
  },
  {
    name: "reportTaskCompleted",
    description: "Tell Agent Office that an agent finished a task it previously reported as started. This only records the event.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: agentId("Id of the agent that finished the task."),
        taskId: text("Id of the finished task."),
        summary: text("Optional one-sentence summary of the outcome."),
      },
      required: ["agentId", "taskId"],
    },
  },
  {
    name: "reportDelegation",
    description: "Tell Agent Office that one agent handed a task to another agent. This only records the event; it does not delegate anything.",
    inputSchema: {
      type: "object",
      properties: {
        fromAgentId: agentId("Id of the agent handing over the task."),
        toAgentId: agentId("Id of the agent receiving the task."),
        taskId: text("Id of the delegated task."),
      },
      required: ["fromAgentId", "toAgentId", "taskId"],
    },
  },
  {
    name: "reportUsage",
    description: "Report measured context occupancy and cumulative session totals. Omit unknown values.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: agentId("Your agent id"),
        contextUsageRatio: { type: "number", minimum: 0, maximum: 1 },
        tokensUsedSession: { type: "integer", minimum: 0 },
        estimatedCostUsd: { type: "number", minimum: 0 },
      },
      required: ["agentId"],
    },
  },
  {
    name: "reportReview",
    description: "Tell Agent Office the verdict of a review or check an agent finished. This only records the verdict; it does not change anyone's work.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: agentId("Id of the agent that did the review."),
        verdict: { type: "string", enum: ["PASS", "REJECT"], description: "PASS when the work is accepted, REJECT when it has to change." },
        toAgentId: agentId("Id of the agent whose work was reviewed, if known."),
        summary: text("One sentence on what was reviewed."),
        reasons: text("For a rejection: the failing tests, lint errors or requested changes."),
      },
      required: ["agentId", "verdict"],
    },
  },
  {
    name: "requestApproval",
    description: "Ask the office user to review a proposed action. Wait for a matching resolveApproval command; a successful post is NOT consent.",
    inputSchema: {
      type: "object",
      properties: { agentId: agentId("Your agent id"), requestId: agentId("Unique request id"), summary: text("Action to review"),
        command: text("Proposed command"), filePath: text("Target path"), diff: text("Short preview") },
      required: ["agentId", "requestId", "summary"],
    },
  },
  {
    name: "checkAssignedTasks",
    description:
      "Ask Agent Office whether its user has assigned new tasks to this agent. Returns the waiting tasks, most urgent first, and tells Agent Office that this agent accepts task assignments. Each task is returned once.",
    inputSchema: {
      type: "object",
      properties: { agentId: agentId("Id of the agent asking for its tasks."),
        supports: text("Comma-separated supported commands: assignTask,pause,resume,compact,resolveApproval,joinMeeting. Defaults to assignTask.") },
      required: ["agentId"],
    },
  },
  {
    name: "reportCommandStatus",
    description:
      "Tell Agent Office what became of a task or command received from checkAssignedTasks: accepted, running, completed or failed. This only records the status.",
    inputSchema: {
      type: "object",
      properties: {
        commandId: text("The commandId returned by checkAssignedTasks."),
        status: { type: "string", enum: ["accepted", "running", "completed", "failed"], description: "What happened to the command." },
        message: text("Optional short explanation, for example why it failed."),
      },
      required: ["commandId", "status"],
    },
  },
] as const;

type ToolName = "reportTaskStarted" | "reportTaskCompleted" | "reportDelegation";

function readArguments(tool: (typeof TOOLS)[number], raw: unknown): Record<string, string> | string {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const result: Record<string, string> = {};
  for (const [name, schema] of Object.entries(tool.inputSchema.properties)) {
    const value = input[name];
    const required = (tool.inputSchema.required as readonly string[]).includes(name);
    if (value === undefined || value === null || value === "") {
      if (required) return `"${name}" is required.`;
      continue;
    }
    if (schema.type === "number" || schema.type === "integer") {
      if (typeof value !== "number" || !Number.isFinite(value) || value < schema.minimum ||
        ("maximum" in schema && value > schema.maximum) || (schema.type === "integer" && !Number.isSafeInteger(value))) {
        return `"${name}" is outside its allowed range.`;
      }
      result[name] = String(value);
      continue;
    }
    if (typeof value !== "string") return `"${name}" must be a string.`;
    if ("pattern" in schema && !ID_PATTERN.test(value)) {
      return `"${name}" must be 1-64 characters: letters, digits, '.', '_', ':' or '-', starting with a letter or digit.`;
    }
    result[name] = value.slice(0, name === "diff" || name === "reasons" ? 4000 : 500);
  }
  return result;
}

/** The HTTP request a tool call turns into, for either endpoint. */
export function toReport(tool: ToolName, args: Record<string, string>, deps: McpDeps): { path: string; body: unknown } {
  const timestamp = deps.now();
  if (deps.source === "copilot") {
    const common = { sessionId: deps.sessionId, timestamp, taskId: args.taskId, workspace: process.env.AGENT_OFFICE_WORKSPACE || undefined };
    const body =
      tool === "reportTaskStarted"
        ? { ...common, kind: "task.started", agentId: args.agentId, description: args.description }
        : tool === "reportTaskCompleted"
          ? { ...common, kind: "task.completed", agentId: args.agentId, summary: args.summary }
          : { ...common, kind: "delegation", fromAgentId: args.fromAgentId, toAgentId: args.toAgentId };
    return { path: "/events/copilot", body };
  }

  const common = { sourceSessionId: deps.sessionId, timestamp, taskId: args.taskId };
  const body =
    tool === "reportTaskStarted"
      ? { ...common, type: "task.started", agentId: args.agentId, payload: { taskTitle: args.description, workspace: process.env.AGENT_OFFICE_WORKSPACE || undefined } }
      : tool === "reportTaskCompleted"
        ? { ...common, type: "task.completed", agentId: args.agentId, payload: { summary: args.summary } }
        : { ...common, type: "agent.message.sent", agentId: args.fromAgentId, payload: { toAgentId: args.toAgentId, kind: "delegation" } };
  return { path: "/events/custom", body };
}

/** Handles one JSON-RPC message. Returns null for notifications, which get no response. */
export async function handleMessage(message: unknown, deps: McpDeps): Promise<JsonRpcResponse | null> {
  if (typeof message !== "object" || message === null) {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } };
  }
  const { id, method, params } = message as { id?: string | number; method?: unknown; params?: Record<string, unknown> };
  if (typeof method !== "string") {
    return id === undefined ? null : { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid request." } };
  }
  if (id === undefined) return null;
  const reply = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
  const toolResult = (message_: string, isError = false) => reply({ content: [{ type: "text", text: message_ }], isError });

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      return reply({
        protocolVersion: typeof requested === "string" ? requested : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "agent-office", version: "0.1.0" },
        instructions:
          "Use these tools to report the start, completion and delegation of tasks to Agent Office. They only record events for visualization.",
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const tool = TOOLS.find((candidate) => candidate.name === params?.name);
      if (!tool) return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${String(params?.name)}` } };
      const args = readArguments(tool, params?.arguments);
      if (typeof args === "string") return toolResult(args, true);

      if (tool.name === "reportUsage") {
        const { agentId, ...values } = args;
        if (!Object.keys(values).length) return toolResult("Supply at least one measured value.", true);
        const metrics = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)]));
        const result = await deps.post("/events/custom", { type: "resource.updated", agentId, sourceSessionId: deps.sessionId,
          payload: { ...metrics, workspace: process.env.AGENT_OFFICE_WORKSPACE || undefined } });
        return toolResult(result.ok ? "Usage recorded." : result.error, !result.ok);
      }
      if (tool.name === "reportReview") {
        const { agentId, ...payload } = args;
        if (payload.verdict !== "PASS" && payload.verdict !== "REJECT") return toolResult('"verdict" must be PASS or REJECT.', true);
        const result = await deps.post("/events/custom", { type: "review.completed", agentId, sourceSessionId: deps.sessionId, payload });
        return toolResult(result.ok ? "Recorded in Agent Office." : `Not recorded: ${result.error}`);
      }
      if (tool.name === "requestApproval") {
        const { agentId, ...payload } = args;
        const result = await deps.post("/events/custom", { type: "approval.required", agentId, sourceSessionId: deps.sessionId,
          payload: { ...payload, workspace: process.env.AGENT_OFFICE_WORKSPACE || undefined } });
        return toolResult(result.ok ? "Pending only. Poll checkAssignedTasks with supports including resolveApproval. Match the requestId." : result.error, !result.ok);
      }
      if (tool.name === "checkAssignedTasks") {
        const supports = (args.supports ?? "assignTask").split(",").map((s) => s.trim());
        const polled = await deps.post(`/agents/${encodeURIComponent(args.agentId as string)}/commands/poll`, { supports });
        if (!polled.ok) return toolResult(`No tasks could be fetched: ${polled.error}`);
        const commands = ((polled.data as { commands?: unknown } | undefined)?.commands ?? []) as Array<Record<string, unknown>>;
        if (commands.length === 0) return toolResult("No new tasks are waiting.");
        return toolResult(
          [
            "Tasks assigned in Agent Office. For each one, call reportCommandStatus with its commandId when you accept, start, finish or fail it:",
            ...commands.map(({ id, ...command }) => JSON.stringify({ commandId: id, ...command })),
          ].join("\n"),
        );
      }
      if (tool.name === "reportCommandStatus") {
        if (!["accepted", "running", "completed", "failed"].includes(args.status as string)) {
          return toolResult('"status" must be accepted, running, completed or failed.', true);
        }
        const reported = await deps.post(`/commands/${encodeURIComponent(args.commandId as string)}/status`, {
          status: args.status,
          ...(args.message ? { message: args.message } : {}),
        });
        return toolResult(reported.ok ? "Recorded in Agent Office." : `Not recorded: ${reported.error}`);
      }

      const report = toReport(tool.name, args, deps);
      const result = await deps.post(report.path, report.body);
      // An unreachable Agent Office is not the agent's problem, so it is not reported as a tool error.
      return toolResult(result.ok ? "Recorded in Agent Office." : `Not recorded: ${result.error}`);
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

/** Serves MCP over the stdio transport: one JSON-RPC message per line. */
export function serve(input: NodeJS.ReadableStream, output: NodeJS.WritableStream, deps: McpDeps): void {
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`);
      return;
    }
    void handleMessage(message, deps)
      .catch((): JsonRpcResponse => ({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error." } }))
      .then((response) => {
        if (response) output.write(`${JSON.stringify(response)}\n`);
      });
  });
}

/** Where Agent Office writes its port and access token. */
export function defaultConnectionFile(): string {
  return path.join(process.env.AGENT_OFFICE_HOME ?? path.join(homedir(), ".agent-office"), "connection.json");
}

/**
 * Sends reports to the running Agent Office. The connection file is read for every request, so
 * restarting Agent Office (new port, new token) needs no reconfiguration. Never throws.
 */
export function createPoster(connectionFile: string = defaultConnectionFile(), timeoutMs = 2000): Post {
  return async (requestPath, body) => {
    let connection: { port?: unknown; token?: unknown };
    try {
      connection = JSON.parse(readFileSync(connectionFile, "utf8")) as { port?: unknown; token?: unknown };
    } catch {
      return { ok: false, error: "Agent Office is not running." };
    }
    if (typeof connection.port !== "number" || typeof connection.token !== "string") {
      return { ok: false, error: "The Agent Office connection file is not valid." };
    }
    try {
      const response = await fetch(`http://127.0.0.1:${connection.port}${requestPath}`, {
        method: "POST",
        headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return { ok: true, data: await response.json().catch(() => undefined) };
      const detail = (await response.json().catch(() => null)) as { error?: string } | null;
      return { ok: false, error: detail?.error ?? `Agent Office answered ${response.status}.` };
    } catch {
      return { ok: false, error: "Agent Office is not running." };
    }
  };
}
