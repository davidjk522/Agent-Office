import { create } from "zustand";
import type {
  ActionResult,
  AgentTimeMetrics,
  ControlState,
  EngineCommand,
  EngineState,
  Issue,
  OfficeEnvironment,
  StatsReport,
  WeatherState,
  WorkloadSample,
} from "@agent-office/core";
import {
  DEFAULT_SETTINGS,
  type Agent,
  type AgentConnection,
  type AgentEvent,
  type AgentSession,
  type AgentWorkload,
  type CommandResult,
  type FurnitureRotation,
  type FurnitureType,
  type Office,
  type RoomCategory,
  type Settings,
  type Task,
} from "@agent-office/shared";
import type {
  ClaudeStatus,
  IntegrationCommand,
  MockCommand,
  PreloadApi,
  ServerStatus,
  StateUpdate,
} from "../../../electron/ipc/channels";
import { activeLinks } from "../game/links";
import { replay, type ReplayStatus } from "../game/replay";
import { simulation } from "../game/simulation";

declare global {
  interface Window {
    agentOffice?: PreloadApi;
  }
}

export type { ActionResult };

export type PanelTab = "team" | "inspector" | "feed" | "office" | "stats" | "setup";

export type BuildTool = "select" | "place" | "room" | "delete";

/** Build mode: the active tool, what it would place, and what is selected. */
export type BuildState = {
  active: boolean;
  tool: BuildTool;
  furnitureType: FurnitureType;
  rotation: FurnitureRotation;
  roomCategory: RoomCategory;
  selection: { kind: "furniture" | "room"; id: string } | null;
  /** Why the last build action was refused, if it was. */
  message: string | null;
};

/** Events kept in the window for the feed; the full history stays in the database. */
const MAX_FEED_EVENTS = 1000;
const MAX_REPLAY_EVENTS = 20_000;
const NO_SHELL = "Agent Office has to run inside its desktop app; this page has no connection to it.";

type OfficeState = {
  hydrated: boolean;
  agents: Agent[];
  office: Office | null;
  connections: AgentConnection[];
  sessions: AgentSession[];
  tasks: Task[];
  settings: Settings;
  layoutIssues: Issue[];
  /** Most recent events, oldest first. */
  events: AgentEvent[];
  /** When each recent event reached the simulation; used to measure display latency. */
  appliedAt: Map<string, number>;
  /** The agent shown in the inspector: the one selected last. */
  selectedAgentId: string | null;
  /** Every selected character; move orders apply to all of them. */
  selectedAgentIds: string[];
  /** The agent whose right-click menu is open, and where on screen. */
  contextMenu: { agentId: string; x: number; y: number } | null;
  /** Draw runtime interactions (delegation, messages, collaboration) between characters. */
  showLinks: boolean;
  /** Draw the organizational hierarchy between desks. */
  showHierarchy: boolean;
  /** Each agent's activity-based workload, by agent id. */
  workloads: ReadonlyMap<string, AgentWorkload>;
  /** Draw workload bars above the characters. */
  showWorkload: boolean;
  /** How each agent's observed time divides into work, waiting and idle. */
  timeMetrics: ReadonlyMap<string, AgentTimeMetrics>;
  /** The weather as the main process last fetched it; null until the app has connected. */
  weather: WeatherState | null;
  /** Clock, weather, lighting and activity level combined; what the office's surroundings are drawn from. */
  environment: OfficeEnvironment | null;
  build: BuildState;
  /** User tasks, commands and what each agent's integration can do. */
  control: ControlState;
  /** The side panel tab that is showing. */
  tab: PanelTab;
  /** The agent the feed is filtered to; "" shows all. */
  feedAgent: string;
  /** Set while a recorded history is replayed instead of live activity. */
  replay: ReplayStatus | null;
  mockRunning: boolean;
  server: ServerStatus | null;
  /** A message for the user about something that went wrong outside their control. */
  notice: string | null;

  hydrate(): Promise<void>;
  run(command: EngineCommand): Promise<ActionResult>;
  mock(command: MockCommand): Promise<void>;
  claude(action: IntegrationCommand["action"]): Promise<ClaudeStatus | null>;
  loadStats(): Promise<StatsReport | null>;
  loadWorkloadHistory(agentId: string): Promise<WorkloadSample[]>;
  /** Fetches the weather now instead of waiting for the next scheduled refresh. */
  refreshWeather(): Promise<void>;
  /** Replays stored events from the last `rangeMs` (everything when null). Returns a message when there is nothing to replay. */
  startReplay(rangeMs: number | null): Promise<string | null>;
  stopReplay(): void;
  /** Selects one agent, or with `additive` adds it to (or removes it from) the selection. */
  selectAgent(agentId: string | null, additive?: boolean): void;
  selectAgents(agentIds: string[]): void;
  setBuild(change: Partial<BuildState>): void;
  /** Shows a side panel tab, optionally with the feed filtered to one agent. */
  openTab(tab: PanelTab, feedAgent?: string): void;
  /** Sends a command for an agent. Resolves once it is sent; the outcome arrives in `control`. */
  sendControl(request: Record<string, unknown> & { action: string }): Promise<CommandResult>;
  dismissNotice(): void;
};

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const useOfficeStore = create<OfficeState>((set, get) => {
  const applyState = (update: StateUpdate | EngineState) => {
    const office = "office" in update && update.office !== undefined ? update.office : get().office;
    const { selectedAgentId, connections: previous, hydrated } = get();
    // During a replay the simulation derives statuses from the replayed events.
    simulation.sync(office, update.agents, { statuses: !replay.active });
    if (hydrated && !replay.active) {
      // A connection that just saw another interaction is shown as a live link.
      const before = new Map(previous.map((connection) => [connection.id, connection.interactionCount ?? 0]));
      for (const connection of update.connections) {
        if (connection.type === "reports_to" || (connection.interactionCount ?? 0) <= (before.get(connection.id) ?? 0)) continue;
        activeLinks.add(connection.fromAgentId, connection.toAgentId, connection.type);
      }
    }
    set({
      agents: update.agents,
      office,
      connections: update.connections,
      sessions: update.sessions,
      tasks: update.tasks,
      settings: update.settings,
      workloads: new Map(update.workloads.map((workload) => [workload.agentId, workload])),
      timeMetrics: new Map(update.timeMetrics.map((metrics) => [metrics.agentId, metrics])),
      layoutIssues: update.layoutIssues,
      selectedAgentId: update.agents.some((agent) => agent.id === selectedAgentId) ? selectedAgentId : null,
      selectedAgentIds: get().selectedAgentIds.filter((id) => update.agents.some((agent) => agent.id === id)),
    });
  };

  const applyEvents = (incoming: AgentEvent[]) => {
    const now = Date.now();
    const appliedAt = get().appliedAt;
    for (const event of incoming) {
      // Live events keep arriving in the feed during a replay but do not disturb it.
      if (!replay.active) simulation.handleEvent(event);
      appliedAt.set(event.id, now);
    }
    if (appliedAt.size > MAX_FEED_EVENTS) {
      for (const id of [...appliedAt.keys()].slice(0, appliedAt.size - MAX_FEED_EVENTS)) appliedAt.delete(id);
    }
    set({ events: [...get().events, ...incoming].slice(-MAX_FEED_EVENTS) });
  };

  replay.onStatus((status) => set({ replay: status }));

  return {
    hydrated: false,
    agents: [],
    office: null,
    connections: [],
    sessions: [],
    tasks: [],
    settings: DEFAULT_SETTINGS,
    layoutIssues: [],
    events: [],
    appliedAt: new Map(),
    selectedAgentId: null,
    selectedAgentIds: [],
    contextMenu: null,
    showLinks: true,
    showHierarchy: false,
    workloads: new Map(),
    showWorkload: true,
    timeMetrics: new Map(),
    weather: null,
    environment: null,
    build: { active: false, tool: "select", furnitureType: "plant", rotation: 0, roomCategory: "general", selection: null, message: null },
    replay: null,
    control: { tasks: [], commands: [], capabilities: {} },
    tab: "team",
    feedAgent: "",
    mockRunning: false,
    server: null,
    notice: null,

    async hydrate() {
      if (get().hydrated) return;
      const api = window.agentOffice;
      if (!api) {
        set({ hydrated: true, notice: NO_SHELL });
        return;
      }
      try {
        api.onState(applyState);
        api.onEvents(applyEvents);
        api.onNotice((notice) => set({ notice }));
        api.onControl((control) => set({ control }));
        api.onWeather((weather) => set({ weather }));
        const initial = await api.init();
        applyState(initial.state);
        set({
          events: initial.recentEvents,
          mockRunning: initial.mock.running,
          control: initial.control,
          weather: initial.weather,
          server: initial.server,
          notice: initial.notice,
        });
      } catch (error) {
        set({ notice: describe(error) });
      } finally {
        set({ hydrated: true });
      }
    },

    async run(command) {
      const api = window.agentOffice;
      if (!api) return { ok: false, errors: [NO_SHELL] };
      try {
        return await api.command(command);
      } catch (error) {
        return { ok: false, errors: [describe(error)] };
      }
    },

    async mock(command) {
      const status = await window.agentOffice?.mock(command);
      if (status) set({ mockRunning: status.running });
    },

    async claude(action) {
      try {
        return (await window.agentOffice?.claude({ action })) ?? null;
      } catch (error) {
        set({ notice: describe(error) });
        return null;
      }
    },

    async loadStats() {
      try {
        return (await window.agentOffice?.stats()) ?? null;
      } catch (error) {
        set({ notice: describe(error) });
        return null;
      }
    },

    async refreshWeather() {
      try {
        const weather = await window.agentOffice?.refreshWeather();
        if (weather) set({ weather });
      } catch (error) {
        set({ notice: describe(error) });
      }
    },

    async loadWorkloadHistory(agentId) {
      try {
        return (await window.agentOffice?.workloadHistory(agentId)) ?? [];
      } catch {
        return [];
      }
    },

    async startReplay(rangeMs) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      try {
        const history = await api.queryEvents({
          ...(rangeMs === null ? {} : { since: Date.now() - rangeMs }),
          order: "asc",
          limit: MAX_REPLAY_EVENTS,
        });
        if (history.length === 0) return "There are no stored events in that period.";
        get().setBuild({ active: false });
        replay.start(history);
        return null;
      } catch (error) {
        return describe(error);
      }
    },

    stopReplay() {
      replay.stop();
      // Back to the present: everyone at their desk, showing their live status.
      simulation.reset();
      simulation.sync(get().office, get().agents);
    },

    selectAgent(agentId, additive = false) {
      if (agentId === null) {
        if (!additive) set({ selectedAgentId: null, selectedAgentIds: [] });
        return;
      }
      if (!additive) {
        set({ selectedAgentId: agentId, selectedAgentIds: [agentId] });
        return;
      }
      const current = get().selectedAgentIds;
      const next = current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId];
      set({ selectedAgentIds: next, selectedAgentId: next.at(-1) ?? null });
    },

    openTab(tab, feedAgent) {
      set(feedAgent === undefined ? { tab } : { tab, feedAgent });
    },

    async sendControl(request) {
      const api = window.agentOffice;
      if (!api) return { status: "failed", message: NO_SHELL };
      try {
        return await api.control(request);
      } catch (error) {
        return { status: "failed", message: describe(error) };
      }
    },

    setBuild(change) {
      set({ build: { ...get().build, ...change } });
    },

    selectAgents(agentIds) {
      set({ selectedAgentIds: agentIds, selectedAgentId: agentIds.at(-1) ?? null });
    },

    dismissNotice() {
      set({ notice: null });
    },
  };
});
