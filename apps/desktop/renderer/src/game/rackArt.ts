import type { Graphics } from "pixi.js";
import { RACK_HOT_PERCENT, type Rack } from "@agent-office/core";

/**
 * What a long run looks like in the office: the server rack's lights, its fan and the heat above
 * it, and a digital board on the wall. Everything is drawn from `EngineState.rack`, so a rack
 * only looks busy while a run is in progress and only looks hot while this computer is.
 */

/** Processor or graphics memory use above this is what the fan and the heat stand for. */
export { RACK_HOT_PERCENT };
/** The rack's sprite is taller than its tile: it starts this many pixels above the tile's top. */
export const RACK_SPRITE_RISE = 10;
/** The board's height, and the narrowest and the suggested width, in pixels. */
export const SIGNBOARD_HEIGHT = 18;
export const SIGNBOARD_MIN_WIDTH = 40;
export const SIGNBOARD_WIDTH = 112;
/** Where one line of text fits on the board, relative to the board's top-left pixel. */
export const SIGNBOARD_TEXT = { x: 4, y: 3, height: 7, fontSize: 6 } as const;
/** How wide that line may be on a board `width` pixels wide; the lamp in the corner is left free. */
export const signboardTextWidth = (width: number) => Math.max(0, Math.max(SIGNBOARD_MIN_WIDTH, Math.round(width)) - 13);
export const SIGNBOARD_TEXT_COLOR = 0x9dffb0;
export const SIGNBOARD_DIM_TEXT_COLOR = 0x6f7b86;

/** Where the sprite's two indicator lights sit in each of its five bays, relative to the tile's top. */
const LED_ROWS = [-7, -2, 2, 7, 11] as const;

export const rackIsHot = (rack: Rack) => (rack.gpuVramPercent ?? 0) > RACK_HOT_PERCENT || (rack.cpuPercent ?? 0) > RACK_HOT_PERCENT;
/** The color for the board's text: lit while a run is in progress, dim for what the last run left. */
export const signboardTextColor = (rack: Rack) => (rack.isTrainingOrBenchmarking ? SIGNBOARD_TEXT_COLOR : SIGNBOARD_DIM_TEXT_COLOR);

/**
 * The board's line of text, for example `45% · Loss: 0.042 | Acc: 94.2%`; empty when the run
 * reported neither progress nor metrics. With `maxLength`, metrics that do not fit are left out.
 */
export function signboardText(rack: Rack, maxLength?: number): string {
  const percent = rack.progressPercent === undefined ? [] : [`${Math.round(rack.progressPercent)}%`];
  const metrics = rack.liveMetricLabel ? rack.liveMetricLabel.split(" | ") : [];
  const line = (count: number) => [...percent, ...(count > 0 ? [metrics.slice(0, count).join(" | ")] : [])].join(" · ");
  if (maxLength === undefined) return line(metrics.length);
  for (let count = metrics.length; count >= 0; count--) {
    if (line(count).length <= maxLength) return line(count);
  }
  return "";
}

/**
 * Draws over a `server-rack` tile whose top-left pixel is `(x, y)`: lights that flicker while a
 * run is in progress, and a spinning fan with heat rising while this computer runs hot. Draws
 * nothing otherwise, so an idle rack is just its sprite.
 */
export function drawRackActivity(g: Graphics, x: number, y: number, rack: Rack, now: number): void {
  if (rack.isTrainingOrBenchmarking) {
    for (const [row, top] of LED_ROWS.entries()) {
      const beat = Math.floor(now / 90 + row * 1.7);
      g.rect(x + 4, y + top, 1, 1).fill(beat % 2 ? 0xc9ffd9 : 0x1f6b3a);
      g.rect(x + 6, y + top, 1, 1).fill((beat + row) % 3 ? 0xffe08a : 0x7a5a16);
      // The bay's drive light runs along its vent.
      g.rect(x + 9 + ((beat + row) % 3), y + top, 1, 1).fill(0x9fd8ff);
    }
  }
  if (!rackIsHot(rack)) return;

  const cx = x + 10.5;
  const cy = y + 9.5;
  const turn = now / 40;
  g.circle(cx, cy, 3.5).fill(0x14161f).circle(cx, cy, 3.5).stroke({ width: 1, color: 0x6b7387 });
  for (const blade of [turn, turn + Math.PI / 2]) {
    const dx = Math.cos(blade) * 3;
    const dy = Math.sin(blade) * 3;
    g.moveTo(cx - dx, cy - dy).lineTo(cx + dx, cy + dy).stroke({ width: 1, color: 0xcfd6e6 });
  }
  g.rect(cx - 0.5, cy - 0.5, 1, 1).fill(0x2f3442);

  const top = y - RACK_SPRITE_RISE;
  for (let wisp = 0; wisp < 3; wisp++) {
    const life = (now / 1400 + wisp / 3) % 1;
    const wx = x + 3 + wisp * 4 + Math.sin(now / 230 + wisp * 2.1) * 1.5;
    const wy = top - 2 - life * 9;
    const alpha = 0.55 * (1 - life);
    g.rect(wx, wy, 2, 3).fill({ color: 0xffb46b, alpha });
    g.rect(wx + (wisp % 2 ? 1 : -1), wy - 2, 1, 2).fill({ color: 0xffd9a8, alpha: alpha * 0.7 });
  }
}

/**
 * Draws a digital board whose top-left pixel is `(x, y)`: a gauge filled to the run's progress
 * when the run reported it, a light travelling along the gauge when a run is in progress without
 * saying how far it is, and a dim, empty board when there is nothing to show. The text
 * (`signboardText`) goes on a label of its own at `SIGNBOARD_TEXT`.
 */
export function drawSignboard(g: Graphics, x: number, y: number, width: number, rack: Rack, now: number): void {
  const w = Math.max(SIGNBOARD_MIN_WIDTH, Math.round(width));
  const running = rack.isTrainingOrBenchmarking;
  const blink = Math.floor(now / 300) % 2 === 0;
  g.rect(x + 1, y + SIGNBOARD_HEIGHT, w - 2, 1).fill({ color: 0x000000, alpha: 0.25 });
  g.rect(x, y, w, SIGNBOARD_HEIGHT).fill(0x23202e);
  g.rect(x + 1, y + 1, w - 2, SIGNBOARD_HEIGHT - 2).fill(running ? 0x0f1a17 : 0x161a20);
  g.rect(x + w - 5, y + 3, 2, 2).fill(running ? (blink ? 0x5dff8a : 0x2f8f52) : 0x3a4350);

  const left = x + 3;
  const top = y + SIGNBOARD_HEIGHT - 6;
  const length = w - 6;
  g.rect(left, top, length, 3).fill(running ? 0x1f3a2c : 0x252a33);
  const percent = rack.progressPercent;
  if (percent !== undefined) {
    const filled = Math.round((length * Math.min(100, Math.max(0, percent))) / 100);
    if (filled > 0) g.rect(left, top, filled, 3).fill(running ? 0x4fd17a : 0x5c7a68);
    if (running && blink && filled > 0 && filled < length) g.rect(left + filled - 1, top, 1, 3).fill(0xd8ffe2);
  } else if (running) {
    // Not a level: the run has not said how far it is.
    const span = length - 5;
    const at = Math.abs(((now / 22) % (span * 2)) - span);
    g.rect(left + at, top, 5, 3).fill({ color: 0x4fd17a, alpha: 0.85 });
  }
}
