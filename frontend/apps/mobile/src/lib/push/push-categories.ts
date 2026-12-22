import * as Notifications from "expo-notifications";

/**
 * notifications.push-actions rule 10 (PAD-936): the notification category that gives a push its Yes and
 * No buttons. The id is the one the server sends as `categoryId` (`push_action_guard.ANSWER_YES_NO`);
 * this is the only place the app names it.
 */
export const ANSWER_YES_NO = "answer_yes_no";

/** The capability the server needs before it adds the category to this device's pushes (rule 4). */
const PUSH_ACTIONS = "push-actions";

type Translate = (key: string) => string;

let registered = false;

/**
 * Registers the category, titled with the bubble's own Yes and No in the app's language. Both buttons open
 * the app (rule 9): the answer is posted by the app's own session, never in the background. Resolves
 * false when the platform refuses it; push-actions is then never declared, so no push carries buttons
 * that would do nothing.
 */
export async function registerAnswerCategory(t: Translate): Promise<boolean> {
  try {
    await Notifications.setNotificationCategoryAsync(ANSWER_YES_NO, [
      { identifier: "yes", buttonTitle: t("messages.yes"), options: { opensAppToForeground: true } },
      { identifier: "no", buttonTitle: t("messages.no"), options: { opensAppToForeground: true } },
    ]);
    registered = true;
  } catch (error) {
    console.warn("[push] answer category not registered", error);
  }
  return registered;
}

/** The capabilities this build adds to `X-LevApp-Capabilities`: push-actions once the category exists. */
export function pushActionsCapabilities(): readonly string[] {
  return registered ? [PUSH_ACTIONS] : [];
}

let categoryAttempt: Promise<boolean> | null = null;

/**
 * How long tap routing and the device token wait for the category (lead's review, M-18726): a platform
 * call that never settles must not stop every push tap and the token registration. On timeout they go on
 * without push-actions; a late success still sets it for a later registration.
 */
export const CATEGORY_TIMEOUT_MS = 3_000;

function withinTimeout(attempt: Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), CATEGORY_TIMEOUT_MS);
    void attempt.then((ok) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

/** Settles once the launch's first registration attempt has (the device token waits for it, rule 10). */
export function answerCategoryAttempted(): Promise<boolean> {
  return categoryAttempt ?? Promise.resolve(registered);
}

/**
 * Registers the category, then reads the response that launched the app and listens for later ones, in
 * that order (rule 10): a cold start from a Yes is only understood once the category is there. A failed
 * registration still reads responses, so a tap on a body works as today. Returns the cleanup.
 */
export function startPushResponses(
  handle: (response: Notifications.NotificationResponse) => void,
  t: Translate
): () => void {
  let stopped = false;
  let subscription: { remove: () => void } | null = null;
  categoryAttempt = withinTimeout(registerAnswerCategory(t));
  void categoryAttempt.then(() => {
    if (stopped) return;
    try {
      // The one place the app reads the response that launched it. SDK 58 keeps it for the life of the
      // process, so it is cleared right after it is taken: a remount, or a sign-out and sign-in, would
      // otherwise see it again (expo-notifications 58.1.11, read by the expo-58 stream).
      const last = Notifications.getLastNotificationResponse();
      if (last) {
        Notifications.clearLastNotificationResponse();
        handle(last);
      }
    } catch (error) {
      console.warn("[push] last notification response not read", error);
    }
    subscription = Notifications.addNotificationResponseReceivedListener(handle);
  });
  return () => {
    stopped = true;
    subscription?.remove();
  };
}

type LanguageSource = {
  t: Translate;
  on: (event: "languageChanged", handler: () => void) => void;
  off: (event: "languageChanged", handler: () => void) => void;
};

/** Registers the category again when the person changes the app's language, so the titles follow (rule 10). */
export function watchLanguageForCategory(i18n: LanguageSource): () => void {
  const handler = () => {
    void registerAnswerCategory((key) => i18n.t(key));
  };
  i18n.on("languageChanged", handler);
  return () => i18n.off("languageChanged", handler);
}

export function resetPushCategoriesForTest(): void {
  registered = false;
  categoryAttempt = null;
}
