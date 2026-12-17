import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "@/lib/api";
import { answerCategoryAttempted } from "./push-categories";
import type { PushFailure, PushFailurePhase, PushRegistrar, PushStatus } from "./types";

/**
 * Native device-token registration endpoint. The same path is used for both
 * register (POST) and unregister (DELETE), per the backend contract:
 *   POST   /notifications/device  { token, platform: "ios" | "android" }
 *   DELETE /notifications/device  { token }
 * `api`'s baseURL already includes the `/api` prefix, so paths here are
 * unprefixed — matching every other resource call in this codebase (e.g.
 * `/auth/me`, `/app/notify/config`).
 */
export const PUSH_TOKEN_ENDPOINT: string = "/notifications/device";

/**
 * Android notification channel id. Must match the backend's
 * `ANDROID_CHANNEL_ID` (padel_app/utils/expo_push.py) and app.json's
 * expo-notifications `defaultChannel` (PAD-307).
 */
export const ANDROID_CHANNEL_ID = "default";

/**
 * messaging.push-notifications rule 15 (PAD-744): the waits before each retry of a failed
 * registration. After the last one the status is `failed` and the next foreground tries again.
 */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 10_000, 30_000];

/** A failed POST, tagged so the failure hook can tell it from a failure before it. */
class PostFailed extends Error {
  constructor(readonly inner: unknown) {
    super("push token POST failed");
    this.name = "PostFailed";
  }
}

/** `http_<status>` for an HTTP error, else the error's name; never its message (PAD-746). */
export function errorClassOf(error: unknown): string {
  const e = error instanceof PostFailed ? error.inner : error;
  const status = (e as { response?: { status?: unknown } } | null)?.response?.status;
  const name = typeof status === "number" ? `http_${status}` : e instanceof Error ? e.name : typeof e;
  return name.slice(0, 60);
}

/**
 * expo-notifications implementation. Every step is best-effort: missing
 * permissions, simulators, or network failures all resolve silently —
 * callers can fire-and-forget.
 */
export class ExpoPushRegistrar implements PushRegistrar {
  /** Cached so unregister() can send the same token without re-prompting. */
  private currentToken: string | null = null;
  private state: PushStatus = "unknown";
  private readonly listeners = new Set<(status: PushStatus) => void>();
  private readonly failureListeners = new Set<(failure: PushFailure) => void>();
  /** Bumped by unregister(): a retry or a rotation from an earlier session sees a stale value and stops. */
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The raw device token of the last push-token event: an event repeating it is not a rotation. */
  private lastRawToken: string | null = null;
  /** The POST in flight, so register() and the listener never post one token twice. */
  private posting: { token: string; done: Promise<void> } | null = null;

  /**
   * Fetches the Expo push token for this device, or null if unavailable. `deviceEvent` is a
   * push-token event: its device token is handed to Expo so the fetch never asks the native module
   * for one. That ask (`registerForRemoteNotifications`) emits the event again (PAD-741, build 37).
   */
  private async getDeviceToken(deviceEvent?: unknown): Promise<string | null> {
    if (!Device.isDevice) return null;

    const projectId: string | undefined =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;
    const options = { ...(projectId ? { projectId } : {}), ...(deviceEvent ? { devicePushToken: deviceEvent } : {}) };
    const { data: token } = await Notifications.getExpoPushTokenAsync(
      Object.keys(options).length ? (options as Notifications.ExpoPushTokenOptions) : undefined
    );
    return token;
  }

  private setStatus(next: PushStatus): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }

  private reportFailure(error: unknown): void {
    const phase: PushFailurePhase = error instanceof PostFailed ? "post" : "token";
    const failure: PushFailure = { phase, errorClass: errorClassOf(error) };
    for (const listener of this.failureListeners) {
      try {
        listener(failure);
      } catch {
        // A reporter must never break registration.
      }
    }
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  register(): Promise<void> {
    return this.attempt({ prompt: true });
  }

  registerIfPermitted(): Promise<void> {
    return this.attempt({ prompt: false });
  }

  private async attempt({ prompt }: { prompt: boolean }, retry = 0, generation = this.generation): Promise<void> {
    if (retry === 0) this.clearRetry();
    try {
      if (Platform.OS === "android") {
        // PAD-307 (messaging.push-notifications rule 11d): the channel the
        // backend names in every Expo message (`channelId: "default"`, also
        // app.json's expo-notifications `defaultChannel`). HIGH importance is
        // what makes a message a heads-up banner with sound; DEFAULT would only
        // land it in the shade. Created before the permission prompt so the
        // first notification already finds it. Android keeps whatever the user
        // later changes in system settings — this call never lowers it.
        await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
          name: "Messages",
          importance: Notifications.AndroidImportance.HIGH,
          sound: "default",
          vibrationPattern: [0, 250, 250, 250],
        });
      }

      // On Android 13+ this is the runtime POST_NOTIFICATIONS prompt (the
      // manifest permission comes from expo-notifications' plugin); below 13,
      // and on a device that already answered, it resolves without UI. iOS:
      // the usual alert/badge/sound prompt. Rule 15: only `register()` prompts.
      let { status } = await Notifications.getPermissionsAsync();
      if (status !== "granted" && prompt) {
        status = (await Notifications.requestPermissionsAsync()).status;
      }
      if (status !== "granted") {
        console.log("[push] notification permission not granted");
        this.setStatus("no-permission");
        return;
      }

      // Simulators/emulators cannot obtain push tokens, but they CAN hold
      // notification permission — and without it iOS drops every
      // `xcrun simctl push`, which is how the PAD-240 Maestro flow delivers
      // its probe. So the permission is asked for above on every platform;
      // only the token fetch and the registration are device-only.
      if (!Device.isDevice) {
        console.log("[push] skipping registration: not a physical device");
        this.setStatus("unsupported");
        return;
      }

      const token = await this.getDeviceToken();
      // notifications.push-actions rule 10 (PAD-936): the token is registered after the launch's
      // answer-category attempt, so its capabilities say push-actions only when the buttons exist.
      await answerCategoryAttempted();
      if (!token) {
        this.setStatus("unsupported");
        return;
      }
      await this.send(token, generation);
    } catch (error) {
      console.warn("[push] register failed", error);
      this.reportFailure(error);
      this.scheduleRetry(() => this.attempt({ prompt: false }, retry + 1, generation), retry, generation);
    }
  }

  /** Caches the token and posts it; throws on a failed POST so the caller can retry. */
  private async send(token: string, generation: number): Promise<void> {
    if (generation !== this.generation) return;
    if (this.posting?.token === token) return this.posting.done;
    this.currentToken = token;
    const done = (async () => {
      try {
        await api.post(PUSH_TOKEN_ENDPOINT, {
          token,
          platform: Platform.OS,
        });
      } catch (error) {
        throw new PostFailed(error);
      }
      if (generation !== this.generation) return;
      this.clearRetry();
      this.setStatus("registered");
    })();
    const entry = { token, done };
    this.posting = entry;
    try {
      await done;
    } finally {
      if (this.posting === entry) this.posting = null;
    }
  }

  /** Rule 15: retry with growing waits, never across a logout; `failed` once they are spent. */
  private scheduleRetry(run: () => Promise<void>, retry: number, generation: number): void {
    if (generation !== this.generation) return;
    const delay = RETRY_DELAYS_MS[retry];
    if (delay === undefined) {
      this.setStatus("failed");
      return;
    }
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void run();
    }, delay);
  }

  watchTokenRotation(): () => void {
    try {
      // PAD-741 (B-706, rule 15): the event carries the raw native device token (APNs/FCM), which
      // Expo does not accept, so it is only the input to Expo's own token. The Expo token is fetched
      // from the EVENT (never from a fresh native request, which would emit the event again, forever)
      // and posted when it changed; the raw token is never posted or cached. An event repeating the
      // last raw token is not a rotation.
      const subscription = Notifications.addPushTokenListener((event) => {
        const raw = typeof event?.data === "string" ? event.data : null;
        if (raw && raw === this.lastRawToken) return;
        this.lastRawToken = raw;
        const generation = this.generation;
        const sendRotated = async (retry: number): Promise<void> => {
          try {
            const token = await this.getDeviceToken(event);
            if (!token || token === this.currentToken) return;
            await this.send(token, generation);
          } catch (error) {
            console.warn("[push] rotated token register failed", error);
            this.reportFailure(error);
            this.scheduleRetry(() => sendRotated(retry + 1), retry, generation);
          }
        };
        void sendRotated(0);
      });
      return () => subscription.remove();
    } catch {
      // No native module (tests, Expo Go without push): nothing to listen to.
      return () => undefined;
    }
  }

  status(): PushStatus {
    return this.state;
  }

  onStatusChange(listener: (status: PushStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onRegistrationFailure(listener: (failure: PushFailure) => void): () => void {
    this.failureListeners.add(listener);
    return () => {
      this.failureListeners.delete(listener);
    };
  }

  cachedToken(): string | null {
    return this.currentToken;
  }

  async unregister(): Promise<void> {
    // Rule 15: a logout ends every retry and rotation of this session.
    this.generation += 1;
    this.clearRetry();
    this.setStatus("unknown");
    try {
      let token = this.currentToken;

      if (!token) {
        // No cached token (e.g. app was killed and relaunched straight into
        // logout) — re-derive it without prompting for permission again.
        if (!Device.isDevice) return;
        const { status } = await Notifications.getPermissionsAsync();
        if (status !== "granted") return;
        token = await this.getDeviceToken();
      }
      if (!token) return;

      await api.delete(PUSH_TOKEN_ENDPOINT, { data: { token } });
      this.currentToken = null;
    } catch (error) {
      console.warn("[push] unregister failed", error);
    }
  }
}
