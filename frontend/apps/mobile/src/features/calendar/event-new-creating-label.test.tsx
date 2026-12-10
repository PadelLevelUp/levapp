/**
 * settings.language SETTINGS-LANGUAGE-12 (iOS): while a new calendar event saves, the Create button reads
 * `calendar.addClass.creating` ("A criar…" in Portuguese), never the English literal "Creating…". Mounts the real
 * app/event/new.tsx with the save pending; `t` reads the real pt calendar.json.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import type { ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

const pt = vi.hoisted(() => ({ dict: {} as Record<string, unknown> }));
pt.dict = JSON.parse(readFileSync(resolve(__dirname, "../../../../../src/locales/pt/calendar.json"), "utf8"));
function ptT(key: string, options?: Record<string, unknown>): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), pt.dict);
  return typeof raw === "string" ? raw : (options?.defaultValue as string) ?? key;
}
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("expo-router", () => ({
  router: { back: () => undefined, replace: () => undefined, push: () => undefined },
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
vi.mock("@/features/calendar/hooks", () => ({ useAddEvent: () => ({ isPending: true, mutate: () => undefined }) }));
vi.mock("@/components/screen", async () => {
  const { View } = await import("react-native");
  return { Screen: ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children) };
});
vi.mock("@/components/ui/date-picker-input", () => ({ DatePickerInput: () => null }));
vi.mock("@/components/ui/time-picker-input", () => ({ TimePickerInput: () => null }));

import NewEventScreen from "../../../app/event/new";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

describe("the iOS new-event button while it saves", () => {
  it("[SETTINGS-LANGUAGE-12] reads 'A criar…' in Portuguese", async () => {
    expect(ptT("calendar.addClass.creating")).toBe("A criar…");
    const n = await renderNative(<NewEventScreen />);
    const button = textOf(n.byTestId("event-save"));
    expect(button).toContain("A criar…");
    expect(button).not.toContain("Creating");
  });
});
