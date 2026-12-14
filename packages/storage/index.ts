import type { DatabaseSync } from "node:sqlite";
import {
  OfficeSnapshotSchema,
  type Agent,
  type CharacterState,
  type Office,
  type OfficeSnapshot,
} from "@agent-office/shared";

const SCHEMA_VERSION = 1;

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
`;

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : String(value));
const optionalText = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const optionalNumber = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const list = (value: unknown): unknown => JSON.parse(text(value));

function loadSqlite(): typeof import("node:sqlite") {
  // Resolved at runtime so bundlers and test runners never try to resolve the built-in themselves.
  const sqlite = process.getBuiltinModule("node:sqlite");
  if (!sqlite) throw new Error("This runtime does not provide the built-in node:sqlite module.");
  return sqlite;
}

/** Local SQLite persistence for the agent team and its office layout. */
export class OfficeStore {
  private readonly db: DatabaseSync;

  /** @param location A file path, or ":memory:" for a throwaway database. */
  constructor(location: string) {
    const { DatabaseSync } = loadSqlite();
    this.db = new DatabaseSync(location);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO NOTHING")
      .run(String(SCHEMA_VERSION));
  }

  /** Replaces the stored state with the snapshot, atomically. */
  saveSnapshot(snapshot: OfficeSnapshot, savedAt: number = Date.now()): void {
    const { agents, office, characters } = OfficeSnapshotSchema.parse(snapshot);
    this.transaction(() => {
      for (const table of ["agents", "offices", "rooms", "desks", "furniture", "character_states"]) {
        this.db.exec(`DELETE FROM ${table}`);
      }

      const insertAgent = this.db.prepare(
        `INSERT INTO agents (id, sort_order, name, role, source, parent_agent_id, responsibilities, tools,
           status, current_task_id, character_id, color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        );
      });

      this.db
        .prepare("INSERT INTO offices (id, name, width, height, layout_version, saved_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(office.id, office.name, office.width, office.height, office.layoutVersion, savedAt);

      const insertRoom = this.db.prepare(
        `INSERT INTO rooms (office_id, id, sort_order, name, category, x, y, width, height, door_x, door_y,
           locked, assigned_agent_ids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        `INSERT INTO furniture (office_id, id, sort_order, room_id, type, x, y, width, height, solid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

    const agents = rows("agents").map((row) => {
      const parentAgentId = optionalText(row.parent_agent_id);
      const currentTaskId = optionalText(row.current_task_id);
      const color = optionalText(row.color);
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        source: row.source,
        ...(parentAgentId !== undefined ? { parentAgentId } : {}),
        responsibilities: list(row.responsibilities),
        tools: list(row.tools),
        status: row.status,
        ...(currentTaskId !== undefined ? { currentTaskId } : {}),
        appearance: { characterId: row.character_id, ...(color !== undefined ? { color } : {}) },
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });

    const office = {
      id: officeId,
      name: officeRow.name,
      width: officeRow.width,
      height: officeRow.height,
      layoutVersion: officeRow.layout_version,
      rooms: rows("rooms", "WHERE office_id = ?").map((row) => ({
        id: row.id,
        name: row.name,
        category: row.category,
        bounds: { x: row.x, y: row.y, width: row.width, height: row.height },
        assignedAgentIds: list(row.assigned_agent_ids),
        door: { x: row.door_x, y: row.door_y },
        locked: row.locked === 1,
      })),
      desks: rows("desks", "WHERE office_id = ?").map((row) => {
        const agentId = optionalText(row.agent_id);
        return {
          id: row.id,
          roomId: row.room_id,
          x: row.x,
          y: row.y,
          width: row.width,
          height: row.height,
          seat: { x: row.seat_x, y: row.seat_y },
          ...(agentId !== undefined ? { agentId } : {}),
        };
      }),
      furniture: rows("furniture", "WHERE office_id = ?").map((row) => ({
        id: row.id,
        roomId: row.room_id,
        type: row.type,
        x: row.x,
        y: row.y,
        width: row.width,
        height: row.height,
        solid: row.solid === 1,
      })),
    };

    const characters = rows("character_states").map((row) => {
      const targetX = optionalNumber(row.target_x);
      const targetY = optionalNumber(row.target_y);
      return {
        agentId: row.agent_id,
        x: row.x,
        y: row.y,
        ...(targetX !== undefined ? { targetX } : {}),
        ...(targetY !== undefined ? { targetY } : {}),
        action: row.action,
        direction: row.direction,
        animationQueue: list(row.animation_queue),
      };
    });

    return OfficeSnapshotSchema.parse({ agents, office, characters });
  }

  close(): void {
    this.db.close();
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

export type { Agent, CharacterState, Office, OfficeSnapshot };
