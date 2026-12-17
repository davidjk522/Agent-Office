import type { Graphics } from "pixi.js";
import type { BugMonsterType } from "@agent-office/core";
import { TILE_SIZE as T, type Desk } from "@agent-office/shared";

/**
 * The small pixel creatures and signs of the office overlay. Every function here only draws into
 * the graphics it is given: where a creature belongs and how long an effect lasts is the caller's
 * business. Coordinates are pixels, and (x, y) is always the center of what is drawn.
 */

/** Width and height of a bug that happened once. */
export const BUG_SIZE = 12;
/** How far above a character's feet, `(view.y + 1) * TILE_SIZE`, a badge or sign clears its head. */
export const OVERHEAD = 34;
/** How easy a small creature is to click: this many pixels around it still count. */
const HIT_SLACK = 2;

const BODY: Record<BugMonsterType, number> = {
  SYNTAX_GEAR: 0x3f8fe0,
  NETWORK_SIGNAL: 0xe0463c,
  MEMORY_SLIME: 0x8e5bd6,
  GENERIC_BUG: 0x4caf50,
};
const WHITE = 0xffffff;
const INK = 0x2a2330;

/** 0 for a bug that happened once, up to 4 for one that keeps coming back. */
const agitation = (occurrenceCount: number) => Math.min(4, Math.max(0, Math.floor(occurrenceCount) - 1));

/** A bug grows by a pixel each time it comes back, from `BUG_SIZE` up to four more. */
export const bugSize = (occurrenceCount = 1): number => BUG_SIZE + agitation(occurrenceCount);

/** Whether a point is on the bug drawn at (x, y). */
export function hitBug(px: number, py: number, x: number, y: number, occurrenceCount = 1): boolean {
  const reach = bugSize(occurrenceCount) / 2 + HIT_SLACK;
  return Math.abs(px - x) <= reach && Math.abs(py - y) <= reach;
}

/** The bug under a point, given where each was drawn in drawing order: the one on top wins. */
export function bugAt<B extends { x: number; y: number; occurrenceCount: number }>(px: number, py: number, drawn: readonly B[]): B | undefined {
  for (let index = drawn.length - 1; index >= 0; index--) {
    const bug = drawn[index] as B;
    if (hitBug(px, py, bug.x, bug.y, bug.occurrenceCount)) return bug;
  }
  return undefined;
}

/**
 * Where the bugs of one agent sit: on the floor next to its chair, two abreast, further ones in
 * the aisle behind. `index` is the bug's position among that agent's bugs.
 */
export function bugSpot(desk: Pick<Desk, "seat">, index: number): { x: number; y: number } {
  const column = index % 2;
  const row = Math.floor(index / 2);
  return { x: (desk.seat.x + 1) * T + 8 + column * 14, y: desk.seat.y * T + 9 - row * 13 };
}

/**
 * One bug, animated. Blue gear for syntax and type errors, red radio bug for network trouble, a
 * big purple slime for memory, a green beetle for everything else. The more often the failure
 * happened, the bigger and the more restless the creature.
 */
export function drawBug(g: Graphics, type: BugMonsterType, x: number, y: number, now: number, occurrenceCount = 1): void {
  const level = agitation(occurrenceCount);
  const scale = bugSize(occurrenceCount) / BUG_SIZE;
  const hop = type === "MEMORY_SLIME" ? 0 : Math.abs(Math.sin(now / (260 - level * 30))) * (1 + level * 0.4);
  const ox = Math.round(x) + (level > 0 ? Math.sin(now / 38) * level * 0.35 : 0);
  const oy = Math.round(y) - hop;
  // Shapes are given on the creature's own 12 by 12 grid, centered on (0, 0).
  const px = (dx: number, dy: number, w: number, h: number, color: number, alpha = 1) =>
    g.rect(ox + dx * scale, oy + dy * scale, w * scale, h * scale).fill(alpha === 1 ? color : { color, alpha });
  const body = BODY[type];

  switch (type) {
    case "SYNTAX_GEAR": {
      // The teeth swap between the straight and the diagonal positions, so the gear seems to turn.
      const turned = Math.floor(now / (280 - level * 45)) % 2 === 1;
      const teeth = turned ? [[-5, -5], [3, -5], [-5, 3], [3, 3]] : [[-1, -6], [-1, 4], [-6, -1], [4, -1]];
      for (const [dx, dy] of teeth as [number, number][]) px(dx, dy, 2, 2, 0x2563b0);
      px(-4, -4, 8, 8, body);
      px(-5, -2, 10, 4, body);
      px(-2, -5, 4, 10, body);
      px(-3, -4, 2, 1, 0x9cc8ff);
      const look = Math.floor(now / 700) % 2;
      px(-3, -2, 2, 2, WHITE);
      px(1, -2, 2, 2, WHITE);
      px(-3 + look, -1, 1, 1, 0x14233f);
      px(1 + look, -1, 1, 1, 0x14233f);
      px(-2, 2, 4, 1, 0x14233f);
      break;
    }
    case "NETWORK_SIGNAL": {
      // Waves leave the antenna one after another, then the signal drops.
      const waves = Math.floor(now / (230 - level * 35)) % 4;
      for (let wave = 1; wave <= waves; wave++) {
        const alpha = 1 - (wave - 1) * 0.28;
        px(-1 - wave * 2 + (wave === 3 ? 1 : 0), -3 - wave, 1, wave * 2, 0xff8a7e, alpha);
        px(wave * 2 - (wave === 3 ? 1 : 0), -3 - wave, 1, wave * 2, 0xff8a7e, alpha);
      }
      px(-1, -2, 2, 3, 0x7a1f1a);
      px(-1, -4, 2, 2, 0xffd1cc);
      px(-3, 1, 6, 4, body);
      px(-4, 2, 8, 2, body);
      px(-3, 5, 1, 1, 0x7a1f1a);
      px(2, 5, 1, 1, 0x7a1f1a);
      px(-2, 2, 1, 1, WHITE);
      px(1, 2, 1, 1, WHITE);
      px(-1, 4, 2, 1, 0x7a1f1a);
      break;
    }
    case "MEMORY_SLIME": {
      // It swells and sags as if it were still taking up more room.
      const swell = Math.sin(now / (340 - level * 50));
      const w = 12 + swell;
      const h = 9 - swell;
      const top = 6 - h;
      px(-w / 2 + 3, top, w - 6, h * 0.25, body);
      px(-w / 2 + 1, top + h * 0.2, w - 2, h * 0.35, body);
      px(-w / 2, top + h * 0.5, w, h * 0.5, body);
      px(-w / 2, 5, w, 1, 0x6b3fb0);
      px(-w / 2 + 2, top + h * 0.25, 2, 1, 0xcbb0f5);
      px(-3, top + h * 0.45, 2, 2, WHITE);
      px(1, top + h * 0.45, 2, 2, WHITE);
      px(-2, top + h * 0.45 + 1, 1, 1, 0x2b1747);
      px(2, top + h * 0.45 + 1, 1, 1, 0x2b1747);
      const rise = (now / 160) % 3;
      px(3, top - rise * 0.6, 1, 1, 0xcbb0f5, 1 - rise / 3);
      break;
    }
    case "GENERIC_BUG": {
      // Six legs, lifted in turn.
      const step = Math.floor(now / (190 - level * 28)) % 2;
      for (const [index, dy] of [-2, 1, 4].entries()) {
        px(-6, dy - ((index + step) % 2), 2, 1, 0x245c2a);
        px(4, dy - ((index + step + 1) % 2), 2, 1, 0x245c2a);
      }
      px(-3, -6, 1, 1, 0x245c2a);
      px(2, -6, 1, 1, 0x245c2a);
      px(-2, -5, 4, 2, 0x2e7d32);
      px(-2, -5, 1, 1, WHITE);
      px(1, -5, 1, 1, WHITE);
      px(-4, -2, 8, 7, body);
      px(-3, -3, 6, 9, body);
      px(-1, -3, 2, 9, 0x3f9a44);
      px(-3, -2, 2, 1, 0xa5e3a8);
      px(-3, 1, 1, 1, 0xa5e3a8);
      px(2, 3, 1, 1, 0xa5e3a8);
      break;
    }
  }
  // A bug that came back at least twice is visibly cross.
  if (level >= 2 && Math.floor(now / 300) % 2 === 0) {
    px(5, -7, 1, 2, 0xffe17d);
    px(5, -4, 1, 1, 0xffe17d);
  }
}

/** A fixed bug bursting into pixels. `progress` runs from 0 to 1; pass the bug's type to color the pieces. */
export function drawBugPop(g: Graphics, x: number, y: number, progress: number, type?: BugMonsterType): void {
  const t = Math.min(1, Math.max(0, progress));
  const color = type ? BODY[type] : 0xfff6dd;
  if (t < 0.25) g.rect(Math.round(x) - 4, Math.round(y) - 4, 8, 8).fill({ color: WHITE, alpha: 1 - t * 4 });
  const reach = 3 + t * 11;
  const size = t < 0.5 ? 2 : 1;
  const alpha = 1 - t * t;
  for (let piece = 0; piece < 8; piece++) {
    const angle = (piece / 8) * Math.PI * 2 + 0.4;
    const far = piece % 2 === 0 ? 1 : 0.65;
    const pieceX = Math.round(x + Math.cos(angle) * reach * far);
    // The pieces fall a little as they fly apart.
    const pieceY = Math.round(y + Math.sin(angle) * reach * far + t * t * 4);
    g.rect(pieceX - size / 2, pieceY - size / 2, size, size).fill({ color: piece % 2 === 0 ? color : WHITE, alpha });
  }
}

/** A graduation cap with a check mark and sparkles: the newcomer has read up on the project. */
export function drawOnboardingBadge(g: Graphics, x: number, y: number, now: number): void {
  const cx = Math.round(x);
  const cy = Math.round(y + Math.sin(now / 320));
  g.rect(cx - 4, cy - 5, 8, 1).rect(cx - 6, cy - 4, 12, 2).rect(cx - 4, cy - 2, 8, 1).fill(0x26335c);
  g.rect(cx - 3, cy - 1, 6, 3).fill(0x1b2544);
  g.rect(cx - 1, cy - 4, 2, 1).rect(cx + 5, cy - 3, 1, 5).rect(cx + 4, cy + 2, 3, 2).fill(0xf5c542);
  g.circle(cx - 4, cy + 4, 3.5).fill(0x3fbf6b);
  g.moveTo(cx - 6, cy + 4).lineTo(cx - 4.5, cy + 5.5).lineTo(cx - 2, cy + 2.5).stroke({ width: 1, color: WHITE });
  for (const [index, [dx, dy]] of ([[-8, -6], [8, -6], [7, 5]] as const).entries()) {
    const twinkle = Math.floor(now / 170 + index * 1.4) % 3;
    if (twinkle === 0) g.rect(cx + dx - 1, cy + dy, 3, 1).rect(cx + dx, cy + dy - 1, 1, 3).fill(0xfff3a0);
    else if (twinkle === 1) g.rect(cx + dx, cy + dy, 1, 1).fill(0xfff3a0);
  }
}

/** A yellow warning sign: the session started changing files before it read the project's key documents. */
export function drawOnboardingWarning(g: Graphics, x: number, y: number, now: number): void {
  const blink = Math.floor(now / 450) % 2;
  const cx = Math.round(x);
  const cy = Math.round(y) - blink;
  g.poly([cx, cy - 8, cx + 8, cy + 6, cx - 8, cy + 6]).fill(INK);
  g.poly([cx, cy - 5.5, cx + 6, cy + 5, cx - 6, cy + 5]).fill(blink ? 0xffe17d : 0xf7c531);
  g.rect(cx - 1, cy - 2, 2, 4).rect(cx - 1, cy + 3, 2, 1).fill(INK);
}
