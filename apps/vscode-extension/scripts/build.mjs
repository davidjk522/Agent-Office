import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildMcpServer } from "../../../services/mcp-server/build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "src/extension.ts")],
  outfile: path.join(root, "dist/extension.js"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: true,
  logLevel: "info",
});
// The extension ships the MCP server so no separate install is needed.
await buildMcpServer(path.join(root, "dist/agent-office-mcp.cjs"));
