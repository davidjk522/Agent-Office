export type Issue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  agentId?: string;
};

export function hasErrors(issues: readonly Issue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}
