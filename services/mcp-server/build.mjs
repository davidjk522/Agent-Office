import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Bundles the MCP server into one dependency-free script. */
export async function buildMcpServer(outfile = path.join(here, "dist/agent-office-mcp.cjs")) {
  await build({
    entryPoints: [path.join(here, "bin.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    logLevel: "info",
  });
  return outfile;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildMcpServer();
  await build({
    entryPoints: [path.join(here, "managed.ts")],
    outfile: path.join(here, "dist/agent-office-run.cjs"),
    bundle: true, platform: "node", format: "cjs", target: "node22",
  });
}
