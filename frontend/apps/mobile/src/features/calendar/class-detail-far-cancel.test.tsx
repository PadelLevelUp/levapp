/**
 * PAD-963 (attendance.confirm rule 33) on iOS: the chat bubble's "Cancelar presença" asks first on a class a
 * week or more away, naming it (behaviour, rendered); the class screen's cancel dialog takes its words from
 * the same helper (pinned from the screen's source: the class screen has no render harness, as
 * vou-after-reminder-render.test.ts does). Clock pinned to Thursday 26/11/2026 22:14 in Lisbon.
 */
import * as React from "react";
import fs from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@levelup/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import { renderNative } from "@/test/render-native";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key),
    i18n: { language: "pt" },
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/lib/haptics", () => ({ lightImpact: () => {} }));
vi.mock("react-native-gesture-handler", () => {
  const chain: unknown = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain, LongPress: () => chain, Race: () => chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return {
    default: { View },
    useSharedValue: (v: unknown) => ({ value: v }),
    useAnimatedStyle: (f: () => unknown) => f(),
    withSpring: (v: unknown) => v,
    withTiming: (v: unknown) => v,
    interpolate: (v: number) => v,
    Extrapolation: { CLAMP: "clamp", EXTEND: "extend", IDENTITY: "identity" },
    runOnJS: (f: (...a: unknown[]) => unknown) => f,
  };
});
vi.mock("@/features/notifications/replacement-approval-card", () => ({ ReplacementApprovalCard: () => null }));

import { MessageBubble } from "@/features/messages/components/message-bubble";

const text = (node: ReactTestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

const reminder = (startsAt: string) =>
  ({
    id: "1", conversationId: "5", senderId: 2, content: "Vens à aula?", timestamp: "2026-11-26T18:00:00Z",
    isRead: true, status: "read", messageType: "notification_reminder",
    metadata: { lessonInstanceId: 7, responded: true, response: "yes", startsAt },
  }) as Message;

const mount = (message: Message, onCancelAttendance: () => void) =>
  renderNative(
    React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      <MessageBubble message={message} own={false} userId={1} participantName="Coach" onCancelAttendance={onCancelAttendance} />,
    ),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 26, 22, 14)));
});
afterEach(() => vi.useRealTimers());

describe("PAD-963 the far cancel on iOS", () => {
  it("[ATTENDANCE-CONFIRM-51] the iOS class detail and bubble ask before a far cancel", async () => {
    const cancel = vi.fn();
    const r = await mount(reminder("2026-12-05T10:00:00"), cancel);
    await r.press("message-cancel-attendance");
    expect(cancel).not.toHaveBeenCalled();
    const body = text(r.byTestId("far-cancel-body"));
    expect(body).toContain('"days":9');
    expect(body).toContain('"date":"05/12"');
    expect(body).toContain('"time":"10:00"');
    await r.press("message-cancel-attendance-abort");                  // keeping the place sends nothing
    expect(cancel).not.toHaveBeenCalled();
    await r.press("message-cancel-attendance");
    await r.press("message-cancel-attendance-confirm");
    expect(cancel).toHaveBeenCalledTimes(1);

    const near = vi.fn();                                               // a near class: at once, as today
    const n = await mount(reminder("2026-11-28T10:00:00"), near);
    await n.press("message-cancel-attendance");
    expect(near).toHaveBeenCalledTimes(1);

    // The class screen: one dialog whose words come from the shared helper, with the safe button.
    const screen = fs.readFileSync(path.resolve(__dirname, "../../../app/class/[id].tsx"), "utf8");
    expect(screen).toContain("const farCancelWords = farCancel(");
    expect(screen).toContain('t("dashboard.farCancel.title", { ...farCancelWords })');
    expect(screen).toContain('t("dashboard.farCancel.body", { ...farCancelWords })');
    expect(screen).toContain('farCancelWords ? t("dashboard.farCancel.confirm")');
    expect(screen).toContain('<AlertDialogCancel testID="class-cancel-attendance-keep">');
  });
});
