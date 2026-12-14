import { useEffect, useState } from "react";
import { hasLocation } from "@agent-office/core";
import type { EnvironmentSettings as Settings } from "@agent-office/shared";
import { useOfficeStore } from "../../store/officeStore";
import { CONDITION_LABELS } from "./Hud";

const clockTime = (timestamp: number) => new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });

/** Weather location, refresh and visual effect settings for the office's surroundings. */
export function EnvironmentSettings() {
  const settings = useOfficeStore((state) => state.settings.environment);
  const weather = useOfficeStore((state) => state.weather);
  const clock = useOfficeStore((state) => state.environment?.clock);
  const [city, setCity] = useState(settings.location.city ?? "");
  const [country, setCountry] = useState(settings.location.country ?? "");
  const [latitude, setLatitude] = useState(settings.location.latitude?.toString() ?? "");
  const [longitude, setLongitude] = useState(settings.location.longitude?.toString() ?? "");
  const [refreshing, setRefreshing] = useState(false);
  const save = (change: Partial<Settings>) =>
    void useOfficeStore.getState().run({ type: "updateSettings", settings: { environment: { ...settings, ...change } } });

  // A restart or another change may have replaced the stored place.
  useEffect(() => {
    setCity(settings.location.city ?? "");
    setCountry(settings.location.country ?? "");
  }, [settings.location.city, settings.location.country]);

  const coordinate = (text: string, limit: number) => {
    const value = Number(text);
    return text.trim() !== "" && Number.isFinite(value) && Math.abs(value) <= limit ? value : undefined;
  };
  const lat = coordinate(latitude, 90);
  const lon = coordinate(longitude, 180);
  const location = {
    ...(city.trim() ? { city: city.trim() } : {}),
    ...(country.trim() ? { country: country.trim() } : {}),
    ...(lat !== undefined && lon !== undefined ? { latitude: lat, longitude: lon } : {}),
  };

  return (
    <section className="stack" data-testid="environment-settings">
      <h2>Environment</h2>
      <p className="hint">
        The office follows this computer&apos;s clock{clock ? ` (${clock.timezone})` : ""}. Time of day and weather only change
        how the office looks; they never change an agent&apos;s status.
      </p>
      <label className="check">
        <input type="checkbox" checked={settings.dayNightEnabled} onChange={(event) => save({ dayNightEnabled: event.target.checked })} />
        Day and night follow the local time
      </label>

      <label className="inline-field">
        City
        <input aria-label="Weather city" className="wide" value={city} placeholder="Seoul" onChange={(event) => setCity(event.target.value)} />
      </label>
      <label className="inline-field">
        Country (optional)
        <input
          aria-label="Weather country"
          className="wide"
          value={country}
          placeholder="South Korea"
          onChange={(event) => setCountry(event.target.value)}
        />
      </label>
      <details>
        <summary className="hint">Use coordinates instead</summary>
        <div className="row">
          <label className="inline-field">
            Latitude
            <input aria-label="Latitude" value={latitude} placeholder="37.57" onChange={(event) => setLatitude(event.target.value)} />
          </label>
          <label className="inline-field">
            Longitude
            <input aria-label="Longitude" value={longitude} placeholder="126.98" onChange={(event) => setLongitude(event.target.value)} />
          </label>
        </div>
      </details>
      <div className="row">
        <button type="button" className="primary" disabled={!hasLocation(location)} onClick={() => save({ location, weatherEnabled: true })}>
          {settings.weatherEnabled ? "Update location" : "Turn on real weather"}
        </button>
        {settings.weatherEnabled && (
          <button type="button" onClick={() => save({ weatherEnabled: false })}>
            Turn weather off
          </button>
        )}
      </div>
      <p className="hint">
        Turning weather on sends the place above to Open-Meteo to look up the current weather there. Nothing else is
        sent, and it is the only thing Agent Office requests from the internet. With weather off, the sky stays clear.
      </p>

      {settings.weatherEnabled && weather && (
        <>
          <p data-testid="weather-status">
            {weather.weather.condition === "unknown" ? "No weather has been fetched yet" : CONDITION_LABELS[weather.weather.condition]}
            {weather.weather.temperatureCelsius !== undefined ? `, ${Math.round(weather.weather.temperatureCelsius)}°C` : ""}
            {weather.weather.place ? ` in ${weather.weather.place}` : ""}
            {weather.lastUpdateAt ? `. Last updated ${clockTime(weather.lastUpdateAt)}.` : "."}
          </p>
          {weather.error && (
            <p className="errors" data-testid="weather-error">
              The weather could not be refreshed: {weather.error}
              {weather.lastUpdateAt ? " The last known weather is still shown." : ""}
            </p>
          )}
          <div className="row">
            <label className="inline-field">
              Refresh every
              <input
                type="number"
                min={15}
                max={720}
                aria-label="Weather refresh interval in minutes"
                value={settings.refreshMinutes}
                onChange={(event) => save({ refreshMinutes: Math.min(720, Math.max(15, Math.round(Number(event.target.value)) || 15)) })}
              />
              minutes
            </label>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true);
                void useOfficeStore
                  .getState()
                  .refreshWeather()
                  .finally(() => setRefreshing(false));
              }}
            >
              Refresh now
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.weatherEffects} onChange={(event) => save({ weatherEffects: event.target.checked })} />
            Animate rain, snow, fog and lightning outside
          </label>
          {weather.attribution && <p className="hint">{weather.attribution}</p>}
        </>
      )}
    </section>
  );
}
