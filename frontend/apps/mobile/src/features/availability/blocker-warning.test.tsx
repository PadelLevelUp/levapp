/**
 * calendar.student-blockers rule 27, criterion -41 (the owner's words of 20 Dec 2026) on iOS: the availability
 * tab reads the save route's preview before a block is saved; when it names classes ONE dialog lists them and
 * "Sim, guardar" is the only way to send the save. The sheet and the API are stand-ins; the hook, the dialog and
 * the shared decision are real. `t` returns the key (with the count when there is one).
 */
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderNative } from "@/test/render-native";

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("react-native", async (orig) => ({ ...(await orig<object>()), RefreshControl: () => null }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), router: { push: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key}:${o.count}` : key),
    i18n: { language: "pt" },
  }),
}));
vi.mock("@/components/ui/alert-dialog", () => import("@/test/alert-dialog-mock"));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast }));
vi.mock("@/components/screen", async () => {
  const { View } = await import("react-native");
  return { Screen: (p: { children?: React.ReactNode; testID?: string }) => React.createElement(View, { testID: p.testID }, p.children) };
});
vi.mock("@/features/class-requests/class-requests-section", () => ({ ClassRequestsSection: () => null }));
vi.mock("@/features/availability/BlockerSheet", async () => {
  const { Pressable, Text, View } = await import("react-native");
  return {
    BlockerSheet: (p: { open: boolean; error?: string | null; onSubmit: (payload: unknown) => void }) =>
      p.open
        ? React.createElement(
            View,
            { testID: "blocker-sheet" },
            React.createElement(Pressable, { testID: "blocker-save", onPress: () => p.onSubmit({ date: "2026-12-02", startTime: "08:00", endTime: "09:00", isRecurring: false }) }),
            p.error ? React.createElement(Text, { testID: "blocker-sheet-error" }, p.error) : null
          )
        : null,
  };
});
const blockerApi = vi.hoisted(() => ({ previewBlocker: vi.fn(), createBlocker: vi.fn(), listBlockers: vi.fn() }));
vi.mock("@levelup/api/src/resources/availability", async (orig) => ({ ...(await orig<object>()), ...blockerApi }));

import AvailabilityScreen from "../../../app/(tabs)/availability";

const wed = { model: "Lesson", originalId: 7, date: "2026-12-02", title: "Quarta", start: "2026-12-02T19:00:00", end: "2026-12-02T20:00:00" };
const tue = { model: "LessonInstance", originalId: 9, date: "2026-12-08", title: "Terça", start: "2026-12-08T18:00:00", end: "2026-12-08T19:00:00" };
const saved = { id: 5, userId: 1, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };

beforeEach(() => {
  vi.clearAllMocks();
  blockerApi.listBlockers.mockResolvedValue([saved]);
  blockerApi.createBlocker.mockResolvedValue({ ...saved, markedClasses: [] });
});

async function openSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const n = await renderNative(
    <QueryClientProvider client={client}>
      <AvailabilityScreen />
    </QueryClientProvider>
  );
  await n.flush();
  await n.press("availability-create-blocker");
  return n;
}

describe("the iOS availability tab warns before a save that marks classes (rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-41] the block sheet warns before a save that marks classes", async () => {
    blockerApi.previewBlocker.mockResolvedValue({ classesToMark: [tue, wed] });
    const n = await openSheet();

    await n.press("blocker-save");
    await n.flush();
    // The preview is read, the dialog lists both classes (ordered by start) and nothing is saved yet.
    expect(blockerApi.previewBlocker).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("blocker-warning-dialog")).not.toBeNull();
    // It draws inside the block sheet's native Modal, not behind it (rn-code: native-modal-sheet-traps-ios).
    expect((n.queryByTestId("blocker-warning-dialog") as { props: { portalHost?: string } }).props.portalHost).toBe("blocker-sheet");
    expect(n.queryByTestId("blocker-warning-item-0")).not.toBeNull();
    expect(n.queryByTestId("blocker-warning-item-1")).not.toBeNull();
    expect(n.queryByTestId("blocker-warning-item-2")).toBeNull();
    expect(n.queryByTestId("blocker-warning-later")).not.toBeNull();
    expect(blockerApi.createBlocker).not.toHaveBeenCalled();

    // "Não": nothing is sent, the sheet is still open, no toast.
    await n.press("blocker-warning-cancel");
    await n.flush();
    expect(blockerApi.createBlocker).not.toHaveBeenCalled();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(n.queryByTestId("blocker-sheet")).not.toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    // "Sim, guardar": exactly one save, and the sheet closes.
    await n.press("blocker-save");
    await n.flush();
    await n.press("blocker-warning-confirm");
    await n.flush();
    expect(blockerApi.createBlocker).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("blocker-sheet")).toBeNull();
  });

  it("[CALENDAR-STUDENT-BLOCKERS-41] a preview naming no class saves at once, with no dialog", async () => {
    blockerApi.previewBlocker.mockResolvedValue({ classesToMark: [] });
    const n = await openSheet();
    await n.press("blocker-save");
    await n.flush();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(blockerApi.createBlocker).toHaveBeenCalledTimes(1);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-41] a preview that fails sends no save and shows the ordinary error", async () => {
    blockerApi.previewBlocker.mockRejectedValue(new Error("network"));
    const n = await openSheet();
    await n.press("blocker-save");
    await n.flush();
    expect(blockerApi.createBlocker).not.toHaveBeenCalled();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(n.queryByTestId("blocker-sheet")).not.toBeNull();
    expect(n.queryByTestId("blocker-sheet-error")).not.toBeNull();
  });
});
