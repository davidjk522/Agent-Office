import { Container, Graphics, Text } from "pixi.js";
import { EMPTY_RACK, type AgentSignal, type BugMonster, type CharacterView, type FileLock, type Interior, type Pipeline, type Rack, type budgetLevel } from "@agent-office/core";
import { TILE_SIZE as T, type Desk, type Office } from "@agent-office/shared";
import { bugSpot, drawBug, drawBugPop, drawOnboardingBadge, drawOnboardingWarning, OVERHEAD } from "./creatures";
import {
  drawRackActivity, drawSignboard, SIGNBOARD_HEIGHT, SIGNBOARD_MIN_WIDTH, SIGNBOARD_TEXT, SIGNBOARD_WIDTH, signboardText, signboardTextColor, signboardTextWidth,
} from "./rackArt";
import { TRANSIENT_MS, transients } from "./transients";

/** How long a lock's tape stays after the edit finished, so a quick edit can be seen at all. */
const TAPE_LINGER_MS = 1500;
const fileName = (file: string) => file.split(/[\\/]/).pop() ?? file;
/** A stable pseudo-random number in [0, 1) for a tile, so decorations do not jump between frames. */
const scatter = (x: number, y: number, salt: number) => {
  const value = Math.sin(x * 127.1 + y * 311.7 + salt * 74.7) * 43758.5453;
  return value - Math.floor(value);
};

export class SignalsLayer extends Graphics {
  signals: Record<string, AgentSignal> = {};
  budget: ReturnType<typeof budgetLevel> = "unknown";
  conflicts = new Set<string>();
  locks: readonly FileLock[] = [];
  pipeline: Pipeline | null = null;
  interior: Interior | null = null;
  unreadMail = 0;
  bugs: readonly BugMonster[] = [];
  rack: Rack = EMPTY_RACK;
  /** Whether today's report is waiting at the time clock. */
  briefingReady = false;
  private boardText: Text | null = null;
  /** Where each bug was last drawn, in drawing order: what a click is tested against, and where a fixed one bursts. */
  drawnBugs: Array<{ bugId: string; x: number; y: number; occurrenceCount: number }> = [];
  private readonly bugSpots = new Map<string, { x: number; y: number }>();
  /** File names over the taped-off desks. Text cannot be drawn into the graphics itself. */
  readonly labels = new Container();
  private readonly tape = new Map<string, { lock: FileLock; until: number }>();
  private readonly texts = new Map<string, Text>();

  drawSignals(office: Office, views: readonly CharacterView[], now: number) {
    const g = this.clear();
    const blink = Math.floor(now / 450) % 2;
    const incoming = new Set(views.map((view) => view.carryingTo));
    const paper = (x: number, y: number) => {
      g.rect(x, y, 8, 7).fill(0x554a5e).rect(x, y, 7, 6).fill(0xfff6dd).rect(x + 1, y + 2, 5, 1).fill(0x7795af);
    };
    this.drawInterior(office, now);
    if (this.budget === "saving") g.rect(0, 0, office.width * T, office.height * T).fill({ color: 0x191336, alpha: 0.34 });
    for (const room of office.rooms) {
      if (!this.conflicts.has(room.name) && !room.assignedAgentIds.some((id) => this.signals[id]?.conflict)) continue;
      const b = room.bounds;
      g.rect(b.x * T, b.y * T, b.width * T, b.height * T).fill({ color: 0xfa3434, alpha: blink ? 0.27 : 0.1 });
    }
    for (const item of office.furniture) {
      if (item.type === "conveyor") this.drawConveyor(item.x * T, item.y * T, item.width * T, now);
      if (item.type !== "coffee" || this.budget === "unknown") continue;
      const warning = this.budget !== "normal";
      g.rect(item.x * T + 2, item.y * T - 4, warning ? 2 : 12, 3).fill(warning ? 0xdf5443 : 0x58c685);
      if (warning && blink) g.circle(item.x * T + 12, item.y * T - 3, 2).fill(0xffbd39);
    }
    const desks = new Map<string, Desk>();
    for (const desk of office.desks) {
      if (desk.agentId) desks.set(desk.agentId, desk);
      const s = desk.agentId && this.signals[desk.agentId];
      if (!s) continue;
      const x = desk.x * T, y = desk.y * T;
      const ratio = s.contextUsageRatio ?? 0;
      const count = ratio >= 0.8 ? 5 : ratio >= 0.5 ? 2 : 0;
      for (let i = 0; i < count; i++) paper(x + 19 + i % 2, y + 3 - 3 * i);
      if (s.handoff && !incoming.has(desk.agentId)) paper(x + 7, y + 3);
      if (s.result === "success") g.moveTo(x + 4, y - 3).lineTo(x + 7, y).lineTo(x + 12, y - 5).stroke({ width: 2, color: 0x56ed89 });
      if (s.error) {
        g.poly([x + 1,y + 16,x + 6,y + 13,x + 11,y + 18,x + 8,y + 22,x + 3,y + 21]).fill(0xffefcf);
        g.rect(x + 4,y + 17,4,2).fill(0xda584b);
      }
      if (s.review) {
        // The verdict stays on the desk as a small inked stamp.
        const color = s.review.payload.verdict === "PASS" ? 0x3fbf6b : 0xe0463c;
        g.rect(x + 13, y + 8, 7, 6).fill(0xfff6dd).rect(x + 14, y + 9, 5, 4).stroke({ width: 1, color });
      }
    }
    this.drawLocks(desks, views, now);
    this.drawBugs(desks, now);
    for (const view of views) {
      const s = this.signals[view.agentId];
      if (!s || view.away) continue;
      const x = (view.x + 0.5) * T, y = (view.y + 1) * T;
      // Beside the approval box when both are up.
      if (s.onboarding?.warned && !s.onboarding.completed) drawOnboardingWarning(g, x + (s.approval ? 16 : 0), y - OVERHEAD, now);
      if (s.paused) g.rect(x - 4, y - 32, 3, 7).rect(x + 1, y - 32, 3, 7).fill(0xffcc66);
      if (view.carryingTo) paper(x + 4, y - 12);
      if (s.conflict || (s.contextUsageRatio ?? 0) >= 0.8) {
        const top = y - 22 + blink * 4;
        g.poly([x + 9,top,x + 12,top + 6,x + 6,top + 6]).fill(0x62dcff);
      }
      if (s.result === "failure") {
        const rise = (now / 90) % 10;
        g.circle(x - 7, y - 24 - rise, 2 + rise / 5).fill({ color: 0xbac1ce, alpha: 0.7 - rise / 16 });
        g.rect(x - 10, y - 12 - blink * 5, 3, 3).fill(0xff8734);
      }
      if (s.approval) {
        g.rect(x - 6, y - 43, 13, 13).fill(0x351f30).rect(x - 5, y - 42, 11, 11).fill(blink ? 0xffb53f : 0xffe17d);
        g.rect(x - 1, y - 41, 3, 5).rect(x - 1, y - 35, 3, 2).fill(0x601728);
      }
    }
    this.drawTransients(desks, views, now);
    this.drawRack(office, now);
    this.drawMailbox(office, now);
    this.drawClock(office, now);
  }

  /** Where the digital board hangs: on the wall of the top corridor, towards the right. */
  static boardRect(office: Office) {
    const width = Math.min(SIGNBOARD_WIDTH, Math.max(SIGNBOARD_MIN_WIDTH, (office.width - 2) * T));
    return { x: office.width * T - width - T, y: 3, width, height: SIGNBOARD_HEIGHT };
  }

  /** Busy lights on every server rack while a long run is in progress, and the board with how far it is. */
  private drawRack(office: Office, now: number) {
    for (const item of office.furniture) if (item.type === "server-rack") drawRackActivity(this, item.x * T, item.y * T, this.rack, now);
    const board = SignalsLayer.boardRect(office);
    drawSignboard(this, board.x, board.y, board.width, this.rack, now);
    if (!this.boardText) {
      this.boardText = new Text({ text: "", style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: SIGNBOARD_TEXT.fontSize, fontWeight: "700", fill: 0xffffff }, resolution: 6 });
      this.labels.addChild(this.boardText);
    }
    // About 3.4 pixels per character at this size.
    const wanted = signboardText(this.rack, Math.floor(signboardTextWidth(board.width) / 3.4));
    if (this.boardText.text !== wanted) this.boardText.text = wanted;
    this.boardText.tint = signboardTextColor(this.rack);
    this.boardText.position.set(board.x + SIGNBOARD_TEXT.x, board.y + SIGNBOARD_TEXT.y);
  }

  /** The time clock by the entrance. The day's report sticks out of it once it has been written. */
  private drawClock(office: Office, now: number) {
    const g = this;
    const x = 2 * T + 6, y = (office.height - 1) * T;
    g.rect(x + 4, y + 6, 2, 8).fill(0x5b4636).rect(x, y - 4, 10, 11).fill(0x2f2a3d).rect(x + 1, y - 3, 8, 5).fill(0x14121b);
    // Two digits and a blinking colon.
    g.rect(x + 2, y - 2, 2, 3).rect(x + 6, y - 2, 2, 3).fill(0xffb347);
    if (Math.floor(now / 500) % 2) g.rect(x + 4.5, y - 2, 1, 1).rect(x + 4.5, y, 1, 1).fill(0xffb347);
    g.rect(x + 2, y + 4, 6, 1).fill(0x8a8399);
    if (!this.briefingReady) return;
    const hop = Math.abs(Math.sin(now / 300)) * 3;
    g.rect(x + 2, y - 12 - hop, 7, 9).fill(0xfff6dd).rect(x + 3, y - 10 - hop, 5, 1).rect(x + 3, y - 8 - hop, 5, 1).rect(x + 3, y - 6 - hop, 3, 1).fill(0x7795af);
    g.circle(x + 9, y - 12 - hop, 2).fill(0x4fd17a);
  }

  /** Yellow tape around the desk of whoever is editing a file, its name above, and a mark over those waiting. */
  private drawLocks(desks: ReadonlyMap<string, Desk>, views: readonly CharacterView[], now: number) {
    for (const lock of this.locks) this.tape.set(lock.filePath, { lock, until: now + TAPE_LINGER_MS });
    const shown = new Set<string>();
    for (const [key, { lock, until }] of this.tape) {
      const desk = desks.get(lock.ownerAgentId);
      if (until <= now || !desk) {
        this.tape.delete(key);
        continue;
      }
      const x = desk.x * T - 3, y = desk.y * T - 4, w = desk.width * T + 6, h = (desk.seat.y - desk.y + 1) * T + 7;
      const stripe = (sx: number, sy: number, long: number, across: boolean) => {
        for (let at = 0; at < long; at += 4) {
          const size = Math.min(4, long - at);
          this.rect(across ? sx + at : sx, across ? sy : sy + at, across ? size : 2, across ? 2 : size).fill((at / 4) % 2 ? 0x2a2330 : 0xf7c531);
        }
      };
      stripe(x, y, w, true);
      stripe(x, y + h - 2, w, true);
      stripe(x, y, h, false);
      stripe(x + w - 2, y, h, false);
      // One label per desk: the file taped off first.
      const id = lock.ownerAgentId;
      if (shown.has(id)) continue;
      shown.add(id);
      let label = this.texts.get(id);
      if (!label) {
        label = new Text({ text: "", style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 6, fontWeight: "700", fill: 0x2a2330 }, resolution: 6 });
        label.anchor.set(0.5);
        this.texts.set(id, label);
        this.labels.addChild(label);
      }
      const name = fileName(lock.filePath);
      const wanted = name.length > 20 ? `${name.slice(0, 19)}…` : name;
      if (label.text !== wanted) label.text = wanted;
      label.position.set(Math.round(x + w / 2), y - 5);
      this.rect(Math.round(x + w / 2 - label.width / 2) - 3, y - 10, Math.ceil(label.width) + 6, 9).fill(0xf7c531);
    }
    for (const [id, label] of this.texts) {
      if (shown.has(id)) continue;
      label.destroy();
      this.texts.delete(id);
    }
    const waiting = new Set(this.locks.flatMap((lock) => lock.waitingAgentIds));
    const phase = Math.floor(now / 300) % 3;
    for (const view of views) {
      if (!waiting.has(view.agentId) || view.away) continue;
      const x = (view.x + 0.5) * T, y = (view.y + 1) * T - 30;
      for (let dot = 0; dot < 3; dot++) this.rect(x - 5 + dot * 4, y - (dot === phase ? 2 : 0), 2, 2).fill(0xf7c531);
    }
  }

  /** A creature beside the desk of whoever keeps hitting the same failure; a fixed one bursts, and a newcomer that read up gets its badge. */
  private drawBugs(desks: ReadonlyMap<string, Desk>, now: number) {
    const perAgent = new Map<string, number>();
    this.drawnBugs = [];
    for (const bug of this.bugs) {
      const desk = desks.get(bug.targetAgentId);
      if (!desk) continue;
      const index = perAgent.get(bug.targetAgentId) ?? 0;
      perAgent.set(bug.targetAgentId, index + 1);
      const spot = bugSpot(desk, index);
      drawBug(this, bug.type, spot.x, spot.y, now, bug.occurrenceCount);
      this.drawnBugs.push({ bugId: bug.bugId, ...spot, occurrenceCount: bug.occurrenceCount });
      this.bugSpots.set(bug.bugId, spot);
    }
    const live = new Set(this.bugs.map((bug) => bug.bugId));
    const bursting = new Set<string>();
    for (const effect of transients.creatures(now)) {
      const progress = (now - effect.startedAt) / TRANSIENT_MS[effect.kind];
      const desk = desks.get(effect.agentId);
      if (effect.kind === "badge") {
        // Over the desk, so it is seen wherever the newcomer is on its way back from the shelf.
        if (desk) drawOnboardingBadge(this, desk.x * T + desk.width * T / 2, desk.y * T - 10 - Math.min(1, progress * 4) * 6, now);
        continue;
      }
      if (effect.bugId) bursting.add(effect.bugId);
      const spot = (effect.bugId ? this.bugSpots.get(effect.bugId) : undefined) ?? (desk ? bugSpot(desk, 0) : undefined);
      if (spot) drawBugPop(this, spot.x, spot.y, progress, effect.bugType);
    }
    for (const id of this.bugSpots.keys()) if (!live.has(id) && !bursting.has(id)) this.bugSpots.delete(id);
  }

  /** The belt's lamp, its moving boxes while a check runs, and what the last run produced. */
  private drawConveyor(x: number, y: number, width: number, now: number) {
    const run = this.pipeline;
    const lamp = !run ? 0x6f6885 : run.isRunning ? (Math.floor(now / 250) % 2 ? 0xffbd39 : 0x8a5a16) : run.lastExitCode === 0 ? 0x4fd17a : 0xe0463c;
    this.rect(x + 2, y - 3, 3, 3).fill(lamp);
    if (!run) return;
    if (run.isRunning) {
      // Boxes ride the belt for as long as the check runs.
      const travel = width - 14;
      for (let box = 0; box < 3; box++) {
        const at = ((now / 18) + box * (travel / 3)) % travel;
        this.rect(x + 4 + at, y + 2, 6, 5).fill(run.failedItems > 0 && box === 0 ? 0xd9534a : 0x6fbf73).rect(x + 4 + at, y + 4, 6, 1).fill(0x2a2330);
      }
    }
    // Finished goods on the right, rejects on the left; a box per result, up to what fits.
    const stack = (sx: number, total: number, color: number) => {
      for (let box = 0; box < Math.min(total, 6); box++) this.rect(sx, y - 6 - box * 4, 5, 3).fill(color);
    };
    stack(x + width - 7, run.passedItems, 0x6fbf73);
    stack(x + 8, run.failedItems, 0xd9534a);
  }

  /** Props for what the project is built with, and how tidy its code is. */
  private drawInterior(office: Office, now: number) {
    const g = this;
    const interior = this.interior;
    if (!interior) return;
    const stacks = new Set(interior.detectedStacks);
    for (const desk of office.desks) {
      if (!desk.agentId) continue;
      const x = desk.x * T + desk.width * T, y = desk.y * T;
      if (stacks.has("python")) {
        // A little snake in a pot.
        g.rect(x - 7, y + 4, 5, 3).fill(0x9a5b3a).rect(x - 6, y + 1, 2, 3).fill(0x4caf50).rect(x - 5, y, 3, 2).fill(0x4caf50).rect(x - 3, y, 1, 1).fill(0xffe17d);
      }
      if (stacks.has("rust")) {
        // A crab figurine.
        g.rect(x - 14, y + 3, 6, 3).fill(0xe2622d).rect(x - 15, y + 2, 1, 2).rect(x - 8, y + 2, 1, 2).fill(0xe2622d).rect(x - 13, y + 2, 1, 1).rect(x - 10, y + 2, 1, 1).fill(0x2a2330);
      }
    }
    if (stacks.has("docker")) {
      // Shipping containers outside, by the wall.
      const x = office.width * T + 6, y = Math.round(office.height * T / 2);
      for (const [row, color] of [0x2f7ed8, 0xe2862d, 0x2aa198].entries()) {
        g.rect(x + (row === 2 ? 5 : 0), y - row * 9, 22, 8).fill(color);
        for (let rib = 3; rib < 22; rib += 4) g.rect(x + (row === 2 ? 5 : 0) + rib, y - row * 9 + 1, 1, 6).fill({ color: 0x000000, alpha: 0.25 });
      }
    }
    const first = office.rooms[0];
    if (stacks.has("pytorch") && first) {
      // A GPU rack against the first room's wall; its lights only move while something runs.
      const x = (first.bounds.x + first.bounds.width - 2) * T + 3, y = first.bounds.y * T + 2;
      const busy = this.rack.isTrainingOrBenchmarking;
      g.rect(x, y, 10, 13).fill(0x23202e).rect(x + 1, y + 1, 8, 11).fill(0x3a3550);
      for (let row = 0; row < 3; row++) g.rect(x + 2, y + 2 + row * 4, 6, 2).fill(!busy ? 0x2f6b45 : Math.floor(now / 200 + row) % 3 ? 0x4fd17a : 0xffbd39);
    }

    const level = interior.cleanlinessLevel;
    if (level === "NORMAL") return;
    for (const room of office.rooms) {
      const { x, y, width, height } = room.bounds;
      const left = (x + 1) * T, right = (x + width - 1) * T, top = (y + 1) * T, bottom = (y + height - 1) * T;
      if (level === "SPARKLING") {
        // A few glints that come and go on the clean floor.
        for (let glint = 0; glint < 3; glint++) {
          if (Math.floor(now / 600 + scatter(x, y, glint) * 6) % 4) continue;
          const gx = left + 4 + Math.floor(scatter(x, y, glint + 10) * (right - left - 8));
          const gy = top + 6 + Math.floor(scatter(x, y, glint + 20) * (bottom - top - 10));
          g.rect(gx - 2, gy, 5, 1).rect(gx, gy - 2, 1, 5).fill({ color: 0xffffff, alpha: 0.85 });
        }
        continue;
      }
      // Dust gathers in the corners by the door wall.
      for (const [dx, dy] of [[left + 2, bottom - 4], [right - 8, bottom - 4]] as const) {
        g.circle(dx + 2, dy + 1, 2.5).circle(dx + 5, dy + 2, 2).fill({ color: 0x9c948c, alpha: 0.85 });
      }
      if (level !== "COBWEBS") continue;
      for (const [cx, dir] of [[left, 1], [right, -1]] as const) {
        for (const reach of [5, 9, 13]) {
          g.moveTo(cx, top + reach).lineTo(cx + dir * reach, top).stroke({ width: 1, color: 0xe9e4f2, alpha: 0.7 });
        }
        g.moveTo(cx, top).lineTo(cx + dir * 11, top + 11).stroke({ width: 1, color: 0xe9e4f2, alpha: 0.7 });
      }
    }
  }

  /** A stamp coming down on a reviewer's desk, and a broom for whoever cleaned up. */
  private drawTransients(desks: ReadonlyMap<string, Desk>, views: readonly CharacterView[], now: number) {
    const g = this;
    for (const effect of transients.active(now)) {
      const age = (now - effect.startedAt) / TRANSIENT_MS[effect.kind];
      if (effect.kind === "stamp") {
        const desk = desks.get(effect.agentId);
        if (!desk) continue;
        const pass = effect.verdict === "PASS";
        const color = pass ? 0x3fbf6b : 0xe0463c;
        // It drops, lands, and the ink fades.
        const drop = Math.max(0, 1 - age * 6) * 14;
        const alpha = age < 0.7 ? 1 : Math.max(0, (1 - age) / 0.3);
        const cx = desk.x * T + desk.width * T / 2, cy = desk.y * T - 8 - drop;
        g.circle(cx, cy, 9).fill({ color: 0xfff6dd, alpha: alpha * 0.92 }).circle(cx, cy, 9).stroke({ width: 2, color, alpha });
        if (pass) g.moveTo(cx - 5, cy).lineTo(cx - 1, cy + 4).lineTo(cx + 5, cy - 4).stroke({ width: 2, color, alpha });
        else g.moveTo(cx - 4, cy - 4).lineTo(cx + 4, cy + 4).moveTo(cx + 4, cy - 4).lineTo(cx - 4, cy + 4).stroke({ width: 2, color, alpha });
      } else {
        const view = views.find((candidate) => candidate.agentId === effect.agentId);
        if (!view || view.away) continue;
        const swing = Math.sin(now / 110) * 4;
        const x = (view.x + 0.5) * T + 8, y = (view.y + 1) * T;
        g.moveTo(x, y - 14).lineTo(x + swing, y - 2).stroke({ width: 1.5, color: 0x8c5a3c });
        g.rect(x + swing - 3, y - 2, 6, 3).fill(0xe6c35c);
        g.circle(x + swing + 5, y - 1 - (now / 60) % 6, 1.5).fill({ color: 0xbdb5ad, alpha: 0.7 });
      }
    }
  }

  /** The mailbox by the entrance; an envelope hops above it while there is unread mail. */
  private drawMailbox(office: Office, now: number) {
    const g = this;
    const x = T + 4, y = (office.height - 1) * T;
    g.rect(x + 3, y + 5, 2, 9).fill(0x5b4636).rect(x, y - 2, 9, 8).fill(0x3d6fb4).rect(x + 1, y + 1, 7, 1).fill(0x23202e);
    if (this.unreadMail <= 0) return;
    const hop = Math.abs(Math.sin(now / 260)) * 5;
    g.rect(x, y - 12 - hop, 9, 6).fill(0xfff6dd).moveTo(x, y - 12 - hop).lineTo(x + 4.5, y - 9 - hop).lineTo(x + 9, y - 12 - hop).stroke({ width: 1, color: 0x8a7f72 });
    g.circle(x + 9, y - 12 - hop, 2).fill(0xe0463c);
  }
}
