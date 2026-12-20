/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): on the web calendar, an edit of a student's
 * own blocker from the block sheet and a drag of it read the save's preview first; when it names classes the
 * warning asks, and "Não" sends nothing. A coach's own block saves and moves with no preview read.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key}:${o.count}` : key),
    i18n: { language: "pt" },
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const calendarApi = vi.hoisted(() => ({
  getCalendarBlock: vi.fn(),
  editCalendarBlock: vi.fn(),
  deleteCalendarBlock: vi.fn(),
  previewCalendarBlock: vi.fn(),
  rescheduleCalendarBlock: vi.fn(),
  previewRescheduleBlock: vi.fn(),
}));
vi.mock("@/api/calendar", () => calendarApi);

import { EventDetailSheet } from "./EventDetailSheet";
import { rescheduleBlock } from "./rescheduleBlock";

const blocker = { id: 5, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };
const wed = { model: "Lesson", originalId: 7, date: "2026-12-02", title: "Quarta", start: "2026-12-02T19:00:00", end: "2026-12-02T20:00:00" };
const event = { id: "block-5-x", originalId: 5, type: "block", date: "2026-12-02", startTime: "08:00", endTime: "09:00", title: "Fora" } as never;

afterEach(() => vi.clearAllMocks());

function openSheet(block: object) {
  calendarApi.getCalendarBlock.mockResolvedValue(block);
  calendarApi.editCalendarBlock.mockResolvedValue(block);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EventDetailSheet event={event} open onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />
    </QueryClientProvider>
  );
}

describe("the calendar warns before a blocker edit or drag marks classes (rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-43] the calendar block sheet and the drag warn before marking", async () => {
    // The block sheet: the warning shows the class; "Não" sends no PUT and keeps the sheet in edit mode.
    calendarApi.previewCalendarBlock.mockResolvedValue({ classesToMark: [wed] });
    openSheet(blocker);
    fireEvent.click(await screen.findByTestId("event-detail-edit"));
    fireEvent.click(await screen.findByTestId("event-detail-save"));
    const dialog = await screen.findByTestId("blocker-warning-dialog");
    expect(within(dialog).getAllByTestId(/^blocker-warning-item-/)).toHaveLength(1);
    // An edit is a change, not "adding": its own sentence.
    expect(within(dialog).getByTestId("blocker-warning-body").textContent).toBe("availability.warning.bodyChange:1");
    expect(calendarApi.previewCalendarBlock).toHaveBeenCalledWith(5, expect.objectContaining({ date: "2026-12-02" }));
    fireEvent.click(within(dialog).getByTestId("blocker-warning-cancel"));
    await waitFor(() => expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull());
    expect(calendarApi.editCalendarBlock).not.toHaveBeenCalled();
    expect(screen.getByTestId("event-detail-save")).toBeTruthy();

    // The drag of the blocker: preview, ask; "Não" (the guard resolving unsaved) sends no reschedule.
    calendarApi.previewRescheduleBlock.mockResolvedValue({ classesToMark: [wed] });
    const move = { occDate: "2026-12-02", newDate: "2026-12-02", newStartTime: "18:30", newEndTime: "19:30", scope: "single" as const };
    const no = vi.fn(async (preview: () => Promise<unknown>) => {
      await preview();
      return { saved: false as const };
    });
    expect(await rescheduleBlock({ originalId: 5, blocksAutoInvitations: true }, move, no as never)).toBe(false);
    expect(calendarApi.previewRescheduleBlock).toHaveBeenCalledWith(5, move);
    expect(no).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), { kind: "change" });
    expect(calendarApi.rescheduleCalendarBlock).not.toHaveBeenCalled();
  });

  it("[CALENDAR-STUDENT-BLOCKERS-43] a coach's own block saves and moves with no preview read and no warning", async () => {
    openSheet({ ...blocker, type: "personal", blocksAutoInvitations: false });
    fireEvent.click(await screen.findByTestId("event-detail-edit"));
    fireEvent.click(await screen.findByTestId("event-detail-save"));
    await waitFor(() => expect(calendarApi.editCalendarBlock).toHaveBeenCalledTimes(1));
    expect(calendarApi.previewCalendarBlock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull();

    const guard = vi.fn();
    const move = { occDate: "2026-12-02", newDate: "2026-12-03", newStartTime: "08:00", newEndTime: "09:00", scope: "single" as const };
    expect(await rescheduleBlock({ originalId: 9, blocksAutoInvitations: false }, move, guard as never)).toBe(true);
    expect(guard).not.toHaveBeenCalled();
    expect(calendarApi.previewRescheduleBlock).not.toHaveBeenCalled();
    expect(calendarApi.rescheduleCalendarBlock).toHaveBeenCalledWith(9, move);
  });
});
