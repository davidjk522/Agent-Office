import type { DatabaseSync } from "node:sqlite";
import {
  AgentConnectionSchema,
  AgentEventSchema,
  AgentSessionSchema,
  CustomLookSchema,
  OfficeSnapshotSchema,
  SettingsSchema,
  TaskSchema,
  UserTaskSchema,
  type AgentEvent,
  type EventQuery,
  type OfficeSnapshot,
  type Settings,
  type UserTask,
} from "@agent-office/shared";
import type { Briefing, Capsule, EngineStorage, RuntimeRecords, WorkloadSample } from "@agent-office/core";

const SCHEMA_VERSION = 7;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  source TEXT NOT NULL,
  parent_agent_id TEXT,
  responsibilities TEXT NOT NULL,
  tools TEXT NOT NULL,
  status TEXT NOT NULL,
  current_task_id TEXT,
  character_id TEXT NOT NULL,
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS offices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  layout_version INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  office_id TEXT NOT NULL,
  id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  door_x INTEGER NOT NULL,
  door_y INTEGER NOT NULL,
  locked INTEGER NOT NULL,
  assigned_agent_ids TEXT NOT NULL,
  PRIMARY KEY (office_id, id)
);
CREATE TABLE IF NOT EXISTS desks (
  office_id TEXT NOT NULL,
  id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  room_id TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  seat_x INTEGER NOT NULL,
  seat_y INTEGER NOT NULL,
  agent_id TEXT,
  PRIMARY KEY (office_id, id)
);
CREATE TABLE IF NOT EXISTS furniture (
  office_id TEXT NOT NULL,
  id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  room_id TEXT NOT NULL,
  type TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  solid INTEGER NOT NULL,
  PRIMARY KEY (office_id, id)
);
CREATE TABLE IF NOT EXISTS character_states (
  agent_id TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  target_x REAL,
  target_y REAL,
  action TEXT NOT NULL,
  direction TEXT NOT NULL,
  animation_queue TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  agent_id TEXT,
  task_id TEXT,
  type TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  payload TEXT NOT NULL,
  confidence TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_events_time ON agent_events (timestamp);
CREATE TABLE IF NOT EXISTS office_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  git_commit_hash TEXT,
  branch TEXT,
  claude_md_hash TEXT,
  claude_md_content TEXT,
  code_diff TEXT,
  full_state_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS snapshots_time ON office_snapshots(timestamp);
CREATE INDEX IF NOT EXISTS snapshots_commit ON office_snapshots(git_commit_hash, timestamp);
CREATE TABLE IF NOT EXISTS daily_briefings (
  briefing_date TEXT NOT NULL,
  floor_number INTEGER NOT NULL,
  markdown_report TEXT NOT NULL,
  total_cost_usd REAL NOT NULL,
  commits_count INTEGER NOT NULL,
  PRIMARY KEY (briefing_date, floor_number)
);
CREATE INDEX IF NOT EXISTS agent_events_agent ON agent_events (agent_id, timestamp);
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  workspace_path TEXT,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  title TEXT,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS user_tasks (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);
CREATE TABLE IF NOT EXISTS workload_history (
  agent_id TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  workload INTEGER NOT NULL,
  level TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workload_history_agent ON workload_history (agent_id, timestamp);
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  type TEXT NOT NULL,
  last_interaction_at INTEGER,
  interaction_count INTEGER
);
`;

type Row = Record<string, unknown>;
type SqlValue = string | number | null;

const text = (value: unknown): string => (typeof value === "string" ? value : String(value));
const optionalText = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const optionalNumber = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const json = (value: unknown): unknown => JSON.parse(text(value));
/** A stored custom look; one that no longer validates is dropped so the built-in look shows instead. */
const customLook = (value: unknown): unknown => {
  if (typeof value !== "string") return undefined;
  try {
    return CustomLookSchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
};
/** Leaves out keys whose value is undefined, so optional fields round-trip as absent. */
const compact = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

function loadSqlite(): typeof import("node:sqlite") {
  // Resolved at runtime so bundlers and test runners never try to resolve the built-in themselves.
  const sqlite = process.getBuiltinModule("node:sqlite");
  if (!sqlite) throw new Error("This runtime does not provide the built-in node:sqlite module.");
  return sqlite;
}

/** Local SQLite persistence for the team, its office, and the event history. */
export class OfficeStore implements EngineStorage {
  private readonly db: DatabaseSync;

  /** @param location A file path, or ":memory:" for a throwaway database. */
  constructor(location: string) {
    const { DatabaseSync } = loadSqlite();
    this.db = new DatabaseSync(location);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Replaces the stored team and office with the snapshot, atomically. */
  saveSnapshot(snapshot: OfficeSnapshot, savedAt: number = Date.now()): void {
    const { agents, office, characters } = OfficeSnapshotSchema.parse(snapshot);
    this.transaction(() => {
      for (const table of ["agents", "offices", "rooms", "desks", "furniture", "character_states"]) {
        this.db.exec(`DELETE FROM ${table}`);
      }

      const insertAgent = this.db.prepare(
        `INSERT INTO agents (id, sort_order, name, role, source, parent_agent_id, responsibilities, tools,
           status, current_task_id, character_id, color, created_at, updated_at, discovered, job_description, custom_look)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      agents.forEach((agent, index) => {
        insertAgent.run(
          agent.id,
          index,
          agent.name,
          agent.role,
          agent.source,
          agent.parentAgentId ?? null,
          JSON.stringify(agent.responsibilities),
          JSON.stringify(agent.tools),
          agent.status,
          agent.currentTaskId ?? null,
          agent.appearance.characterId,
          agent.appearance.color ?? null,
          agent.createdAt,
          agent.updatedAt,
          agent.discovered ? 1 : 0,
          agent.jobDescription ?? null,
          agent.appearance.custom ? JSON.stringify(agent.appearance.custom) : null,
        );
      });

      this.db
        .prepare("INSERT INTO offices (id, name, width, height, layout_version, saved_at, assignments) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(office.id, office.name, office.width, office.height, office.layoutVersion, savedAt, JSON.stringify(office.assignments ?? {}));

      const insertRoom = this.db.prepare(
        `INSERT INTO rooms (office_id, id, sort_order, name, category, x, y, width, height, door_x, door_y,
           locked, assigned_agent_ids, user_modified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      office.rooms.forEach((room, index) => {
        insertRoom.run(
          office.id,
          room.id,
          index,
          room.name,
          room.category,
          room.bounds.x,
          room.bounds.y,
          room.bounds.width,
          room.bounds.height,
          room.door.x,
          room.door.y,
          room.locked ? 1 : 0,
          JSON.stringify(room.assignedAgentIds),
          room.userModified ? 1 : 0,
        );
      });

      const insertDesk = this.db.prepare(
        `INSERT INTO desks (office_id, id, sort_order, room_id, x, y, width, height, seat_x, seat_y, agent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      office.desks.forEach((desk, index) => {
        insertDesk.run(
          office.id,
          desk.id,
          index,
          desk.roomId,
          desk.x,
          desk.y,
          desk.width,
          desk.height,
          desk.seat.x,
          desk.seat.y,
          desk.agentId ?? null,
        );
      });

      const insertFurniture = this.db.prepare(
        `INSERT INTO furniture (office_id, id, sort_order, room_id, type, x, y, width, height, solid, rotation, user_placed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      office.furniture.forEach((item, index) => {
        insertFurniture.run(
          office.id,
          item.id,
          index,
          item.roomId,
          item.type,
          item.x,
          item.y,
          item.width,
          item.height,
          item.solid ? 1 : 0,
          item.rotation ?? 0,
          item.userPlaced ? 1 : 0,
        );
      });

      const insertCharacter = this.db.prepare(
        `INSERT INTO character_states (agent_id, sort_order, x, y, target_x, target_y, action, direction,
           animation_queue)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      characters.forEach((character, index) => {
        insertCharacter.run(
          character.agentId,
          index,
          character.x,
          character.y,
          character.targetX ?? null,
          character.targetY ?? null,
          character.action,
          character.direction,
          JSON.stringify(character.animationQueue),
        );
      });
    });
  }

  /** Returns the stored state, or null when nothing has been saved yet. Throws if the data is corrupt. */
  loadSnapshot(): OfficeSnapshot | null {
    const officeRow = this.db.prepare("SELECT * FROM offices ORDER BY saved_at DESC LIMIT 1").get() as Row | undefined;
    if (!officeRow) return null;
    const officeId = text(officeRow.id);
    const rows = (table: string, where = "") =>
      this.db.prepare(`SELECT * FROM ${table} ${where} ORDER BY sort_order`).all(...(where ? [officeId] : [])) as Row[];

    const agents = rows("agents").map((row) =>
      compact({
        id: row.id,
        name: row.name,
        role: row.role,
        jobDescription: optionalText(row.job_description),
        source: row.source,
        parentAgentId: optionalText(row.parent_agent_id),
        responsibilities: json(row.responsibilities),
        tools: json(row.tools),
        status: row.status,
        currentTaskId: optionalText(row.current_task_id),
        appearance: compact({
          characterId: row.character_id,
          color: optionalText(row.color),
          custom: customLook(row.custom_look),
        }),
        discovered: row.discovered === 1 ? true : undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }),
    );

    const assignments = json(officeRow.assignments ?? "{}") as Record<string, unknown>;
    const office = compact({
      assignments: Object.keys(assignments).length > 0 ? assignments : undefined,
      id: officeId,
      name: officeRow.name,
      width: officeRow.width,
      height: officeRow.height,
      layoutVersion: officeRow.layout_version,
      rooms: rows("rooms", "WHERE office_id = ?").map((row) =>
        compact({
          id: row.id,
          name: row.name,
          category: row.category,
          bounds: { x: row.x, y: row.y, width: row.width, height: row.height },
          assignedAgentIds: json(row.assigned_agent_ids),
          door: { x: row.door_x, y: row.door_y },
          locked: row.locked === 1,
          userModified: row.user_modified === 1 ? true : undefined,
        }),
      ),
      desks: rows("desks", "WHERE office_id = ?").map((row) =>
        compact({
          id: row.id,
          roomId: row.room_id,
          x: row.x,
          y: row.y,
          width: row.width,
          height: row.height,
          seat: { x: row.seat_x, y: row.seat_y },
          agentId: optionalText(row.agent_id),
        }),
      ),
      furniture: rows("furniture", "WHERE office_id = ?").map((row) =>
        compact({
          id: row.id,
          roomId: row.room_id,
          type: row.type,
          x: row.x,
          y: row.y,
          width: row.width,
          height: row.height,
          solid: row.solid === 1,
          rotation: typeof row.rotation === "number" && row.rotation !== 0 ? row.rotation : undefined,
          userPlaced: row.user_placed === 1 ? true : undefined,
        }),
      ),
    });

    const characters = rows("character_states").map((row) =>
      compact({
        agentId: row.agent_id,
        x: row.x,
        y: row.y,
        targetX: optionalNumber(row.target_x),
        targetY: optionalNumber(row.target_y),
        action: row.action,
        direction: row.direction,
        animationQueue: json(row.animation_queue),
      }),
    );

    return OfficeSnapshotSchema.parse({ agents, office, characters });
  }

  /** Sessions, tasks and connections. Rows that no longer validate are skipped. */
  loadRuntime(): RuntimeRecords {
    const all = (table: string) => this.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Row[];
    const valid = <T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, values: unknown[]) =>
      values.flatMap((value) => {
        const parsed = schema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      });

    return {
      sessions: valid(
        AgentSessionSchema,
        all("agent_sessions").map((row) =>
          compact({
            id: row.id,
            agentId: row.agent_id,
            sourceSessionId: row.source_session_id,
            workspacePath: optionalText(row.workspace_path),
            status: row.status,
            startedAt: row.started_at,
            endedAt: optionalNumber(row.ended_at),
          }),
        ),
      ),
      tasks: valid(
        TaskSchema,
        all("tasks").map((row) =>
          compact({
            id: row.id,
            agentId: optionalText(row.agent_id),
            title: optionalText(row.title),
            status: row.status,
            source: row.source,
            sourceSessionId: row.source_session_id,
            startedAt: row.started_at,
            endedAt: optionalNumber(row.ended_at),
          }),
        ),
      ),
      connections: valid(
        AgentConnectionSchema,
        all("connections").map((row) =>
          compact({
            id: row.id,
            fromAgentId: row.from_agent_id,
            toAgentId: row.to_agent_id,
            type: row.type,
            lastInteractionAt: optionalNumber(row.last_interaction_at),
            interactionCount: optionalNumber(row.interaction_count),
          }),
        ),
      ),
    };
  }

  saveRuntime(records: RuntimeRecords): void {
    this.transaction(() => {
      for (const table of ["agent_sessions", "tasks", "connections"]) this.db.exec(`DELETE FROM ${table}`);

      const insertSession = this.db.prepare("INSERT INTO agent_sessions VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const s of records.sessions) {
        insertSession.run(s.id, s.agentId, s.sourceSessionId, s.workspacePath ?? null, s.status, s.startedAt, s.endedAt ?? null);
      }
      const insertTask = this.db.prepare("INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const t of records.tasks) {
        insertTask.run(t.id, t.agentId ?? null, t.title ?? null, t.status, t.source, t.sourceSessionId, t.startedAt, t.endedAt ?? null);
      }
      const insertConnection = this.db.prepare("INSERT INTO connections VALUES (?, ?, ?, ?, ?, ?)");
      for (const c of records.connections) {
        insertConnection.run(c.id, c.fromAgentId, c.toAgentId, c.type, c.lastInteractionAt ?? null, c.interactionCount ?? null);
      }
    });
  }

  loadCache(key: string): unknown {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(`cache:${key}`) as Row | undefined;
    if (!row) return null;
    try {
      return json(row.value);
    } catch {
      return null;
    }
  }

  saveCache(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(`cache:${key}`, JSON.stringify(value));
  }

  appendWorkloadSamples(samples: readonly WorkloadSample[]): void {
    if (samples.length === 0) return;
    const insert = this.db.prepare("INSERT INTO workload_history (agent_id, timestamp, workload, level) VALUES (?, ?, ?, ?)");
    this.transaction(() => {
      for (const sample of samples) insert.run(sample.agentId, sample.timestamp, sample.workload, sample.level);
    });
  }

  queryWorkloadSamples(agentId: string, since: number): WorkloadSample[] {
    const rows = this.db
      .prepare("SELECT * FROM workload_history WHERE agent_id = ? AND timestamp >= ? ORDER BY timestamp, rowid")
      .all(agentId, since) as Row[];
    return rows.map((row) => ({
      agentId,
      timestamp: Number(row.timestamp),
      workload: Number(row.workload),
      level: text(row.level) as WorkloadSample["level"],
    }));
  }

  pruneWorkloadSamples(olderThan: number): void {
    this.db.prepare("DELETE FROM workload_history WHERE timestamp < ?").run(olderThan);
  }

  loadUserTasks(): UserTask[] {
    const rows = this.db.prepare("SELECT * FROM user_tasks ORDER BY created_at, rowid").all() as Row[];
    return rows.flatMap((row) => {
      const parsed = UserTaskSchema.safeParse(
        compact({
          id: row.id,
          agentId: row.agent_id,
          description: row.description,
          priority: row.priority,
          status: row.status,
          createdAt: row.created_at,
          startedAt: optionalNumber(row.started_at),
          completedAt: optionalNumber(row.completed_at),
        }),
      );
      return parsed.success ? [parsed.data] : [];
    });
  }

  saveUserTasks(tasks: readonly UserTask[]): void {
    this.transaction(() => {
      this.db.exec("DELETE FROM user_tasks");
      const insert = this.db.prepare("INSERT INTO user_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const t of tasks) {
        insert.run(t.id, t.agentId, t.description, t.priority, t.status, t.createdAt, t.startedAt ?? null, t.completedAt ?? null);
      }
    });
  }

  loadSettings(): Partial<Settings> {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get() as Row | undefined;
    if (!row) return {};
    try {
      const parsed = SettingsSchema.partial().safeParse(json(row.value));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  saveSettings(settings: Settings): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(SettingsSchema.parse(settings)));
  }

  saveCapsule(value: Capsule): void {
    this.db.prepare(`INSERT INTO office_snapshots
      (timestamp,git_commit_hash,branch,claude_md_hash,claude_md_content,code_diff,full_state_json,floor_number)
      VALUES (?,?,?,?,?,?,?,?)`).run(value.timestamp, value.commit ?? null, value.branch ?? null,
        value.hash ?? null, value.markdown ?? null, value.diff ?? null, JSON.stringify(value.state), value.floor ?? 1);
  }

  saveBriefing(value: Briefing): void {
    this.db.prepare(`INSERT INTO daily_briefings (briefing_date, floor_number, markdown_report, total_cost_usd, commits_count)
      VALUES (?,?,?,?,?) ON CONFLICT(briefing_date, floor_number) DO UPDATE SET
      markdown_report = excluded.markdown_report, total_cost_usd = excluded.total_cost_usd, commits_count = excluded.commits_count`)
      .run(value.date, value.floor, value.markdown, value.totalCostUsd, value.commitsCount);
  }

  loadBriefing(date: string, floor: number): Briefing | null {
    const row = this.db.prepare("SELECT * FROM daily_briefings WHERE briefing_date = ? AND floor_number = ?").get(date, floor) as Row | undefined;
    return row ? { date, floor, markdown: text(row.markdown_report), totalCostUsd: Number(row.total_cost_usd), commitsCount: Number(row.commits_count) } : null;
  }

  loadCapsule(timestamp: number, commit?: string): Capsule | null {
    const row = this.db.prepare(`SELECT * FROM office_snapshots WHERE timestamp <= ? ${commit ? "AND git_commit_hash = ?" : ""}
      ORDER BY timestamp DESC, snapshot_id DESC LIMIT 1`).get(timestamp, ...(commit ? [commit] : [])) as Row | undefined;
    if (!row) return null;
    return { timestamp: Number(row.timestamp), commit: optionalText(row.git_commit_hash), branch: optionalText(row.branch),
      hash: optionalText(row.claude_md_hash), markdown: optionalText(row.claude_md_content),
      diff: optionalText(row.code_diff), state: JSON.parse(text(row.full_state_json)), floor: Number(row.floor_number ?? 1) };
  }

  appendEvents(events: readonly AgentEvent[]): void {
    if (events.length === 0) return;
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO agent_events (id, source, source_session_id, agent_id, task_id, type, timestamp, payload, confidence, git_commit_hash, floor_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const write = () => {
      for (const event of events) {
        insert.run(
          event.id,
          event.source,
          event.sourceSessionId,
          event.agentId ?? null,
          event.taskId ?? null,
          event.type,
          event.timestamp,
          JSON.stringify(event.payload),
          event.confidence,
          event.gitCommitHash ?? null,
          event.floorNumber ?? 1,
        );
      }
    };
    if (events.length === 1) write();
    else this.transaction(write);
  }

  queryEvents(query: EventQuery): AgentEvent[] {
    const where: string[] = [];
    const values: SqlValue[] = [];
    if (query.since !== undefined) {
      where.push("timestamp >= ?");
      values.push(query.since);
    }
    if (query.until !== undefined) {
      where.push("timestamp <= ?");
      values.push(query.until);
    }
    if (query.agentId !== undefined) {
      where.push("agent_id = ?");
      values.push(query.agentId);
    }
    const direction = query.order === "desc" ? "DESC" : "ASC";
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_events ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY timestamp ${direction}, seq ${direction} LIMIT ?`,
      )
      .all(...values, query.limit ?? 1000) as Row[];

    return rows.flatMap((row) => {
      try {
        const parsed = AgentEventSchema.safeParse(
          compact({
            id: row.id,
            source: row.source,
            sourceSessionId: row.source_session_id,
            agentId: optionalText(row.agent_id),
            taskId: optionalText(row.task_id),
            type: row.type,
            timestamp: row.timestamp,
            payload: json(row.payload),
            confidence: row.confidence,
            gitCommitHash: optionalText(row.git_commit_hash),
            // Events stored before floors existed belong to the first floor and stay unmarked.
            floorNumber: Number(row.floor_number) > 1 ? Number(row.floor_number) : undefined,
          }),
        );
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
  }

  pruneEvents(olderThan: number, maxCount: number): number {
    this.db.prepare("DELETE FROM office_snapshots WHERE timestamp < ?").run(olderThan);
    const byAge = this.db.prepare("DELETE FROM agent_events WHERE timestamp < ?").run(olderThan);
    const byCount = this.db
      .prepare("DELETE FROM agent_events WHERE seq <= (SELECT seq FROM agent_events ORDER BY seq DESC LIMIT 1 OFFSET ?)")
      .run(maxCount);
    return Number(byAge.changes) + Number(byCount.changes);
  }

  clearEvents(): void {
    this.db.exec("DELETE FROM agent_events; DELETE FROM office_snapshots");
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    // Columns added after the first release. New databases get them here too.
    const addColumn = (table: string, column: string, definition: string) => {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      if (!columns.some((existing) => existing.name === column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    addColumn("agents", "discovered", "INTEGER NOT NULL DEFAULT 0");
    addColumn("agents", "job_description", "TEXT");
    addColumn("agents", "custom_look", "TEXT");
    addColumn("agent_events", "git_commit_hash", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS events_commit ON agent_events(git_commit_hash)");
    addColumn("agent_events", "floor_number", "INTEGER NOT NULL DEFAULT 1");
    this.db.exec("CREATE INDEX IF NOT EXISTS events_floor_time ON agent_events(floor_number, timestamp)");
    addColumn("office_snapshots", "floor_number", "INTEGER NOT NULL DEFAULT 1");
    addColumn("furniture", "rotation", "INTEGER NOT NULL DEFAULT 0");
    addColumn("furniture", "user_placed", "INTEGER NOT NULL DEFAULT 0");
    addColumn("rooms", "user_modified", "INTEGER NOT NULL DEFAULT 0");
    addColumn("offices", "assignments", "TEXT NOT NULL DEFAULT '{}'");
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(SCHEMA_VERSION));
  }

  private transaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
