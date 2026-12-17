import { BUG_TYPES, type BugMonsterType } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";

/**
 * A brief effect in the office that an event sets off: a review stamp coming down, a broom at
 * work, a fixed bug bursting, a badge for a newcomer that has read up on the project.
 */
export type Transient =
  | { kind: "stamp"; agentId: string; verdict: "PASS" | "REJECT"; startedAt: number }
  | { kind: "sweep"; agentId: string; startedAt: number }
  | { kind: "pop"; agentId: string; bugType: BugMonsterType; bugId?: string; startedAt: number }
  | { kind: "badge"; agentId: string; startedAt: number };
/** The effects drawn with the functions of `creatures.ts`. */
export type CreatureTransient = Extract<Transient, { kind: "pop" | "badge" }>;
export type DeskTransient = Exclude<Transient, CreatureTransient>;

export const TRANSIENT_MS: Record<Transient["kind"], number> = { stamp: 3200, sweep: 4200, pop: 700, badge: 3000 };
const MAX_TRANSIENTS = 40;
const isCreature = (item: Transient): item is CreatureTransient => item.kind === "pop" || item.kind === "badge";

/** Not React state: these change every frame and are read by the canvas only. */
class Transients {
  private items: Transient[] = [];

  /** Starts whatever effect an event calls for. Most events call for none. */
  play(event: AgentEvent): void {
    const startedAt = performance.now();
    const { payload, agentId } = event;
    if (event.type === "review.completed" && agentId) {
      this.items.push({ kind: "stamp", agentId, verdict: payload.verdict === "PASS" ? "PASS" : "REJECT", startedAt });
    } else if (event.type === "env.scan.updated" && typeof payload.cleaned === "number" && Array.isArray(payload.participants)) {
      for (const id of payload.participants) if (typeof id === "string") this.items.push({ kind: "sweep", agentId: id, startedAt });
    } else if (event.type === "bug.resolved" && agentId) {
      const bugType = BUG_TYPES.find((type) => type === payload.bugType) ?? "GENERIC_BUG";
      this.items.push({ kind: "pop", agentId, bugType, ...(typeof payload.bugId === "string" ? { bugId: payload.bugId } : {}), startedAt });
    } else if (event.type === "onboarding.completed" && agentId) {
      this.items.push({ kind: "badge", agentId, startedAt });
    }
    if (this.items.length > MAX_TRANSIENTS) this.items.splice(0, this.items.length - MAX_TRANSIENTS);
  }

  /** The stamps and brooms in progress. */
  active(now: number = performance.now()): readonly DeskTransient[] {
    return this.running(now).filter((item): item is DeskTransient => !isCreature(item));
  }

  /**
   * The bursting bugs and onboarding badges in progress. They are kept apart from `active`
   * because its caller draws everything that is not a stamp as a broom.
   */
  creatures(now: number = performance.now()): readonly CreatureTransient[] {
    return this.running(now).filter(isCreature);
  }

  private running(now: number): readonly Transient[] {
    if (this.items.some((item) => now - item.startedAt > TRANSIENT_MS[item.kind])) {
      this.items = this.items.filter((item) => now - item.startedAt <= TRANSIENT_MS[item.kind]);
    }
    return this.items;
  }

  clear(): void {
    this.items = [];
  }
}

export const transients = new Transients();
