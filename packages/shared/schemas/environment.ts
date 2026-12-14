import { z } from "zod";

export const WEATHER_CONDITIONS = [
  "clear",
  "partly_cloudy",
  "cloudy",
  "rain",
  "heavy_rain",
  "snow",
  "thunderstorm",
  "fog",
  "unknown",
] as const;

export const WeatherLocationSchema = z.object({
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  city: z.string().trim().max(80).optional(),
  country: z.string().trim().max(80).optional(),
});

export const WeatherDataSchema = z.object({
  condition: z.enum(WEATHER_CONDITIONS),
  temperatureCelsius: z.number().optional(),
  humidity: z.number().optional(),
  windSpeed: z.number().optional(),
  observedAt: z.number().int().nonnegative(),
  provider: z.string(),
  /** Where the weather is for, as the provider resolved it. */
  place: z.string().optional(),
});

/** What the user chose for the office's surroundings. Weather is off until a location is set. */
export const EnvironmentSettingsSchema = z.object({
  /** Fetch real weather for `location`. This sends the location to the weather provider. */
  weatherEnabled: z.boolean(),
  location: WeatherLocationSchema,
  refreshMinutes: z.number().int().min(15).max(720),
  /** Animate rain, snow, fog and lightning outside the office. */
  weatherEffects: z.boolean(),
  /** Follow the local time of day. When off, the office is always shown in daylight. */
  dayNightEnabled: z.boolean(),
});

export const DEFAULT_ENVIRONMENT_SETTINGS: z.infer<typeof EnvironmentSettingsSchema> = {
  weatherEnabled: false,
  location: {},
  refreshMinutes: 30,
  weatherEffects: true,
  dayNightEnabled: true,
};
