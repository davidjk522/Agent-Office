import {
  AgentControl,
  CommandQueueAdapter,
  EventGateway,
  ObserveOnlyControlAdapter,
  WeatherService,
  type ControlState,
  type WeatherProvider,
  type WeatherState,
  MOCK_TRIGGERS,
  MockGenerator,
  OfficeEngine,
  type EngineStorage,
  type MockTrigger,
} from "@agent-office/core";
import type { AgentEvent, EventAdapter, Office } from "@agent-office/shared";
import type { ServerBackend } from "@agent-office/local-event-server";
import type { InitialState, MockCommand, MockStatus, ServerStatus, StateUpdate } from "./ipc/channels";

export type HostListener = {
  state(update: StateUpdate): void;
  events(events: AgentEvent[]): void;
  notice(message: string): void;
  control(state: ControlState): void;
  weather(state: WeatherState): void;
};

const PUSH_INTERVAL_MS = 30;
/** Used when no weather provider is given: there is simply no weather to report. */
const OFFLINE_WEATHER: WeatherProvider = {
  name: "none",
  attribution: "",
  getCurrentWeather: () => Promise.reject(new Error("No weather provider is configured.")),
};
const MOCK_INTERVAL_MS = 650;
const RECENT_EVENTS = 300;

/**
 * Runs the engine for the desktop app: wires the event gateway, batches pushes to the window,
 * and drives the mock generator. It has no Electron dependency.
 */
export class OfficeHost {
  readonly engine: OfficeEngine;
  readonly gateway: EventGateway;
  readonly control: AgentControl;
  private readonly commandQueue = new CommandQueueAdapter();
  /** Agents whose Claude Code session this app runs, and those sessions' ids. */
  readonly managedAgents = new Set<string>();
  readonly managedSessions = new Set<string>();
  private controlChanged = false;
  readonly weather: WeatherService;
  private weatherConfig = "";
  private readonly mock = new MockGenerator(Date.now());
  private mockTimer: ReturnType<typeof setInterval> | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingEvents: AgentEvent[] = [];
  private stateChanged = false;
  private sentOffice: Office | null | undefined;
  private listener: HostListener | null = null;
  private notice: string | null = null;

  constructor(
    storage: EngineStorage,
    adapters: readonly EventAdapter[],
    startupNotice: string | null = null,
    /** Where real weather comes from. Without one, the weather is always unknown. */
    weatherProvider: WeatherProvider = OFFLINE_WEATHER,
  ) {
    this.notice = startupNotice;
    this.engine = new OfficeEngine(storage);
    this.gateway = new EventGateway(this.engine, adapters);
    try {
      this.engine.load();
    } catch (error) {
      this.notice = `The saved office could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }

    // Which integration can be controlled, and how. Claude Code hooks only report; they give
    // Agent Office no way to send a session anything.
    this.control = new AgentControl({
      adapters: {
        "claude-code": new ObserveOnlyControlAdapter(
          "Claude Code is connected through hooks, which are one-way: Agent Office can watch a session but cannot send it instructions.",
        ),
        copilot: this.commandQueue,
        custom: this.commandQueue,
      },
      agents: () => this.engine.getState().agents,
      // A session the app runs itself takes commands through the queue, whatever the agent's source.
      adapterFor: (agent) => (this.managedAgents.has(agent.id) ? this.commandQueue : undefined),
      pendingApproval: (id) => {
        const pending = this.engine.getState().signals[id]?.approval;
        return pending?.type === "approval.required" && typeof pending.payload.requestId === "string" ? pending.payload.requestId : undefined;
      },
      storage,
    });
    this.commandQueue.onReport = (commandId, status, message) => this.control.report(commandId, status, message);
    this.engine.onEvent((event) => this.control.handleEvent(event));
    let seen = new Map<string, string>();
    this.control.onChange((state) => {
      const previous = seen;
      seen = new Map(state.commands.map((c) => [c.id, c.status]));
      for (const c of state.commands) {
        if (previous.get(c.id) === c.status) continue;
        const type = c.status === "requested" ? "command.requested" : c.status !== "completed" ? null :
          c.kind === "pause" ? "agent.paused" : c.kind === "resume" ? "agent.resumed" :
          c.kind === "resolveApproval" ? "approval.resolved" : null;
        if (type && this.engine.getState().agents.some((a) => a.id === c.agentId)) {
          this.engine.ingest({ id: `${c.id}:${c.status}`, type, timestamp: c.updatedAt, agentId: c.agentId,
            source: "custom", sourceSessionId: "office", confidence: "observed",
            payload: { kind: c.kind, requestId: c.requestId, decision: c.decision, loungeId: c.loungeId } });
        }
      }
      // Tasks the user assigned that have not started count as pending work.
      const agents = this.engine.getState().agents;
      this.engine.setAssignedPending(new Map(agents.map((agent) => [agent.id, this.control.pendingTaskCount(agent.id)])));
      this.controlChanged = true;
      this.schedulePush();
    });

    // Weather is fetched here, away from the window, and only when the user has set a place.
    this.weather = new WeatherService({
      provider: weatherProvider,
      cache: { load: () => storage.loadCache("weather"), save: (value) => storage.saveCache("weather", value) },
    });
    this.weather.onChange((state) => this.listener?.weather(state));
    this.configureWeather();

    this.engine.onState(() => {
      this.configureWeather();
      this.stateChanged = true;
      this.schedulePush();
    });
    this.engine.onEvent((event) => {
      this.pendingEvents.push(event);
      this.schedulePush();
    });
    this.engine.onError((message) => {
      this.notice = message;
      this.listener?.notice(message);
    });
  }

  /** Everything a window needs when it opens. Also starts pushing updates to `listener`. */
  connect(listener: HostListener, server: ServerStatus): InitialState {
    this.listener = listener;
    const state = this.engine.getState();
    this.sentOffice = state.office;
    return {
      state,
      recentEvents: this.engine.queryEvents({ order: "desc", limit: RECENT_EVENTS }).reverse(),
      mock: this.mockStatus(),
      control: this.control.getState(),
      weather: this.weather.getState(),
      server,
      notice: this.notice,
    };
  }

  /** The engine as the local event server sees it. */
  backend(): ServerBackend {
    const { engine, gateway } = this;
    return {
      // A session the app runs reports through its own output; its hooks would show it twice.
      ingest: (source, body) =>
        source === "claude-code" && this.managedSessions.has(String((body as { session_id?: unknown } | null)?.session_id))
          ? { ok: true, accepted: 0, duplicates: 0, eventIds: [] }
          : gateway.ingest(source, body),
      listAgents: () => engine.getState().agents,
      registerAgent: (input) => engine.registerAgent(input),
      removeAgent: (agentId) =>
        engine.getState().agents.some((agent) => agent.id === agentId) &&
        engine.execute({ type: "removeAgent", agentId }).ok,
      getOffice: () => engine.getState().office,
      eventsSince: (since, limit) => engine.queryEvents({ since, limit, order: "asc" }),
      onEvent: (listener) => engine.onEvent(listener),
      pollCommands: (agentId, supports) => {
        if (!engine.getState().agents.some((agent) => agent.id === agentId)) return null;
        const commands = this.commandQueue.poll(agentId, supports);
        // A first poll is how an agent announces that it accepts commands.
        this.control.refresh();
        return commands;
      },
      reportCommand: (commandId, status, message) => this.commandQueue.report(commandId, status, message),
    };
  }

  /** Periodic housekeeping: commands nobody picked up fail, and silent agents stop counting as listening. */
  tick(): void {
    this.commandQueue.expire();
    this.control.refresh();
    this.engine.sampleWorkload();
  }

  disconnect(): void {
    this.listener = null;
  }

  mockControl(raw: unknown): MockStatus {
    const command = raw as Partial<MockCommand> | null;
    if (command?.action === "start" && !this.mockTimer) {
      this.mockTimer = setInterval(() => this.emitMock(this.mock.next(this.engine.getState().agents, Date.now())), MOCK_INTERVAL_MS);
    } else if (command?.action === "stop") {
      this.stopMock();
    } else if (
      command?.action === "trigger" &&
      typeof command.agentId === "string" &&
      (MOCK_TRIGGERS as readonly string[]).includes(String(command.trigger))
    ) {
      const { agents } = this.engine.getState();
      if (agents.some((agent) => agent.id === command.agentId)) {
        this.emitMock(this.mock.trigger(command.trigger as MockTrigger, command.agentId, agents, Date.now()));
      }
    }
    return this.mockStatus();
  }

  private configureWeather(): void {
    const { weatherEnabled, location, refreshMinutes } = this.engine.getState().settings.environment;
    const config = JSON.stringify([weatherEnabled, location, refreshMinutes]);
    if (config === this.weatherConfig) return;
    this.weatherConfig = config;
    void this.weather.configure({ enabled: weatherEnabled, location, refreshMinutes });
  }

  dispose(): void {
    this.weather.dispose();
    this.stopMock();
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = null;
    this.listener = null;
    this.engine.flush();
  }

  private emitMock(events: readonly unknown[]): void {
    if (events.length > 0) this.gateway.ingest("custom", events);
  }

  private stopMock(): void {
    if (this.mockTimer) clearInterval(this.mockTimer);
    this.mockTimer = null;
  }

  private mockStatus(): MockStatus {
    return { running: this.mockTimer !== null };
  }

  private schedulePush(): void {
    if (this.pushTimer || !this.listener) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      const listener = this.listener;
      if (!listener) return;
      // State goes first so the window knows about new agents before their events arrive.
      if (this.stateChanged) {
        this.stateChanged = false;
        const { office, ...rest } = this.engine.getState();
        const update: StateUpdate = office === this.sentOffice ? rest : { ...rest, office };
        this.sentOffice = office;
        listener.state(update);
      }
      if (this.pendingEvents.length > 0) listener.events(this.pendingEvents.splice(0));
      if (this.controlChanged) {
        this.controlChanged = false;
        listener.control(this.control.getState());
      }
    }, PUSH_INTERVAL_MS);
  }
}
