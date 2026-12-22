/**
 * calendar.student-blockers CALENDAR-STUDENT-BLOCKERS-34 on iOS: a block saved, updated or removed says so (the web's
 * titles); when the list read after the action fails, the toast adds the stale-list line and the screen keeps
 * the list it had, never the whole-screen error state; a failed FIRST load still shows that state. The real
 * toast host is mounted and the test reads what it finally shows; `t` returns the key.
 */
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactTestInstance } from "react-test-renderer";
import { renderNative } from "@/test/render-native";

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
// The screen's pull (client.pull-to-refresh rule 1); not under test here.
vi.mock("react-native", async (orig) => ({ ...(await orig<object>()), RefreshControl: () => null }));
vi.mock("@rn-primitives/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), router: { push: vi.fn() } }));
const i18nStub = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: "pt" } }));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nStub }));
vi.mock("@/components/screen", async () => {
  const { View } = await import("react-native");
  return { Screen: (p: { children?: React.ReactNode; testID?: string }) => React.createElement(View, { testID: p.testID }, p.children) };
});
vi.mock("@/features/class-requests/class-requests-section", () => ({ ClassRequestsSection: () => null }));
vi.mock("@/features/availability/BlockerSheet", async () => {
  const { Pressable } = await import("react-native");
  return {
    BlockerSheet: (p: { open: boolean; onSubmit: (payload: unknown) => void }) =>
      p.open ? React.createElement(Pressable, { testID: "blocker-save", onPress: () => p.onSubmit({ date: "2027-01-20", startTime: "08:00", endTime: "09:00", isRecurring: false }) }) : null,
  };
});
const blockerApi = vi.hoisted(() => ({ previewBlocker: vi.fn(async () => ({ classesToMark: [] })), createBlocker: vi.fn(), deleteBlocker: vi.fn(), listBlockers: vi.fn() }));
vi.mock("@levelup/api/src/resources/availability", async (orig) => ({ ...(await orig<object>()), ...blockerApi }));

import { ToastHost } from "@/components/ui/toast";
import AvailabilityScreen from "../../../app/(tabs)/availability";

const block = { id: 5, userId: 1, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2027-01-20", startTime: "08:00", endTime: "09:00" };

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
});

async function renderScreen() {
  const n = await renderNative(
    <QueryClientProvider client={client}>
      <AvailabilityScreen />
      <ToastHost />
    </QueryClientProvider>
  );
  await n.flush();
  // The toast store is module-level: tap away what an earlier test left, so each test reads only its own.
  for (let left = 0; left < 10 && n.queryByTestId("toast-item"); left++) await n.press("toast-item");
  return n;
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
/** The toasts on screen, each as its text. */
const toasts = (n: Awaited<ReturnType<typeof renderNative>>) =>
  n.root.root.findAll((x) => x.props?.testID === "toast-item" && typeof x.type === "string").map(textOf);

describe("iOS availability actions say they worked, even when the reload after them fails", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-34] a save, then a failed reload: the save's toast with the stale-list line, and the list stays", async () => {
    blockerApi.listBlockers.mockResolvedValueOnce([block]).mockRejectedValue(new Error("reload down"));
    blockerApi.createBlocker.mockResolvedValue({ ...block, id: 6, markedClasses: [], coveredClasses: [] });
    const n = await renderScreen();
    await n.press("availability-create-blocker");
    await n.press("blocker-save");
    await n.flush();

    expect(blockerApi.listBlockers).toHaveBeenCalledTimes(2);
    expect(toasts(n)).toEqual(["availability.addedToastcommon.refreshFailedBody"]);
    // The list the student had stays; no whole-screen error state.
    expect(n.queryByTestId(`blocker-card-${block.id}`)).not.toBeNull();
    expect(n.queryByTestId("error-state")).toBeNull();
  });

  it("[CALENDAR-STUDENT-BLOCKERS-34] a removal, then a failed reload: the removal's toast with the stale-list line, and the list stays", async () => {
    blockerApi.listBlockers.mockResolvedValueOnce([block]).mockRejectedValue(new Error("reload down"));
    blockerApi.deleteBlocker.mockResolvedValue(undefined);
    const n = await renderScreen();
    await n.press(`blocker-delete-${block.id}`);
    await n.press("blocker-delete-confirm");
    await n.flush();

    expect(toasts(n)).toEqual(["availability.removedToastcommon.refreshFailedBody"]);
    expect(n.queryByTestId(`blocker-card-${block.id}`)).not.toBeNull();
  });

  it("[CALENDAR-STUDENT-BLOCKERS-34] a save whose reload works shows the save's toast alone", async () => {
    blockerApi.listBlockers.mockResolvedValue([block]);
    blockerApi.createBlocker.mockResolvedValue({ ...block, id: 6, markedClasses: [], coveredClasses: [] });
    const n = await renderScreen();
    await n.press("availability-create-blocker");
    await n.press("blocker-save");
    await n.flush();

    expect(toasts(n)).toEqual(["availability.addedToast"]);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-34] a failed first load still shows the error state", async () => {
    blockerApi.listBlockers.mockRejectedValue(new Error("down"));
    const n = await renderScreen();
    expect(n.queryByTestId(`blocker-card-${block.id}`)).toBeNull();
    expect(textOf(n.root.root as unknown as ReactTestInstance)).toContain("availability.couldNotLoadMessage");
  });
});
