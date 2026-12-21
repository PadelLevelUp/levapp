/**
 * calendar.student-blockers rule 28 on iOS: the coach's Yes/No question about a student's block marks, mirroring
 * web. Asserted by test id; `t` returns the key.
 */
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@levelup/types";
import type { ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

const answerBlockReturnQuestion = vi.hoisted(() => vi.fn());
vi.mock("@levelup/api", async (importOriginal) => {
  const real = await importOriginal<Record<string, Record<string, unknown>>>();
  return { ...real, notificationEngineApi: { ...real.notificationEngineApi, answerBlockReturnQuestion } };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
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
vi.mock("@/features/notifications/replacement-approval-card", async () => {
  const { View } = await import("react-native");
  return { ReplacementApprovalCard: () => React.createElement(View, { testID: "replacement-approval-card" }) };
});

import { MessageBubble } from "./message-bubble";

function texts(node: ReactTestInstance): string[] {
  return node.children.flatMap((c) => (typeof c === "string" ? [c] : texts(c)));
}

const question = {
  id: "9",
  conversationId: "5",
  senderId: "99",
  content: "Ana removeu uma indisponibilidade…",
  type: "text",
  createdAt: "2026-12-01T10:00:00Z",
  status: "sent",
  messageType: "block_return_question",
  metadata: {
    blockReturn: {
      state: "open",
      answer: null,
      classes: [
        { lessonInstanceId: 1, start: "2099-12-02T19:00:00", title: "Treino A", outcome: null },
        { lessonInstanceId: 2, start: "2099-12-03T19:00:00", title: "Treino B", outcome: null },
      ],
    },
  },
} as unknown as Message;

describe("the iOS block-return question (rule 28)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-52] Sim answers and the outcome replaces the buttons", async () => {
    answerBlockReturnQuestion.mockResolvedValue({
      messageId: 9, state: "answered", answer: "yes", duplicate: false,
      classes: [
        { lessonInstanceId: 1, start: "2099-12-02T19:00:00", outcome: "restored" },
        { lessonInstanceId: 2, start: "2099-12-03T19:00:00", outcome: "kept_full" },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const r = await renderNative(
      React.createElement(QueryClientProvider, { client },
        <MessageBubble message={question} own={false} userId={1} participantName="Assistente" />),
    );
    r.byTestId("block-return-no");
    await r.press("block-return-yes");

    expect(answerBlockReturnQuestion).toHaveBeenCalledWith(9, "yes");
    expect(r.queryByTestId("block-return-actions")).toBeNull();
    expect(texts(r.byTestId("block-return-outcome-1")).join("")).toContain("messages.blockReturn.restored");
    expect(texts(r.byTestId("block-return-outcome-2")).join("")).toContain("messages.blockReturn.keptFull");
    expect(texts(r.byTestId("block-return-outcome-1")).join("")).toContain("Treino A");
    r.root.unmount();
  });
});
