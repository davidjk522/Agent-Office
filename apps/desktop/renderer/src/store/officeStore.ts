import { create } from "zustand";
import {
  buildAgent,
  generateOffice,
  hasErrors,
  parseAgentConfig,
  parseAgentInput,
  removeAgent as removeAgentFrom,
  validateAgentRelationships,
  type Issue,
} from "@agent-office/core";
import type { Agent, AgentInput, CharacterState, Office } from "@agent-office/shared";
import { createBridge } from "../bridge";

export type ActionResult = { ok: true } | { ok: false; errors: string[] };

type OfficeState = {
  hydrated: boolean;
  agents: Agent[];
  office: Office | null;
  characters: CharacterState[];
  selectedAgentId: string | null;
  /** Problems found in the generated layout; empty for a healthy office. */
  layoutIssues: Issue[];
  /** A message for the user about something that went wrong outside their control. */
  notice: string | null;

  hydrate(): Promise<void>;
  /** Replaces the team with an imported configuration. */
  importConfig(raw: unknown): ActionResult;
  /** Adds an agent, or updates the one whose id is `originalId`. */
  saveAgent(input: AgentInput, originalId?: string): ActionResult;
  removeAgent(agentId: string): ActionResult;
  /** Lays the whole office out again; only locked rooms keep their place. */
  regenerateOffice(): ActionResult;
  setRoomLocked(roomId: string, locked: boolean): void;
  selectAgent(agentId: string | null): void;
  dismissNotice(): void;
};

const bridge = createBridge();
const fail = (issues: readonly Issue[]): ActionResult => ({
  ok: false,
  errors: issues.filter((issue) => issue.severity === "error").map((issue) => issue.message),
});
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const useOfficeStore = create<OfficeState>((set, get) => {
  const persist = () => {
    const { agents, office, characters } = get();
    if (!office) return;
    bridge.saveState({ agents, office, characters }).catch((error: unknown) => {
      set({ notice: `Your changes could not be saved: ${describe(error)}` });
    });
  };

  const commit = (agents: Agent[], mode: "incremental" | "fresh"): ActionResult => {
    const issues = validateAgentRelationships(agents);
    if (hasErrors(issues)) return fail(issues);

    const previous = get().office ?? undefined;
    const result = generateOffice(agents, { mode, ...(previous ? { previous } : {}) });
    const { selectedAgentId } = get();
    set({
      agents,
      office: result.office,
      characters: result.characters,
      layoutIssues: result.issues,
      selectedAgentId: agents.some((agent) => agent.id === selectedAgentId) ? selectedAgentId : null,
    });
    persist();
    return { ok: true };
  };

  return {
    hydrated: false,
    agents: [],
    office: null,
    characters: [],
    selectedAgentId: null,
    layoutIssues: [],
    notice: null,

    async hydrate() {
      if (get().hydrated) return;
      try {
        const snapshot = await bridge.loadState();
        if (snapshot) set({ agents: snapshot.agents, office: snapshot.office, characters: snapshot.characters });
      } catch (error) {
        set({ notice: describe(error) });
      } finally {
        set({ hydrated: true });
      }
    },

    importConfig(raw) {
      const parsed = parseAgentConfig(raw, { now: Date.now(), existing: get().agents });
      return parsed.ok ? commit(parsed.value, "incremental") : fail(parsed.issues);
    },

    saveAgent(input, originalId) {
      const parsed = parseAgentInput(input);
      if (!parsed.ok) return fail(parsed.issues);

      const { agents } = get();
      const existing = originalId === undefined ? undefined : agents.find((agent) => agent.id === originalId);
      if (originalId !== undefined && !existing) return { ok: false, errors: ["That agent no longer exists."] };
      // Ids are the stable identity of an agent, so an edit never changes them.
      if (existing && parsed.value.id !== existing.id) return { ok: false, errors: ["An agent's id cannot be changed."] };
      if (!existing && agents.some((agent) => agent.id === parsed.value.id)) {
        return { ok: false, errors: [`Agent id "${parsed.value.id}" is already in use.`] };
      }

      const agent = buildAgent(parsed.value, Date.now(), existing);
      const next = existing ? agents.map((item) => (item.id === existing.id ? agent : item)) : [...agents, agent];
      return commit(next, "incremental");
    },

    removeAgent(agentId) {
      return commit(removeAgentFrom(get().agents, agentId, Date.now()), "incremental");
    },

    regenerateOffice() {
      return commit(get().agents, "fresh");
    },

    setRoomLocked(roomId, locked) {
      const { office } = get();
      if (!office) return;
      set({
        office: {
          ...office,
          rooms: office.rooms.map((room) => (room.id === roomId ? { ...room, locked } : room)),
        },
      });
      persist();
    },

    selectAgent(agentId) {
      if (get().selectedAgentId !== agentId) set({ selectedAgentId: agentId });
    },

    dismissNotice() {
      set({ notice: null });
    },
  };
});
