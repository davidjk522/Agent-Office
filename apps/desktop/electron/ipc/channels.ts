import type {
  ActionResult,
  ControlState,
  EngineCommand,
  EngineState,
  MockTrigger,
  StatsReport,
  WeatherState,
  WorkloadSample,
} from "@agent-office/core";
import type { HookStatus } from "@agent-office/adapters/claude-code/installer";
import type { AgentEvent, CommandResult, EventQuery, Office } from "@agent-office/shared";
import type { CharacterChange, InstructionLink, Job } from "../instructions";
import type { ProjectRequest } from "../projectBridge";
import type { FloorRequest } from "../building";
import type { RunnerRequest, RunnerSnapshot, RunnerUpdate } from "../claudeRunner";
import type { MailboxReply, MailboxRequest, MailboxSnapshot } from "../mailbox";
import type { ConceptRequest, ConceptState } from "../characterConcepts";
import type { BriefingReply, BriefingRequest, BriefingUpdate } from "../briefing";
import type { Capsule } from "@agent-office/core";
import type { AmbientApi } from "./ambient";

export const CHANNELS = {
  ambientWidget: "ambient:widget",
  ambientReady: "ambient:ready",
  ambientHitTest: "ambient:hit-test",
  ambientOpen: "ambient:open",
  ambientMonitor: "ambient:monitor",
  ambientQuiet: "ambient:quiet",
  init: "office:init",
  command: "office:command",
  characterChange: "office:character-change",
  instructionLink: "office:instruction-link",
  project: "office:project",
  capsule: "office:capsule",
  pickProject: "office:pick-project",
  draft: "office:instruction-draft",
  queryEvents: "office:query-events",
  mock: "office:mock",
  claude: "office:claude",
  floor: "office:floor",
  runner: "office:runner",
  runnerUpdate: "office:runner-update",
  mailbox: "office:mailbox",
  mailboxUpdate: "office:mailbox-update",
  briefing: "office:briefing",
  briefingUpdate: "office:briefing-update",
  concepts: "office:concepts",
  stats: "office:stats",
  control: "office:control",
  workloadHistory: "office:workload-history",
  weather: "office:weather",
  refreshWeather: "office:refresh-weather",
  controlState: "office:control-state",
  state: "office:state",
  events: "office:events",
  notice: "office:notice",
} as const;

/** A state push. `office` is only included when the layout changed since the last push. */
export type StateUpdate = Omit<EngineState, "office"> & { office?: Office | null };

export type MockStatus = { running: boolean };
export type MockCommand =
  | { action: "start" }
  | { action: "stop" }
  | { action: "trigger"; trigger: MockTrigger; agentId: string };

export type ServerStatus = {
  running: boolean;
  port: number | null;
  error: string | null;
  /** File that tells hook scripts and extensions how to reach the server. */
  connectionFile: string;
};

export type ClaudeStatus = HookStatus & { message?: string };
export type IntegrationCommand = { action: "status" | "install" | "uninstall" };

export type InitialState = {
  state: EngineState;
  /** The latest stored events, oldest first. */
  recentEvents: AgentEvent[];
  mock: MockStatus;
  control: ControlState;
  weather: WeatherState;
  server: ServerStatus;
  notice: string | null;
};

/** The API the preload script exposes to the renderer as `window.agentOffice`. */
export type PreloadApi = {
  ambient: AmbientApi;
  init(): Promise<InitialState>;
  command(command: EngineCommand): Promise<ActionResult>;
  characterChange(change: CharacterChange): Promise<ActionResult>;
  instructionLink(id: string): Promise<InstructionLink | null>;
  project(request: ProjectRequest): Promise<{ root: string; board?: string; check?: { command: string; cwd: string; running: boolean } }>;
  capsule(timestamp: number, commit?: string): Promise<Capsule | null>;
  pickProject(): Promise<string | null>;
  draft(job: Job): Promise<{ model: string; body: string }>;
  queryEvents(query: EventQuery): Promise<AgentEvent[]>;
  mock(command: MockCommand): Promise<MockStatus>;
  claude(command: IntegrationCommand): Promise<ClaudeStatus>;
  /** Shows, adds or removes a floor (one per project), or moves an agent to one. The new state follows as a state update. */
  floor(request: FloorRequest): Promise<void>;
  /** Starts, stops and inspects the Claude Code sessions the app runs itself. */
  runner(request: RunnerRequest): Promise<RunnerSnapshot>;
  onRunner(listener: (update: RunnerUpdate) => void): () => void;
  /** Reads the GitHub mailbox, marks mail as read, drafts a brief or gives an item to an agent. */
  mailbox(request: MailboxRequest): Promise<MailboxReply>;
  onMailbox(listener: (snapshot: MailboxSnapshot) => void): () => void;
  /** Reads the daily briefing, writes it now, or saves it to DAILY_LOG.md in the connected project. */
  briefing(request: BriefingRequest): Promise<BriefingReply>;
  onBriefing(listener: (update: BriefingUpdate) => void): () => void;
  /** Reads, chooses, adds or removes the concept every character is drawn in. */
  concepts(request: ConceptRequest): Promise<ConceptState>;
  stats(): Promise<StatsReport>;
  /** Issues a command to an agent. Resolves when it has been sent, not when it is done. */
  control(request: unknown): Promise<CommandResult>;
  onControl(listener: (state: ControlState) => void): () => void;
  /** Stored workload samples of one agent, oldest first. */
  workloadHistory(agentId: string): Promise<WorkloadSample[]>;
  onWeather(listener: (state: WeatherState) => void): () => void;
  /** Fetches the weather now instead of waiting for the next scheduled refresh. */
  refreshWeather(): Promise<WeatherState>;
  onState(listener: (update: StateUpdate) => void): () => void;
  onEvents(listener: (events: AgentEvent[]) => void): () => void;
  onNotice(listener: (message: string) => void): () => void;
};
