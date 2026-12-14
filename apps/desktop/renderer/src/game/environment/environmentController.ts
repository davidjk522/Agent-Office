import { buildEnvironment, ClockService } from "@agent-office/core";
import { useOfficeStore } from "../../store/officeStore";

/** When set, the environment is shown for this instant instead of now. Used to preview other times of day. */
let previewAt: number | null = null;
const clock = new ClockService({ now: () => previewAt ?? Date.now() });

function recompute(): void {
  const state = useOfficeStore.getState();
  if (!state.weather) return;
  const environment = buildEnvironment(clock.read(), state.weather, state.agents, [...state.workloads.values()], state.settings.environment);
  // The timestamp moves every second; only a change someone can see is worth a new state.
  const visible = (value: typeof environment) => JSON.stringify({ ...value, clock: { ...value.clock, timestamp: 0 } });
  if (state.environment && visible(state.environment) === visible(environment)) return;
  useOfficeStore.setState({ environment });
}

/**
 * Keeps the store's environment in step with the system clock, the weather and the team's
 * activity. The clock and all calculations live in the core; this only connects them.
 */
export function startEnvironment(): () => void {
  const stopClock = clock.watch(recompute);
  const unsubscribe = useOfficeStore.subscribe((state, previous) => {
    if (
      state.weather !== previous.weather ||
      state.agents !== previous.agents ||
      state.workloads !== previous.workloads ||
      state.settings.environment !== previous.settings.environment
    ) {
      recompute();
    }
  });
  return () => {
    stopClock();
    unsubscribe();
  };
}

/** Shows the environment as it would be at another moment; null returns to the present. */
export function previewEnvironmentAt(timestamp: number | null): void {
  previewAt = timestamp;
  recompute();
}
