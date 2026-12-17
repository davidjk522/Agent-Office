import {
  ControlRequestSchema,
  type Agent,
  type AgentCapabilities,
  type AgentCommand,
  type AgentEvent,
  type AgentSource,
  type CommandKind,
  type CommandResult,
  type CommandStatus,
  type TaskPriority,
  type UserTask,
} from "@agent-office/shared";

/** Identifies a command across the service and its adapter, so later status reports can be matched. */
export type CommandContext = { commandId: string; taskId?: string };

/**
 * The common contract for controlling agents. It does not promise that an integration supports
 * an operation: `getCapabilities` says what is possible, and an unsupported call resolves to
 * `unsupported` without doing anything.
 *
 * A call resolves with the agent's first answer. It must never resolve to `accepted` on its own.
 */
export interface AgentControlAdapter {
  getCapabilities(agentId: string): AgentCapabilities;
  assignTask(agentId: string, description: string, priority: TaskPriority, context?: CommandContext): Promise<CommandResult>;
  pauseAgent(agentId: string, context?: CommandContext): Promise<CommandResult>;
  resumeAgent(agentId: string, context?: CommandContext): Promise<CommandResult>;
  sendToMeeting(agentIds: string[], context?: CommandContext): Promise<CommandResult>;
}

const NOTHING: AgentCapabilities = { canAssignTask: false, canPause: false, canResume: false, canDelegate: false, canJoinMeeting: false };

/** For integrations that can only observe. Every operation is reported as unsupported. */
export class ObserveOnlyControlAdapter implements AgentControlAdapter {
  constructor(private readonly reason: string) {}

  getCapabilities(): AgentCapabilities {
    return { ...NOTHING, reason: this.reason };
  }

  assignTask(): Promise<CommandResult> {
    return this.refuse();
  }

  pauseAgent(): Promise<CommandResult> {
    return this.refuse();
  }

  resumeAgent(): Promise<CommandResult> {
    return this.refuse();
  }

  sendToMeeting(): Promise<CommandResult> {
    return this.refuse();
  }

  private refuse(): Promise<CommandResult> {
    return Promise.resolve({ status: "unsupported", message: this.reason });
  }
}

/** A command as an agent receives it when it polls. */
export type DeliveredCommand = {
  id: string;
  kind: CommandKind;
  taskId?: string;
  description?: string;
  priority?: TaskPriority;
  requestId?: string;
  decision?: AgentCommand["decision"];
  overrideInstruction?: string;
};

type Queued = DeliveredCommand & {
  agentId: string;
  queuedAt: number;
  delivered: boolean;
  answer(result: CommandResult): void;
};

const PRIORITY_ORDER: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
/** An agent that has not polled for this long is no longer considered to be listening. */
export const LISTENER_TTL_MS = 90_000;
/** A command nobody picked up in this time has failed. */
export const PICKUP_TIMEOUT_MS = 60_000;
const NOT_LISTENING =
  "This agent is not listening for commands. An agent can accept them by polling Agent Office (see the README) or through the Agent Office MCP tools.";

/**
 * Delivers commands to agents that ask for them. Agent Office cannot push into an agent, so an
 * agent that wants commands polls for them, and that poll is also how it declares what it can
 * do. An agent that does not poll has no capabilities here.
 */
export class CommandQueueAdapter implements AgentControlAdapter {
  private readonly listeners = new Map<string, { supports: Set<CommandKind>; seenAt: number }>();
  private readonly queue = new Map<string, Queued>();
  /** Called for every status an agent reports, including its first answer. */
  onReport: (commandId: string, status: CommandStatus, message?: string) => void = () => undefined;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => `cmd-${globalThis.crypto.randomUUID()}`,
  ) {}

  getCapabilities(agentId: string): AgentCapabilities {
    const listener = this.listeners.get(agentId);
    if (!listener || this.now() - listener.seenAt > LISTENER_TTL_MS) return { ...NOTHING, reason: NOT_LISTENING };
    const can = (kind: CommandKind) => listener.supports.has(kind);
    const capabilities = {
      canAssignTask: can("assignTask"),
      canPause: can("pause"),
      canResume: can("resume"),
      canDelegate: false,
      canJoinMeeting: can("joinMeeting"),
      canResolveApproval: can("resolveApproval"),
      canCompact: can("compact"),
    };
    const all = capabilities.canAssignTask && capabilities.canPause && capabilities.canResume && capabilities.canJoinMeeting;
    return all ? capabilities : { ...capabilities, reason: "This agent did not declare support for that command." };
  }

  assignTask(agentId: string, description: string, priority: TaskPriority, context?: CommandContext): Promise<CommandResult> {
    return this.enqueue(agentId, "assignTask", context, { description, priority });
  }

  pauseAgent(agentId: string, context?: CommandContext): Promise<CommandResult> {
    return this.enqueue(agentId, "pause", context);
  }

  resumeAgent(agentId: string, context?: CommandContext): Promise<CommandResult> {
    return this.enqueue(agentId, "resume", context);
  }

  async sendToMeeting(agentIds: string[], context?: CommandContext): Promise<CommandResult> {
    const unable = agentIds.find((agentId) => !this.getCapabilities(agentId).canJoinMeeting);
    if (unable !== undefined) return { status: "unsupported", message: this.getCapabilities(unable).reason ?? NOT_LISTENING };
    const results = await Promise.all(
      agentIds.map((agentId, index) => this.enqueue(agentId, "joinMeeting", context && index === 0 ? context : undefined)),
    );
    return results.find((result) => result.status === "failed") ?? (results[0] as CommandResult);
  }

  /** An agent asks for its commands. Returns the ones it has not received yet, most urgent first. */
  poll(agentId: string, supports: readonly CommandKind[]): DeliveredCommand[] {
    this.listeners.set(agentId, { supports: new Set(supports), seenAt: this.now() });
    const waiting = [...this.queue.values()]
      .filter((command) => command.agentId === agentId && !command.delivered && supports.includes(command.kind))
      .sort((a, b) => PRIORITY_ORDER[a.priority ?? "normal"] - PRIORITY_ORDER[b.priority ?? "normal"] || a.queuedAt - b.queuedAt);
    return waiting.map((command) => {
      command.delivered = true;
      const { id, kind, taskId, description, priority, requestId, decision, overrideInstruction } = command;
      return {
        id,
        kind,
        ...(requestId ? { requestId, decision, ...(overrideInstruction ? { overrideInstruction } : {}) } : {}),
        ...(taskId !== undefined ? { taskId } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(priority !== undefined ? { priority } : {}),
      };
    });
  }

  /** An agent reports on a command. Returns false when there is no such command. */
  report(commandId: string, status: "accepted" | "running" | "completed" | "failed", message?: string): boolean {
    const command = this.queue.get(commandId);
    if (!command?.delivered) return false;
    command.answer({ status, commandId, ...(message !== undefined ? { message } : {}) });
    this.onReport(commandId, status, message);
    if (status === "completed" || status === "failed") this.queue.delete(commandId);
    return true;
  }

  /** Changes the priority of a command that has not been picked up. Returns false if it has. */
  reprioritize(commandId: string, priority: TaskPriority): boolean {
    const command = this.queue.get(commandId);
    if (!command || command.delivered) return false;
    command.priority = priority;
    return true;
  }

  /** Takes back a command that has not been picked up. Returns false if it has. */
  withdraw(commandId: string): boolean {
    const command = this.queue.get(commandId);
    if (!command || command.delivered) return false;
    this.queue.delete(commandId);
    command.answer({ status: "failed", commandId, message: "Withdrawn before the agent picked it up." });
    return true;
  }

  /** Fails commands nobody picked up in time. Call periodically. */
  expire(): void {
    const cutoff = this.now() - PICKUP_TIMEOUT_MS;
    for (const command of [...this.queue.values()]) {
      if (command.delivered || command.queuedAt > cutoff) continue;
      this.queue.delete(command.id);
      command.answer({ status: "failed", commandId: command.id, message: "The agent did not pick the command up." });
    }
  }

  enqueue(
    agentId: string,
    kind: CommandKind,
    context: CommandContext | undefined,
    detail: Omit<DeliveredCommand, "id" | "kind" | "taskId"> = {},
  ): Promise<CommandResult> {
    const capabilities = this.getCapabilities(agentId);
    const able = {
      assignTask: capabilities.canAssignTask,
      pause: capabilities.canPause,
      resume: capabilities.canResume,
      joinMeeting: capabilities.canJoinMeeting,
      resolveApproval: capabilities.canResolveApproval,
      compact: capabilities.canCompact,
    }[kind];
    if (!able) return Promise.resolve({ status: "unsupported", message: capabilities.reason ?? NOT_LISTENING });

    const id = context?.commandId ?? this.newId();
    return new Promise((resolve) => {
      let answered = false;
      this.queue.set(id, {
        id,
        kind,
        agentId,
        ...(context?.taskId !== undefined ? { taskId: context.taskId } : {}),
        ...detail,
        queuedAt: this.now(),
        delivered: false,
        // Only the first answer settles the call; later ones arrive through `onReport`.
        answer: (result) => {
          if (answered) return;
          answered = true;
          resolve(result);
        },
      });
    });
  }
}

export type ControlState = {
  tasks: UserTask[];
  /** The most recent commands, newest last. */
  commands: AgentCommand[];
  capabilities: Record<string, AgentCapabilities>;
};

export type ControlStorage = {
  loadUserTasks(): UserTask[];
  saveUserTasks(tasks: readonly UserTask[]): void;
};

export type AgentControlOptions = {
  /** The adapter responsible for each agent source. */
  adapters: Record<AgentSource, AgentControlAdapter>;
  /** Overrides the source's adapter for one agent, for example one whose session Agent Office runs itself. */
  adapterFor?(agent: Agent): AgentControlAdapter | undefined;
  agents(): readonly Agent[];
  pendingApproval?(agentId: string): string | undefined;
  storage: ControlStorage;
  now?: () => number;
  newId?: () => string;
};

const MAX_COMMANDS = 100;
const MAX_TASKS = 200;
const OPEN_TASK: ReadonlySet<UserTask["status"]> = new Set(["pending", "assigned", "running"]);

/**
 * What the user can do to agents, and what became of it. It sends every command through the
 * agent's adapter and records only what the adapter and the agent report back: a command is
 * `requested` until the agent answers, and nothing here ever marks one as done by itself.
 */
export class AgentControl {
  private readonly tasks = new Map<string, UserTask>();
  private commands: AgentCommand[] = [];
  private readonly listeners = new Set<(state: ControlState) => void>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private lastCapabilities = "";

  constructor(private readonly options: AgentControlOptions) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => globalThis.crypto.randomUUID());
    try {
      for (const task of options.storage.loadUserTasks()) {
        // A task that was still waiting when the app closed was never delivered: its queue is gone.
        const stale = task.status === "pending";
        this.tasks.set(task.id, stale ? { ...task, status: "cancelled", completedAt: this.now() } : task);
      }
    } catch {
      // A broken task list must not stop the app; start without it.
    }
  }

  getState(): ControlState {
    return {
      tasks: [...this.tasks.values()],
      commands: this.commands,
      capabilities: Object.fromEntries(this.options.agents().map((agent) => [agent.id, this.capabilitiesOf(agent)])),
    };
  }

  onChange(listener: (state: ControlState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Tasks of an agent that are waiting to start: for the workload gauge. */
  pendingTaskCount(agentId: string): number {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.agentId === agentId && (task.status === "pending" || task.status === "assigned")) count++;
    }
    return count;
  }

  /** Handles a request from the window. Returns once the command is on its way, not when it is done. */
  request(raw: unknown): CommandResult {
    const parsed = ControlRequestSchema.safeParse(raw);
    if (!parsed.success) return { status: "failed", message: "That command is not valid." };
    const request = parsed.data;

    switch (request.action) {
      case "resolveApproval":
      case "compact": {
        const agent = this.agent(request.agentId);
        if (!agent) return { status: "failed", message: "That agent no longer exists." };
        const adapter = this.adapterOf(agent.id);
        const caps = this.capabilitiesOf(agent);
        const approval = request.action === "resolveApproval";
        if (!(adapter instanceof CommandQueueAdapter) || !(approval ? caps.canResolveApproval : caps.canCompact)) {
          return this.unsupported(agent.id, request.action, caps.reason);
        }
        if (approval && (request.requestId !== this.options.pendingApproval?.(agent.id) ||
          (request.decision === "RETRY" && !request.overrideInstruction) ||
          this.commands.some((c) => c.agentId === agent.id && c.requestId === request.requestId && !["failed", "completed"].includes(c.status)))) {
          return { status: "failed", message: "Approval is stale, already answered or missing retry instructions." };
        }
        const detail = approval ? { requestId: request.requestId, decision: request.decision } : {};
        return this.send(agent, request.action, (_, context) => adapter.enqueue(agent.id, request.action, context,
          approval ? { ...detail, overrideInstruction: request.overrideInstruction } : {}), undefined, detail);
      }
      case "assignTask": {
        const agent = this.agent(request.agentId);
        if (!agent) return { status: "failed", message: "That agent no longer exists." };
        const capabilities = this.capabilitiesOf(agent);
        if (!capabilities.canAssignTask) return this.unsupported(agent.id, "assignTask", capabilities.reason);

        const task: UserTask = {
          id: `task-${this.newId()}`,
          agentId: agent.id,
          description: request.description,
          priority: request.priority,
          status: "pending",
          createdAt: this.now(),
        };
        this.tasks.set(task.id, task);
        return this.send(agent, "assignTask", (adapter, context) => adapter.assignTask(agent.id, task.description, task.priority, context), task.id);
      }
      case "pause":
      case "resume": {
        const agent = this.agent(request.agentId);
        if (!agent) return { status: "failed", message: "That agent no longer exists." };
        const capabilities = this.capabilitiesOf(agent);
        const pausing = request.action === "pause";
        if (!(pausing ? capabilities.canPause : capabilities.canResume)) return this.unsupported(agent.id, request.action, capabilities.reason);
        return this.send(agent, request.action, (adapter, context) =>
          pausing ? adapter.pauseAgent(agent.id, context) : adapter.resumeAgent(agent.id, context),
          undefined, pausing && request.loungeId ? { loungeId: request.loungeId } : {},
        );
      }
      case "sendToMeeting": {
        const agents = request.agentIds.flatMap((id) => this.agent(id) ?? []);
        const first = agents[0];
        if (!first || agents.length !== request.agentIds.length) return { status: "failed", message: "One of those agents no longer exists." };
        const unable = agents.find((agent) => !this.capabilitiesOf(agent).canJoinMeeting);
        if (unable) return this.unsupported(unable.id, "joinMeeting", this.capabilitiesOf(unable).reason);
        if (agents.some((agent) => agent.source !== first.source)) {
          return { status: "failed", message: "Those agents are connected through different integrations and cannot be called together." };
        }
        return this.send(first, "joinMeeting", (adapter, context) => adapter.sendToMeeting(agents.map((agent) => agent.id), context));
      }
      case "setPriority": {
        const task = this.tasks.get(request.taskId);
        if (!task) return { status: "failed", message: "That task no longer exists." };
        const command = this.commands.find((candidate) => candidate.taskId === task.id);
        const adapter = this.adapterOf(task.agentId);
        const changed = command && adapter instanceof CommandQueueAdapter && adapter.reprioritize(command.id, request.priority);
        if (!changed) return { status: "failed", message: "The agent already has this task, so its priority can no longer be changed from here." };
        this.tasks.set(task.id, { ...task, priority: request.priority });
        this.changed();
        return { status: "accepted", taskId: task.id };
      }
      case "cancelTask": {
        const task = this.tasks.get(request.taskId);
        if (!task) return { status: "failed", message: "That task no longer exists." };
        const command = this.commands.find((candidate) => candidate.taskId === task.id);
        const adapter = this.adapterOf(task.agentId);
        this.tasks.set(task.id, { ...task, status: "cancelled", completedAt: this.now() });
        const withdrawn = command && adapter instanceof CommandQueueAdapter && adapter.withdraw(command.id);
        if (!withdrawn) {
          this.tasks.set(task.id, task);
          return { status: "failed", message: "The agent already has this task. It cannot be taken back from here." };
        }
        this.changed();
        return { status: "accepted", taskId: task.id };
      }
    }
  }

  /** A status an agent reported for a command. */
  report(commandId: string, status: CommandStatus, message?: string): void {
    this.updateCommand(commandId, status, message);
  }

  /** Keeps user tasks in step with what agents report through ordinary events. */
  handleEvent(event: AgentEvent): void {
    if (["approval.required", "approval.resolved", "session.started", "session.ended", "agent.stopped"].includes(event.type)) {
      for (const command of this.commands) {
        if (command.kind !== "resolveApproval" || command.status !== "requested") continue;
        if (command.requestId === this.options.pendingApproval?.(command.agentId)) continue;
        const adapter = this.adapterOf(command.agentId);
        if (adapter instanceof CommandQueueAdapter) adapter.withdraw(command.id);
      }
    }
    const task = event.taskId === undefined ? undefined : this.tasks.get(event.taskId);
    if (!task || !OPEN_TASK.has(task.status)) return;
    const at = event.timestamp;
    if (event.type === "task.started") this.tasks.set(task.id, { ...task, status: "running", startedAt: task.startedAt ?? at });
    else if (event.type === "task.completed") this.tasks.set(task.id, { ...task, status: "completed", completedAt: at });
    else if (event.type === "task.failed") this.tasks.set(task.id, { ...task, status: "failed", completedAt: at });
    else return;
    this.changed();
  }

  /** Call periodically: capabilities change as agents start and stop listening. */
  refresh(): void {
    if (JSON.stringify(this.getState().capabilities) !== this.lastCapabilities) this.emit();
  }

  private agent(agentId: string): Agent | undefined {
    return this.options.agents().find((agent) => agent.id === agentId);
  }

  private adapterOf(agentId: string): AgentControlAdapter | undefined {
    const agent = this.agent(agentId);
    return agent && this.adapter(agent);
  }

  private adapter(agent: Agent): AgentControlAdapter {
    return this.options.adapterFor?.(agent) ?? this.options.adapters[agent.source];
  }

  private capabilitiesOf(agent: Agent): AgentCapabilities {
    return this.adapter(agent).getCapabilities(agent.id);
  }

  private unsupported(agentId: string, kind: CommandKind, reason = "The integration does not support this."): CommandResult {
    const at = this.now();
    this.record({ id: `cmd-${this.newId()}`, agentId, kind, status: "unsupported", message: reason, createdAt: at, updatedAt: at });
    return { status: "unsupported", message: reason };
  }

  private send(
    agent: Agent,
    kind: CommandKind,
    call: (adapter: AgentControlAdapter, context: CommandContext) => Promise<CommandResult>,
    taskId?: string,
    detail: Pick<AgentCommand, "requestId" | "decision" | "loungeId"> = {},
  ): CommandResult {
    const at = this.now();
    const id = `cmd-${this.newId()}`;
    this.record({ id, agentId: agent.id, kind, ...detail, status: "requested", ...(taskId !== undefined ? { taskId } : {}), createdAt: at, updatedAt: at });

    void call(this.adapter(agent), { commandId: id, ...(taskId !== undefined ? { taskId } : {}) })
      .catch((error: unknown): CommandResult => ({ status: "failed", message: error instanceof Error ? error.message : String(error) }))
      .then((result) => this.updateCommand(id, result.status, result.message));
    return { status: "requested", commandId: id, ...(taskId !== undefined ? { taskId } : {}) };
  }

  private record(command: AgentCommand): void {
    this.commands = [...this.commands, command].slice(-MAX_COMMANDS);
    this.changed();
  }

  private updateCommand(commandId: string, status: CommandStatus, message?: string): void {
    const command = this.commands.find((candidate) => candidate.id === commandId);
    if (!command || command.status === "completed" || command.status === "failed" || (command.status === status && command.message === message)) return;
    const at = this.now();
    this.commands = this.commands.map((candidate) =>
      candidate.id === commandId ? { ...candidate, status, ...(message !== undefined ? { message } : {}), updatedAt: at } : candidate,
    );

    const task = command.taskId === undefined ? undefined : this.tasks.get(command.taskId);
    if (task && OPEN_TASK.has(task.status)) {
      if (status === "accepted") this.tasks.set(task.id, { ...task, status: task.status === "pending" ? "assigned" : task.status });
      else if (status === "running") this.tasks.set(task.id, { ...task, status: "running", startedAt: task.startedAt ?? at });
      else if (status === "completed") this.tasks.set(task.id, { ...task, status: "completed", completedAt: at });
      else if (status === "failed" || status === "unsupported") this.tasks.set(task.id, { ...task, status: "failed", completedAt: at });
    }
    this.changed();
  }

  private changed(): void {
    if (this.tasks.size > MAX_TASKS) {
      for (const [id, task] of this.tasks) {
        if (this.tasks.size <= MAX_TASKS) break;
        if (!OPEN_TASK.has(task.status)) this.tasks.delete(id);
      }
    }
    try {
      this.options.storage.saveUserTasks([...this.tasks.values()]);
    } catch {
      // Losing the task list on disk is not worth interrupting a command for.
    }
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    this.lastCapabilities = JSON.stringify(state.capabilities);
    for (const listener of this.listeners) listener(state);
  }
}
