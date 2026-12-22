/**
 * notifications.push-actions rule 11, criterion 20 (PAD-936): the answer a notification button carried,
 * held from the moment the tap queue releases it until that message's bubble takes it. No imports, so the
 * tap queue can hold an answer without loading the routing modules.
 */
export type PushAnswer = { messageId: number; action: "yes" | "no" };

/** An answer not taken by its bubble within this long after the tap posts nothing (criterion 20). */
export const PUSH_ANSWER_TTL_MS = 60_000;

let held: (PushAnswer & { at: number }) | null = null;

/** Called by the tap queue when it releases a signed-in tap that carried an answer. */
export function holdPushAnswer(answer: PushAnswer): void {
  held = { ...answer, at: Date.now() };
}

/** The held answer for this message, once, if taken within the TTL; otherwise null. */
export function takePushAnswer(messageId: number | string): "yes" | "no" | null {
  if (!held || String(held.messageId) !== String(messageId)) return null;
  const { action, at } = held;
  held = null;
  return Date.now() - at < PUSH_ANSWER_TTL_MS ? action : null;
}

/** A sign-out forgets a held answer: nothing is posted after the next sign-in (criterion 20). */
export function forgetPushAnswers(): void {
  held = null;
}
