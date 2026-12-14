import { Graphics } from "pixi.js";
import { mixColor, type OfficeEnvironment } from "@agent-office/core";
import { TILE_SIZE, type Office } from "@agent-office/shared";

const T = TILE_SIZE;
/** How far the outdoor ground extends around the office, in tiles. */
export const OUTDOOR_BAND = 14;

const NIGHT = "#141a2e";
const GROUND: Record<string, string> = { default: "#5d8a4e", wet: "#4a7040", snow: "#dfe8ee", fog: "#7d9478" };
const DARKNESS = 0x0b1026;
const LAMP = 0xffd9a0;
const MONITOR = 0x8fd3ff;

const hex = (color: string) => Number.parseInt(color.slice(1), 16);

/**
 * Draws what the time of day does to the office: the outdoor ground, the sky in the windows,
 * darkness, lamps and glowing monitors. It is redrawn only when the environment changes, and
 * uses flat overlays rather than per-pixel lighting.
 */
export class LightingRenderer {
  /** Under everything: the ground around the office. */
  readonly ground = new Graphics();
  /** On the top walls of the rooms. */
  readonly windows = new Graphics();
  /** Over the furniture and characters. */
  readonly darkness = new Graphics();

  constructor(private readonly office: Office) {}

  draw(environment: OfficeEnvironment, workingAgentIds: ReadonlySet<string>): void {
    const { office } = this;
    const { lighting, weather } = environment;
    const width = office.width * T;
    const height = office.height * T;
    const band = OUTDOOR_BAND * T;
    const dark = 1 - lighting.ambientIntensity;

    const base =
      weather.condition === "snow"
        ? GROUND.snow
        : weather.condition === "rain" || weather.condition === "heavy_rain" || weather.condition === "thunderstorm"
          ? GROUND.wet
          : weather.condition === "fog"
            ? GROUND.fog
            : GROUND.default;
    const groundColor = mixColor(base as string, NIGHT, Math.min(0.85, dark * 1.15));
    this.ground.clear().rect(-band, -band, width + band * 2, height + band * 2).fill(hex(groundColor));
    // A few darker tufts so the ground is not a flat color. Their positions are fixed.
    for (let index = 0; index < 90; index++) {
      const x = -band + ((index * 127) % (width + band * 2));
      const y = -band + ((index * 311) % (height + band * 2));
      if (x > -6 && x < width && y > -6 && y < height) continue;
      this.ground.rect(x, y, 5, 2).rect(x + 1, y - 1, 3, 1);
    }
    this.ground.fill({ color: hex(mixColor(groundColor, "#000000", 0.18)) });
    // The way in: a path from the edge of the ground to the office entrance.
    this.ground.rect(-band, (office.height - 1) * T + 2, band, T - 4).fill({ color: hex(mixColor("#b9ad92", NIGHT, Math.min(0.8, dark))) });

    this.windows.clear();
    const tint = hex(lighting.windowTint);
    for (const room of office.rooms) {
      const { x, y, width: roomWidth } = room.bounds;
      const center = x + roomWidth / 2;
      for (let tile = x + 1; tile < x + roomWidth - 1; tile += 2) {
        // The room's name plate hangs in the middle of this wall and covers what is behind it.
        if (Math.abs(tile + 0.5 - center) < 1.2) continue;
        this.windows.rect(tile * T + 2, y * T + 6, 12, 7).fill(0x3a3448).rect(tile * T + 3, y * T + 7, 10, 5).fill(tint);
        this.windows.rect(tile * T + 7.5, y * T + 7, 1, 5).fill({ color: 0x3a3448, alpha: 0.8 });
      }
    }

    this.darkness.clear();
    const alpha = Math.max(0, Math.min(0.62, dark * 0.8));
    if (alpha < 0.02) return;
    const lit = lighting.indoorLightEnabled;
    // The corridors are darker than the rooms when the lamps are on.
    this.darkness.rect(0, 0, width, height).fill({ color: DARKNESS, alpha: lit ? alpha * 0.6 : alpha });
    if (!lit) return;
    for (const room of office.rooms) {
      const { x, y, width: roomWidth, height: roomHeight } = room.bounds;
      this.darkness.rect(x * T, y * T, roomWidth * T, roomHeight * T).cut();
    }
    for (const room of office.rooms) {
      const { x, y, width: roomWidth, height: roomHeight } = room.bounds;
      this.darkness.rect(x * T, y * T, roomWidth * T, roomHeight * T).fill({ color: DARKNESS, alpha: alpha * 0.22 });
      this.darkness
        .rect((x + 1) * T, (y + 1) * T, (roomWidth - 2) * T, (roomHeight - 2) * T)
        .fill({ color: LAMP, alpha: 0.05 + alpha * 0.08 });
    }
    // The monitors of agents that are working light up their desks.
    for (const desk of office.desks) {
      if (desk.agentId === undefined || !workingAgentIds.has(desk.agentId)) continue;
      this.darkness.rect(desk.x * T - 2, desk.y * T - 9, T + 4, 14).fill({ color: MONITOR, alpha: 0.1 + alpha * 0.35 });
    }
  }
}
