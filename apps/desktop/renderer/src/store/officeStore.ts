import { create } from "zustand";
import type {
  ActionResult,
  AgentSignal,
  Capsule,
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
import type { RunnerRequest, RunnerSnapshot, RunnerUpdate } from "../../../electron/claudeRunner";
import type { FloorRequest } from "../../../electron/building";
import type { MailboxReply, MailboxRequest, MailboxSnapshot } from "../../../electron/mailbox";
import type { BriefingReply, BriefingRequest, BriefingUpdate } from "../../../electron/briefing";
import type { ConceptRequest, ConceptState } from "../../../electron/characterConcepts";
import type { ActiveConcept } from "../../../electron/ipc/ambient";
import { activeLinks } from "../game/links";
import { replay, type ReplayStatus } from "../game/replay";
import { simulation } from "../game/simulation";
import { transients } from "../game/transients";

declare global {
  interface Window {
    agentOffice?: PreloadApi;
  }
}

export type { ActionResult };

export type PanelTab = "team" | "inspector" | "feed" | "office" | "stats" | "setup";
export type CharacterEditor = { mode: "create" } | { mode: "edit" | "remove"; agent: Agent };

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
  signals: Record<string, AgentSignal>;
  usage: EngineState["usage"];
  worktrees: EngineState["worktrees"];
  unlocked: EngineState["unlocked"];
  interaction: {kind: "agent"; agentId: string} | {kind: "board" | "budget" | "pipeline" | "rack"} | {kind: "bug"; bugId: string} | null;
  locks: EngineState["locks"];
  pipeline: EngineState["pipeline"];
  interior: EngineState["interior"];
  bugs: EngineState["bugs"];
  rack: EngineState["rack"];
  /** Whether the mailbox drawer is showing. */
  mailOpen: boolean;
  /** Whether the daily briefing is showing. */
  briefingOpen: boolean;
  /** The daily briefing as the main process last reported it; `ready` while one waits to be opened. Null until connected. */
  briefing: BriefingUpdate | null;
  /** The GitHub mailbox as the main process last read it; null until the app has connected. */
  mailbox: MailboxSnapshot | null;
  /** The mail the user is about to give to an agent: opens the brief to edit and send. */
  mailAssign: { mailId: string; agentId: string } | null;
  capsule: Capsule | null;
  boost?: { day: string; amount: number };
  hydrated: boolean;
  agents: Agent[];
  /** The floor on show, all floors, and which floor each agent works on. Each floor is one project. */
  floor: number;
  floors: EngineState["floors"];
  agentFloors: Record<string, number>;
  /** The agents of the floor on show: the ones with a desk in `office`. */
  floorAgents: Agent[];
  office: Office | null;
  connections: AgentConnection[];
  sessions: AgentSession[];
  tasks: Task[];
  settings: Settings;
  /** The concept every character is drawn in, and the user's own concepts. */
  concepts: ConceptState;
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
  editor: CharacterEditor | null;
  characterMessage: string | null;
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
  /** The Claude Code sessions the app runs itself, with what was said in them. Null until connected. */
  runner: RunnerSnapshot | null;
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
  /** Starts, stops or inspects a Claude Code session. Returns why it could not, if it could not. */
  runnerAct(request: RunnerRequest): Promise<string | null>;
  /** Shows, adds or removes a floor, or moves an agent to one. Returns why it could not, if it could not. */
  floorAct(request: FloorRequest): Promise<string | null>;
  /** Reads or changes the GitHub mailbox. Returns the reply, or as a string why there is none. */
  mailboxAct(request: MailboxRequest): Promise<MailboxReply | string>;
  /** Reads, writes or saves the daily briefing. Returns the reply, or as a string why there is none. */
  briefingAct(request: BriefingRequest): Promise<BriefingReply | string>;
  /** Chooses, adds or removes a character concept. Returns why it could not, if it could not. */
  conceptAct(request: ConceptRequest): Promise<string | null>;
  dismissNotice(): void;
};

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The agents with a desk in the office on show: the live floor's, or those of the floor a snapshot was taken on. */
export const agentsOnShow = ({ capsule, floorAgents }: Pick<OfficeState, "capsule" | "floorAgents">): Agent[] =>
  // A snapshot from before floors existed shows everyone.
  capsule ? capsule.state.agents.filter((agent) => (capsule.state.agentFloors?.[agent.id] ?? 1) === (capsule.state.floor ?? 1)) : floorAgents;

/** The concept on show. Returns the stored object, so it only changes when the concept does. */
export const activeConcept = ({ active, concepts }: ConceptState): ActiveConcept =>
  active === "claude" ? "claude" : (concepts.find((concept) => concept.id === active) ?? "classic");

export const useOfficeStore = create<OfficeState>((set, get) => {
  const applyState = (update: StateUpdate | EngineState) => {
    const office = "office" in update && update.office !== undefined ? update.office : get().office;
    const { selectedAgentId, connections: previous, hydrated } = get();
    // Only the agents of the floor on show have a desk in this office.
    const floorAgents = update.agents.filter((agent) => (update.agentFloors[agent.id] ?? 1) === update.floor);
    const moved = hydrated && update.floor !== get().floor;
    // Another floor is another office: everyone there is found at their desk.
    if (moved && !get().capsule && !replay.active) simulation.reset();
    // During a replay the simulation derives statuses from the replayed events.
    if (!get().capsule) simulation.sync(office, floorAgents, { statuses: !replay.active });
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
      floor: update.floor,
      floors: update.floors,
      agentFloors: update.agentFloors,
      floorAgents,
      signals: update.signals,
      locks: update.locks,
      pipeline: update.pipeline,
      interior: update.interior,
      bugs: update.bugs,
      rack: update.rack,
      worktrees: update.worktrees,
      unlocked: update.unlocked,
      usage: update.usage,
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
    if (moved) {
      // What was selected downstairs stays downstairs, unless the move was a visit to it.
      const here = get().selectedAgentIds.filter((id) => floorAgents.some((agent) => agent.id === id));
      // A desk's dialog is about an agent wherever it is; the others belong to the floor that was left.
      const interaction = get().interaction;
      set({ selectedAgentIds: here, selectedAgentId: here.at(-1) ?? null, contextMenu: null, interaction: interaction?.kind === "agent" ? interaction : null });
    }
  };

  const applyEvents = (incoming: AgentEvent[]) => {
    const now = Date.now();
    const appliedAt = get().appliedAt;
    const floor = get().floor;
    for (const event of incoming) {
      // Live events keep arriving in the feed during a replay but do not disturb it,
      // and what happens on another floor is not acted out on this one.
      if (!replay.active && (event.floorNumber ?? 1) === floor) {
        simulation.handleEvent(event);
        transients.play(event);
      }
      appliedAt.set(event.id, now);
    }
    if (appliedAt.size > MAX_FEED_EVENTS) {
      for (const id of [...appliedAt.keys()].slice(0, appliedAt.size - MAX_FEED_EVENTS)) appliedAt.delete(id);
    }
    set({ events: [...get().events, ...incoming].slice(-MAX_FEED_EVENTS) });
  };

  replay.onStatus((status) => set({ replay: status }));

  const applyRunner = ({ agentId, session, entries, reset }: RunnerUpdate) => {
    const runner = get().runner;
    if (!runner) return;
    const sessions = { ...runner.sessions };
    const transcripts = { ...runner.transcripts };
    if (session) sessions[agentId] = session;
    else delete sessions[agentId];
    const kept = reset ? [] : (transcripts[agentId] ?? []);
    // The full state fetched earlier may already contain the first of these.
    const last = kept.at(-1)?.seq ?? 0;
    transcripts[agentId] = [...kept, ...entries.filter((entry) => entry.seq > last)].slice(-300);
    set({ runner: { ...runner, sessions, transcripts } });
  };

  return {
    hydrated: false,
    signals: {},
    locks: [],
    pipeline: null,
    interior: null,
    bugs: [],
    rack: { isTrainingOrBenchmarking: false },
    mailOpen: false,
    briefingOpen: false,
    briefing: null,
    mailbox: null,
    mailAssign: null,
    usage: { day: "", totals: {} },
    worktrees: [],
    unlocked: [],
    interaction: null,
    capsule: null,
    agents: [],
    floor: 1,
    floors: [],
    agentFloors: {},
    floorAgents: [],
    office: null,
    connections: [],
    sessions: [],
    tasks: [],
    settings: DEFAULT_SETTINGS,
    concepts: { active: "classic", concepts: [] },
    layoutIssues: [],
    events: [],
    appliedAt: new Map(),
    selectedAgentId: null,
    selectedAgentIds: [],
    contextMenu: null,
    editor: null,
    characterMessage: null,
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
    runner: null,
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
        // First, so the office never shows the wrong characters. It works without this file too.
        await get().conceptAct({ action: "load" }).then((problem) => problem && set({ notice: problem }));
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
        api.onRunner(applyRunner);
        set({ runner: await api.runner({ action: "status" }) });
        api.onMailbox((mailbox) => set({ mailbox }));
        const { status, items } = await api.mailbox({ action: "status" });
        set({ mailbox: { status, items } });
        api.onBriefing((briefing) => set({ briefing }));
        set({ briefing: await api.briefing({ action: "status" }) });
      } catch (error) {
        set({ notice: describe(error) });
      } finally {
        set({ hydrated: true });
      }
    },

    async run(command) {
      if (get().replay) return { ok: false, errors: ["Return to live before editing the office."] };
      const api = window.agentOffice;
      if (!api) return { ok: false, errors: [NO_SHELL] };
      try {
        return await api.command(command);
      } catch (error) {
        return { ok: false, errors: [describe(error)] };
      }
    },

    async conceptAct(request) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      try {
        set({ concepts: await api.concepts(request) });
        return null;
      } catch (error) {
        // Electron puts its own words in front of what the main process said.
        return describe(error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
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
        const stored = await api.queryEvents({
          ...(rangeMs === null ? {} : { since: Date.now() - rangeMs }),
          order: "asc",
          limit: MAX_REPLAY_EVENTS,
        });
        // A replay shows the floor on show; what happened on the others is replayed there.
        const history = stored.filter((event) => (event.floorNumber ?? 1) === get().floor);
        if (history.length === 0) return "There are no stored events in that period.";
        get().setBuild({ active: false });
        if (get().capsule) get().stopReplay();
        replay.start(history);
        return null;
      } catch (error) {
        return describe(error);
      }
    },

    stopReplay() {
      replay.stop();
      set({ capsule: null });
      // Back to the present: everyone at their desk, showing their live status.
      simulation.reset();
      simulation.sync(get().office, get().floorAgents);
    },

    async floorAct(request) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      if (get().replay) return "Return to live before changing floors.";
      try {
        await api.floor(request);
        return null;
      } catch (error) {
        return describe(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
      }
    },

    selectAgent(agentId, additive = false) {
      if (agentId === null) {
        if (!additive) set({ selectedAgentId: null, selectedAgentIds: [] });
        return;
      }
      // An agent on another floor is visited there.
      const floor = get().agentFloors[agentId] ?? 1;
      if (floor !== get().floor && !get().replay) void get().floorAct({ action: "view", floor });
      if (!additive) {
        set({ selectedAgentId: agentId, selectedAgentIds: [agentId] });
        return;
      }
      const current = get().selectedAgentIds;
      const next = current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId];
      set({ selectedAgentIds: next, selectedAgentId: next.at(-1) ?? null });
    },

    openTab(tab, feedAgent) {
      if (get().replay && tab !== "feed") return;
      set(feedAgent === undefined ? { tab } : { tab, feedAgent });
    },

    async sendControl(request) {
      if (get().replay) return { status: "unsupported", message: "Return to live before issuing commands." };
      const api = window.agentOffice;
      if (!api) return { status: "failed", message: NO_SHELL };
      try {
        return await api.control(request);
      } catch (error) {
        return { status: "failed", message: describe(error) };
      }
    },

    async runnerAct(request) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      if (get().replay && request.action !== "status") return "Return to live before running Claude Code.";
      try {
        set({ runner: await api.runner(request) });
        return null;
      } catch (error) {
        return describe(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
      }
    },

    async mailboxAct(request) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      if (get().replay && request.action === "assign") return "Return to live before assigning mail.";
      try {
        const reply = await api.mailbox(request);
        set({ mailbox: { status: reply.status, items: reply.items } });
        return reply;
      } catch (error) {
        return describe(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
      }
    },

    async briefingAct(request) {
      const api = window.agentOffice;
      if (!api) return NO_SHELL;
      try {
        const reply = await api.briefing(request);
        const { saved: _saved, ...briefing } = reply;
        set({ briefing });
        return reply;
      } catch (error) {
        return describe(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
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
