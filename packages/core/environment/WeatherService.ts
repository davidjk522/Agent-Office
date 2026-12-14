import type { WeatherData, WeatherLocation } from "@agent-office/shared";

/** Any source of current weather. The application depends on this, not on a particular API. */
export interface WeatherProvider {
  readonly name: string;
  /** Text the provider's license requires to be shown next to its data. */
  readonly attribution: string;
  getCurrentWeather(location: WeatherLocation): Promise<WeatherData>;
}

export type WeatherState = {
  enabled: boolean;
  /** The latest known weather; `condition` is "unknown" when there is none. */
  weather: WeatherData;
  /** When `weather` was last fetched successfully. */
  lastUpdateAt?: number;
  /** Why the last attempt failed, if it did. `weather` is then the cached value. */
  error?: string;
  attribution: string;
};

export type WeatherConfig = { enabled: boolean; location: WeatherLocation; refreshMinutes: number };
type Cached = { key: string; weather: WeatherData; fetchedAt: number };

export type WeatherServiceOptions = {
  provider: WeatherProvider;
  /** Where the last successful result is kept between runs, for use when offline. */
  cache: { load(): unknown; save(value: unknown): void };
  now?: () => number;
};

const RETRY_MS = 60_000;
const locationKey = (location: WeatherLocation) =>
  [location.latitude ?? "", location.longitude ?? "", location.city?.toLowerCase() ?? "", location.country?.toLowerCase() ?? ""].join("|");
export const hasLocation = (location: WeatherLocation) =>
  (location.latitude !== undefined && location.longitude !== undefined) || (location.city ?? "") !== "";

/**
 * Fetches the weather for the configured place on a timer and keeps the last good result.
 * It never throws and never blocks anything: callers read `getState()` and get told about
 * changes. When a fetch fails, the cached weather stays in use and the error is reported.
 */
export class WeatherService {
  private readonly provider: WeatherProvider;
  private readonly cache: WeatherServiceOptions["cache"];
  private readonly now: () => number;
  private config: WeatherConfig = { enabled: false, location: {}, refreshMinutes: 30 };
  private cached: Cached | null = null;
  private error: string | undefined;
  private lastAttemptAt = Number.NEGATIVE_INFINITY;
  private fetching: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<(state: WeatherState) => void>();

  constructor(options: WeatherServiceOptions) {
    this.provider = options.provider;
    this.cache = options.cache;
    this.now = options.now ?? Date.now;
    try {
      const stored = this.cache.load() as Partial<Cached> | null;
      if (stored && typeof stored.key === "string" && typeof stored.fetchedAt === "number" && stored.weather) {
        this.cached = stored as Cached;
      }
    } catch {
      // A broken cache only means starting without weather.
    }
  }

  /** Applies the user's settings. A new place or switching weather on fetches at once. */
  configure(config: WeatherConfig): Promise<void> {
    const changed = locationKey(config.location) !== locationKey(this.config.location) || config.enabled !== this.config.enabled;
    const intervalChanged = config.refreshMinutes !== this.config.refreshMinutes;
    this.config = config;

    if (changed || intervalChanged) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      if (this.active()) {
        this.timer = setInterval(() => void this.refresh(), config.refreshMinutes * 60_000);
        // Does not keep a Node process alive on its own.
        (this.timer as { unref?: () => void }).unref?.();
      }
    }
    if (!changed) return Promise.resolve();
    this.error = undefined;
    this.emit();
    return this.active() ? this.refresh(true) : Promise.resolve();
  }

  /** Fetches now. Without `force`, an attempt made less than a minute ago is not repeated. */
  refresh(force = false): Promise<void> {
    if (!this.active()) return Promise.resolve();
    if (this.fetching) return this.fetching;
    if (!force && this.now() - this.lastAttemptAt < RETRY_MS) return Promise.resolve();

    this.lastAttemptAt = this.now();
    const key = locationKey(this.config.location);
    this.fetching = this.provider
      .getCurrentWeather(this.config.location)
      .then((weather) => {
        // The user may have changed the place while this was on its way.
        if (key !== locationKey(this.config.location)) return;
        this.cached = { key, weather, fetchedAt: this.now() };
        this.error = undefined;
        try {
          this.cache.save(this.cached);
        } catch {
          // Not being able to cache is not a reason to drop a good result.
        }
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.fetching = null;
        this.emit();
      });
    return this.fetching;
  }

  getState(): WeatherState {
    const usable = this.active() && this.cached?.key === locationKey(this.config.location) ? this.cached : null;
    return {
      enabled: this.active(),
      weather: usable?.weather ?? { condition: "unknown", observedAt: this.now(), provider: this.active() ? this.provider.name : "none" },
      ...(usable ? { lastUpdateAt: usable.fetchedAt } : {}),
      ...(this.error !== undefined && this.active() ? { error: this.error } : {}),
      attribution: this.provider.attribution,
    };
  }

  onChange(listener: (state: WeatherState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  private active(): boolean {
    return this.config.enabled && hasLocation(this.config.location);
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }
}

/** WMO weather interpretation codes, as returned by Open-Meteo. */
export function conditionFromWmoCode(code: number): WeatherData["condition"] {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partly_cloudy";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code === 65 || code === 67 || code === 82) return "heavy_rain";
  if ((code >= 51 && code <= 67) || code === 80 || code === 81) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95 && code <= 99) return "thunderstorm";
  return "unknown";
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Weather from Open-Meteo (https://open-meteo.com). No API key. The free API is for
 * non-commercial use, limited to 10,000 calls a day, and its data is licensed CC BY 4.0, which
 * requires the attribution below to be shown.
 */
export function createOpenMeteoProvider(fetchFn: Fetch = (url, init) => fetch(url, init), timeoutMs = 8000): WeatherProvider {
  const places = new Map<string, { latitude: number; longitude: number; place: string }>();
  const get = async (url: string): Promise<Record<string, unknown>> => {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`The weather service answered ${response.status}.`);
    return (await response.json()) as Record<string, unknown>;
  };

  return {
    name: "Open-Meteo",
    attribution: "Weather data by Open-Meteo.com (CC BY 4.0)",
    async getCurrentWeather(location) {
      let { latitude, longitude } = location;
      let place = [location.city, location.country].filter(Boolean).join(", ") || undefined;

      if (latitude === undefined || longitude === undefined) {
        const query = [location.city, location.country].filter(Boolean).join(", ");
        if (!location.city) throw new Error("No weather location is set.");
        let found = places.get(query);
        if (!found) {
          const data = await get(
            `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location.city)}&count=10&language=en&format=json`,
          );
          const results = (Array.isArray(data.results) ? data.results : []) as Array<Record<string, unknown>>;
          const wanted = location.country?.toLowerCase();
          const match =
            results.find((result) => !wanted || String(result.country ?? "").toLowerCase() === wanted || String(result.country_code ?? "").toLowerCase() === wanted) ??
            (wanted ? undefined : results[0]);
          if (!match || typeof match.latitude !== "number" || typeof match.longitude !== "number") {
            throw new Error(`No place called "${query}" was found.`);
          }
          found = {
            latitude: match.latitude,
            longitude: match.longitude,
            place: [match.name, match.country].filter((part) => typeof part === "string" && part !== "").join(", "),
          };
          places.set(query, found);
        }
        ({ latitude, longitude, place } = found);
      }

      const data = await get(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m`,
      );
      const current = data.current as Record<string, unknown> | undefined;
      if (!current || typeof current.weather_code !== "number") throw new Error("The weather service sent an answer without current weather.");
      const number = (value: unknown) => (typeof value === "number" ? value : undefined);
      const temperatureCelsius = number(current.temperature_2m);
      const humidity = number(current.relative_humidity_2m);
      const windSpeed = number(current.wind_speed_10m);
      return {
        condition: conditionFromWmoCode(current.weather_code),
        ...(temperatureCelsius !== undefined ? { temperatureCelsius } : {}),
        ...(humidity !== undefined ? { humidity } : {}),
        ...(windSpeed !== undefined ? { windSpeed } : {}),
        observedAt: Date.now(),
        provider: "Open-Meteo",
        ...(place ? { place } : {}),
      };
    },
  };
}
