/**
 * PAD-592: which AppState transitions count as "the app came back". `inactive → active` is
 * Control Centre, Face ID, the app switcher peek, an incoming call banner — the app never left;
 * refetching every mounted query on each of those was the "foreground refetch storm". Only a
 * return from `background` (or from the unknown first state) is a focus event.
 *
 * `previous` is the last SETTLED state (`active` or `background`), never `inactive`: iOS may
 * deliver `background → inactive → active` on a resume, and that is still a return.
 */
import type { AppStateStatus } from "react-native";

export function isForegroundReturn(previous: AppStateStatus | null, next: AppStateStatus): boolean {
  if (next !== "active") return false;
  return previous === null || previous === "background" || previous === "unknown";
}

const STATUSES: ReadonlySet<string> = new Set<AppStateStatus>(["active", "background", "inactive", "extension", "unknown"]);

/**
 * `AppState.currentState` as an `AppStateStatus`. React Native 0.88 types it `string | null |
 * undefined` (it is null before the native module reports); anything that is not a known status
 * reads as "unknown", which the functions here already treat as the first state.
 */
export function toAppStateStatus(state: string | null | undefined): AppStateStatus {
  return state != null && isAppStateStatus(state) ? state : "unknown";
}

function isAppStateStatus(state: string): state is AppStateStatus {
  return STATUSES.has(state);
}

/** True when the app left for real (focus manager → unfocused). */
export function isBackgrounded(next: AppStateStatus): boolean {
  return next === "background";
}

/** The state to remember after `next`: `inactive` is transient and keeps the previous one. */
export function settleAppState(previous: AppStateStatus | null, next: AppStateStatus): AppStateStatus | null {
  return next === "inactive" ? previous : next;
}
