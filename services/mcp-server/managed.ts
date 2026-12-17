import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createPoster } from "./index";
import { setSuspended } from "./suspend";

async function main() {
  const [id, executable, ...args] = process.argv.slice(2);
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id) || !executable) {
    throw new Error("Usage: node agent-office-run.cjs <unique-agent-id> <executable> [args...]");
  }
  const post = createPoster();
  const session = randomUUID();
  const route = `/agents/${encodeURIComponent(id)}/commands/poll`;
  const child = spawn(executable, args, { stdio: "inherit", shell: false });
  let paused = false;
  let ended = false;
  const event = (type: string) => post("/events/custom", {
    agentId: id, type, sourceSessionId: session, payload: { workspace: process.cwd(), pid: child.pid, kind: "PTY_MANAGED" },
  });
  const report = (err: unknown) => console.error(`[agent-office] ${String(err)}`);
  const resume = () => {
    if (!paused || ended) return;
    setSuspended(child, false);
    paused = false;
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      if (ended) return;
      resume();
      child.kill(signal);
    });
  }
  child.once("error", (error) => { report(error); process.exitCode = 1; });
  child.once("close", (code) => { ended = true; process.exitCode = code ?? 1; });
  const started = await event("session.started");
  if (!started.ok) report(started.error);
  let connected = started.ok;
  while (!ended) {
    const poll = await post(route, { supports: ["pause", "resume"] });
    if (!poll.ok) {
      if (connected) report(poll.error);
      connected = false;
      resume();
    } else {
      connected = true;
      const commands = (poll.data as { commands: { id: string; kind: string }[] }).commands;
      for (const command of commands) {
        let result: { status: "completed" | "failed"; message?: string };
        try {
          if (!["pause", "resume"].includes(command.kind)) throw new Error("Unsupported command");
          const pause = command.kind === "pause";
          if (paused !== pause) setSuspended(child, pause);
          paused = pause;
          result = { status: "completed" };
        } catch (error) { result = { status: "failed", message: String(error).slice(0, 500) }; }
        const ack = await post(`/commands/${encodeURIComponent(command.id)}/status`, result);
        if (!ack.ok) { report(ack.error); resume(); }
      }
    }
    if (!ended) await new Promise((resolve) => setTimeout(resolve, 800));
  }
  const finished = await event("session.ended");
  if (!finished.ok) report(finished.error);
}

if (typeof require !== "undefined" && require.main === module) void main().catch((error) => { console.error(error); process.exitCode = 1; });
