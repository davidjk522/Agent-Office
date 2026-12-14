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

export type ActionResult = { ok: true } | { ok: false; errors: string[] };

export type EngineState = {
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

/**
 * The authoritative model of the team: agents, office layout, sessions, tasks and runtime
 * connections. Team edits arrive as commands, activity arrives as normalized events, and every
 * change is announced to listeners. It knows nothing about rendering or about where events
 * come from.
 */
export class OfficeEngine {
  private agents: Agent[] = [];
  private office: Office | null = null;
  private characters: CharacterState[] = [];
  private layoutIssues: Issue[] = [];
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

    const runtime = this.storage.loadRuntime();
    const known = new Set(this.agents.map((agent) => agent.id));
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

  getState(): EngineState {
    return {
      agents: this.agents,
      office: this.office,
      connections: [...this.connections.values()],
      sessions: [...this.sessions.values()],
      tasks: [...this.tasks.values()],
      settings: this.settings,
      workloads: this.agents.map((agent) => this.workload.workload(agent.id, this.settings.workload)),
      timeMetrics: this.agents.map((agent) => this.time.metrics(agent.id, this.now())),
      layoutIssues: this.layoutIssues,
    };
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

  execute(raw: unknown): ActionResult {
    const parsed = EngineCommandSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, errors: ["That command is not valid."] };
    const command = parsed.data;

    switch (command.type) {
      case "importConfig": {
        const config = parseAgentConfig(command.raw, { now: this.now(), existing: this.agents });
        if (!config.ok) return fail(config.issues);
        // An import replaces the configured team; agents discovered from live activity stay.
        const ids = new Set(config.value.map((agent) => agent.id));
        const discovered = this.agents
          .filter((agent) => agent.discovered && !ids.has(agent.id))
          .map((agent) => this.withValidParent(agent, ids));
        return this.commit([...config.value, ...discovered], "incremental");
      }
      case "saveAgent":
        return this.saveAgent(command.input, command.originalId);
      case "removeAgent":
        return this.commit(removeAgent(this.agents, command.agentId, this.now()), "incremental");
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
        return this.office ? this.applyEdit(moveRoom(this.office, this.agents, command.roomId, command.x, command.y)) : OK;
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
        const { office, agents } = this;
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
        this.guard(() => this.storage.clearEvents());
        return OK;
    }
  }

  /** Registers an agent through the public API. Fails if the id is taken. */
  registerAgent(input: unknown): ActionResult {
    return this.saveAgent(input, undefined);
  }

  /** Applies one normalized event. `hints` describe agents the source identified, parents first. */
  ingest(incoming: AgentEvent, hints: readonly DiscoveredAgent[] = []): void {
    const { agentId } = incoming;
    for (const hint of hints) this.ensureAgent(hint);
    if (agentId !== undefined) {
      const known = this.agents.some((agent) => agent.id === agentId);
      if (!known) {
        this.ensureAgent({
          id: agentId,
          name: text(incoming.payload.agentName)?.slice(0, 80) ?? agentId,
          role: text(incoming.payload.agentRole)?.slice(0, 80) ?? "Agent",
          source: incoming.source,
          ...(text(incoming.payload.parentAgentId) ? { parentAgentId: String(incoming.payload.parentAgentId) } : {}),
        });
      }
    }

    const agent = agentId === undefined ? undefined : this.agents.find((candidate) => candidate.id === agentId);
    const implicitTask =
      incoming.taskId === undefined && incoming.type === "task.started" && agent
        ? `turn:${agent.id}:${incoming.timestamp}`
        : undefined;
    const event: AgentEvent = {
      ...incoming,
      ...(implicitTask ? { taskId: implicitTask } : {}),
      payload: sanitizePayload(incoming.payload, this.settings.storeEventDetails),
    };

    this.workload.handleEvent(event);
    if (agent) {
      this.trackSession(event, agent);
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
  }

  /** Removes discovered agents that have been offline for longer than the configured time. */
  sweep(): void {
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
      if (this.office) {
        this.storage.saveSnapshot({ agents: this.agents, office: this.office, characters: this.characters });
      }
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

  private saveAgent(input: unknown, originalId: string | undefined): ActionResult {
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

    const built = buildAgent(parsed.value, this.now(), existing);
    const agent = existing?.discovered ? { ...built, discovered: true } : built;
    const next = existing
      ? this.agents.map((item) => (item.id === existing.id ? agent : item))
      : [...this.agents, agent];
    return this.commit(next, "incremental");
  }

  private commit(agents: Agent[], mode: "incremental" | "fresh" | "reset"): ActionResult {
    const issues = validateAgentRelationships(agents);
    if (hasErrors(issues)) return fail(issues);

    let result;
    try {
      result =
        mode === "reset" || !this.office
          ? generateOffice(agents, this.office ? { officeId: this.office.id, officeName: this.office.name } : {})
          : generateOffice(agents, { mode, previous: this.office });
      // A reset still moves the layout version forward, so every view notices the change.
      if (mode === "reset" && this.office) result.office.layoutVersion = this.office.layoutVersion + 1;
    } catch (error) {
      return { ok: false, errors: [describe(error)] };
    }
    const previousAgents = this.agents;
    this.agents = agents;
    this.office = result.office;
    this.characters = result.characters;
    this.layoutIssues = result.issues;

    const ids = new Set(agents.map((agent) => agent.id));
    for (const agent of previousAgents) {
      if (ids.has(agent.id)) continue;
      this.workload.forget(agent.id);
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

  private ensureAgent(described: DiscoveredAgent): void {
    const existing = this.agents.find((agent) => agent.id === described.id);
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
      if (session.sourceSessionId !== event.sourceSessionId || session.agentId === agent.id) continue;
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
    } else if (workspacePath && !existing.workspacePath) {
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
