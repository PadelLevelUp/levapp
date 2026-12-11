/**
 * notifications.push-actions rule 10 (PAD-936): the app registers the `answer_yes_no` category before it
 * reads any notification response, and declares `push-actions` only once it has.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const setCategory = vi.fn(async (..._args: unknown[]) => {
  calls.push("setNotificationCategoryAsync");
  return null;
});
const lastResponse = vi.fn((): unknown => {
  calls.push("getLastNotificationResponse");
  return null;
});
const clearLast = vi.fn(() => {
  calls.push("clearLastNotificationResponse");
});
const addListener = vi.fn((..._args: unknown[]) => {
  calls.push("addNotificationResponseReceivedListener");
  return { remove: vi.fn() };
});

vi.mock("expo-notifications", () => ({
  setNotificationCategoryAsync: (...args: unknown[]) => setCategory(...args),
  getLastNotificationResponse: () => lastResponse(),
  clearLastNotificationResponse: () => clearLast(),
  addNotificationResponseReceivedListener: (...args: unknown[]) => addListener(...args),
}));

import {
  ANSWER_YES_NO,
  CATEGORY_TIMEOUT_MS,
  answerCategoryAttempted,
  pushActionsCapabilities,
  registerAnswerCategory,
  resetPushCategoriesForTest,
  startPushResponses,
  watchLanguageForCategory,
} from "./push-categories";

const tFor = (lang: string) => (key: string) => `${lang}:${key}`;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
  resetPushCategoriesForTest();
});

describe("the answer category", () => {
  it("[NOTIFICATIONS-PUSH-ACTIONS-9] the category is registered before any response is read", async () => {
    const stop = startPushResponses(vi.fn(), tFor("pt"));
    await flush();
    expect(calls).toEqual([
      "setNotificationCategoryAsync",
      "getLastNotificationResponse",
      "addNotificationResponseReceivedListener",
    ]);
    expect(ANSWER_YES_NO).toBe("answer_yes_no");
    expect(setCategory).toHaveBeenCalledWith("answer_yes_no", [
      { identifier: "yes", buttonTitle: "pt:messages.yes", options: { opensAppToForeground: true } },
      { identifier: "no", buttonTitle: "pt:messages.no", options: { opensAppToForeground: true } },
    ]);
    stop();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-9] a failed registration still reads responses, and never declares push-actions", async () => {
    setCategory.mockRejectedValueOnce(new Error("no"));
    startPushResponses(vi.fn(), tFor("pt"));
    await flush();
    expect(calls).toEqual(["getLastNotificationResponse", "addNotificationResponseReceivedListener"]);
    expect(pushActionsCapabilities()).toEqual([]);
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-9] push-actions is declared only once the category is registered", async () => {
    expect(pushActionsCapabilities()).toEqual([]);
    await registerAnswerCategory(tFor("en"));
    expect(pushActionsCapabilities()).toEqual(["push-actions"]);
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-9] changing the app's language registers it again with the new titles", async () => {
    const handlers: Array<() => void> = [];
    let t = tFor("pt");
    const i18n = {
      t: (key: string) => t(key),
      on: (_event: string, handler: () => void) => handlers.push(handler),
      off: vi.fn(),
    };
    watchLanguageForCategory(i18n);
    t = tFor("en");
    handlers.forEach((h) => h());
    await flush();
    expect(setCategory).toHaveBeenLastCalledWith("answer_yes_no", [
      { identifier: "yes", buttonTitle: "en:messages.yes", options: { opensAppToForeground: true } },
      { identifier: "no", buttonTitle: "en:messages.no", options: { opensAppToForeground: true } },
    ]);
  });

  it("the launching response is handled once and cleared, so a remount does not replay it", async () => {
    const launching = { actionIdentifier: "yes" };
    lastResponse.mockImplementationOnce(() => {
      calls.push("getLastNotificationResponse");
      return launching;
    });
    const handle = vi.fn();
    startPushResponses(handle, tFor("pt"));
    await flush();
    expect(handle).toHaveBeenCalledWith(launching);
    expect(calls).toEqual([
      "setNotificationCategoryAsync",
      "getLastNotificationResponse",
      "clearLastNotificationResponse",
      "addNotificationResponseReceivedListener",
    ]);
  });

  it("an unmount before the category settles reads nothing and adds no listener", async () => {
    const stop = startPushResponses(vi.fn(), tFor("pt"));
    stop();
    await flush();
    expect(lastResponse).not.toHaveBeenCalled();
    expect(addListener).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-9] a registration that never settles does not hold back taps or the token", async () => {
    vi.useFakeTimers();
    try {
      setCategory.mockImplementationOnce(() => new Promise(() => {}));
      const launching = { actionIdentifier: "expo.modules.notifications.actions.DEFAULT" };
      lastResponse.mockImplementationOnce(() => {
        calls.push("getLastNotificationResponse");
        return launching;
      });
      const handle = vi.fn();
      startPushResponses(handle, tFor("pt"));
      const attempted = vi.fn();
      void answerCategoryAttempted().then(attempted);
      await vi.advanceTimersByTimeAsync(CATEGORY_TIMEOUT_MS - 1);
      expect(handle).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(handle).toHaveBeenCalledWith(launching);
      expect(addListener).toHaveBeenCalledTimes(1);
      expect(attempted).toHaveBeenCalledWith(false);
      expect(pushActionsCapabilities()).toEqual([]);
      expect(CATEGORY_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a registration that succeeds after the timeout declares push-actions for a later registration", async () => {
    vi.useFakeTimers();
    try {
      let settle: (v: null) => void = () => {};
      setCategory.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
      startPushResponses(vi.fn(), tFor("pt"));
      await vi.advanceTimersByTimeAsync(CATEGORY_TIMEOUT_MS);
      expect(pushActionsCapabilities()).toEqual([]);
      settle(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(pushActionsCapabilities()).toEqual(["push-actions"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
