import type { AgentSource, EventAdapter } from "@agent-office/shared";
import type { OfficeEngine } from "../engine";
import { Deduplicator } from "./deduplicator";

export type IngestResult =
  | { ok: true; accepted: number; duplicates: number; eventIds: string[] }
  | { ok: false; error: string };

/**
 * The single entry point for external activity: picks the adapter for the source, normalizes
 * the payload, drops duplicates and hands the events to the engine. It never throws, so a
 * broken integration cannot take the application down.
 */
export class EventGateway {
  private readonly adapters = new Map<AgentSource, EventAdapter>();
  private readonly deduplicator = new Deduplicator();

  constructor(
    private readonly engine: OfficeEngine,
    adapters: readonly EventAdapter[],
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => globalThis.crypto.randomUUID(),
  ) {
    for (const adapter of adapters) this.adapters.set(adapter.source, adapter);
  }

  ingest(source: AgentSource, raw: unknown): IngestResult {
    const adapter = this.adapters.get(source);
    if (!adapter) return { ok: false, error: `No adapter is registered for "${source}".` };

    try {
      const now = this.now();
      const result = adapter.normalize(raw, now);
      if (!result.ok) return result;

      const eventIds: string[] = [];
      let duplicates = 0;
      for (const item of result.items) {
        const key = item.dedupeKey ?? (item.event.id !== undefined ? `id:${item.event.id}` : undefined);
        if (key !== undefined && this.deduplicator.isDuplicate(`${source}:${key}`, now, item.dedupeWindowMs)) {
          duplicates++;
          continue;
        }
        const id = item.event.id ?? this.newId();
        this.engine.ingest({ ...item.event, id }, item.agents);
        eventIds.push(id);
      }
      return { ok: true, accepted: eventIds.length, duplicates, eventIds };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
