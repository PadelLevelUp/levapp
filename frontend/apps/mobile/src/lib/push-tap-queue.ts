/**
 * The pending push tap (PAD-409, B-166, messaging.push-notifications rule 13).
 *
 * A tap that launches the app is delivered before the root navigator exists;
 * navigating then loops the root layout and the tap is lost. So a tap is only
 * OFFERED here, and TAKEN once the navigator is mounted, auth has settled, and
 * the launch gate (`app/index.tsx`) has redirected — auth settles in the same
 * commit the gate renders its `<Redirect>`, which replaces a push issued then
 * (measured on the simulator, B-166).
 * State is module-level on purpose: "handled once" must survive a re-mount of
 * whatever component drives it (the cold-start path re-mounted it dozens of
 * times). Only the latest tap is kept — the user acted on that one.
 */
import { holdPushAnswer, type PushAnswer } from "./push/push-answer-hold";

const seen = new Set<string>();
let pending: unknown = null;
// notifications.push-actions rule 11 (PAD-936): a button's answer travels with its tap and is released
// with it, to a signed-in app only.
let pendingAnswer: PushAnswer | null = null;
const listeners = new Set<() => void>();

export function offerPushTap(id: string, target: unknown, answer?: PushAnswer): void {
  if (seen.has(id)) return;
  seen.add(id);
  pending = target;
  pendingAnswer = answer ?? null;
  listeners.forEach((listener) => listener());
}

export function takeReadyPushTap(state: {
  navigatorReady: boolean;
  pastLaunchGate: boolean;
  authLoading: boolean;
  signedIn: boolean;
}): unknown {
  if (!state.navigatorReady || !state.pastLaunchGate || state.authLoading) return null;
  const target = pending;
  const answer = pendingAnswer;
  pending = null;
  pendingAnswer = null;
  // A tap that launched a signed-out app is dropped, with its answer; login runs as normal.
  if (!state.signedIn) return null;
  if (answer && target) holdPushAnswer(answer);
  return target;
}

/** Called when a tap is offered, so a mounted router re-checks readiness. */
export function subscribePushTaps(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetPushTapsForTest(): void {
  seen.clear();
  pending = null;
  pendingAnswer = null;
}
