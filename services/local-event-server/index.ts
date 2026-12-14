import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import {
  CommandPollSchema,
  CommandReportSchema,
  MAX_EVENT_BODY_BYTES,
  type Agent,
  type AgentEvent,
  type AgentSource,
  type CommandKind,
  type CommandStatus,
  type Office,
} from "@agent-office/shared";

/** What the server needs from the application. It has no knowledge of the engine itself. */
export type ServerBackend = {
  ingest(
    source: AgentSource,
    body: unknown,
  ): { ok: true; accepted: number; duplicates: number; eventIds: string[] } | { ok: false; error: string };
  listAgents(): readonly Agent[];
  registerAgent(input: unknown): { ok: true } | { ok: false; errors: string[] };
  /** Returns false when there is no such agent. */
  removeAgent(agentId: string): boolean;
  getOffice(): Office | null;
  /** Stored events with a timestamp at or after `timestamp`, oldest first. */
  eventsSince(timestamp: number, limit: number): readonly AgentEvent[];
  onEvent(listener: (event: AgentEvent) => void): () => void;
  /** Commands waiting for an agent that listens for them; null when there is no such agent. */
  pollCommands(agentId: string, supports: readonly CommandKind[]): readonly unknown[] | null;
  /** An agent's report on a command it received. Returns false when there is no such command. */
  reportCommand(commandId: string, status: Extract<CommandStatus, "accepted" | "running" | "completed" | "failed">, message?: string): boolean;
};

export type EventServerOptions = {
  backend: ServerBackend;
  /** Required on every request, as `Authorization: Bearer <token>` (or `?token=` for the stream). */
  token: string;
  /** Preferred port; 0 picks a free one. If the preferred port is taken, a free one is used. */
  port: number;
};

export type EventServer = {
  readonly port: number;
  close(): Promise<void>;
};

const HOST = "127.0.0.1";
const EVENT_ROUTES: Record<string, AgentSource> = {
  "/events/claude": "claude-code",
  "/events/copilot": "copilot",
  "/events/custom": "custom",
};
const STREAM_REPLAY_LIMIT = 1000;
const HEARTBEAT_MS = 30_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sameToken(expected: string, given: string | undefined | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7).trim();
  const custom = request.headers["x-agent-office-token"];
  return typeof custom === "string" ? custom : undefined;
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (Number(request.headers["content-length"] ?? 0) > MAX_EVENT_BODY_BYTES) {
      reject(new HttpError(413, "The request body is too large."));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_EVENT_BODY_BYTES) {
        reject(new HttpError(413, "The request body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("error", () => reject(new HttpError(400, "The request could not be read.")));
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "The request body is not valid JSON."));
      }
    });
  });
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, HOST);
  });
}

/**
 * Starts the local event server: HTTP endpoints for adapters and a WebSocket stream of
 * normalized events. It only listens on the loopback interface, requires the token on every
 * request, and rejects requests whose Host header is not the loopback address (which stops a
 * web page from reaching it through DNS rebinding).
 */
export async function startEventServer(options: EventServerOptions): Promise<EventServer> {
  const { backend, token } = options;
  let port = 0;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  const allowedHost = (request: IncomingMessage) => {
    const host = request.headers.host;
    return host === `${HOST}:${port}` || host === `localhost:${port}`;
  };

  const send = (response: ServerResponse, status: number, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(text),
      "cache-control": "no-store",
    });
    response.end(text);
  };

  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!allowedHost(request)) throw new HttpError(403, "Forbidden.");
    if (!sameToken(token, bearer(request))) throw new HttpError(401, "A valid token is required.");

    const { pathname } = new URL(request.url ?? "/", `http://${HOST}`);
    const method = request.method ?? "GET";

    const source = EVENT_ROUTES[pathname];
    if (source) {
      if (method !== "POST") throw new HttpError(405, "Use POST.");
      const result = backend.ingest(source, await readJson(request));
      if (!result.ok) throw new HttpError(400, result.error);
      return send(response, 202, { accepted: result.accepted, duplicates: result.duplicates, eventIds: result.eventIds });
    }
    if (pathname === "/agents" && method === "GET") return send(response, 200, { agents: backend.listAgents() });
    if (pathname === "/agents" && method === "POST") {
      const result = backend.registerAgent(await readJson(request));
      return result.ok ? send(response, 201, { ok: true }) : send(response, 400, { error: result.errors.join(" ") });
    }
    const poll = /^\/agents\/([^/]+)\/commands\/poll$/.exec(pathname);
    if (poll && method === "POST") {
      const body = CommandPollSchema.safeParse(await readJson(request));
      if (!body.success) throw new HttpError(400, "The poll does not list valid command kinds.");
      const commands = backend.pollCommands(decodeURIComponent(poll[1] as string), body.data.supports);
      if (commands === null) throw new HttpError(404, "No such agent.");
      return send(response, 200, { commands });
    }
    const report = /^\/commands\/([^/]+)\/status$/.exec(pathname);
    if (report && method === "POST") {
      const body = CommandReportSchema.safeParse(await readJson(request));
      if (!body.success) throw new HttpError(400, "The status has to be accepted, running, completed or failed.");
      const known = backend.reportCommand(decodeURIComponent(report[1] as string), body.data.status, body.data.message);
      if (!known) throw new HttpError(404, "No such command.");
      return send(response, 200, { ok: true });
    }
    if (pathname.startsWith("/agents/") && method === "DELETE") {
      const removed = backend.removeAgent(decodeURIComponent(pathname.slice("/agents/".length)));
      if (!removed) throw new HttpError(404, "No such agent.");
      return send(response, 204);
    }
    if (pathname === "/office" && method === "GET") return send(response, 200, { office: backend.getOffice() });
    if (pathname === "/health" && method === "GET") return send(response, 200, { ok: true, name: "agent-office" });
    throw new HttpError(404, "Not found.");
  };

  const server = createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      // Internal details never leave the process; unexpected failures are a plain 500.
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "Internal error.";
      if (!response.headersSent) send(response, status, { error: message });
      else response.end();
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${HOST}`);
    const authorized =
      allowedHost(request) &&
      url.pathname === "/stream" &&
      (sameToken(token, bearer(request)) || sameToken(token, url.searchParams.get("token")));
    if (!authorized) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
      const since = Number(url.searchParams.get("since"));
      client.send(JSON.stringify({ type: "hello" }));
      // A reconnecting client passes the time of the last event it saw and gets what it missed.
      if (url.searchParams.has("since") && Number.isFinite(since) && since >= 0) {
        for (const event of backend.eventsSince(since, STREAM_REPLAY_LIMIT)) {
          client.send(JSON.stringify({ type: "event", event, replayed: true }));
        }
      }
      alive.add(client);
      client.on("pong", () => alive.add(client));
      client.on("error", () => client.terminate());
    });
  });

  const alive = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const client of sockets.clients) {
      if (!alive.has(client)) {
        client.terminate();
        continue;
      }
      alive.delete(client);
      client.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const unsubscribe = backend.onEvent((event) => {
    if (sockets.clients.size === 0) return;
    const message = JSON.stringify({ type: "event", event });
    for (const client of sockets.clients) {
      if (client.readyState === client.OPEN) client.send(message);
    }
  });

  try {
    await listen(server, options.port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || options.port === 0) {
      clearInterval(heartbeat);
      unsubscribe();
      throw error;
    }
    await listen(server, 0);
  }
  port = (server.address() as AddressInfo).port;

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        unsubscribe();
        for (const client of sockets.clients) client.terminate();
        sockets.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
