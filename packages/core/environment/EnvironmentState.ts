import type { Agent, AgentWorkload, EnvironmentSettings, WeatherData } from "@agent-office/shared";
import type { OfficeClock } from "./ClockService";
import { computeLighting, type EnvironmentLighting } from "./LightingController";
import { computeOfficeActivity, type OfficeActivityLevel } from "./OfficeActivityController";
import type { WeatherState } from "./WeatherService";

/** Everything the office's surroundings are drawn from. Rendering only reads this. */
export type OfficeEnvironment = {
  clock: OfficeClock;
  weather: WeatherData;
  lighting: EnvironmentLighting;
  activityLevel: OfficeActivityLevel;
  activeAgents: number;
  totalAgents: number;
  weatherEnabled: boolean;
  /** Whether rain, snow, fog and lightning should be animated. */
  weatherEffects: boolean;
  lastWeatherUpdateAt?: number;
  weatherError?: string;
};

/** Combines the clock, the weather and the team's activity into one state. Pure. */
export function buildEnvironment(
  clock: OfficeClock,
  weather: WeatherState,
  agents: readonly Agent[],
  workloads: readonly AgentWorkload[],
  settings: EnvironmentSettings,
): OfficeEnvironment {
  const activity = computeOfficeActivity(agents, workloads);
  return {
    clock,
    weather: weather.weather,
    lighting: computeLighting(clock, weather.enabled ? weather.weather : null, {
      dayNightEnabled: settings.dayNightEnabled,
      occupied: activity.activeAgents > 0,
    }),
    activityLevel: activity.level,
    activeAgents: activity.activeAgents,
    totalAgents: activity.totalAgents,
    weatherEnabled: weather.enabled,
    weatherEffects: settings.weatherEffects,
    ...(weather.lastUpdateAt !== undefined ? { lastWeatherUpdateAt: weather.lastUpdateAt } : {}),
    ...(weather.error !== undefined ? { weatherError: weather.error } : {}),
  };
}
