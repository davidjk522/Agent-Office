import type { Post } from "@agent-office/mcp-server";

export type Report = { kind: string } & Record<string, unknown>;
export type ClientStatus = { connected: boolean; lastError: string | null; sent: number; dropped: number };

const FLUSH_MS = 400;
const MAX_BATCH = 100;
const MAX_PENDING = 500;

/**
 * Batches reports and posts them to Agent Office. Delivery is best effort: when Agent Office
 * is not running the reports are dropped, and nothing here can throw into the extension host.
 */
export class ReportClient {
  private pending: Report[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending = false;
  private status: ClientStatus = { connected: false, lastError: null, sent: 0, dropped: 0 };
  private readonly listeners = new Set<(status: ClientStatus) => void>();

  constructor(
    private readonly post: Post,
    /** Adds what every report needs: an id, the window's session id and a timestamp. */
    private readonly envelope: () => Record<string, unknown>,
    private readonly flushMs = FLUSH_MS,
  ) {}

  send(report: Report): void {
    if (this.pending.length >= MAX_PENDING) {
      this.pending.shift();
      this.status.dropped++;
    }
    this.pending.push({ ...this.envelope(), ...report });
    this.timer ??= setTimeout(() => void this.flush(), this.flushMs);
  }

  /** Sends what is waiting. Resolves when the attempt is over, successful or not. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.sending || this.pending.length === 0) return;

    this.sending = true;
    const batch = this.pending.splice(0, MAX_BATCH);
    const result = await this.post("/events/copilot", batch).catch(() => ({ ok: false as const, error: "Agent Office is not running." }));
    this.sending = false;

    if (result.ok) this.status = { ...this.status, connected: true, lastError: null, sent: this.status.sent + batch.length };
    else this.status = { ...this.status, connected: false, lastError: result.error, dropped: this.status.dropped + batch.length };
    for (const listener of this.listeners) listener(this.getStatus());

    if (this.pending.length > 0) this.timer = setTimeout(() => void this.flush(), this.flushMs);
  }

  getStatus(): ClientStatus {
    return { ...this.status };
  }

  onStatus(listener: (status: ClientStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
    this.listeners.clear();
  }
}
