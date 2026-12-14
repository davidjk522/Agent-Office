import { randomUUID } from "node:crypto";
import { createPoster, serve } from "./index";

// stdout carries the protocol, so nothing else may be written to it.
serve(process.stdin, process.stdout, {
  post: createPoster(),
  source: process.env.AGENT_OFFICE_SOURCE === "copilot" ? "copilot" : "custom",
  sessionId: process.env.AGENT_OFFICE_SESSION ?? `mcp-${randomUUID().slice(0, 8)}`,
  now: Date.now,
});
