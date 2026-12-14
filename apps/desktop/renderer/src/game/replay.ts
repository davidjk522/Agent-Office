import { interactionOf } from "@agent-office/core";
import type { AgentEvent } from "@agent-office/shared";
import { activeLinks } from "./links";
import { simulation } from "./simulation";

export type ReplayStatus = {
  playing: boolean;
  speed: number;
  /** Event time currently shown (epoch ms). */
  time: number;
  /** First and last event time of the loaded history. */
  from: number;
  to: number;
  /** Events played so far, out of `total`. */
  played: number;
  total: number;
};

/** Stretches of history without events are shortened to this much. */
const MAX_IDLE_GAP_MS = 2000;
const STEP_MS = 50;
const LEAD_IN_MS = 300;
const TAIL_MS = 5000;
const NOTIFY_EVERY_MS = 120;

/**
 * Plays a stored event history through the simulation. Time is the events' own time: `speed`
 * scales how fast it passes, and the simulation is advanced by the same amount so animations
 * keep up.
 */
class ReplayController {
  private events: AgentEvent[] = [];
  private index = 0;
  private clock = 0;
  private playing = false;
  private speed = 4;
  private lastNotified = 0;
  private listener: ((status: ReplayStatus | null) => void) | null = null;

  get active(): boolean {
    return this.events.length > 0;
  }

  onStatus(listener: (status: ReplayStatus | null) => void): void {
    this.listener = listener;
  }

  start(events: AgentEvent[]): void {
    if (events.length === 0) return;
    this.events = events;
    this.index = 0;
    this.clock = (events[0] as AgentEvent).timestamp - LEAD_IN_MS;
    this.playing = true;
    simulation.reset("unknown");
    activeLinks.clear();
    this.notify(true);
  }

  stop(): void {
    this.events = [];
    this.playing = false;
    activeLinks.clear();
    this.listener?.(null);
  }

  setPlaying(playing: boolean): void {
    if (!this.active) return;
    // Pressing play at the end starts over.
    if (playing && this.index >= this.events.length) this.seek(0);
    this.playing = playing;
    this.notify(true);
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.notify(true);
  }

  /** Jumps to a point in the history, given as a fraction of its length. */
  seek(fraction: number): void {
    if (!this.active) return;
    const { from, to } = this.range();
    const target = from + Math.min(1, Math.max(0, fraction)) * (to - from);
    // Statuses at the target come from everything before it; animations start fresh.
    simulation.reset("unknown");
    this.index = 0;
    while (this.index < this.events.length && (this.events[this.index] as AgentEvent).timestamp < target) {
      simulation.handleEvent(this.events[this.index++] as AgentEvent);
    }
    simulation.reset();
    activeLinks.clear();
    this.clock = target - LEAD_IN_MS;
    this.notify(true);
  }

  /** Advances the replay and the simulation by one rendered frame. */
  advance(frameMs: number): void {
    if (!this.active || !this.playing) return;
    let remaining = frameMs * this.speed;
    while (remaining > 0) {
      const step = Math.min(STEP_MS, remaining);
      remaining -= step;
      this.clock += step;
      while (this.index < this.events.length && (this.events[this.index] as AgentEvent).timestamp <= this.clock) {
        this.play(this.events[this.index++] as AgentEvent);
      }
      simulation.update(step);
    }

    const next = this.events[this.index];
    if (next && next.timestamp - this.clock > MAX_IDLE_GAP_MS) this.clock = next.timestamp - MAX_IDLE_GAP_MS;
    if (!next && this.clock > this.range().to + TAIL_MS) this.playing = false;
    this.notify(!this.playing);
  }

  status(): ReplayStatus | null {
    if (!this.active) return null;
    const { from, to } = this.range();
    return {
      playing: this.playing,
      speed: this.speed,
      time: Math.min(to, Math.max(from, this.clock)),
      from,
      to,
      played: this.index,
      total: this.events.length,
    };
  }

  private play(event: AgentEvent): void {
    simulation.handleEvent(event);
    const interaction = interactionOf(event);
    if (!interaction) return;
    for (const to of interaction.to) {
      activeLinks.add(interaction.from, to, interaction.kind === "delegates" ? "delegates" : "communicates");
    }
  }

  private range(): { from: number; to: number } {
    return { from: (this.events[0] as AgentEvent).timestamp, to: (this.events.at(-1) as AgentEvent).timestamp };
  }

  private notify(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastNotified < NOTIFY_EVERY_MS) return;
    this.lastNotified = now;
    this.listener?.(this.status());
  }
}

export const replay = new ReplayController();
