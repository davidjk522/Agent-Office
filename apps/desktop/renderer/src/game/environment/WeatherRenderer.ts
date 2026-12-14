import { Graphics } from "pixi.js";
import { TILE_SIZE, type Office, type WeatherData } from "@agent-office/shared";
import { OUTDOOR_BAND } from "./LightingRenderer";

const T = TILE_SIZE;

type Kind = "none" | "rain" | "snow";
const EFFECTS: Record<WeatherData["condition"], { kind: Kind; particles: number; fog: number; lightning: boolean }> = {
  clear: { kind: "none", particles: 0, fog: 0, lightning: false },
  partly_cloudy: { kind: "none", particles: 0, fog: 0, lightning: false },
  cloudy: { kind: "none", particles: 0, fog: 0.06, lightning: false },
  unknown: { kind: "none", particles: 0, fog: 0, lightning: false },
  fog: { kind: "none", particles: 0, fog: 0.3, lightning: false },
  rain: { kind: "rain", particles: 110, fog: 0.05, lightning: false },
  heavy_rain: { kind: "rain", particles: 200, fog: 0.1, lightning: false },
  thunderstorm: { kind: "rain", particles: 200, fog: 0.12, lightning: true },
  snow: { kind: "snow", particles: 90, fog: 0.04, lightning: false },
};
const MAX_PARTICLES = 200;
/** A full fade in or out takes this long, so the weather never switches abruptly. */
const FADE_MS = 1500;

type Particle = { x: number; y: number; speed: number; drift: number };

/**
 * Animates the weather outside the office: rain, snow, fog and lightning are drawn only on the
 * ground around the building, never indoors.
 */
export class WeatherRenderer {
  readonly view = new Graphics();
  private readonly particles: Particle[] = [];
  private condition: WeatherData["condition"] = "unknown";
  /** What is falling right now; it changes only once the previous kind has faded out. */
  private kind: Kind = "none";
  private amount = 0;
  private fog = 0;
  private flashUntil = 0;
  private nextFlashAt = 0;
  private readonly left: number;
  private readonly top: number;
  private readonly width: number;
  private readonly height: number;

  constructor(private readonly office: Office) {
    const band = OUTDOOR_BAND * T;
    this.left = -band;
    this.top = -band;
    this.width = office.width * T + band * 2;
    this.height = office.height * T + band * 2;
    for (let index = 0; index < MAX_PARTICLES; index++) {
      this.particles.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        speed: 0.75 + Math.random() * 0.5,
        drift: Math.random() * Math.PI * 2,
      });
    }
  }

  /** Sets the weather to show. Pass "unknown" to show none. */
  setCondition(condition: WeatherData["condition"]): void {
    this.condition = condition;
  }

  /** True while there is anything to animate; lets the caller skip idle frames. */
  get active(): boolean {
    const effect = EFFECTS[this.condition];
    return this.amount > 0 || this.fog > 0 || effect.kind !== "none" || effect.fog > 0 || effect.lightning;
  }

  update(nowMs: number, deltaMs: number): void {
    const effect = EFFECTS[this.condition];
    const step = deltaMs / FADE_MS;
    const toward = (value: number, target: number) => value + Math.max(-step, Math.min(step, target - value));
    if (effect.kind !== this.kind && this.amount <= 0.001) this.kind = effect.kind;
    this.amount = toward(this.amount, effect.kind === this.kind ? effect.particles / MAX_PARTICLES : 0);
    this.fog = toward(this.fog, effect.fog);

    const g = this.view;
    g.clear();
    const right = this.office.width * T;
    const bottom = this.office.height * T;

    if (this.fog > 0.005) {
      // Four strips around the building, so the office itself stays clear.
      g.rect(this.left, this.top, this.width, -this.top)
        .rect(this.left, bottom, this.width, this.top + this.height - bottom)
        .rect(this.left, 0, -this.left, bottom)
        .rect(right, 0, this.left + this.width - right, bottom)
        .fill({ color: 0xcfd6dc, alpha: this.fog });
    }

    const count = Math.round(this.amount * MAX_PARTICLES);
    if (count > 0 && this.kind !== "none") {
      const rain = this.kind === "rain";
      const fall = (rain ? 0.42 : 0.045) * deltaMs;
      for (let index = 0; index < count; index++) {
        const particle = this.particles[index] as Particle;
        particle.y += fall * particle.speed;
        particle.x += rain ? -fall * 0.25 : Math.sin(nowMs / 900 + particle.drift) * 0.02 * deltaMs;
        if (particle.y > this.height) particle.y -= this.height;
        if (particle.x < 0) particle.x += this.width;
        else if (particle.x > this.width) particle.x -= this.width;
        const x = this.left + particle.x;
        const y = this.top + particle.y;
        // Nothing falls inside the building.
        if (x > -2 && x < right && y > -6 && y < bottom) continue;
        if (rain) g.rect(x, y, 1, 5);
        else g.rect(x, y, 2, 2);
      }
      g.fill({ color: rain ? 0xa9c8e8 : 0xffffff, alpha: rain ? 0.6 : 0.9 });
    }

    if (effect.lightning) {
      if (nowMs > this.nextFlashAt) {
        this.flashUntil = nowMs + 130;
        this.nextFlashAt = nowMs + 5000 + Math.random() * 9000;
      }
      if (nowMs < this.flashUntil) g.rect(this.left, this.top, this.width, this.height).fill({ color: 0xffffff, alpha: 0.28 });
    }
  }
}
