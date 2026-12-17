import type { OfficeActivityLevel } from "@agent-office/core";
import type { WeatherData } from "@agent-office/shared";
import { agentsOnShow, useOfficeStore } from "../../store/officeStore";

export const CONDITION_LABELS: Record<WeatherData["condition"], string> = {
  clear: "Clear",
  partly_cloudy: "Partly cloudy",
  cloudy: "Cloudy",
  rain: "Rain",
  heavy_rain: "Heavy rain",
  snow: "Snow",
  thunderstorm: "Thunderstorm",
  fog: "Fog",
  unknown: "Unknown",
};

const ACTIVITY_LABELS: Record<OfficeActivityLevel, string> = {
  quiet: "Quiet",
  normal: "Normal",
  busy: "Busy",
  very_busy: "Very busy",
};

/** A small pixel-style weather icon drawn as SVG, so it matches the rest of the interface. */
export function WeatherIcon({ condition }: { condition: WeatherData["condition"] }) {
  const sun = condition === "clear" || condition === "partly_cloudy";
  const cloud = condition !== "clear" && condition !== "unknown";
  const rain = condition === "rain" || condition === "heavy_rain" || condition === "thunderstorm";
  const cloudColor = condition === "partly_cloudy" ? "#e6e9ee" : "#aab2bd";
  return (
    <svg className="weather-icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" shapeRendering="crispEdges">
      {sun && <rect x={condition === "clear" ? 4 : 8} y={condition === "clear" ? 4 : 1} width="8" height="8" fill="#ffd34d" />}
      {cloud && (
        <>
          <rect x="2" y="7" width="11" height="5" fill={cloudColor} />
          <rect x="4" y="5" width="6" height="2" fill={cloudColor} />
        </>
      )}
      {rain && [3, 7, 11].map((x) => <rect key={x} x={x} y="13" width="1" height={condition === "rain" ? 2 : 3} fill="#7ab8f5" />)}
      {condition === "snow" && [3, 7, 11].map((x) => <rect key={x} x={x} y="13" width="2" height="2" fill="#ffffff" />)}
      {condition === "thunderstorm" && <path d="M8 8h3l-2 3h2l-4 5 1-4H6z" fill="#ffd34d" />}
      {condition === "fog" && [9, 11, 13].map((y) => <rect key={y} x="1" y={y} width="14" height="1" fill="#cfd6dc" />)}
      {condition === "unknown" && <rect x="6" y="6" width="4" height="4" fill="#6f6885" />}
    </svg>
  );
}

/** Local time and date, as the office's own clock. */
export function ClockWidget() {
  const clock = useOfficeStore((state) => state.environment?.clock);
  if (!clock) return null;
  return (
    <span className="hud-clock" title={`Local time (${clock.timezone})`}>
      <strong data-testid="hud-time">{clock.localTime}</strong>
      <span data-testid="hud-date">
        {clock.weekday}, {clock.localDate}
      </span>
    </span>
  );
}

/** The current weather at the configured place, or a note that it is off or not known. */
export function WeatherWidget() {
  const environment = useOfficeStore((state) => state.environment);
  if (!environment) return null;
  const { weather, weatherEnabled, weatherError, lastWeatherUpdateAt } = environment;

  if (!weatherEnabled) {
    return (
      <span className="hud-weather muted" data-testid="hud-weather" title="Real weather is off. Set a location in Setup to turn it on.">
        Weather off
      </span>
    );
  }
  const updated = lastWeatherUpdateAt
    ? `Updated ${new Date(lastWeatherUpdateAt).toLocaleTimeString("en-GB", { hour12: false })}`
    : "Not fetched yet";
  return (
    <span
      className="hud-weather"
      data-testid="hud-weather"
      title={[weather.place, updated, weatherError ? `Last refresh failed: ${weatherError}` : ""].filter(Boolean).join(". ")}
    >
      <WeatherIcon condition={weather.condition} />
      {CONDITION_LABELS[weather.condition]}
      {weather.temperatureCelsius !== undefined && <span> {Math.round(weather.temperatureCelsius)}°C</span>}
      {weatherError && <span className="stale"> (not updated)</span>}
    </span>
  );
}

/** The top bar: time, weather, how busy the company is, and how many agents are working. */
export function TopHud() {
  const environment = useOfficeStore((state) => state.environment);
  const agentCount = useOfficeStore((state) => agentsOnShow(state).length);
  const roomCount = useOfficeStore((state) => (state.capsule?.state ?? state).office?.rooms.length ?? 0);
  const replaying = useOfficeStore((state) => Boolean(state.replay));

  return (
    <>
      <span data-testid="team-summary">
        {agentCount} {agentCount === 1 ? "agent" : "agents"} · {roomCount} {roomCount === 1 ? "room" : "rooms"}
      </span>
      {!replaying && <ClockWidget />}
      {!replaying && <WeatherWidget />}
      {!replaying && environment && (
        <span
          className={`hud-activity activity-${environment.activityLevel}`}
          title="From the number of agents observed working, not from the time of day"
        >
          Office activity: <strong data-testid="hud-activity">{ACTIVITY_LABELS[environment.activityLevel]}</strong>
          <span data-testid="hud-active-agents">
            {" "}
            · Active agents: {environment.activeAgents} / {environment.totalAgents}
          </span>
        </span>
      )}
    </>
  );
}
