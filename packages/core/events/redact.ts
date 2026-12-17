const REDACTED = "[REDACTED]";

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
];

const SECRET_NAME = "[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|credential|auth)[A-Za-z0-9_.-]*";
const ASSIGNMENT = new RegExp(`\\b(${SECRET_NAME})(\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s"'&;]+)`, "gi");
const FLAG = new RegExp(`(--?${SECRET_NAME})(\\s+)("[^"]*"|'[^']*'|[^\\s"'&;-][^\\s"'&;]*)`, "gi");
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_CREDENTIALS = /(:\/\/)[^\s/:@]+:[^\s/@]+@/g;

/** Replaces credentials and other secrets in free text, then shortens it. */
export function redactText(text: string, maxLength = 300): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, REDACTED);
  result = result
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(ASSIGNMENT, `$1$2${REDACTED}`)
    .replace(FLAG, `$1$2${REDACTED}`);
  return result.length > maxLength ? `${result.slice(0, maxLength - 1)}…` : result;
}

/** Payload keys that describe structure rather than content; kept even when details are off. */
const STRUCTURAL_KEYS = new Set([
  "toolName",
  "toolUseId",
  "toAgentId",
  "toAgentIds",
  "fromAgentId",
  "parentAgentId",
  "delegatedBy",
  "kind",
  "loungeId",
  "gated",
  "skipped",
  "verdict", "passCount", "failCount", "ownerAgentId", "running", "cleaned", "todoCount", "fixmeCount", "cleanliness", "stacks",
  "bugId", "bugType", "occurrences", "onboarding", "readDocsCount", "sessionSource", "progressPercent", "date", "commits",
  // Not `liveMetricLabel`: it is text taken from a command's output, and a key kept here is kept as any source sent it.
  "totalCostUsd",
  "agentName",
  "agentRole",
  "status",
  "notificationType",
  "attribution",
  "simulated",
  "requestId", "decision", "exitCode", "contextUsageRatio", "tokensUsedSession", "estimatedCostUsd", "risk", "participants", "pid", "messageHandoff",
  "mailId", "delivered",
]);

/**
 * Makes an event payload safe to store: only flat values survive, strings are redacted and
 * shortened, and with `storeDetails` off everything except structural keys is dropped.
 */
export function sanitizePayload(payload: Record<string, unknown>, storeDetails: boolean): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload).slice(0, 40)) {
    if (!storeDetails && !STRUCTURAL_KEYS.has(key)) continue;
    if (typeof value === "string") result[key] = redactText(value, ["stack", "diff", "error", "diffStat"].includes(key) ? 4000 : 300);
    else if (typeof value === "number" || typeof value === "boolean") result[key] = value;
    else if (Array.isArray(value)) {
      result[key] = value
        .filter((item): item is string => typeof item === "string")
        .slice(0, 20)
        .map((item) => redactText(item, 100));
    }
  }
  return result;
}
