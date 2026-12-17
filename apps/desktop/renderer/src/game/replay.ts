import {
  account, EMPTY_RACK, interactionOf, localDay, reduceBugs, reduceLocks, reduceOnboarding, reducePipeline, reduceRack, reduceSignal,
  type AgentSignal, type BugMonster, type Capsule, type FileLock, type OpenCalls, type Pipeline, type Rack, type Usage, type Worktree,
} from "@agent-office/core";
import { transients } from "./transients";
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
  commits: AgentEvent[] = [];
  signals: Record<string, AgentSignal> = {};
  usage: Usage = { day: "", totals: {} };
  worktrees: Worktree[] = [];
  locks: FileLock[] = [];
  pipeline: Pipeline | null = null;
  bugs: BugMonster[] = [];
  rack: Rack = EMPTY_RACK;
  private readonly calls: OpenCalls = new Map();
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
    this.commits = events.filter((event) => event.type === "git.commit" && event.gitCommitHash);
    this.index = 0;
    this.clock = (events[0] as AgentEvent).timestamp - LEAD_IN_MS;
    this.playing = true;
    this.resetTelemetry();
    simulation.reset("unknown");
    activeLinks.clear();
    this.notify(true);
  }

  stop(): void {
    this.events = [];
    this.commits = [];
    this.playing = false;
    this.resetTelemetry();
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

  restore(capsule: Capsule, marker: AgentEvent): void {
    if (!this.active) return;
    this.playing = false;
    this.clock = marker.timestamp;
    this.index = 0;
    activeLinks.clear();
    simulation.sync(capsule.state.office, capsule.state.agents.filter((agent) => (capsule.state.agentFloors?.[agent.id] ?? 1) === (capsule.state.floor ?? 1)));
    simulation.reset();
    this.signals = { ...capsule.state.signals };
    this.usage = structuredClone(capsule.state.usage);
    this.worktrees = capsule.state.worktrees;
    // Snapshots saved by an earlier version do not have these.
    this.locks = capsule.state.locks ?? [];
    this.pipeline = capsule.state.pipeline ?? null;
    this.bugs = capsule.state.bugs ?? [];
    // What the computer was doing then is not what it is doing now; only the run is kept.
    this.rack = capsule.state.rack ?? EMPTY_RACK;
    this.calls.clear();
    for (const event of this.events) {
      if (event.timestamp > marker.timestamp) break;
      this.index++;
      if (event.timestamp > capsule.timestamp) this.play(event);
    }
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
    this.resetTelemetry();
    while (this.index < this.events.length && (this.events[this.index] as AgentEvent).timestamp < target) {
      this.apply(this.events[this.index++] as AgentEvent);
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

  private resetTelemetry() {
    this.signals = {};
    this.usage = { day: "", totals: {} };
    this.worktrees = [];
    this.locks = [];
    this.pipeline = null;
    this.bugs = [];
    this.rack = EMPTY_RACK;
    this.calls.clear();
    transients.clear();
  }

  private apply(event: AgentEvent) {
    simulation.handleEvent(event);
    this.locks = reduceLocks(this.locks, event).locks;
    this.pipeline = reducePipeline(this.pipeline, event);
    // From what was stored: with event details off, a failure's text is not there to tell bugs apart.
    this.bugs = reduceBugs(this.bugs, event, this.calls).bugs;
    this.rack = reduceRack(this.rack, event);
    const day = localDay(event.timestamp);
    if (this.usage.day !== day) this.usage = { day, totals: this.usage.totals };
    account(this.usage, event);
    const { agentId, payload } = event;
    if (agentId) {
      const signal = reduceSignal(this.signals[agentId] ?? {}, event);
      const onboarding = reduceOnboarding(signal.onboarding, event).state;
      if (onboarding) signal.onboarding = onboarding;
      else delete signal.onboarding;
      this.signals[agentId] = signal;
      if ((event.type === "handoff" || event.type === "agent.message.sent") && typeof payload.toAgentId === "string") {
        this.signals[payload.toAgentId] = { ...this.signals[payload.toAgentId], handoff: event };
      }
    }
    if ((event.type === "git.conflict" || event.type === "git.resolved") && typeof payload.branch === "string") {
      const conflict = event.type === "git.conflict";
      this.worktrees = this.worktrees.filter((tree) => tree.branch !== payload.branch);
      if (conflict) this.worktrees.push({ branch: payload.branch, path: "", conflict });
      for (const [id, signal] of Object.entries(this.signals)) {
        if (signal.branch === payload.branch) this.signals[id] = { ...signal, conflict };
      }
    }
  }

  private play(event: AgentEvent): void {
    this.apply(event);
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
