import type { ActionResult, EngineCommand, EngineState, MockTrigger } from "@agent-office/core";
import type { AgentEvent, EventQuery, Office } from "@agent-office/shared";

export const CHANNELS = {
  init: "office:init",
  command: "office:command",
  queryEvents: "office:query-events",
  mock: "office:mock",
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

export type InitialState = {
  state: EngineState;
  /** The latest stored events, oldest first. */
  recentEvents: AgentEvent[];
  mock: MockStatus;
  notice: string | null;
};

/** The API the preload script exposes to the renderer as `window.agentOffice`. */
export type PreloadApi = {
  init(): Promise<InitialState>;
  command(command: EngineCommand): Promise<ActionResult>;
  queryEvents(query: EventQuery): Promise<AgentEvent[]>;
  mock(command: MockCommand): Promise<MockStatus>;
  onState(listener: (update: StateUpdate) => void): () => void;
  onEvents(listener: (events: AgentEvent[]) => void): () => void;
  onNotice(listener: (message: string) => void): () => void;
};
