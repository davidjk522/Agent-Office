export const FSM_STATES = ["idle", "walking", "working", "waiting", "debugging", "celebrating", "talking"] as const;
export type FsmState = (typeof FSM_STATES)[number];

/**
 * Allowed character transitions. Reading, typing, searching and running a command are actions
 * performed inside `working`, so they are not separate states here. `talking` (visiting another
 * agent or a meeting) is entered on arrival, like `working`.
 */
export const TRANSITIONS: Record<FsmState, readonly FsmState[]> = {
  idle: ["walking"],
  walking: ["working", "talking", "idle"],
  working: ["walking", "waiting", "debugging", "celebrating", "idle"],
  waiting: ["working"],
  debugging: ["working"],
  celebrating: ["idle"],
  talking: ["walking", "working", "idle"],
};

export function canTransition(from: FsmState, to: FsmState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** The shortest chain of allowed transitions from `from` to `to`, excluding `from` itself. */
export function routeTo(from: FsmState, to: FsmState): FsmState[] {
  if (from === to) return [];
  const previous = new Map<FsmState, FsmState>();
  const queue: FsmState[] = [from];
  for (let head = 0; head < queue.length; head++) {
    const state = queue[head] as FsmState;
    for (const next of TRANSITIONS[state]) {
      if (next === from || previous.has(next)) continue;
      previous.set(next, state);
      if (next === to) {
        const route: FsmState[] = [to];
        for (let step = state; step !== from; step = previous.get(step) as FsmState) route.unshift(step);
        return route;
      }
      queue.push(next);
    }
  }
  return [to];
}
