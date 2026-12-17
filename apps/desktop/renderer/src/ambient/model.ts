import { reduceSignal, type AgentSignal } from "@agent-office/core";
import type { Agent, AgentEvent, Desk, WeatherData } from "@agent-office/shared";
import type { WidgetAgent, WidgetMode, WidgetState } from "../../../electron/ipc/ambient";

export type AmbientSettings = { mode: WidgetMode; focusId: string; sound: boolean; autoMute: boolean };

export function readSettings(value: Partial<AmbientSettings> | null): AmbientSettings {
  return {
    mode: value?.mode === "strip" || value?.mode === "focus" ? value.mode : "off",
    focusId: typeof value?.focusId === "string" ? value.focusId : "",
    sound: value?.sound === true,
    autoMute: value?.autoMute !== false,
  };
}

export function projectWidget(
  { mode, focusId }: AmbientSettings,
  agents: readonly Agent[],
  desks: readonly Desk[],
  signals: Record<string, AgentSignal>,
): WidgetState {
  if (mode === "off" || !agents.length) return { mode, agents: [] };
  const focus = mode === "focus" ? agents.find((a) => a.id === focusId) ?? agents[0] : undefined;
  const desk = focus && desks.find((d) => d.agentId === focus.id);
  return {
    mode,
    agents: (focus ? [focus] : agents).map(({ id, name, status, appearance }): WidgetAgent => ({
      id,
      name,
      status,
      appearance,
      approval: Boolean(signals[id]?.approval),
      paused: Boolean(signals[id]?.paused),
      ...(desk ? { desk: { width: desk.width, height: desk.height } } : {}),
    })),
  };
}

export function cueFor(event: AgentEvent) {
  const { type, payload } = event;
  const signal = reduceSignal({}, event);
  if (signal.approval) return "approval";
  if (signal.error || type === "task.failed" || (type === "agent.status.changed" && payload.status === "error")) {
    return "error";
  }
  if (type === "task.completed" || type === "turn.completed") return "done";
  return null;
}

export function ambienceFor(condition: WeatherData["condition"], night: boolean) {
  const storm = condition === "heavy_rain" || condition === "thunderstorm";
  const rain = storm || condition === "rain";
  return {
    gain: storm ? 0.2 : rain ? 0.16 : night ? 0.1 : 0.12,
    cutoff: storm ? 4200 : rain ? 2700 : night ? 380 : 720,
    crickets: night && !rain,
  };
}

export function typingMix(typing: number) {
  const tracks = Math.min(3, typing);
  return { tracks, pitch: 1 + 0.08 * tracks, interval: 0.24 - 0.035 * tracks };
}
