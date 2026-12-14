import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";
import { createServer } from "vite";
import { buildElectron } from "./build-electron.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const server = await createServer({ configFile: path.join(root, "vite.config.mts") });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error("The Vite dev server did not report a local URL.");

await buildElectron();

const electron = spawn(String(electronPath), [root], {
  stdio: "inherit",
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
electron.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
