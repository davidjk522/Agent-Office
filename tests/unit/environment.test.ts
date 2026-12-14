import { afterEach, describe, expect, it, vi } from "vitest";
import { createCustomAdapter, type CustomEvent } from "@agent-office/adapters/custom";
import {
  AgentTimeTracker,
  buildEnvironment,
  ClockService,
  computeLighting,
  computeOfficeActivity,
  conditionFromWmoCode,
  createOpenMeteoProvider,
  DAY_PHASES,
  DEFAULT_DAY_PHASES,
  EventGateway,
  MemoryStorage,
  OfficeEngine,
  phaseAt,
  WeatherService,
  type OfficeClock,
  type WeatherProvider,
  type WeatherState,
} from "@agent-office/core";
import { DEFAULT_ENVIRONMENT_SETTINGS, type WeatherData } from "@agent-office/shared";
import { loadSampleConfig } from "./helpers";

// 2026-12-14 is a Monday; 2026-12-19 is a Saturday.
const utc = (iso: string) => Date.parse(`${iso}Z`);
const clockAt = (iso: string, zone = "UTC") => new ClockService({ now: () => utc(iso), timeZone: () => zone }).read();

afterEach(() => vi.useRealTimers());

describe("ClockService", () => {
  it("reports local date and time for the timezone", () => {
    expect(clockAt("2026-12-14T05:35:00", "Asia/Seoul")).toEqual({
      timestamp: utc("2026-12-14T05:35:00"),
      localDate: "2026-12-14",
      localTime: "14:35",
      timezone: "Asia/Seoul",
      hour: 14,
      minute: 35,
      weekday: "Monday",
      isWeekend: false,
    });
    // The same instant is still the previous day, and a Sunday, in Los Angeles.
    expect(clockAt("2026-12-14T05:35:00", "America/Los_Angeles")).toMatchObject({
      localDate: "2026-12-13",
      localTime: "21:35",
      weekday: "Sunday",
      isWeekend: true,
    });
    expect(clockAt("2026-12-14T00:05:00")).toMatchObject({ localTime: "00:05", hour: 0 });
  });

  it("follows the system clock and a timezone change while running", () => {
    vi.useFakeTimers();
    let now = utc("2026-12-14T08:59:30");
    let zone = "UTC";
    const seen: string[] = [];
    const stop = new ClockService({ now: () => now, timeZone: () => zone }).watch((clock) => seen.push(`${clock.localTime} ${clock.timezone}`));
    expect(seen).toEqual(["08:59 UTC"]);

    now += 20_000;
    vi.advanceTimersByTime(1000);
    expect(seen).toHaveLength(1);
    now += 15_000;
    vi.advanceTimersByTime(1000);
    expect(seen.at(-1)).toBe("09:00 UTC");

    zone = "Asia/Tokyo";
    vi.advanceTimersByTime(1000);
    expect(seen.at(-1)).toBe("18:00 Asia/Tokyo");

    stop();
    now += 3_600_000;
    vi.advanceTimersByTime(5000);
    expect(seen).toHaveLength(3);
  });
});

describe("lighting", () => {
  const at = (time: string, weather: WeatherData["condition"] | null = null, options = {}) =>
    computeLighting(clockAt(`2026-12-14T${time}:00`), weather ? { condition: weather, observedAt: 0, provider: "test" } : null, options);

  it.each([
    ["04:59", "night"],
    ["05:00", "sunrise"],
    ["06:59", "sunrise"],
    ["07:00", "morning"],
    ["11:00", "day"],
    ["14:59", "day"],
    ["15:00", "afternoon"],
    ["18:00", "sunset"],
    ["19:59", "sunset"],
    ["20:00", "night"],
    ["23:59", "night"],
    ["00:00", "night"],
  ] as const)("%s is %s", (time, phase) => {
    expect(at(time).phase).toBe(phase);
  });

  it("uses configured phase boundaries", () => {
    expect(phaseAt(6.5, { ...DEFAULT_DAY_PHASES, morning: 6 })).toBe("morning");
    expect(computeLighting(clockAt("2026-12-14T21:00:00"), null, { phases: { ...DEFAULT_DAY_PHASES, night: 22 } }).phase).toBe("sunset");
  });

  it("changes smoothly: no jump at any phase boundary or at midnight", () => {
    const minutes = (total: number) => `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    for (const boundary of [...DAY_PHASES.map((phase) => DEFAULT_DAY_PHASES[phase] * 60), 24 * 60]) {
      const before = at(minutes(boundary - 1 + 24 * 60));
      const after = at(minutes(boundary));
      expect(Math.abs(after.ambientIntensity - before.ambientIntensity)).toBeLessThan(0.02);
      expect(Math.abs(after.sunlightIntensity - before.sunlightIntensity)).toBeLessThan(0.02);
    }
    // And it does change over the day.
    expect(at("12:00").ambientIntensity).toBeGreaterThan(at("06:00").ambientIntensity);
    expect(at("06:00").ambientIntensity).toBeGreaterThan(at("02:00").ambientIntensity);
    expect(at("19:00").sunlightIntensity).toBeLessThan(at("16:00").sunlightIntensity);
  });

  it("turns the lamps on when it is dark and has no sunlight at night", () => {
    expect(at("12:00")).toMatchObject({ indoorLightEnabled: false, ambientIntensity: 0.988 });
    expect(at("22:00")).toMatchObject({ indoorLightEnabled: true, sunlightIntensity: 0, shadowIntensity: 0 });
    expect(at("19:00").indoorLightEnabled).toBe(true);
    expect(at("17:00").shadowIntensity).toBeGreaterThan(at("12:00").shadowIntensity);
  });

  it("dims with bad weather and greys the sky", () => {
    const clear = at("12:00", "clear");
    const storm = at("12:00", "thunderstorm");
    expect(storm.sunlightIntensity).toBeLessThan(clear.sunlightIntensity * 0.3);
    expect(storm.ambientIntensity).toBeLessThan(clear.ambientIntensity);
    expect(storm.indoorLightEnabled).toBe(true);
    expect(storm.windowTint).not.toBe(clear.windowTint);
    expect(at("12:00", "unknown")).toEqual(at("12:00"));
  });

  it("can be switched to permanent daylight", () => {
    expect(at("23:00", null, { dayNightEnabled: false })).toMatchObject({ phase: "day", indoorLightEnabled: false });
  });

  it("leaves an empty office dark on a weekend night, but lights it when someone works", () => {
    const saturdayNight = clockAt("2026-12-19T23:00:00");
    expect(saturdayNight.isWeekend).toBe(true);
    expect(computeLighting(saturdayNight, null).indoorLightEnabled).toBe(false);
    expect(computeLighting(saturdayNight, null, { occupied: true }).indoorLightEnabled).toBe(true);
    expect(computeLighting(clockAt("2026-12-14T23:00:00"), null).indoorLightEnabled).toBe(true);
  });
});

describe("weather", () => {
  const SEOUL = { city: "Seoul" };
  function service(results: Array<WeatherData | Error>, cache = new Map<string, unknown>()) {
    let now = 1_000_000;
    const calls: unknown[] = [];
    const provider: WeatherProvider = {
      name: "fake",
      attribution: "Fake weather",
      getCurrentWeather: async (location) => {
        calls.push(location);
        const next = results.shift() ?? new Error("no more results");
        if (next instanceof Error) throw next;
        return next;
      },
    };
    const weather = new WeatherService({
      provider,
      cache: { load: () => cache.get("w") ?? null, save: (value) => cache.set("w", value) },
      now: () => now,
    });
    const states: WeatherState[] = [];
    weather.onChange((state) => states.push(state));
    cleanup.push(() => weather.dispose());
    return { weather, calls, states, cache, advance: (ms: number) => (now += ms), now: () => now };
  }
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const task of cleanup.splice(0)) task();
  });
  const rain: WeatherData = { condition: "rain", temperatureCelsius: 7.5, observedAt: 1, provider: "fake" };
  const snow: WeatherData = { condition: "snow", temperatureCelsius: -2, observedAt: 2, provider: "fake" };
  const on = { enabled: true, location: SEOUL, refreshMinutes: 30 };

  it("is off and asks nobody until the user enables it and sets a place", async () => {
    const { weather, calls } = service([rain]);
    expect(weather.getState()).toMatchObject({ enabled: false, weather: { condition: "unknown", provider: "none" } });
    await weather.configure({ enabled: true, location: {}, refreshMinutes: 30 });
    await weather.configure({ enabled: false, location: SEOUL, refreshMinutes: 30 });
    await weather.refresh(true);
    expect(calls).toEqual([]);
    expect(weather.getState().enabled).toBe(false);
  });

  it("fetches when enabled and reports the result with its time", async () => {
    const { weather, calls, states, now } = service([rain]);
    await weather.configure(on);
    expect(calls).toEqual([SEOUL]);
    expect(weather.getState()).toEqual({ enabled: true, weather: rain, lastUpdateAt: now(), attribution: "Fake weather" });
    expect(states.at(-1)?.weather.condition).toBe("rain");
  });

  it("keeps the last good weather when a refresh fails, and says so", async () => {
    const { weather, advance } = service([rain, new Error("getaddrinfo ENOTFOUND")]);
    await weather.configure(on);
    const fetchedAt = weather.getState().lastUpdateAt;
    advance(31 * 60_000);
    await weather.refresh();
    expect(weather.getState()).toMatchObject({ weather: rain, lastUpdateAt: fetchedAt, error: "getaddrinfo ENOTFOUND" });
  });

  it("reports unknown weather rather than inventing one when nothing was ever fetched", async () => {
    const { weather } = service([new Error("offline")]);
    await weather.configure(on);
    expect(weather.getState()).toMatchObject({ enabled: true, weather: { condition: "unknown" }, error: "offline" });
    expect(weather.getState().lastUpdateAt).toBeUndefined();
  });

  it("uses the cached weather from the last run while offline", async () => {
    const first = service([rain]);
    await first.weather.configure(on);

    const second = service([new Error("offline")], first.cache);
    await second.weather.configure(on);
    expect(second.weather.getState()).toMatchObject({ weather: rain, error: "offline" });

    // The cache is for one place only.
    const elsewhere = service([new Error("offline")], first.cache);
    await elsewhere.weather.configure({ ...on, location: { city: "Oslo" } });
    expect(elsewhere.weather.getState().weather.condition).toBe("unknown");
  });

  it("refreshes on its interval and not more often than once a minute", async () => {
    vi.useFakeTimers();
    const { weather, calls, advance } = service([rain, snow, snow]);
    await weather.configure({ ...on, refreshMinutes: 15 });
    expect(calls).toHaveLength(1);

    await weather.refresh();
    expect(calls).toHaveLength(1);

    advance(15 * 60_000);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(calls).toHaveLength(2);
    expect(weather.getState().weather.condition).toBe("snow");

    await weather.configure({ ...on, enabled: false, refreshMinutes: 15 });
    advance(60 * 60_000);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(calls).toHaveLength(2);
  });

  it("fetches again at once when the place changes", async () => {
    const { weather, calls } = service([rain, snow]);
    await weather.configure(on);
    await weather.configure({ ...on, location: { city: "Oslo" } });
    expect(calls).toEqual([SEOUL, { city: "Oslo" }]);
    expect(weather.getState().weather.condition).toBe("snow");
  });

  it.each([
    [0, "clear"],
    [2, "partly_cloudy"],
    [3, "cloudy"],
    [45, "fog"],
    [53, "rain"],
    [63, "rain"],
    [65, "heavy_rain"],
    [73, "snow"],
    [80, "rain"],
    [82, "heavy_rain"],
    [86, "snow"],
    [95, "thunderstorm"],
    [42, "unknown"],
  ] as const)("maps WMO code %i to %s", (code, condition) => {
    expect(conditionFromWmoCode(code)).toBe(condition);
  });

  describe("Open-Meteo provider", () => {
    const answers = (routes: Record<string, unknown>) => {
      const urls: string[] = [];
      const fetchFn = async (url: string) => {
        urls.push(url);
        const key = Object.keys(routes).find((candidate) => url.includes(candidate));
        const body = key ? routes[key] : undefined;
        return { ok: body !== undefined && !(body instanceof Error), status: body === undefined ? 404 : 500, json: async () => body };
      };
      return { fetchFn, urls };
    };
    const forecast = { current: { temperature_2m: 3.3, relative_humidity_2m: 70, weather_code: 3, wind_speed_10m: 8.4 } };
    const places = {
      results: [
        { name: "Paris", country: "United States", country_code: "US", latitude: 33.66, longitude: -95.55 },
        { name: "Paris", country: "France", country_code: "FR", latitude: 48.85, longitude: 2.35 },
      ],
    };

    it("looks the city up once, then asks for the current weather at its coordinates", async () => {
      const { fetchFn, urls } = answers({ "geocoding-api": places, "/v1/forecast": forecast });
      const provider = createOpenMeteoProvider(fetchFn);
      const weather = await provider.getCurrentWeather({ city: "Paris", country: "France" });
      expect(weather).toMatchObject({
        condition: "cloudy",
        temperatureCelsius: 3.3,
        humidity: 70,
        windSpeed: 8.4,
        provider: "Open-Meteo",
        place: "Paris, France",
      });
      expect(urls[0]).toContain("name=Paris");
      expect(urls[1]).toContain("latitude=48.85&longitude=2.35");
      expect(urls[1]).toContain("current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m");

      await provider.getCurrentWeather({ city: "Paris", country: "France" });
      expect(urls.filter((url) => url.includes("geocoding-api"))).toHaveLength(1);
      expect(provider.attribution).toContain("Open-Meteo");
    });

    it("uses coordinates directly when they are given", async () => {
      const { fetchFn, urls } = answers({ "/v1/forecast": forecast });
      await createOpenMeteoProvider(fetchFn).getCurrentWeather({ latitude: 37.57, longitude: 126.98 });
      expect(urls).toHaveLength(1);
      expect(urls[0]).toContain("latitude=37.57&longitude=126.98");
    });

    it("fails with a clear message for unknown places, missing data and server errors", async () => {
      const provider = (routes: Record<string, unknown>) => createOpenMeteoProvider(answers(routes).fetchFn);
      await expect(provider({ "geocoding-api": {} }).getCurrentWeather({ city: "Nowhereville" })).rejects.toThrow('No place called "Nowhereville" was found.');
      await expect(provider({ "geocoding-api": places }).getCurrentWeather({ city: "Paris", country: "Japan" })).rejects.toThrow("No place called");
      await expect(provider({ "/v1/forecast": {} }).getCurrentWeather({ latitude: 1, longitude: 2 })).rejects.toThrow("without current weather");
      await expect(provider({}).getCurrentWeather({ latitude: 1, longitude: 2 })).rejects.toThrow("answered 404");
      await expect(provider({}).getCurrentWeather({})).rejects.toThrow("No weather location is set.");
    });
  });
});

describe("agent activity in the environment", () => {
  function setup() {
    let now = utc("2026-12-14T09:00:00");
    const engine = new OfficeEngine(new MemoryStorage(), () => now);
    engine.load();
    engine.execute({ type: "importConfig", raw: loadSampleConfig() });
    const gateway = new EventGateway(engine, [createCustomAdapter()], () => now);
    const send = (event: CustomEvent) => gateway.ingest("custom", event);
    const activity = () => computeOfficeActivity(engine.getState().agents, engine.getState().workloads);
    const metrics = (agentId: string) => engine.getState().timeMetrics.find((entry) => entry.agentId === agentId)!;
    return { engine, send, activity, metrics, advance: (ms: number) => (now += ms), now: () => now };
  }
  const OFF: WeatherState = { enabled: false, weather: { condition: "unknown", observedAt: 0, provider: "none" }, attribution: "" };

  it("rates the office by how many agents are observed working", () => {
    const { send, activity } = setup();
    expect(activity()).toEqual({ level: "quiet", activeAgents: 0, totalAgents: 5 });

    send({ type: "task.started", agentId: "coder", taskId: "a" });
    expect(activity()).toMatchObject({ level: "normal", activeAgents: 1 });
    send({ type: "task.started", agentId: "tester", taskId: "b" });
    send({ type: "tool.started", agentId: "reviewer", payload: { toolUseId: "u" } });
    expect(activity()).toMatchObject({ level: "busy", activeAgents: 3 });
    send({ type: "task.started", agentId: "researcher", taskId: "c" });
    expect(activity()).toMatchObject({ level: "very_busy", activeAgents: 4 });

    for (const [agentId, taskId] of [["coder", "a"], ["tester", "b"], ["researcher", "c"]] as const) send({ type: "task.completed", agentId, taskId });
    send({ type: "tool.completed", agentId: "reviewer", payload: { toolUseId: "u" } });
    send({ type: "turn.completed", agentId: "reviewer" });
    expect(activity()).toMatchObject({ level: "quiet", activeAgents: 0 });
  });

  it("does not count waiting or idle agents as active", () => {
    const { send, activity } = setup();
    send({ type: "agent.waiting", agentId: "coder" });
    send({ type: "session.started", agentId: "tester" });
    expect(activity()).toMatchObject({ level: "quiet", activeAgents: 0 });
  });

  it("splits a session into work, waiting and idle time by the status transitions", () => {
    const { send, metrics, advance, now } = setup();
    expect(metrics("coder")).toMatchObject({ agentId: "coder", totalSessionDurationMs: 0, activeWorkDurationMs: 0, waitingDurationMs: 0, idleDurationMs: 0 });
    expect(metrics("coder").sessionStartedAt).toBeUndefined();

    const started = now();
    send({ type: "session.started", agentId: "coder" });
    advance(60_000);
    send({ type: "task.started", agentId: "coder", taskId: "t" });
    advance(120_000);
    send({ type: "tool.started", agentId: "coder", payload: { toolUseId: "u" } });
    advance(30_000);
    send({ type: "agent.waiting", agentId: "coder" });
    advance(45_000);
    send({ type: "tool.completed", agentId: "coder", payload: { toolUseId: "u" } });
    advance(15_000);
    send({ type: "task.completed", agentId: "coder", taskId: "t" });
    advance(600_000);

    expect(metrics("coder")).toEqual({
      agentId: "coder",
      sessionStartedAt: started,
      totalSessionDurationMs: 870_000,
      activeWorkDurationMs: 165_000,
      waitingDurationMs: 45_000,
      idleDurationMs: 660_000,
      lastActivityAt: started + 270_000,
      asOf: now(),
    });
  });

  it("stops the clock while an agent is offline and starts a new session when it returns", () => {
    const tracker = new AgentTimeTracker();
    tracker.observe("a", "working", 0);
    tracker.observe("a", "offline", 1000);
    expect(tracker.metrics("a", 50_000)).toMatchObject({ activeWorkDurationMs: 1000, totalSessionDurationMs: 1000 });
    tracker.observe("a", "idle", 60_000);
    expect(tracker.metrics("a", 61_000)).toMatchObject({ sessionStartedAt: 60_000, activeWorkDurationMs: 0, idleDurationMs: 1000 });
    tracker.observe("ghost", "offline", 5);
    expect(tracker.metrics("ghost", 10).sessionStartedAt).toBeUndefined();
  });

  it("never changes an agent because of the hour, the day or the weather", () => {
    const { engine, send } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "night-shift" });
    const before = structuredClone({ agents: engine.getState().agents, tasks: engine.getState().tasks, sessions: engine.getState().sessions });

    const storm: WeatherState = { enabled: true, weather: { condition: "thunderstorm", observedAt: 0, provider: "fake" }, attribution: "" };
    const clocks: OfficeClock[] = [clockAt("2026-12-14T03:00:00"), clockAt("2026-12-19T23:30:00"), clockAt("2026-12-20T12:00:00")];
    for (const clock of clocks) {
      for (const weather of [OFF, storm]) {
        const { agents, workloads } = engine.getState();
        const environment = buildEnvironment(clock, weather, agents, workloads, DEFAULT_ENVIRONMENT_SETTINGS);
        // The office is drawn at night or in a storm, but the working agent still counts as working.
        expect(environment).toMatchObject({ activeAgents: 1, totalAgents: 5, activityLevel: "normal", clock });
      }
    }
    expect({ agents: engine.getState().agents, tasks: engine.getState().tasks, sessions: engine.getState().sessions }).toEqual(before);
    expect(engine.getState().agents.find((agent) => agent.id === "coder")?.status).toBe("working");
  });

  it("builds one environment state from clock, weather, activity and settings", () => {
    const { engine, send } = setup();
    send({ type: "task.started", agentId: "coder", taskId: "t" });
    const { agents, workloads } = engine.getState();
    const rain: WeatherState = {
      enabled: true,
      weather: { condition: "rain", temperatureCelsius: 8, observedAt: 5, provider: "fake" },
      lastUpdateAt: 99,
      error: "stale",
      attribution: "",
    };
    const environment = buildEnvironment(clockAt("2026-12-19T22:00:00"), rain, agents, workloads, { ...DEFAULT_ENVIRONMENT_SETTINGS, weatherEffects: false });
    expect(environment).toMatchObject({
      weather: { condition: "rain", temperatureCelsius: 8 },
      weatherEnabled: true,
      weatherEffects: false,
      lastWeatherUpdateAt: 99,
      weatherError: "stale",
      activityLevel: "normal",
      // A Saturday night, but someone is working, so the lights are on.
      lighting: { phase: "night", indoorLightEnabled: true },
    });
    const daylight = buildEnvironment(clockAt("2026-12-19T22:00:00"), OFF, agents, workloads, { ...DEFAULT_ENVIRONMENT_SETTINGS, dayNightEnabled: false });
    expect(daylight.lighting.phase).toBe("day");
  });
});
