import type { WeatherData } from "@agent-office/shared";
import type { OfficeClock } from "./ClockService";

export const DAY_PHASES = ["sunrise", "morning", "day", "afternoon", "sunset", "night"] as const;
export type DayPhase = (typeof DAY_PHASES)[number];

/** The local hour at which each phase begins. */
export type DayPhaseConfig = Record<DayPhase, number>;

export const DEFAULT_DAY_PHASES: DayPhaseConfig = { sunrise: 5, morning: 7, day: 11, afternoon: 15, sunset: 18, night: 20 };

export type EnvironmentLighting = {
  phase: DayPhase;
  /** Overall brightness of the office, 0 (dark) to 1 (full daylight). */
  ambientIntensity: number;
  /** Direct sunlight coming through the windows, 0 to 1. */
  sunlightIntensity: number;
  indoorLightEnabled: boolean;
  /** Color of the sky as seen through the windows. */
  windowTint: string;
  shadowIntensity: number;
};

export type LightingOptions = {
  phases?: DayPhaseConfig;
  /** When false the office is always lit as at midday. */
  dayNightEnabled?: boolean;
  /** Whether anyone is working. An empty office on a weekend night stays dark. */
  occupied?: boolean;
};

type Keyframe = { ambient: number; sun: number; tint: string };

/** How the office looks at the moment each phase begins; in between, values are blended. */
const KEYFRAMES: Record<DayPhase, Keyframe> = {
  // The sun is still below the horizon when sunrise begins, so the whole night has no sunlight.
  sunrise: { ambient: 0.32, sun: 0, tint: "#4a5a8c" },
  morning: { ambient: 0.78, sun: 0.6, tint: "#ffd9a8" },
  day: { ambient: 1, sun: 1, tint: "#bfe3ff" },
  afternoon: { ambient: 0.95, sun: 0.85, tint: "#ffe6b8" },
  sunset: { ambient: 0.7, sun: 0.45, tint: "#ff9d5c" },
  night: { ambient: 0.3, sun: 0, tint: "#1b2444" },
};

/** How much each kind of weather dims the sun and the room, and how grey it makes the sky. */
const WEATHER_EFFECT: Record<WeatherData["condition"], { sun: number; ambient: number; grey: number }> = {
  clear: { sun: 1, ambient: 1, grey: 0 },
  unknown: { sun: 1, ambient: 1, grey: 0 },
  partly_cloudy: { sun: 0.85, ambient: 0.98, grey: 0.2 },
  cloudy: { sun: 0.55, ambient: 0.92, grey: 0.6 },
  fog: { sun: 0.45, ambient: 0.9, grey: 0.75 },
  snow: { sun: 0.6, ambient: 0.95, grey: 0.5 },
  rain: { sun: 0.4, ambient: 0.86, grey: 0.7 },
  heavy_rain: { sun: 0.25, ambient: 0.8, grey: 0.85 },
  thunderstorm: { sun: 0.15, ambient: 0.74, grey: 0.95 },
};
const OVERCAST = "#8e97a3";
/** Below this brightness the lamps come on. */
const LAMP_THRESHOLD = 0.8;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Blends two "#rrggbb" colors. */
export function mixColor(from: string, to: string, t: number): string {
  const channel = (hex: string, shift: number) => (Number.parseInt(hex.slice(1), 16) >> shift) & 0xff;
  return `#${[16, 8, 0]
    .map((shift) => Math.round(lerp(channel(from, shift), channel(to, shift), t)).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The phase a local time falls in. `hour` may be fractional. */
export function phaseAt(hour: number, phases: DayPhaseConfig = DEFAULT_DAY_PHASES): DayPhase {
  let current: DayPhase = "night";
  for (const phase of DAY_PHASES) {
    if (hour >= phases[phase]) current = phase;
  }
  return current;
}

/**
 * The lighting for a moment in time. Values move continuously through the day: each phase
 * starts at its keyframe and blends into the next one, so there is never a jump at a boundary.
 */
export function computeLighting(clock: OfficeClock, weather: WeatherData | null, options: LightingOptions = {}): EnvironmentLighting {
  const phases = options.phases ?? DEFAULT_DAY_PHASES;
  const dayNight = options.dayNightEnabled !== false;
  const hour = dayNight ? clock.hour + clock.minute / 60 : 12;
  const phase = phaseAt(hour, phases);

  const next = DAY_PHASES[(DAY_PHASES.indexOf(phase) + 1) % DAY_PHASES.length] as DayPhase;
  const start = phases[phase];
  // The night runs past midnight into the next sunrise.
  const length = (phases[next] - start + 24) % 24 || 24;
  const progress = ((hour - start + 24) % 24) / length;
  const from = KEYFRAMES[phase];
  const to = KEYFRAMES[next];

  const effect = WEATHER_EFFECT[weather?.condition ?? "unknown"];
  const sunlightIntensity = lerp(from.sun, to.sun, progress) * effect.sun;
  const ambientIntensity = lerp(from.ambient, to.ambient, progress) * effect.ambient;
  // Lamps are on when it is dim, unless it is the weekend and nobody is in.
  const someoneIn = options.occupied === true || !clock.isWeekend;

  return {
    phase,
    ambientIntensity: Math.round(ambientIntensity * 1000) / 1000,
    sunlightIntensity: Math.round(sunlightIntensity * 1000) / 1000,
    indoorLightEnabled: ambientIntensity < LAMP_THRESHOLD && someoneIn,
    windowTint: mixColor(mixColor(from.tint, to.tint, progress), OVERCAST, effect.grey * Math.min(1, lerp(from.sun, to.sun, progress) + 0.25)),
    // Shadows are longest when the sun is low and gone when there is no sun.
    shadowIntensity: sunlightIntensity <= 0 ? 0 : Math.round((0.2 + (1 - sunlightIntensity) * 0.5) * 1000) / 1000,
  };
}
