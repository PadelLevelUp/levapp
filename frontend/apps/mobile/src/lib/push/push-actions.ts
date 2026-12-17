import * as SecureStore from "expo-secure-store";
import type { Message } from "@levelup/types";

import { routeForPushData } from "../push-routing";

/**
 * notifications.push-actions rules 3, 9 and 11 (PAD-936): a Yes or No tapped on a phone notification.
 *
 * The button opens the app (rule 9). The response is turned into the conversation route a body tap opens,
 * plus the answer; the tap queue releases both once the navigator and auth are ready (a signed-out app
 * drops both). The answer is then held until that message's bubble is on screen, which posts it once
 * through its own handler with `messageId`. A response already handled on this device, kept across
 * relaunches, is ignored (rule 3).
 */
export type { PushAnswer } from "./push-answer-hold";
import type { PushAnswer } from "./push-answer-hold";
export { PUSH_ANSWER_TTL_MS } from "./push-answer-hold";

const HANDLED_KEY = "levapp.push.handledResponses";
const HANDLED_KEEP = 50;

type ResponseLike = {
  actionIdentifier: string;
  notification: { request: { identifier: string; content: { data?: unknown } } };
};

function answerOf(response: ResponseLike): PushAnswer | null {
  const action = response.actionIdentifier;
  if (action !== "yes" && action !== "no") return null;
  const data = response.notification.request.content.data as
    | { conversationId?: unknown; messageId?: unknown }
    | undefined;
  const messageId = Number(data?.messageId);
  if (data?.conversationId == null || !Number.isInteger(messageId) || messageId <= 0) return null;
  return { messageId, action };
}

let handledCache: string[] | null = null;

async function readHandled(): Promise<string[]> {
  if (handledCache) return handledCache;
  try {
    const raw = await SecureStore.getItemAsync(HANDLED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    handledCache = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    handledCache = [];
  }
  return handledCache;
}

/** True the first time a response id is seen on this device; the id is stored before anything is posted. */
async function claimResponse(id: string): Promise<boolean> {
  const handled = await readHandled();
  if (handled.includes(id)) return false;
  handledCache = [...handled, id].slice(-HANDLED_KEEP);
  try {
    await SecureStore.setItemAsync(HANDLED_KEY, JSON.stringify(handledCache));
  } catch (error) {
    console.warn("[push] handled responses not stored", error);
  }
  return true;
}

type Offer = (id: string, target: unknown, answer?: PushAnswer) => void;

/** The response listener's work: a button's answer goes to the tap queue with its route, a body tap as today. */
export async function handlePushResponse(response: ResponseLike, offer: Offer): Promise<void> {
  const id = response.notification.request.identifier;
  const target = routeForPushData(response.notification.request.content.data);
  const answer = answerOf(response);
  if (!answer) {
    if (target) offer(id, target);
    return;
  }
  if (!(await claimResponse(id))) return;
  if (target) offer(id, target, answer);
}

export { forgetPushAnswers, holdPushAnswer, takePushAnswer } from "./push-answer-hold";
import { forgetPushAnswers } from "./push-answer-hold";

type Handler = (message: Message, action: "yes" | "no", opts: { messageId: number }) => unknown;
export type PushAnswerHandlers = { reminder: Handler; waitingList: Handler; invite: Handler };

/** Rule 13's kinds, by the message's type: the bubble whose own handler answers it. */
function handlerFor(message: Message, handlers: PushAnswerHandlers): Handler | null {
  switch (message.messageType) {
    case "notification_reminder":
      return handlers.reminder;
    case "waiting_list_offer":
      return handlers.waitingList;
    case "notification_invite":
      return handlers.invite;
    default:
      return null;
  }
}

/**
 * Posts a taken answer through the bubble's own handler, with `messageId` (rule 11). A handler's failure
 * is its own error line; nothing is retried. Returns whether an answer was posted.
 */
export function answerFromPush(
  message: Message,
  action: "yes" | "no" | null,
  handlers: PushAnswerHandlers
): boolean {
  if (!action) return false;
  const handler = handlerFor(message, handlers);
  if (!handler) return false;
  try {
    const posted = handler(message, action, { messageId: Number(message.id) });
    if (posted instanceof Promise) {
      posted.catch((error) => console.warn("[push] answer from notification failed", error));
    }
  } catch (error) {
    console.warn("[push] answer from notification failed", error);
  }
  return true;
}

/** The message as it stands, from the server's stale reply (#1135), or null for any other reply. */
export function staleAnswerMessage(result: unknown): Message | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { action?: unknown; message?: unknown };
  return r.action === "stale" && r.message && typeof r.message === "object" ? (r.message as Message) : null;
}

export function resetPushActionsForTest(opts: { keepStore?: boolean } = {}): void {
  forgetPushAnswers();
  handledCache = null;
  void opts;
}
