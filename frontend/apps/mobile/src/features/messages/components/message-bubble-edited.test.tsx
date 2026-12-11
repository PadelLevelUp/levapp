/**
 * settings.language SETTINGS-LANGUAGE-13 (iOS): an edited message's bubble marks it "· editada" in Portuguese through
 * `messages.edited`, as the web's MessageBubble.tsx does, never the English literal " · edited". `t` reads the real
 * pt messages.json.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactTestInstance } from "react-test-renderer";
import type { Message } from "@levelup/types";
import { describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

const pt = vi.hoisted(() => ({ dict: {} as Record<string, unknown> }));
pt.dict = JSON.parse(readFileSync(resolve(__dirname, "../../../../../../src/locales/pt/messages.json"), "utf8"));
function ptT(key: string, options?: Record<string, unknown>): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), pt.dict);
  return typeof raw === "string" ? raw : (options?.defaultValue as string) ?? key;
}
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
// PAD-769: the reply haptic reaches a native module (expo-modules-core needs `__DEV__`).
vi.mock("@/lib/haptics", () => ({ lightImpact: () => {} }));
// The harness has no native gesture or animation runtime: a chainable gesture stub and plain
// values are enough for the bubble to mount (the memo, not the swipe, is under test).
vi.mock("react-native-gesture-handler", () => {
  // Every builder method (`.activeOffsetX()`, `.onEnd()`, …) returns the builder.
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
    FadeIn: { duration: () => undefined },
    FadeOut: { duration: () => undefined },
    Layout: { duration: () => undefined },
    runOnJS: (f: (...a: unknown[]) => unknown) => f,
  };
});
vi.mock("@/features/notifications/replacement-approval-card", () => ({ ReplacementApprovalCard: () => null }));
// PAD-577's waiting-list hook is the REAL @levelup/hooks since PAD-406: it reads react-query, so every
// mount sits in a QueryClientProvider (the bubble here is not a lost invitation, so its query is off).

import { MessageBubble } from "./message-bubble";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

const message = {
  id: "41", conversationId: "5", senderId: "2", content: "Olá", type: "text",
  createdAt: "2026-10-10T10:00:00Z", timestamp: "2026-10-10T10:00:00Z", status: "sent", edited: true,
} as unknown as Message;

describe("the iOS edited-message marker", () => {
  it("[SETTINGS-LANGUAGE-13] reads '· editada' in Portuguese, as the web does", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    expect(ptT("messages.edited")).toBe("editada");
    const n = await renderNative(
      <QueryClientProvider client={client}>
        <MessageBubble message={message} own={false} userId={1} participantName="Ana" onReply={() => undefined} />
      </QueryClientProvider>,
    );
    const all = textOf(n.root.root as unknown as ReactTestInstance);
    expect(all).toContain("· editada");
    expect(all).not.toContain("edited");
  });
});
