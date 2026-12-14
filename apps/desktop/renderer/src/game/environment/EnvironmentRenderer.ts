import type { OfficeEnvironment } from "@agent-office/core";
import type { Office } from "@agent-office/shared";
import { LightingRenderer } from "./LightingRenderer";
import { WeatherRenderer } from "./WeatherRenderer";

/**
 * Draws the office's surroundings from an `OfficeEnvironment`. It decides nothing about time,
 * weather or agents itself: it is handed a finished state and paints it.
 */
export class EnvironmentRenderer {
  readonly lighting: LightingRenderer;
  readonly weather: WeatherRenderer;
  private shown = "";

  constructor(office: Office) {
    this.lighting = new LightingRenderer(office);
    this.weather = new WeatherRenderer(office);
  }

  /** Shows an environment. Redraws the static layers only when something they depend on changed. */
  apply(environment: OfficeEnvironment, workingAgentIds: ReadonlySet<string>): void {
    this.weather.setCondition(environment.weatherEnabled && environment.weatherEffects ? environment.weather.condition : "unknown");
    const key = JSON.stringify([environment.lighting, environment.weatherEnabled ? environment.weather.condition : "", [...workingAgentIds].sort()]);
    if (key === this.shown) return;
    this.shown = key;
    this.lighting.draw(environment, workingAgentIds);
  }

  /** Advances the weather animation by one frame. */
  update(nowMs: number, deltaMs: number): void {
    if (this.weather.active) this.weather.update(nowMs, deltaMs);
  }
}
