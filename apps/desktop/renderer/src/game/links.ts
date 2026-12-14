import type { AgentConnection } from "@agent-office/shared";

/** A runtime interaction being shown in the office right now. */
export type Link = {
  from: string;
  to: string;
  type: Exclude<AgentConnection["type"], "reports_to">;
  /** `performance.now()` when it appeared. */
  startedAt: number;
};

export const LINK_TTL_MS = 6000;
const MAX_LINKS = 60;

/** Short-lived links the canvas draws between characters. Not React state: it changes every frame. */
class ActiveLinks {
  private items: Link[] = [];

  add(from: string, to: string, type: Link["type"]): void {
    const now = performance.now();
    const samePair = (link: Link) => (link.from === from && link.to === to) || (link.from === to && link.to === from);
    // Two agents sharing a task is implied by a delegation or message between them, so a
    // "collaborates" link never doubles up with a more specific one.
    if (type === "collaborates" && this.items.some((link) => samePair(link) && link.type !== "collaborates")) return;
    // Repeating an interaction refreshes its link instead of stacking another on top.
    this.items = this.items.filter(
      (link) => !(link.from === from && link.to === to && link.type === type) && !(samePair(link) && link.type === "collaborates"),
    );
    this.items.push({ from, to, type, startedAt: now });
    if (this.items.length > MAX_LINKS) this.items.splice(0, this.items.length - MAX_LINKS);
  }

  active(now: number = performance.now()): readonly Link[] {
    if (this.items.some((link) => now - link.startedAt > LINK_TTL_MS)) {
      this.items = this.items.filter((link) => now - link.startedAt <= LINK_TTL_MS);
    }
    return this.items;
  }

  clear(): void {
    this.items = [];
  }
}

export const activeLinks = new ActiveLinks();
