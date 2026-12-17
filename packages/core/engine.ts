import { z } from "zod";
import {
  AgentInputSchema,
  DEFAULT_SETTINGS,
  BoundsSchema,
  EventQuerySchema,
  FurnitureSchema,
  FurnitureTypeSchema,
  RoomCategorySchema,
  MAX_AGENTS,
  OfficeSnapshotSchema,
  SettingsSchema,
  type Agent,
  type AgentConnection,
  type AgentEvent,
  type AgentSession,
  type AgentWorkload,
  type CharacterState,
  type DiscoveredAgent,
  type EventQuery,
  type Office,
  type Settings,
  type Task,
} from "@agent-office/shared";
import { buildAgent, parseAgentConfig, parseAgentInput, removeAgent } from "./agents/agentConfig";
import { nextStatus } from "./agents/agentState";
import { AgentTimeTracker, type AgentTimeMetrics } from "./agents/timeMetrics";
import { validateAgentRelationships } from "./agents/validateAgents";
import { interactionOf } from "./events/interactions";
import { sanitizePayload } from "./events/redact";
import { hasErrors, type Issue } from "./issues";
import {
  assignAgentToRoom,
  createRoom,
  moveFurniture,
  moveRoom,
  placeFurniture,
  removeFurniture,
  removeRoom,
  resizeRoom,
  rotateFurniture,
  setFurnitureType,
  setRoomCategory,
  type EditResult,
} from "./office/editOffice";
import { generateOffice } from "./office/generateOffice";
import { computeStats, type StatsReport } from "./stats";
import { WorkloadSampler, WorkloadTracker, type WorkloadSample } from "./workload";
import type { EngineStorage } from "./storage";
import { account, localDay, reduceSignal, riskOf, TROPHIES, type AgentSignal, type Trophy, type Usage, type Worktree } from "./telemetry";
import { classifyRole } from "./office/classifyRole";
import { LOCK_TTL_MS, reduceLocks, reducePipeline, type FileLock, type Interior, type Pipeline } from "./workfloor";
import { COLLAB_AT, reduceBugs, type BugMonster, type OpenCalls } from "./bugs";
import { reduceOnboarding } from "./onboarding";
import { EMPTY_RACK, metricLabel, reduceRack, type Hardware, type Rack } from "./rack";

export type ActionResult = { ok: true } | { ok: false; errors: string[] };
/** Optional desktop side effect after validation and layout planning, before publishing the team. */
type BeforeTeamChange = (agents: readonly Agent[]) => void;

export type EngineState = {
  /** The floor on show. Each floor is one project; `office` and the project state below are that floor's. */
  floor: number;
  floors: FloorInfo[];
  /** Which floor each agent works on. */
  agentFloors: Record<string, number>;
  signals: Record<string, AgentSignal>;
  /** Files being edited right now, and who is waiting for them. */
  locks: FileLock[];
  /** The build, test or lint run seen last; null until there was one. */
  pipeline: Pipeline | null;
  /** What a scan of the connected project found; null without a project. */
  interior: Interior | null;
  /** Failures agents keep running into, until the failing command succeeds. */
  bugs: BugMonster[];
  /** The long run in progress, if any, and how busy this computer is. */
  rack: Rack;
  worktrees: Worktree[];
  usage: Usage;
  unlocked: Trophy[];
  agents: Agent[];
  office: Office | null;
  connections: AgentConnection[];
  sessions: AgentSession[];
  tasks: Task[];
  settings: Settings;
  /** One entry per agent: its activity-based workload, or "unknown" when nothing was observed. */
  workloads: AgentWorkload[];
  /** How each agent's observed time divides into work, waiting and idle. Computed when the state is read. */
  timeMetrics: AgentTimeMetrics[];
  /** Problems found in the generated layout; empty for a healthy office. */
  layoutIssues: Issue[];
};

export const EngineCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("importConfig"), raw: z.unknown() }),
  z.object({ type: z.literal("saveAgent"), input: z.unknown(), originalId: z.string().optional() }),
  z.object({ type: z.literal("removeAgent"), agentId: z.string() }),
  z.object({ type: z.literal("regenerateOffice") }),
  z.object({ type: z.literal("setRoomLocked"), roomId: z.string(), locked: z.boolean() }),
  z.object({ type: z.literal("moveRoom"), roomId: z.string(), x: z.number().int(), y: z.number().int() }),
  z.object({ type: z.literal("setFurnitureType"), furnitureId: z.string(), furnitureType: FurnitureTypeSchema }),
  z.object({
    type: z.literal("placeFurniture"),
    furnitureType: FurnitureTypeSchema,
    x: z.number().int(),
    y: z.number().int(),
    rotation: FurnitureSchema.shape.rotation,
  }),
  z.object({ type: z.literal("moveFurniture"), furnitureId: z.string(), x: z.number().int(), y: z.number().int() }),
  z.object({ type: z.literal("rotateFurniture"), furnitureId: z.string() }),
  z.object({ type: z.literal("removeFurniture"), furnitureId: z.string() }),
  z.object({ type: z.literal("createRoom"), category: RoomCategorySchema, bounds: BoundsSchema }),
  z.object({ type: z.literal("resizeRoom"), roomId: z.string(), bounds: BoundsSchema }),
  z.object({ type: z.literal("setRoomCategory"), roomId: z.string(), category: RoomCategorySchema }),
  z.object({ type: z.literal("removeRoom"), roomId: z.string() }),
  z.object({ type: z.literal("assignAgentRoom"), agentId: z.string(), roomId: z.string() }),
  /** Discards every manual change and lays the office out from scratch. */
  z.object({ type: z.literal("resetLayout") }),
  z.object({ type: z.literal("updateSettings"), settings: SettingsSchema.partial() }),
  z.object({ type: z.literal("clearEvents") }),
]);
export type EngineCommand = z.infer<typeof EngineCommandSchema>;

const OK: ActionResult = { ok: true };
const MAX_TASKS = 500;
const MAX_SESSIONS = 300;
const STATS_EVENT_LIMIT = 100_000;

const fail = (issues: readonly Issue[]): ActionResult => ({
  ok: false,
  errors: issues.filter((issue) => issue.severity === "error").map((issue) => issue.message),
});
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One project's office: its layout and everything that is known about the project itself. */
type Floor = {
  number: number;
  name: string;
  rootPath: string;
  office: Office | null;
  characters: CharacterState[];
  layoutIssues: Issue[];
  worktrees: Worktree[];
  interior: Interior | null;
  pipeline: Pipeline | null;
  rack: Rack;
};
const emptyFloor = (number: number): Floor => ({
  number, name: `Floor ${number}`, rootPath: "", office: null, characters: [], layoutIssues: [], worktrees: [], interior: null, pipeline: null, rack: EMPTY_RACK,
});
export type FloorInfo = {
  floorNumber: number;
  projectName: string;
  rootPath: string;
  /** Something on this floor needs the user: an approval, a merge conflict or an agent in an error state. */
  hasUrgentAlert: boolean;
  agentCount: number;
};
export const MAX_FLOORS = 9;
const SavedFloorsSchema = z.object({
  viewed: z.number().int().min(1).max(MAX_FLOORS),
  agents: z.record(z.string(), z.number().int().min(1).max(MAX_FLOORS)),
  layouts: z.record(z.string(), z.object({ office: z.unknown(), characters: z.array(z.unknown()) })),
});
/** Paths compare without regard to separators, and on Windows without regard to case. */
const normalizePath = (value: string) => (/^[a-z]:/i.test(value) ? value.toLowerCase() : value).replaceAll("\\", "/").replace(/\/$/, "");

/**
 * The authoritative model of the team: agents, office layout, sessions, tasks and runtime
 * connections. Team edits arrive as commands, activity arrives as normalized events, and every
 * change is announced to listeners. It knows nothing about rendering or about where events
 * come from.
 */
export class OfficeEngine {
  private signals = new Map<string, AgentSignal>();
  private locks: FileLock[] = [];
  private bugs: BugMonster[] = [];
  /** Tool calls in progress, so a failure can be tied to the command it was started with. */
  private readonly openCalls: OpenCalls = new Map();
  /** One floor per project. The first always exists; agents that belong to no project work there. */
  private readonly floors = new Map<number, Floor>([[1, emptyFloor(1)]]);
  private viewed = 1;
  /** The floor the work in progress concerns: the one on show, or the one an event belongs to. */
  private at = this.floors.get(1) as Floor;
  private readonly agentFloor = new Map<string, number>();
  /** Saved layouts of floors that have not been registered again yet. */
  private savedLayouts: Record<string, { office: unknown; characters: unknown[] }> = {};
  private get office(): Office | null { return this.at.office; }
  private set office(value: Office | null) { this.at.office = value; }
  private get characters(): CharacterState[] { return this.at.characters; }
  private set characters(value: CharacterState[]) { this.at.characters = value; }
  private get layoutIssues(): Issue[] { return this.at.layoutIssues; }
  private set layoutIssues(value: Issue[]) { this.at.layoutIssues = value; }
  private get worktrees(): Worktree[] { return this.at.worktrees; }
  private set worktrees(value: Worktree[]) { this.at.worktrees = value; }
  private get interior(): Interior | null { return this.at.interior; }
  private set interior(value: Interior | null) { this.at.interior = value; }
  private get pipeline(): Pipeline | null { return this.at.pipeline; }
  private set pipeline(value: Pipeline | null) { this.at.pipeline = value; }
  private get rack(): Rack { return this.at.rack; }
  private set rack(value: Rack) { this.at.rack = value; }
  /** Events the engine derives from others; delivered once the event that caused them is done. */
  private readonly derived: AgentEvent[] = [];
  private readonly branches = new Map<string, string>();
  private readonly liveWorkspaces = new Map<string, string>();
  private usage: Usage = { day: "", totals: {} };
  private rewards: { streak: number; commits: string[]; unlocked: Trophy[] } = { streak: 0, commits: [], unlocked: [] };
  private agents: Agent[] = [];
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private readonly sessions = new Map<string, AgentSession>();
  private readonly tasks = new Map<string, Task>();
  private readonly connections = new Map<string, AgentConnection>();
  private readonly taskParticipants = new Map<string, Set<string>>();
  private dirty = false;
  private readonly workload: WorkloadTracker;
  private readonly sampler = new WorkloadSampler();
  private readonly time = new AgentTimeTracker();
  private readonly stateListeners = new Set<(state: EngineState) => void>();
  private readonly eventListeners = new Set<(event: AgentEvent) => void>();
  private readonly errorListeners = new Set<(message: string) => void>();

  constructor(
    private readonly storage: EngineStorage,
    private readonly now: () => number = Date.now,
  ) {
    this.workload = new WorkloadTracker(now);
  }

  /** Restores the saved team. Throws when the stored data cannot be read. */
  load(): void {
    const now = this.now();
    this.settings = { ...DEFAULT_SETTINGS, ...this.storage.loadSettings() };
    this.usage = z.object({
      day: z.string(), tokens: z.number().optional(), cost: z.number().optional(),
      totals: z.record(z.string(), z.object({ cost: z.number().optional(), tokens: z.number().optional() })),
    }).nullable().parse(this.storage.loadCache("usage")) ?? this.usage;
    this.rewards = z.object({ streak: z.number(), commits: z.array(z.string()), unlocked: z.array(z.enum(TROPHIES)) })
      .nullable().parse(this.storage.loadCache("rewards")) ?? this.rewards;
    this.newDay();

    const snapshot = this.storage.loadSnapshot();
    if (snapshot) {
      // Nothing has been observed in this run yet, so runtime state from the last run is stale.
      this.agents = snapshot.agents.map((agent) => {
        const { currentTaskId: _stale, ...rest } = agent;
        return { ...rest, status: agent.discovered ? "offline" : "unknown", updatedAt: now };
      });
      this.office = snapshot.office;
      this.characters = snapshot.characters;
    }
    const known = new Set(this.agents.map((agent) => agent.id));
    const floors = SavedFloorsSchema.safeParse(this.storage.loadCache("floors"));
    if (floors.success) {
      // The floors themselves are registered by whoever owns the projects; until then this is only remembered.
      for (const [id, floor] of Object.entries(floors.data.agents)) if (known.has(id)) this.agentFloor.set(id, floor);
      this.savedLayouts = floors.data.layouts;
      this.viewed = floors.data.viewed;
    }

    const runtime = this.storage.loadRuntime();
    for (const session of runtime.sessions) {
      if (!known.has(session.agentId)) continue;
      this.sessions.set(session.id, session.status === "active" ? { ...session, status: "unknown" } : session);
    }
    for (const task of runtime.tasks) {
      this.tasks.set(task.id, task.status === "active" ? { ...task, status: "unknown" } : task);
    }
    for (const connection of runtime.connections) {
      if (known.has(connection.fromAgentId) && known.has(connection.toAgentId)) {
        this.connections.set(connection.id, connection);
      }
    }
    this.dirty = snapshot !== null;
  }

  /** The office as seen from one floor; by default the floor on show. */
  getState(floorNumber: number = this.viewed): EngineState {
    const floor = this.floors.get(floorNumber) ?? this.at;
    const alerts = new Set<number>();
    for (const agent of this.agents) {
      if (agent.status === "error" || this.signals.get(agent.id)?.approval?.type === "approval.required") alerts.add(this.floorOf(agent.id));
    }
    return {
      floor: floor.number,
      floors: [...this.floors.values()].sort((a, b) => a.number - b.number).map((item) => ({
        floorNumber: item.number,
        projectName: item.name,
        rootPath: item.rootPath,
        hasUrgentAlert: alerts.has(item.number) || item.worktrees.some((tree) => tree.conflict),
        agentCount: this.agents.filter((agent) => this.floorOf(agent.id) === item.number).length,
      })),
      agentFloors: Object.fromEntries(this.agents.map((agent) => [agent.id, this.floorOf(agent.id)])),
      signals: Object.fromEntries(this.signals),
      locks: this.locks,
      pipeline: floor.pipeline,
      interior: floor.interior,
      bugs: this.bugs,
      rack: floor.rack,
      worktrees: floor.worktrees,
      usage: this.usage,
      unlocked: this.rewards.unlocked,
      agents: this.agents,
      office: floor.office,
      connections: [...this.connections.values()],
      sessions: [...this.sessions.values()],
      tasks: [...this.tasks.values()],
      settings: this.settings,
      workloads: this.agents.map((agent) => this.workload.workload(agent.id, this.settings.workload)),
      timeMetrics: this.agents.map((agent) => this.time.metrics(agent.id, this.now())),
      layoutIssues: floor.layoutIssues,
    };
  }

  private floorOf(agentId: string): number {
    const floor = this.agentFloor.get(agentId);
    return floor !== undefined && this.floors.has(floor) ? floor : 1;
  }

  /** The agents that work on the floor in hand. */
  private members(agents: readonly Agent[] = this.agents, floor: Floor = this.at): Agent[] {
    return agents.filter((agent) => this.floorOf(agent.id) === floor.number);
  }

  /** Runs `work` with another floor in hand, then puts the previous one back. */
  private on<T>(floorNumber: number, work: () => T): T {
    const previous = this.at;
    this.at = this.floors.get(floorNumber) ?? previous;
    try {
      return work();
    } finally {
      this.at = previous;
    }
  }

  /**
   * Says which floors exist and which project each one is. A floor that is no longer listed is
   * closed and its agents move to the first floor.
   */
  setFloors(list: ReadonlyArray<{ number: number; name: string; rootPath: string }>): ActionResult {
    const wanted = new Map(list.filter((item) => Number.isInteger(item.number) && item.number >= 1 && item.number <= MAX_FLOORS).map((item) => [item.number, item]));
    // Where everyone is meant to be, which after a restart includes floors that are only now registered.
    const before = new Map(this.agents.map((agent) => [agent.id, this.agentFloor.get(agent.id) ?? 1]));
    let unbuilt = false;
    for (const [number, item] of wanted) {
      let floor = this.floors.get(number);
      if (!floor) {
        floor = emptyFloor(number);
        const saved = this.savedLayouts[String(number)];
        const layout = OfficeSnapshotSchema.pick({ office: true, characters: true }).safeParse(saved);
        if (layout.success) Object.assign(floor, layout.data);
        else unbuilt = true;
        this.floors.set(number, floor);
      }
      floor.name = item.name;
      floor.rootPath = item.rootPath;
    }
    for (const number of [...this.floors.keys()]) if (number !== 1 && !wanted.has(number)) this.floors.delete(number);
    // A closed floor's layout goes with it, so a later floor with that number starts fresh.
    for (const number of Object.keys(this.savedLayouts)) if (!wanted.has(Number(number))) delete this.savedLayouts[number];
    this.at = this.floors.get(this.viewed) ?? (this.floors.get(1) as Floor);
    this.viewed = this.at.number;
    // A project that moved floors takes the agents working in it along.
    for (const agent of this.agents) this.mapWorkspace(agent.id, this.workspaceOf(agent.id));
    // The offices are only rebuilt when somebody changed floors or a floor has none yet.
    const moved = this.agents.some((agent) => this.floorOf(agent.id) !== before.get(agent.id));
    return moved || unbuilt ? this.commit(this.agents, "incremental") : this.changed(false);
  }

  /** Shows another floor. Everything keeps running on the others. */
  viewFloor(floorNumber: number): ActionResult {
    const floor = this.floors.get(floorNumber);
    if (!floor) return { ok: false, errors: ["That floor does not exist."] };
    this.viewed = floor.number;
    this.at = floor;
    return this.changed(false);
  }

  /** Moves an agent to another floor, until its own activity places it in a project again. */
  moveAgent(agentId: string, floorNumber: number): ActionResult {
    if (!this.floors.has(floorNumber) || !this.agents.some((agent) => agent.id === agentId)) return { ok: false, errors: ["That agent or floor does not exist."] };
    this.agentFloor.set(agentId, floorNumber);
    return this.commit(this.agents, "incremental");
  }

  /**
   * This engine as one floor's project sees it: its own worktrees, interior and events, and what
   * it reports lands on that floor.
   */
  view(floorNumber: number): OfficeEngine {
    return new Proxy(this, {
      get: (target, key) => {
        if (key === "getState") return () => target.getState(floorNumber);
        if (key === "setWorktrees") return (trees: Worktree[]) => target.setWorktrees(trees, floorNumber);
        if (key === "setInterior") return (interior: Interior | null) => target.setInterior(interior, floorNumber);
        if (key === "ingest") return (event: AgentEvent, hints?: readonly DiscoveredAgent[]) => target.ingest({ ...event, floorNumber }, hints);
        if (key === "onEvent") {
          return (listener: (event: AgentEvent) => void) => target.onEvent((event) => {
            if ((event.floorNumber ?? 1) === floorNumber) listener(event);
          });
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** The floor on show. */
  get viewedFloor(): number {
    return this.viewed;
  }

  /** The folder an agent was last seen working in. */
  private workspaceOf(agentId: string): string | undefined {
    const live = this.liveWorkspaces.get(agentId);
    if (live !== undefined) return live;
    return [...this.sessions.values()].reverse().find((session) => session.agentId === agentId && session.workspacePath)?.workspacePath;
  }

  onState(listener: (state: EngineState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Called when saving fails; the engine keeps running on its in-memory state. */
  onError(listener: (message: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  execute(raw: unknown, beforeTeamChange?: BeforeTeamChange): ActionResult {
    const parsed = EngineCommandSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, errors: ["That command is not valid."] };
    const command = parsed.data;
    if (command.type === "placeFurniture" && TROPHIES.some((type) => type === command.furnitureType && !this.rewards.unlocked.includes(type))) {
      return { ok: false, errors: ["This trophy has not been earned yet."] };
    }

    switch (command.type) {
      case "importConfig": {
        const config = parseAgentConfig(command.raw, { now: this.now(), existing: this.agents });
        if (!config.ok) return fail(config.issues);
        // An import replaces the configured team; agents discovered from live activity stay.
        const ids = new Set(config.value.map((agent) => agent.id));
        const discovered = this.agents
          .filter((agent) => agent.discovered && !ids.has(agent.id))
          .map((agent) => this.withValidParent(agent, ids));
        // An imported team joins the floor on show; agents that were already here stay where they are.
        const known = new Set(this.agents.map((agent) => agent.id));
        const arrivals = this.viewed > 1 ? config.value.filter((agent) => !known.has(agent.id)) : [];
        for (const agent of arrivals) this.agentFloor.set(agent.id, this.viewed);
        const result = this.commit([...config.value, ...discovered], "incremental");
        if (!result.ok) for (const agent of arrivals) this.agentFloor.delete(agent.id);
        return result;
      }
      case "saveAgent":
        return this.saveAgent(command.input, command.originalId, beforeTeamChange);
      case "removeAgent":
        return this.commit(removeAgent(this.agents, command.agentId, this.now()), "incremental", beforeTeamChange);
      case "regenerateOffice":
        return this.commit(this.agents, "fresh");
      case "setRoomLocked": {
        if (!this.office) return OK;
        this.office = {
          ...this.office,
          rooms: this.office.rooms.map((room) =>
            room.id === command.roomId ? { ...room, locked: command.locked } : room,
          ),
        };
        return this.changed(true);
      }
      case "moveRoom":
        return this.office ? this.applyEdit(moveRoom(this.office, this.members(), command.roomId, command.x, command.y)) : OK;
      case "setFurnitureType":
        return this.office ? this.applyEdit(setFurnitureType(this.office, command.furnitureId, command.furnitureType)) : OK;
      case "resetLayout":
        return this.commit(this.agents, "reset");
      case "placeFurniture":
      case "moveFurniture":
      case "rotateFurniture":
      case "removeFurniture":
      case "createRoom":
      case "resizeRoom":
      case "setRoomCategory":
      case "removeRoom":
      case "assignAgentRoom": {
        const { office } = this;
        // Building happens on the floor on show, with the agents that work there.
        const agents = this.members();
        if (!office) return { ok: false, errors: ["There is no office yet. Import a team first."] };
        switch (command.type) {
          case "placeFurniture":
            return this.applyEdit(placeFurniture(office, agents, command.furnitureType, command.x, command.y, command.rotation));
          case "moveFurniture":
            return this.applyEdit(moveFurniture(office, agents, command.furnitureId, command.x, command.y));
          case "rotateFurniture":
            return this.applyEdit(rotateFurniture(office, agents, command.furnitureId));
          case "removeFurniture":
            return this.applyEdit(removeFurniture(office, agents, command.furnitureId));
          case "createRoom":
            return this.applyEdit(createRoom(office, agents, command.category, command.bounds));
          case "resizeRoom":
            return this.applyEdit(resizeRoom(office, agents, command.roomId, command.bounds));
          case "setRoomCategory":
            return this.applyEdit(setRoomCategory(office, agents, command.roomId, command.category));
          case "removeRoom":
            return this.applyEdit(removeRoom(office, agents, command.roomId));
          case "assignAgentRoom":
            return this.applyEdit(assignAgentToRoom(office, agents, command.agentId, command.roomId));
        }
      }
      case "updateSettings": {
        this.settings = { ...this.settings, ...command.settings };
        this.guard(() => this.storage.saveSettings(this.settings));
        this.emitState();
        return OK;
      }
      case "clearEvents":
        this.signals.clear();
        this.guard(() => this.storage.clearEvents());
        this.emitState();
        return OK;
    }
  }

  /** Registers an agent through the public API. Fails if the id is taken. */
  registerAgent(input: unknown): ActionResult {
    return this.saveAgent(input, undefined);
  }

  private newDay(): boolean {
    const day = localDay(this.now());
    if (this.usage.day === day) return false;
    this.usage = { day, totals: this.usage.totals };
    return true;
  }

  /** The Git worktrees of one floor's project; by default the floor on show. */
  setWorktrees(trees: Worktree[], floorNumber: number = this.viewed): ActionResult {
    return this.on(floorNumber, () => {
      const remap = JSON.stringify(trees.map((t) => t.branch)) !== JSON.stringify(this.worktrees.map((t) => t.branch));
      this.worktrees = trees;
      let changed = false;
      for (const agent of this.agents) {
        if (this.mapWorkspace(agent.id, this.workspaceOf(agent.id))) changed = true;
      }
      if (remap || changed) return this.commit(this.agents, "incremental");
      this.emitState();
      return OK;
    });
  }

  /** The floor, and the worktree on it, that a folder belongs to: the deepest project folder containing it. */
  private locate(workspace?: string): { floor: Floor; tree?: Worktree; depth: number } | undefined {
    const path = normalizePath(workspace ?? "");
    const inside = (dir: string | undefined) => (dir && path && `${path}/`.startsWith(`${normalizePath(dir)}/`) ? normalizePath(dir).length : -1);
    let found: { floor: Floor; tree?: Worktree; depth: number } | undefined;
    for (const floor of this.floors.values()) {
      for (const tree of floor.worktrees) {
        const depth = Math.max(inside(tree.path), inside(tree.alias));
        if (depth > (found?.depth ?? -1)) found = { floor, tree, depth };
      }
      // A project that is not a Git repository still has a folder of its own.
      const depth = inside(floor.rootPath);
      if (depth > (found?.depth ?? -1)) found = { floor, depth };
    }
    return found;
  }

  /**
   * Places an agent by the folder it works in: on the floor whose project contains that folder,
   * and in the room of the worktree it is in. Returns whether either changed.
   */
  private mapWorkspace(id: string, workspace?: string): boolean {
    const found = this.locate(workspace);
    const tree = found?.tree;
    const old = this.branches.get(id);
    const before = this.floorOf(id);
    if (found) this.agentFloor.set(id, found.floor.number);
    if (tree) this.branches.set(id, tree.branch);
    else this.branches.delete(id);
    if (old || tree) this.signals.set(id, { ...this.signals.get(id), branch: tree?.branch, conflict: tree?.conflict });
    return old !== tree?.branch || before !== this.floorOf(id);
  }

  private reward(event: AgentEvent, signal?: AgentSignal): void {
    if (event.payload.simulated) return;
    const { commits, unlocked } = this.rewards;
    const unlock = (trophy: Trophy) => { if (!unlocked.includes(trophy)) unlocked.push(trophy); };
    if (event.type === "git.merge" && event.payload.pullRequest === true) unlock("gold-keyboard");
    if (event.type === "git.commit" && event.gitCommitHash && commits.length < 100 && !commits.includes(event.gitCommitHash)) {
      commits.push(event.gitCommitHash);
      if (commits.length === 100) unlock("monstera");
    }
    if ((event.type === "tool.completed" || event.type === "tool.failed") && !event.payload.skipped) {
      this.rewards.streak = signal?.result === "success" ? this.rewards.streak + 1 : 0;
      if (this.rewards.streak >= 20) unlock("safety-sign");
    }
  }

  /** Applies one normalized event. `hints` describe agents the source identified, parents first. */
  ingest(incoming: AgentEvent, hints: readonly DiscoveredAgent[] = []): void {
    const { agentId } = incoming;
    // What a floor's own project reports belongs to that floor, and so do agents first seen that way.
    const reported = incoming.floorNumber !== undefined && this.floors.has(incoming.floorNumber) ? incoming.floorNumber : undefined;
    for (const hint of hints) this.ensureAgent(hint, reported);
    if (agentId !== undefined) {
      const known = this.agents.some((agent) => agent.id === agentId);
      if (!known) {
        this.ensureAgent({
          id: agentId,
          name: text(incoming.payload.agentName)?.slice(0, 80) ?? agentId,
          role: text(incoming.payload.agentRole)?.slice(0, 80) ?? "Agent",
          source: incoming.source,
          ...(text(incoming.payload.parentAgentId) ? { parentAgentId: String(incoming.payload.parentAgentId) } : {}),
        }, reported);
      }
    }

    const agent = agentId === undefined ? undefined : this.agents.find((candidate) => candidate.id === agentId);
    if (agent && (typeof incoming.payload.workspace === "string" || incoming.type === "session.started")) {
      const workspace = text(incoming.payload.workspace) ?? "";
      this.liveWorkspaces.set(agent.id, workspace);
      if (this.mapWorkspace(agent.id, workspace)) {
        const result = this.commit(this.agents, "incremental");
        if (!result.ok) this.report(result.errors.join(" "));
      }
    }
    // An agent's events happen where the agent is; anything else where its folder or its reporter is.
    const floor = reported ?? (agent ? this.floorOf(agent.id) : (this.locate(text(incoming.payload.workspace))?.floor.number ?? 1));
    this.on(floor, () => this.apply(incoming, agent));
  }

  private apply(incoming: AgentEvent, agent: Agent | undefined): void {
    const { agentId, floorNumber: _reported, ...rest } = incoming;
    const implicitTask =
      incoming.taskId === undefined && incoming.type === "task.started" && agent
        ? `turn:${agent.id}:${incoming.timestamp}`
        : undefined;
    const tree = incoming.type === "whiteboard.updated" ? this.worktrees[0] :
      this.worktrees.find((t) => t.branch === this.branches.get(agentId ?? ""));
    const event: AgentEvent = {
      ...rest,
      ...(agentId !== undefined ? { agentId } : {}),
      ...(this.at.number > 1 ? { floorNumber: this.at.number } : {}),
      ...(!incoming.gitCommitHash && tree?.head ? { gitCommitHash: tree.head } : {}),
      ...(implicitTask ? { taskId: implicitTask } : {}),
      payload: sanitizePayload(incoming.payload, this.settings.storeEventDetails),
    };
    // A gated tool call waits for a real approval, so it needs no "watch this" warning.
    if (event.type === "tool.started" && !incoming.payload.gated && riskOf(incoming.payload)) event.payload.risk = true;
    // A metrics label is kept as the office reads it: metric names and numbers, never other text.
    if (typeof event.payload.liveMetricLabel === "string") {
      const label = metricLabel(String(incoming.payload.liveMetricLabel).slice(0, 400));
      if (label) event.payload.liveMetricLabel = label;
      else delete event.payload.liveMetricLabel;
    }
    this.newDay();
    account(this.usage, event);
    // File paths and commands are read here, before they were shortened or dropped for storage.
    const lockChange = reduceLocks(this.locks, incoming);
    this.locks = lockChange.locks;
    const running = this.pipeline;
    this.pipeline = reducePipeline(running, incoming);
    this.rack = reduceRack(this.rack, incoming);
    const bugChange = reduceBugs(this.bugs, incoming, this.openCalls);
    this.bugs = bugChange.bugs;
    if (agent) {
      const signal = reduceSignal(this.signals.get(agent.id) ?? {}, event);
      if (this.branches.has(agent.id)) Object.assign(signal, { branch: tree?.branch, conflict: tree?.conflict });
      const onboarding = reduceOnboarding(signal.onboarding, incoming);
      if (onboarding.state) signal.onboarding = onboarding.state;
      else delete signal.onboarding;
      // Lets the office keep a newcomer at the bookshelf while it is still reading up.
      if (event.type === "tool.started" && signal.onboarding && !signal.onboarding.completed) event.payload.onboarding = true;
      if (onboarding.completed) this.derive("onboarding.completed", agent.id, { readDocsCount: signal.onboarding?.readDocsCount });
      if (onboarding.skipped) this.derive("onboarding.skipped", agent.id, { readDocsCount: signal.onboarding?.readDocsCount });
      this.signals.set(agent.id, signal);
      this.announceBugs(bugChange);
      const to = event.payload.toAgentId;
      if (typeof to === "string" && (event.type === "handoff" || event.type === "agent.message.sent")) {
        this.signals.set(to, { ...this.signals.get(to), handoff: event });
      }
      // The agent whose work was reviewed sees the verdict on its own desk too.
      if (typeof to === "string" && event.type === "review.completed" && this.agents.some((candidate) => candidate.id === to)) {
        this.signals.set(to, { ...this.signals.get(to), review: event });
      }
      if (lockChange.contended) this.derive("file.lock.contended", agent.id, lockChange.contended);
      if (lockChange.released) this.derive("file.lock.released", agent.id, lockChange.released);
      const finished = this.pipeline;
      if (running?.isRunning && finished && !finished.isRunning && !finished.local && finished.startedAt === running.startedAt &&
        ["review", "testing"].includes(classifyRole(agent).category)) {
        // A reviewer or tester finishing a check is a verdict on the work it was handed.
        const author = this.signals.get(agent.id)?.handoff?.agentId;
        this.derive("review.completed", agent.id, {
          verdict: finished.lastExitCode === 0 ? "PASS" : "REJECT",
          summary: finished.command,
          passCount: finished.passedItems,
          failCount: finished.failedItems,
          exitCode: finished.lastExitCode,
          ...(author && author !== agent.id ? { toAgentId: author } : {}),
        }, "inferred");
      }
    }
    this.reward(event, this.signals.get(agentId ?? ""));
    this.workload.handleEvent(event);
    if (agent) {
      if (event.sourceSessionId !== "office") this.trackSession(event, agent);
      this.trackTask(event, agent);
      this.trackConnections(event);
      this.applyStatus(event, agent);
    } else if (event.type === "task.created" || event.type === "task.started") {
      this.trackTask(event, undefined);
    }

    this.guard(() => this.storage.appendEvents([event]));
    this.dirty = true;
    for (const listener of this.eventListeners) listener(event);
    this.emitState();
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.derived.shift(); next; next = this.derived.shift()) this.ingest(next);
    } finally {
      this.draining = false;
    }
  }

  private draining = false;

  /** Tells the office about bugs that appeared, came back or were fixed, and sends help when one keeps returning. */
  private announceBugs({ spawned, repeated, resolved }: ReturnType<typeof reduceBugs>): void {
    const about = (bug: BugMonster) => ({ bugId: bug.bugId, bugType: bug.type, signature: bug.errorSignature.slice(0, 200), occurrences: bug.occurrenceCount });
    const exists = (id: string) => this.agents.some((agent) => agent.id === id);
    if (spawned && exists(spawned.targetAgentId)) this.derive("bug.spawned", spawned.targetAgentId, about(spawned));
    if (repeated && repeated.occurrenceCount >= COLLAB_AT && !repeated.helperAgentId) {
      // A reviewer first, otherwise whoever leads: someone on the same floor who is around and is not the one stuck.
      const floor = this.floorOf(repeated.targetAgentId);
      const candidates = this.agents.filter((agent) => agent.id !== repeated.targetAgentId && agent.status !== "offline" && this.floorOf(agent.id) === floor);
      const helper = ["review", "management"]
        .map((category) => candidates.find((agent) => classifyRole(agent).category === category))
        .find((agent) => agent !== undefined);
      if (helper) {
        this.bugs = this.bugs.map((bug) => (bug.bugId === repeated.bugId ? { ...bug, helperAgentId: helper.id } : bug));
        this.derive("bug.collab", helper.id, { ...about(repeated), toAgentId: repeated.targetAgentId });
      }
    }
    for (const bug of resolved ?? []) if (exists(bug.targetAgentId)) this.derive("bug.resolved", bug.targetAgentId, about(bug));
  }

  /** How busy this computer is, as measured by the desktop app. It is the same on every floor. */
  setHardware(hardware: Hardware): void {
    for (const floor of this.floors.values()) floor.rack = { ...floor.rack, ...hardware };
    this.emitState();
  }

  private derive(type: AgentEvent["type"], agentId: string, payload: Record<string, unknown>, confidence: AgentEvent["confidence"] = "observed"): void {
    this.derived.push({ id: globalThis.crypto.randomUUID(), source: "custom", sourceSessionId: "office", agentId, type, timestamp: this.now(), payload, confidence });
  }

  /** What a scan of the connected project found, or null when no project is connected. */
  setInterior(interior: Interior | null, floorNumber: number = this.viewed): void {
    this.on(floorNumber, () => { this.interior = interior; });
    this.emitState();
  }

  /** Removes discovered agents that have been offline for longer than the configured time. */
  sweep(): void {
    if (this.newDay()) this.emitState();
    const held = this.locks.filter((lock) => this.now() - lock.lockedAt < LOCK_TTL_MS);
    if (held.length !== this.locks.length) {
      this.locks = held;
      this.emitState();
    }
    const cutoff = this.now() - this.settings.discoveredAgentTtlSeconds * 1000;
    const expired = this.agents.filter(
      (agent) => agent.discovered && agent.status === "offline" && agent.updatedAt < cutoff,
    );
    if (expired.length === 0) return;
    let next = this.agents;
    for (const agent of expired) next = removeAgent(next, agent.id, this.now());
    this.commit(next, "incremental");
  }

  /** Tells the workload how many tasks the user assigned to each agent are still waiting to start. */
  setAssignedPending(counts: ReadonlyMap<string, number>): void {
    let changed = false;
    for (const agent of this.agents) {
      const before = this.workload.workload(agent.id, this.settings.workload).pendingTaskCount;
      this.workload.setAssignedPending(agent.id, counts.get(agent.id) ?? 0);
      changed ||= before !== this.workload.workload(agent.id, this.settings.workload).pendingTaskCount;
    }
    if (changed) this.emitState();
  }

  /** Writes workload values worth keeping to the history. Call every few seconds. */
  sampleWorkload(): void {
    const samples = this.sampler.sample(this.getState().workloads, this.now(), this.settings.workload.sampleIntervalSeconds * 1000);
    if (samples.length > 0) this.guard(() => this.storage.appendWorkloadSamples(samples));
  }

  /** An agent's stored workload samples from the last `rangeMs`, oldest first. */
  workloadHistory(agentId: unknown, rangeMs = 6 * 3_600_000): WorkloadSample[] {
    if (typeof agentId !== "string") return [];
    try {
      return this.storage.queryWorkloadSamples(agentId, this.now() - rangeMs);
    } catch (error) {
      this.report(`The workload history could not be read: ${describe(error)}`);
      return [];
    }
  }

  /** Applies the retention policy to the stored event history. */
  pruneEvents(): number {
    const olderThan = this.now() - this.settings.retentionDays * 86_400_000;
    let removed = 0;
    this.guard(() => {
      this.storage.pruneWorkloadSamples(olderThan);
      removed = this.storage.pruneEvents(olderThan, this.settings.maxEvents);
    });
    return removed;
  }

  queryEvents(query: unknown): AgentEvent[] {
    const parsed = EventQuerySchema.safeParse(query);
    if (!parsed.success) return [];
    return this.readEvents(parsed.data);
  }

  /** Per-agent statistics over the stored event history. */
  stats(): StatsReport {
    return computeStats(this.readEvents({ order: "asc", limit: STATS_EVENT_LIMIT }));
  }

  /** Writes pending changes to storage. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.guard(() => {
      this.storage.saveCache("usage", this.usage);
      this.storage.saveCache("rewards", this.rewards);
      // The first floor is the saved office; the others are kept beside it.
      const first = this.floors.get(1) as Floor;
      if (first.office) {
        this.storage.saveSnapshot({ agents: this.agents, office: first.office, characters: first.characters });
      }
      const layouts: Record<string, { office: unknown; characters: unknown[] }> = { ...this.savedLayouts };
      for (const floor of this.floors.values()) {
        if (floor.number > 1 && floor.office) layouts[String(floor.number)] = { office: floor.office, characters: floor.characters };
      }
      this.storage.saveCache("floors", { viewed: this.viewed, agents: Object.fromEntries(this.agentFloor), layouts });
      this.storage.saveRuntime({
        sessions: [...this.sessions.values()],
        tasks: [...this.tasks.values()],
        connections: [...this.connections.values()],
      });
    });
  }

  protected readEvents(query: EventQuery): AgentEvent[] {
    try {
      return this.storage.queryEvents(query);
    } catch (error) {
      this.report(`The event history could not be read: ${describe(error)}`);
      return [];
    }
  }

  private saveAgent(input: unknown, originalId: string | undefined, beforeTeamChange?: BeforeTeamChange): ActionResult {
    const parsed = parseAgentInput(input);
    if (!parsed.ok) return fail(parsed.issues);

    const existing = originalId === undefined ? undefined : this.agents.find((agent) => agent.id === originalId);
    if (originalId !== undefined && !existing) return { ok: false, errors: ["That agent no longer exists."] };
    // Ids are the stable identity of an agent, so an edit never changes them.
    if (existing && parsed.value.id !== existing.id) return { ok: false, errors: ["An agent's id cannot be changed."] };
    if (!existing && this.agents.some((agent) => agent.id === parsed.value.id)) {
      return { ok: false, errors: [`Agent id "${parsed.value.id}" is already in use.`] };
    }
    if (!existing && this.agents.length >= MAX_AGENTS) {
      return { ok: false, errors: [`At most ${MAX_AGENTS} agents are supported.`] };
    }

    // Once edited by the user, a discovered character belongs to the permanent roster.
    const agent = buildAgent(parsed.value, this.now(), existing);
    const next = existing
      ? this.agents.map((item) => (item.id === existing.id ? agent : item))
      : [...this.agents, agent];
    // A character the user creates starts on the floor they are looking at.
    if (!existing && this.viewed > 1) this.agentFloor.set(agent.id, this.viewed);
    const result = this.commit(next, "incremental", beforeTeamChange);
    if (!result.ok && !existing) this.agentFloor.delete(agent.id);
    return result;
  }

  private commit(agents: Agent[], mode: "incremental" | "fresh" | "reset", beforeTeamChange?: BeforeTeamChange): ActionResult {
    const issues = validateAgentRelationships(agents);
    if (hasErrors(issues)) return fail(issues);

    const results = new Map<Floor, ReturnType<typeof generateOffice>>();
    try {
      for (const floor of this.floors.values()) {
        // Starting over concerns the floor in hand only; the others just take up the change in the team.
        const how = floor === this.at ? mode : "incremental";
        const options = { branches: this.branches, worktrees: floor.worktrees.map((t) => t.branch) };
        const result = how === "reset" || !floor.office
          ? generateOffice(this.members(agents, floor), { officeId: floor.office?.id ?? (floor.number > 1 ? `office-floor-${floor.number}` : undefined), officeName: floor.office?.name, ...options })
          : generateOffice(this.members(agents, floor), { mode: how, previous: floor.office, ...options });
        // A reset still moves the layout version forward, so every view notices the change.
        if (how === "reset" && floor.office) result.office.layoutVersion = floor.office.layoutVersion + 1;
        results.set(floor, result);
      }
      beforeTeamChange?.(agents);
    } catch (error) {
      return { ok: false, errors: [describe(error)] };
    }
    const previousAgents = this.agents;
    this.agents = agents;
    for (const [floor, result] of results) {
      floor.office = result.office;
      floor.characters = result.characters;
      floor.layoutIssues = result.issues;
    }

    const ids = new Set(agents.map((agent) => agent.id));
    for (const agent of previousAgents) {
      if (ids.has(agent.id)) continue;
      this.agentFloor.delete(agent.id);
      this.workload.forget(agent.id);
      this.signals.delete(agent.id);
      this.branches.delete(agent.id);
      this.bugs = this.bugs.filter((bug) => bug.targetAgentId !== agent.id);
      this.locks = this.locks
        .filter((lock) => lock.ownerAgentId !== agent.id)
        .map((lock) => (lock.waitingAgentIds.includes(agent.id) ? { ...lock, waitingAgentIds: lock.waitingAgentIds.filter((id) => id !== agent.id) } : lock));
      this.liveWorkspaces.delete(agent.id);
      this.sampler.forget(agent.id);
      this.time.forget(agent.id);
    }
    for (const [id, connection] of this.connections) {
      if (!ids.has(connection.fromAgentId) || !ids.has(connection.toAgentId)) this.connections.delete(id);
    }
    for (const [id, session] of this.sessions) {
      if (!ids.has(session.agentId)) this.sessions.delete(id);
    }
    return this.changed(true);
  }

  private applyEdit(result: EditResult): ActionResult {
    if (!result.ok) return { ok: false, errors: [result.error] };
    if (result.office === this.office) return OK;
    this.office = result.office;
    // Characters rest at their desks, which may just have moved.
    const seats = new Map(result.office.desks.flatMap((desk) => (desk.agentId ? [[desk.agentId, desk.seat] as const] : [])));
    this.characters = this.characters.map((character) => {
      const seat = seats.get(character.agentId);
      return seat ? { ...character, x: seat.x, y: seat.y } : character;
    });
    this.layoutIssues = [];
    return this.changed(true);
  }

  private changed(saveNow: boolean): ActionResult {
    this.dirty = true;
    if (saveNow) this.flush();
    this.emitState();
    return OK;
  }

  private withValidParent(agent: Agent, otherIds: ReadonlySet<string>): Agent {
    const parentId = agent.parentAgentId;
    if (parentId === undefined) return agent;
    const stillThere = otherIds.has(parentId) || this.agents.some((item) => item.discovered && item.id === parentId);
    if (stillThere) return agent;
    const { parentAgentId: _gone, ...rest } = agent;
    return rest;
  }

  private ensureAgent(described: DiscoveredAgent, floor?: number): void {
    const existing = this.agents.find((agent) => agent.id === described.id);
    // A newcomer starts where it was reported, or beside the agent that started it.
    const home = floor ?? (described.parentAgentId ? this.floorOf(described.parentAgentId) : 1);
    if (!existing && home > 1) this.agentFloor.set(described.id, home);
    if (existing) {
      if (!existing.discovered || (existing.name === described.name && existing.role === described.role)) return;
      const updated = { ...existing, name: described.name, role: described.role, updatedAt: this.now() };
      this.commit(
        this.agents.map((agent) => (agent.id === existing.id ? updated : agent)),
        "incremental",
      );
      return;
    }
    if (this.agents.length >= MAX_AGENTS) return;

    const parentId = described.parentAgentId;
    const parsed = AgentInputSchema.safeParse({
      id: described.id,
      name: described.name,
      role: described.role,
      source: described.source,
      ...(parentId !== undefined && parentId !== described.id && this.agents.some((agent) => agent.id === parentId)
        ? { parentAgentId: parentId }
        : {}),
    });
    if (!parsed.success) return;
    this.commit([...this.agents, { ...buildAgent(parsed.data, this.now()), discovered: true }], "incremental");
  }

  private patchAgent(agentId: string, patch: (agent: Agent) => Agent): void {
    this.agents = this.agents.map((agent) => (agent.id === agentId ? patch(agent) : agent));
  }

  private applyStatus(event: AgentEvent, agent: Agent): void {
    const at = this.now();
    const status = nextStatus(agent.status, event);
    this.patchAgent(agent.id, (current) => ({ ...current, status, updatedAt: at }));
    this.time.observe(agent.id, status, event.timestamp);

    if (event.type !== "session.ended") return;
    // The other agents of that session (for example subagents) end with it.
    for (const session of this.sessions.values()) {
      if (session.sourceSessionId !== event.sourceSessionId || session.agentId === agent.id || !session.id.startsWith(`${event.source}:`)) continue;
      this.signals.set(session.agentId, reduceSignal(this.signals.get(session.agentId) ?? {}, event));
      this.patchAgent(session.agentId, (current) =>
        current.source === event.source ? { ...current, status: "offline", updatedAt: at } : current,
      );
      this.time.observe(session.agentId, "offline", event.timestamp);
    }
  }

  private trackSession(event: AgentEvent, agent: Agent): void {
    const id = `${event.source}:${event.sourceSessionId}:${agent.id}`;
    const existing = this.sessions.get(id);
    const workspacePath = text(event.payload.workspace);
    const ending = event.type === "session.ended" || event.type === "agent.stopped";

    if (!existing || existing.status !== "active") {
      if (ending && !existing) return;
      this.sessions.set(id, {
        id,
        agentId: agent.id,
        sourceSessionId: event.sourceSessionId,
        ...(workspacePath ?? existing?.workspacePath ? { workspacePath: workspacePath ?? existing?.workspacePath } : {}),
        status: ending ? "ended" : "active",
        startedAt: existing?.startedAt ?? event.timestamp,
        ...(ending ? { endedAt: event.timestamp } : {}),
      });
    } else if (ending) {
      this.sessions.set(id, { ...existing, status: "ended", endedAt: event.timestamp });
    } else if (workspacePath && workspacePath !== existing.workspacePath) {
      this.sessions.set(id, { ...existing, workspacePath });
    }

    if (event.type === "session.ended") {
      for (const [otherId, session] of this.sessions) {
        if (session.sourceSessionId === event.sourceSessionId && session.status === "active" && otherId.startsWith(`${event.source}:`)) {
          this.sessions.set(otherId, { ...session, status: "ended", endedAt: event.timestamp });
        }
      }
    }
    this.trim(this.sessions, MAX_SESSIONS, (session) => session.status !== "active");
  }

  private trackTask(event: AgentEvent, agent: Agent | undefined): void {
    const finishing = event.type === "task.completed" || event.type === "task.failed" || event.type === "turn.completed";
    const taskId = event.taskId ?? (finishing ? agent?.currentTaskId : undefined);
    if (taskId === undefined) return;

    if (agent) {
      const participants = this.taskParticipants.get(taskId) ?? new Set<string>();
      this.taskParticipants.set(taskId, participants);
      if (!participants.has(agent.id)) {
        // A second agent working on the same task is collaborating with the first.
        for (const other of participants) this.touchConnection("collaborates", other, agent.id, event.timestamp);
        participants.add(agent.id);
      }
    }

    const existing = this.tasks.get(taskId);
    if (event.type === "task.started" || event.type === "task.created") {
      const title = text(event.payload.taskTitle)?.slice(0, 200) ?? existing?.title;
      const owner = event.type === "task.started" ? (agent?.id ?? existing?.agentId) : (existing?.agentId ?? agent?.id);
      this.tasks.set(taskId, {
        id: taskId,
        ...(owner !== undefined ? { agentId: owner } : {}),
        ...(title !== undefined ? { title } : {}),
        status: "active",
        source: event.source,
        sourceSessionId: event.sourceSessionId,
        startedAt: existing?.startedAt ?? event.timestamp,
      });
      if (agent && event.type === "task.started") {
        this.patchAgent(agent.id, (current) => ({ ...current, currentTaskId: taskId }));
      }
      this.trim(this.tasks, MAX_TASKS, (task) => task.status !== "active");
    } else if (finishing) {
      if (existing?.status === "active") {
        this.tasks.set(taskId, {
          ...existing,
          status: event.type === "task.failed" ? "failed" : "completed",
          endedAt: event.timestamp,
        });
      }
      this.taskParticipants.delete(taskId);
      if (agent?.currentTaskId === taskId) {
        this.patchAgent(agent.id, ({ currentTaskId: _done, ...rest }) => rest);
      }
    }
  }

  private trackConnections(event: AgentEvent): void {
    const interaction = interactionOf(event);
    if (!interaction) return;
    const type = interaction.kind === "delegates" ? "delegates" : "communicates";
    for (const to of interaction.to) this.touchConnection(type, interaction.from, to, event.timestamp);
  }

  private touchConnection(type: AgentConnection["type"], from: string, to: string, at: number): void {
    if (from === to) return;
    const known = (id: string) => this.agents.some((agent) => agent.id === id);
    if (!known(from) || !known(to)) return;
    const id = `${type}:${from}->${to}`;
    const existing = this.connections.get(id);
    this.connections.set(id, {
      id,
      fromAgentId: from,
      toAgentId: to,
      type,
      lastInteractionAt: at,
      interactionCount: (existing?.interactionCount ?? 0) + 1,
    });
  }

  /** Drops the oldest removable entries once a map grows past `max`. */
  private trim<T>(map: Map<string, T>, max: number, removable: (value: T) => boolean): void {
    if (map.size <= max) return;
    for (const [id, value] of map) {
      if (map.size <= max) break;
      if (removable(value)) map.delete(id);
    }
  }

  private emitState(): void {
    if (this.stateListeners.size === 0) return;
    const state = this.getState();
    for (const listener of this.stateListeners) listener(state);
  }

  private guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.report(`Changes could not be saved: ${describe(error)}`);
    }
  }

  private report(message: string): void {
    for (const listener of this.errorListeners) listener(message);
  }
}
