import type { WorkloadSample } from "./workload";
import type {
  AgentConnection,
  AgentEvent,
  AgentSession,
  EventQuery,
  OfficeSnapshot,
  Settings,
  Task,
  UserTask,
} from "@agent-office/shared";

export type RuntimeRecords = {
  sessions: AgentSession[];
  tasks: Task[];
  connections: AgentConnection[];
};

/** Persistence the engine depends on. Implemented by SQLite on disk and by `MemoryStorage`. */
export interface EngineStorage {
  loadSnapshot(): OfficeSnapshot | null;
  saveSnapshot(snapshot: OfficeSnapshot): void;
  loadRuntime(): RuntimeRecords;
  saveRuntime(records: RuntimeRecords): void;
  loadSettings(): Partial<Settings>;
  saveSettings(settings: Settings): void;
  /** Events whose id is already stored are ignored. */
  appendEvents(events: readonly AgentEvent[]): void;
  queryEvents(query: EventQuery): AgentEvent[];
  /** Deletes events older than `olderThan` and all but the newest `maxCount`. Returns how many were deleted. */
  pruneEvents(olderThan: number, maxCount: number): number;
  clearEvents(): void;
  /** Tasks the user assigned to agents from Agent Office. */
  loadUserTasks(): UserTask[];
  saveUserTasks(tasks: readonly UserTask[]): void;
  /** Small values kept between runs, such as the last weather result. */
  loadCache(key: string): unknown;
  saveCache(key: string, value: unknown): void;
  appendWorkloadSamples(samples: readonly WorkloadSample[]): void;
  /** Samples of one agent at or after `since`, oldest first. */
  queryWorkloadSamples(agentId: string, since: number): WorkloadSample[];
  pruneWorkloadSamples(olderThan: number): void;
}

/** Keeps everything in memory. Used in tests and when the database cannot be opened. */
export class MemoryStorage implements EngineStorage {
  private snapshot: OfficeSnapshot | null = null;
  private runtime: RuntimeRecords = { sessions: [], tasks: [], connections: [] };
  private settings: Partial<Settings> = {};
  private events: AgentEvent[] = [];
  private userTasks: UserTask[] = [];
  private workloadSamples: WorkloadSample[] = [];
  private readonly cache = new Map<string, unknown>();

  loadCache(key: string): unknown {
    return this.cache.get(key) ?? null;
  }

  saveCache(key: string, value: unknown): void {
    this.cache.set(key, structuredClone(value));
  }

  appendWorkloadSamples(samples: readonly WorkloadSample[]): void {
    this.workloadSamples.push(...samples);
  }

  queryWorkloadSamples(agentId: string, since: number): WorkloadSample[] {
    return this.workloadSamples.filter((sample) => sample.agentId === agentId && sample.timestamp >= since);
  }

  pruneWorkloadSamples(olderThan: number): void {
    this.workloadSamples = this.workloadSamples.filter((sample) => sample.timestamp >= olderThan);
  }

  loadUserTasks(): UserTask[] {
    return structuredClone(this.userTasks);
  }

  saveUserTasks(tasks: readonly UserTask[]): void {
    this.userTasks = structuredClone([...tasks]);
  }

  loadSnapshot(): OfficeSnapshot | null {
    return this.snapshot && structuredClone(this.snapshot);
  }

  saveSnapshot(snapshot: OfficeSnapshot): void {
    this.snapshot = structuredClone(snapshot);
  }

  loadRuntime(): RuntimeRecords {
    return structuredClone(this.runtime);
  }

  saveRuntime(records: RuntimeRecords): void {
    this.runtime = structuredClone(records);
  }

  loadSettings(): Partial<Settings> {
    return { ...this.settings };
  }

  saveSettings(settings: Settings): void {
    this.settings = { ...settings };
  }

  appendEvents(events: readonly AgentEvent[]): void {
    const known = new Set(this.events.map((event) => event.id));
    for (const event of events) {
      if (known.has(event.id)) continue;
      known.add(event.id);
      this.events.push(event);
    }
  }

  queryEvents(query: EventQuery): AgentEvent[] {
    const matches = this.events
      .filter(
        (event) =>
          (query.since === undefined || event.timestamp >= query.since) &&
          (query.until === undefined || event.timestamp <= query.until) &&
          (query.agentId === undefined || event.agentId === query.agentId),
      )
      .map((event, index) => ({ event, index }))
      .sort((a, b) => a.event.timestamp - b.event.timestamp || a.index - b.index)
      .map(({ event }) => event);
    if (query.order === "desc") matches.reverse();
    return matches.slice(0, query.limit ?? 1000);
  }

  pruneEvents(olderThan: number, maxCount: number): number {
    const before = this.events.length;
    this.events = this.events.filter((event) => event.timestamp >= olderThan);
    if (this.events.length > maxCount) this.events = this.events.slice(this.events.length - maxCount);
    return before - this.events.length;
  }

  clearEvents(): void {
    this.events = [];
  }
}
