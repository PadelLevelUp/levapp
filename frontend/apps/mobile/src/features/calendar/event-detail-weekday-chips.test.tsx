/**
 * calendar.blocks criterion -11 (PAD-949) on iOS: the weekday chips of a recurring block's edit form read in the
 * app's language, like the create screen's. The screen is rendered with a `t` that resolves against the real
 * Portuguese locale files, so a hardcoded English letter fails here.
 */
import * as React from "react";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderNative } from "@/test/render-native";

type Dict = Record<string, unknown>;
const localesPt = path.resolve(__dirname, "../../../../../src/locales/pt");
const pt: Dict = {};
for (const ns of ["availability", "calendar"]) {
  Object.assign(pt, JSON.parse(fs.readFileSync(path.join(localesPt, `${ns}.json`), "utf8")));
}
const ptT = (key: string, o?: Record<string, string | number>): string => {
  const leaf = key.split(".").reduce<unknown>((node, k) => (node as Dict | undefined)?.[k], pt);
  const s = typeof leaf === "string" ? leaf : key;
  return s.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(o?.[name] ?? ""));
};

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({ id: "block-5-x", originalId: "5", date: "2026-12-02" }), router: { back: vi.fn(), push: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("@/lib/date-locale", () => ({ useDateLocale: () => undefined }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/screen", async () => {
  const { View } = await import("react-native");
  return { Screen: (p: { children?: React.ReactNode; testID?: string }) => React.createElement(View, { testID: p.testID }, p.children) };
});
vi.mock("@/components/ui/date-picker-input", () => ({ DatePickerInput: () => null }));
vi.mock("@/components/ui/time-picker-input", () => ({ TimePickerInput: () => null }));
vi.mock("@/components/ui/select", () => {
  const nothing = () => null;
  return { Select: nothing, SelectContent: nothing, SelectItem: nothing, SelectTrigger: nothing, SelectValue: nothing };
});
vi.mock("@/components/ui/alert-dialog", () => {
  const nothing = () => null;
  return { AlertDialog: nothing, AlertDialogAction: nothing, AlertDialogCancel: nothing, AlertDialogContent: nothing, AlertDialogDescription: nothing, AlertDialogFooter: nothing, AlertDialogHeader: nothing, AlertDialogTitle: nothing };
});
vi.mock("@/features/calendar/class-scope-dialog", () => ({ ClassScopeDialog: () => null }));
const recurring = vi.hoisted(() => ({
  id: 5, type: "personal", title: null, description: null, isRecurring: true,
  recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 3] }, recurrenceEnd: "2027-01-31",
  blocksAutoInvitations: false, date: "2026-12-02", startTime: "08:00", endTime: "09:00",
}));
vi.mock("@/features/calendar/hooks", () => ({
  useCalendarBlock: () => ({ data: recurring, isPending: false, isError: false }),
  useEditEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import EventDetailScreen from "../../../app/event/[id]";

const text = (node: unknown): string => {
  const n = node as { children?: unknown[] } | string | null;
  if (n === null || n === undefined) return "";
  if (typeof n === "string") return n;
  return (n.children ?? []).map(text).join("");
};

describe("the weekday chips of a block's edit screen (PAD-949)", () => {
  it("[CALENDAR-BLOCKS-11] the chips read in the app's language, Monday first", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const n = await renderNative(
      <QueryClientProvider client={client}>
        <EventDetailScreen />
      </QueryClientProvider>
    );
    await n.flush();
    await n.press("event-detail-edit");
    const chips = [1, 2, 3, 4, 5, 6, 0].map((d) => text(n.byTestId(`event-detail-day-${d}`)));
    expect(chips).toEqual(["S", "T", "Q", "Q", "S", "S", "D"]);
    const label = (n.byTestId("event-detail-day-3") as { props: { accessibilityLabel?: string } }).props.accessibilityLabel;
    expect(label).toBe("Repetir no dia Qua");
  });
});
