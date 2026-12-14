export type ToolKind = "read" | "edit" | "command" | "search" | "delegate" | "other";

const RULES: ReadonlyArray<readonly [ToolKind, RegExp]> = [
  ["delegate", /^(task|agent)$|subagent|delegate/],
  ["search", /search|fetch|grep|glob|find|browse/],
  ["command", /bash|shell|powershell|terminal|command|exec|monitor/],
  ["edit", /edit|write|create|replace|patch|apply|delete|rename/],
  ["read", /read|view|cat|list|open|^ls$/],
];

/** Groups a tool by what the agent is doing with it. MCP tools are judged by their tool segment. */
export function classifyTool(toolName: string): ToolKind {
  const name = (toolName.split("__").pop() ?? toolName).toLowerCase();
  for (const [kind, pattern] of RULES) {
    if (pattern.test(name)) return kind;
  }
  return "other";
}
