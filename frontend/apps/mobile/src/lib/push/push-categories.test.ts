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
const lastResponse = vi.fn(async () => {
  calls.push("getLastNotificationResponseAsync");
  return null;
});
const addListener = vi.fn((..._args: unknown[]) => {
  calls.push("addNotificationResponseReceivedListener");
  return { remove: vi.fn() };
});

vi.mock("expo-notifications", () => ({
  setNotificationCategoryAsync: (...args: unknown[]) => setCategory(...args),
  getLastNotificationResponseAsync: () => lastResponse(),
  addNotificationResponseReceivedListener: (...args: unknown[]) => addListener(...args),
}));

import {
  ANSWER_YES_NO,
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
      "getLastNotificationResponseAsync",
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
    expect(calls.slice(1)).toEqual(["getLastNotificationResponseAsync", "addNotificationResponseReceivedListener"]);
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

  it("a listener added after unmount is removed at once", async () => {
    const remove = vi.fn();
    addListener.mockReturnValueOnce({ remove });
    const stop = startPushResponses(vi.fn(), tFor("pt"));
    stop();
    await flush();
    expect(remove).toHaveBeenCalled();
  });
});
