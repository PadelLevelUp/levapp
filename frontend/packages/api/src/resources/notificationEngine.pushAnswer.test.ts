import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InternalAxiosRequestConfig } from "axios";
import { initApi } from "../client";
import * as engine from "./notificationEngine";
import type { TokenStorage } from "../storage";

// notifications.push-actions rules 1, 2 and 12 (PAD-936): the bubble's four answer calls send exactly
// today's body; an answer from a push's button adds only `messageId`.
const storage: TokenStorage = { getToken: vi.fn(async () => null), setToken: vi.fn(async () => {}), removeToken: vi.fn(async () => {}) };

function install() {
  const client = initApi({ baseURL: "http://api.test", storage });
  const seen: InternalAxiosRequestConfig[] = [];
  client.defaults.adapter = async (config) => {
    seen.push(config);
    return { data: { action: "confirmed" }, status: 200, statusText: "", headers: {}, config };
  };
  return seen;
}
const body = (c: InternalAxiosRequestConfig) => JSON.parse(String(c.data));

beforeEach(() => vi.clearAllMocks());

describe("push answers name their message", () => {
  it("[NOTIFICATIONS-PUSH-ACTIONS-1] a bubble's answer is today's body; a push's adds only messageId", async () => {
    const seen = install();
    await engine.respondToReminder(7, "yes");
    await engine.respondToReminder(7, "yes", { messageId: 900 });
    await engine.respondToWaitingList(7, "no");
    await engine.respondToWaitingList(7, "no", { messageId: 900 });
    await engine.respondToNotification(11, "yes");
    await engine.respondToNotification(11, "yes", { messageId: 900 });
    await engine.respondToEngineInvitation({ invitationId: 41, action: "yes" });
    await engine.respondToEngineInvitation({ invitationId: 41, action: "yes", messageId: 900 });
    expect(seen.map((c) => [c.url, body(c)])).toEqual([
      ["/app/notify/respond_reminder", { lessonInstanceId: 7, action: "yes" }],
      ["/app/notify/respond_reminder", { lessonInstanceId: 7, action: "yes", messageId: 900 }],
      ["/app/notify/respond_waiting_list", { lessonInstanceId: 7, action: "no" }],
      ["/app/notify/respond_waiting_list", { lessonInstanceId: 7, action: "no", messageId: 900 }],
      ["/app/notify/respond", { notificationEventId: 11, action: "yes" }],
      ["/app/notify/respond", { notificationEventId: 11, action: "yes", messageId: 900 }],
      ["/app/notify/respond", { invitationId: 41, action: "yes" }],
      ["/app/notify/respond", { invitationId: 41, action: "yes", messageId: 900 }],
    ]);
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-2] a stale reply is told apart from every other answer", () => {
    expect(engine.isStaleAnswer({ action: "stale", messageId: 900, message: {} })).toBe(true);
    for (const other of [{ action: "confirmed" }, { action: "expired" }, null, undefined, "stale"]) {
      expect(engine.isStaleAnswer(other)).toBe(false);
    }
  });
});
