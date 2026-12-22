/**
 * calendar.student-blockers rule 27, criterion -43 on iOS: the calendar's block screen reads the save route's
 * preview before it saves a STUDENT's blocker (`blocksAutoInvitations`) and asks when it names classes; a coach's
 * own block saves with no preview. iOS has no block drag. Same stand-ins as `event-detail-covered.test.tsx`.
 */
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderNative } from "@/test/render-native";

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({ id: "block-5-x", originalId: "5", date: "2026-12-02" }), router: { back: vi.fn(), push: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key}:${o.count}` : key),
    i18n: { language: "pt" },
  }),
}));
vi.mock("@/lib/date-locale", () => ({ useDateLocale: () => undefined }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast }));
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
vi.mock("@/components/ui/alert-dialog", () => import("@/test/alert-dialog-mock"));
vi.mock("@/features/calendar/class-scope-dialog", () => ({ ClassScopeDialog: () => null }));
const calendar = vi.hoisted(() => ({ block: {} as Record<string, unknown>, edit: vi.fn(), preview: vi.fn() }));
vi.mock("@levelup/api/src/resources/calendar", async (orig) => ({ ...(await orig<object>()), previewCalendarBlock: calendar.preview }));
vi.mock("@/features/calendar/hooks", () => ({
  useCalendarBlock: () => ({ data: calendar.block, isPending: false, isError: false }),
  useEditEvent: () => ({ mutateAsync: calendar.edit, isPending: false }),
  useRemoveEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import EventDetailScreen from "../../../app/event/[id]";

const wed = { model: "Lesson", originalId: 7, date: "2026-12-02", title: "Quarta", start: "2026-12-02T19:00:00", end: "2026-12-02T20:00:00" };
const blocker = { id: 5, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };
const personal = { ...blocker, type: "personal", blocksAutoInvitations: false };

beforeEach(() => {
  vi.clearAllMocks();
  calendar.preview.mockResolvedValue({ classesToMark: [] });
});

async function openEditor(block: Record<string, unknown>) {
  calendar.block = block;
  calendar.edit.mockResolvedValue({ ...block, markedClasses: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const n = await renderNative(
    <QueryClientProvider client={client}>
      <EventDetailScreen />
    </QueryClientProvider>
  );
  await n.flush();
  await n.press("event-detail-edit");
  return n;
}

describe("the calendar's block screen warns before marking classes (rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-43] the calendar block sheet and the drag warn before marking", async () => {
    // A student's blocker: the preview names a class, the dialog asks, "Não" sends nothing.
    calendar.preview.mockResolvedValue({ classesToMark: [wed] });
    let n = await openEditor(blocker);
    await n.press("event-detail-save");
    await n.flush();
    expect(calendar.preview).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("blocker-warning-dialog")).not.toBeNull();
    expect(n.queryByTestId("blocker-warning-item-0")).not.toBeNull();
    // An edit is a change, not "adding": its own sentence (rule 27).
    expect(JSON.stringify((n.queryByTestId("blocker-warning-body") as { props: { children?: unknown } }).props.children)).toContain(
      "availability.warning.bodyChange:1"
    );
    expect(calendar.edit).not.toHaveBeenCalled();
    await n.press("blocker-warning-cancel");
    await n.flush();
    expect(calendar.edit).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(n.queryByTestId("event-detail-save")).not.toBeNull(); // still in the form

    // "Sim, guardar": exactly one edit.
    await n.press("event-detail-save");
    await n.flush();
    await n.press("blocker-warning-confirm");
    await n.flush();
    expect(calendar.edit).toHaveBeenCalledTimes(1);

    // A coach's own block: no preview, saved directly, no dialog.
    vi.clearAllMocks();
    calendar.preview.mockResolvedValue({ classesToMark: [wed] });
    n = await openEditor(personal);
    await n.press("event-detail-save");
    await n.flush();
    expect(calendar.preview).not.toHaveBeenCalled();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(calendar.edit).toHaveBeenCalledTimes(1);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-43] a preview that fails sends no edit and shows the ordinary error", async () => {
    calendar.preview.mockRejectedValue(new Error("network"));
    const n = await openEditor(blocker);
    await n.press("event-detail-save");
    await n.flush();
    expect(calendar.edit).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("calendar.eventDetail.failedUpdateEvent");
  });
});
