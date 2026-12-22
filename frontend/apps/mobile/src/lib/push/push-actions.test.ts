/**
 * notifications.push-actions rules 3, 9 and 11 (PAD-936): a Yes or No tapped on a phone notification opens
 * the conversation on its message and answers it once, through the bubble's own call with `messageId`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@levelup/types";

const store = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
}));

import {
  PUSH_ANSWER_TTL_MS,
  answerFromPush,
  forgetPushAnswers,
  handlePushResponse,
  resetPushActionsForTest,
  staleAnswerMessage,
  takePushAnswer,
} from "./push-actions";
import { offerPushTap, resetPushTapsForTest, takeReadyPushTap } from "../push-tap-queue";

const READY = { navigatorReady: true, pastLaunchGate: true, authLoading: false, signedIn: true };

function response(id: string, actionIdentifier: string, data: Record<string, unknown> = {}) {
  return {
    actionIdentifier,
    notification: {
      request: {
        identifier: id,
        content: { data: { type: "message", conversationId: 31, messageId: 900, ...data } },
      },
    },
  };
}

const TAP = "expo.modules.notifications.actions.DEFAULT";

function message(messageType: string, id = 900): Message {
  return { id, messageType, metadata: {} } as unknown as Message;
}

function handlers() {
  return { reminder: vi.fn(), waitingList: vi.fn(), invite: vi.fn() };
}

/** The app's path from a response to the bubble: the hook offers, the router takes, the thread answers. */
async function tapAndOpen(r: ReturnType<typeof response>, signedIn = true) {
  await handlePushResponse(r, offerPushTap);
  return takeReadyPushTap({ ...READY, signedIn });
}

beforeEach(() => {
  store.clear();
  resetPushTapsForTest();
  resetPushActionsForTest();
  vi.useRealTimers();
});

describe("a phone notification's Yes or No", () => {
  it("[NOTIFICATIONS-PUSH-ACTIONS-10] a button answers once and shows the result", async () => {
    const kinds: Array<[string, "reminder" | "waitingList" | "invite"]> = [
      ["notification_reminder", "reminder"],
      ["waiting_list_offer", "waitingList"],
      ["notification_invite", "invite"],
    ];
    for (const [type, handler] of kinds) {
      resetPushTapsForTest();
      const route = await tapAndOpen(response(`n-${type}`, "yes"));
      // The conversation opens on the message, as a body tap does.
      expect(route).toBe("/conversation/31?message=900");
      const h = handlers();
      const msg = message(type);
      expect(answerFromPush(msg, takePushAnswer(900), h)).toBe(true);
      expect(h[handler]).toHaveBeenCalledTimes(1);
      expect(h[handler]).toHaveBeenCalledWith(msg, "yes", { messageId: 900 });
      // Taken once: the bubble re-rendering posts nothing more.
      expect(answerFromPush(msg, takePushAnswer(900), h)).toBe(false);
      expect(h[handler]).toHaveBeenCalledTimes(1);
    }
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-10] No is sent as no; a body tap opens the conversation and posts nothing", async () => {
    await tapAndOpen(response("n-no", "no"));
    expect(takePushAnswer(900)).toBe("no");

    resetPushTapsForTest();
    const route = await tapAndOpen(response("n-body", TAP));
    expect(route).toBe("/conversation/31?message=900");
    expect(takePushAnswer(900)).toBeNull();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-10] a message of another kind is opened, never answered", async () => {
    await tapAndOpen(response("n-other", "yes"));
    const h = handlers();
    expect(answerFromPush(message("class_request"), takePushAnswer(900), h)).toBe(false);
    expect(h.reminder).not.toHaveBeenCalled();
    expect(h.waitingList).not.toHaveBeenCalled();
    expect(h.invite).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-3] a replayed action is not posted again", async () => {
    await tapAndOpen(response("n1", "yes"));
    expect(takePushAnswer(900)).toBe("yes");

    // A relaunch: memory is gone, the device's store is not; the last response is read again.
    resetPushTapsForTest();
    resetPushActionsForTest({ keepStore: true });
    const route = await tapAndOpen(response("n1", "yes"));
    expect(route).toBeNull();
    expect(takePushAnswer(900)).toBeNull();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-11] a stale, failed or signed-out answer changes nothing by itself", async () => {
    // Stale: the server's reply carries the message as it stands, written as is, no error.
    const current = { id: 900, messageType: "notification_reminder", metadata: { responded: true, response: "no" } };
    expect(staleAnswerMessage({ action: "stale", messageId: 900, message: current })).toEqual(current);
    expect(staleAnswerMessage({ action: "confirmed" })).toBeNull();

    // Failed: the handler's own error path runs once; nothing is held for a retry.
    await tapAndOpen(response("n-fail", "yes"));
    const h = handlers();
    h.reminder.mockRejectedValueOnce(new Error("offline"));
    answerFromPush(message("notification_reminder"), takePushAnswer(900), h);
    expect(h.reminder).toHaveBeenCalledTimes(1);
    expect(takePushAnswer(900)).toBeNull();

    // Signed out: sign-in opens as today, and nothing is posted after a later sign-in.
    resetPushTapsForTest();
    expect(await tapAndOpen(response("n-out", "yes"), false)).toBeNull();
    expect(takePushAnswer(900)).toBeNull();
    expect(takeReadyPushTap(READY)).toBeNull();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-20] the pending answer is used once, expires and is forgotten at sign-out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
    await tapAndOpen(response("n-late", "yes"));
    vi.setSystemTime(new Date(Date.now() + PUSH_ANSWER_TTL_MS));
    expect(takePushAnswer(900)).toBeNull();

    vi.setSystemTime(new Date("2026-12-11T11:00:00Z"));
    resetPushTapsForTest();
    await tapAndOpen(response("n-in-time", "yes"));
    vi.setSystemTime(new Date(Date.now() + PUSH_ANSWER_TTL_MS - 1));
    expect(takePushAnswer(900)).toBe("yes");
    expect(takePushAnswer(900)).toBeNull();

    resetPushTapsForTest();
    await tapAndOpen(response("n-signout", "yes"));
    forgetPushAnswers();
    expect(takePushAnswer(900)).toBeNull();
    expect(PUSH_ANSWER_TTL_MS).toBe(60_000);
  });

  it("a response without a message id or conversation is today's tap", async () => {
    const route = await tapAndOpen(response("n-bare", "yes", { messageId: null }));
    expect(route).toBe("/conversation/31");
    expect(takePushAnswer(900)).toBeNull();
  });
});
