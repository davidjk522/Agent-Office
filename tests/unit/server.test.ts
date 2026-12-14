import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "@agent-office/adapters/claude-code";
import { createCustomAdapter } from "@agent-office/adapters/custom";
import { MemoryStorage } from "@agent-office/core";
import { startEventServer, type EventServer } from "@agent-office/local-event-server";
import type { AgentEvent } from "@agent-office/shared";
import { OfficeHost } from "../../apps/desktop/electron/officeHost";
import { loadSampleConfig, NOW } from "./helpers";

const TOKEN = "test-token-0123456789abcdef";

type StreamMessage = { type: string; event?: AgentEvent; replayed?: boolean };

/** A WebSocket client that collects what it receives and can wait for a number of messages. */
function openStream(url: string) {
  const socket = new WebSocket(url);
  const messages: StreamMessage[] = [];
  let notify: (() => void) | undefined;
  socket.addEventListener("message", (message) => {
    messages.push(JSON.parse(String(message.data)) as StreamMessage);
    notify?.();
  });
  const opened = new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true));
    socket.addEventListener("error", () => resolve(false));
  });
  const waitFor = async (count: number) => {
    const deadline = Date.now() + 3000;
    while (messages.length < count && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        notify = resolve;
        setTimeout(resolve, 50);
      });
    }
    return messages;
  };
  const close = () =>
    new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.addEventListener("close", () => resolve());
      socket.close();
    });
  return { opened, waitFor, close, messages };
}

describe("local event server", () => {
  let host: OfficeHost;
  let server: EventServer;
  let base: string;

  beforeEach(async () => {
    host = new OfficeHost(new MemoryStorage(), [createCustomAdapter(), createClaudeCodeAdapter()]);
    host.engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    server = await startEventServer({ backend: host.backend(), token: TOKEN, port: 0 });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    await server.close();
    host.dispose();
  });

  const call = (path: string, init: { method?: string; body?: unknown; token?: string | null; raw?: string } = {}) =>
    fetch(base + path, {
      method: init.method ?? (init.body !== undefined || init.raw !== undefined ? "POST" : "GET"),
      headers: {
        ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? TOKEN}` }),
        "content-type": "application/json",
      },
      ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

  it("requires the token and a loopback Host header", async () => {
    expect((await call("/agents", { token: null })).status).toBe(401);
    expect((await call("/agents", { token: "wrong" })).status).toBe(401);
    expect((await call("/agents")).status).toBe(200);

    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        { host: "127.0.0.1", port: server.port, path: "/agents", headers: { host: "evil.example", authorization: `Bearer ${TOKEN}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(403);
  });

  it("accepts events and reports duplicates", async () => {
    const event = { id: "one", type: "tool.started", agentId: "coder", payload: { toolName: "Edit" } };
    const first = await call("/events/custom", { body: event });
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ accepted: 1, duplicates: 0, eventIds: ["one"] });
    expect(await (await call("/events/custom", { body: event })).json()).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(host.engine.getState().agents.find((agent) => agent.id === "coder")?.status).toBe("working");
  });

  it("answers malformed requests with a client error and stays up", async () => {
    expect((await call("/events/custom", { raw: "{ nope" })).status).toBe(400);
    expect((await call("/events/custom", { body: { type: "not.real" } })).status).toBe(400);
    expect((await call("/events/claude", { body: { hello: "world" } })).status).toBe(400);
    expect((await call("/events/custom", { body: { type: "tool.started", payload: { blob: "x".repeat(70_000) } } })).status).toBe(413);
    expect((await call("/events/custom")).status).toBe(405);
    expect((await call("/nowhere")).status).toBe(404);
    const error = (await (await call("/events/custom", { raw: "{ nope" })).json()) as { error: string };
    expect(error.error).toBe("The request body is not valid JSON.");
    expect((await call("/health")).status).toBe(200);
    expect(host.engine.queryEvents({})).toEqual([]);
  });

  it("lists, registers and removes agents and returns the office", async () => {
    const list = async () => ((await (await call("/agents")).json()) as { agents: Array<{ id: string }> }).agents.map((agent) => agent.id);
    expect(await list()).toHaveLength(5);

    expect((await call("/agents", { body: { id: "writer", name: "Writer", role: "Technical writer" } })).status).toBe(201);
    expect((await call("/agents", { body: { id: "writer", name: "Writer", role: "Technical writer" } })).status).toBe(400);
    expect((await call("/agents", { body: { name: "No id" } })).status).toBe(400);
    expect(await list()).toContain("writer");

    const office = (await (await call("/office")).json()) as { office: { desks: Array<{ agentId?: string }> } };
    expect(office.office.desks.some((desk) => desk.agentId === "writer")).toBe(true);

    expect((await call("/agents/writer", { method: "DELETE" })).status).toBe(204);
    expect((await call("/agents/writer", { method: "DELETE" })).status).toBe(404);
    expect(await list()).not.toContain("writer");
  });

  it("streams events and lets a reconnecting client catch up", async () => {
    const send = (id: string, timestamp: number) =>
      call("/events/custom", { body: { id, type: "tool.started", agentId: "coder", timestamp, payload: { toolName: "Read" } } });
    const url = `ws://127.0.0.1:${server.port}/stream?token=${TOKEN}`;

    const first = openStream(url);
    expect(await first.opened).toBe(true);
    await first.waitFor(1);
    await send("a", NOW);
    const received = await first.waitFor(2);
    expect(received.map((message) => message.type)).toEqual(["hello", "event"]);
    expect(received[1]?.event).toMatchObject({ id: "a", type: "tool.started", agentId: "coder" });
    await first.close();

    await send("b", NOW + 10);
    await send("c", NOW + 20);

    const second = openStream(`${url}&since=${NOW + 1}`);
    expect(await second.opened).toBe(true);
    const missed = await second.waitFor(3);
    expect(missed.slice(1).map((message) => [message.event?.id, message.replayed])).toEqual([
      ["b", true],
      ["c", true],
    ]);
    await send("d", NOW + 30);
    expect((await second.waitFor(4))[3]).toMatchObject({ type: "event", event: { id: "d" } });
    expect((await second.waitFor(4))[3]?.replayed).toBeUndefined();
    await second.close();
  });

  it("refuses a stream without the token", async () => {
    const stream = openStream(`ws://127.0.0.1:${server.port}/stream`);
    expect(await stream.opened).toBe(false);
  });

  it("falls back to a free port when the preferred one is taken", async () => {
    const other = await startEventServer({ backend: host.backend(), token: TOKEN, port: server.port });
    expect(other.port).not.toBe(server.port);
    expect(other.port).toBeGreaterThan(0);
    await other.close();
  });
});
