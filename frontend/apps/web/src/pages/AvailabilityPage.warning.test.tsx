/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): the Disponibilidade tab reads the save's
 * preview first; when it names classes the warning lists them, "Não" sends nothing and keeps the sheet open, and
 * "Sim, guardar" sends the save once. Asserted by test id and by what is sent; `t` returns the key.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number; minutes?: number }) =>
      o?.count !== undefined ? `${key}:${o.count}` : o?.minutes !== undefined ? `${key}:${o.minutes}` : key,
    i18n: { language: "pt" },
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/layout/AppLayout", () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/class-requests/ClassRequestsSection", () => ({ ClassRequestsSection: () => null }));
const api = vi.hoisted(() => ({
  listBlockers: vi.fn(),
  createBlocker: vi.fn(),
  updateBlocker: vi.fn(),
  deleteBlocker: vi.fn(),
  previewBlocker: vi.fn(),
}));
vi.mock("@/api/availability", () => api);

import AvailabilityPage from "@/pages/AvailabilityPage";

const wed = { model: "Lesson", originalId: 7, date: "2026-12-02", title: "Quarta", start: "2026-12-02T19:00:00", end: "2026-12-02T20:00:00" };
const tue = { model: "LessonInstance", originalId: 9, date: "2026-12-08", title: "Terça", start: "2026-12-08T18:00:00", end: "2026-12-08T19:00:00" };
const saved = { id: 5, userId: 1, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };

afterEach(() => {
  vi.clearAllMocks();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AvailabilityPage />
    </QueryClientProvider>
  );
}

async function pressSave() {
  fireEvent.click(screen.getByTestId("blocker-save"));
}

describe("the block sheet warns before a save that marks classes (rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-41] the block sheet warns before a save that marks classes", async () => {
    api.listBlockers.mockResolvedValue([]);
    api.previewBlocker.mockResolvedValue({ classesToMark: [tue, wed] });
    api.createBlocker.mockResolvedValue({ ...saved, markedClasses: [wed, tue], coveredClasses: [] });
    open();
    fireEvent.click(await screen.findByTestId("availability-create-blocker"));
    fireEvent.change(await screen.findByTestId("blocker-date"), { target: { value: "2026-12-02" } });
    await pressSave();

    // The warning lists both classes, by start, with the count; nothing is saved yet.
    const dialog = await screen.findByTestId("blocker-warning-dialog");
    expect(within(dialog).getByText("availability.warning.body:2")).toBeTruthy();
    expect(within(dialog).getAllByTestId(/^blocker-warning-item-/)).toHaveLength(2);
    expect(within(dialog).getByTestId("blocker-warning-later").textContent).toBe("availability.warning.later:10");
    expect(api.previewBlocker).toHaveBeenCalledWith(expect.objectContaining({ date: "2026-12-02" }), undefined);
    expect(api.createBlocker).not.toHaveBeenCalled();

    // "Não": no save, the sheet is still open with the date the student entered.
    fireEvent.click(within(dialog).getByTestId("blocker-warning-cancel"));
    await waitFor(() => expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull());
    expect(api.createBlocker).not.toHaveBeenCalled();
    expect((screen.getByTestId("blocker-date") as HTMLInputElement).value).toBe("2026-12-02");

    // "Sim, guardar": exactly one save, then rule 21's count line.
    await pressSave();
    fireEvent.click(within(await screen.findByTestId("blocker-warning-dialog")).getByTestId("blocker-warning-confirm"));
    await waitFor(() => expect(api.createBlocker).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "availability.covered.marked:2" }));
  });

  it("[CALENDAR-STUDENT-BLOCKERS-41] a preview that fails sends no save and shows the ordinary error", async () => {
    api.listBlockers.mockResolvedValue([]);
    api.previewBlocker.mockRejectedValue(new Error("offline"));
    open();
    fireEvent.click(await screen.findByTestId("availability-create-blocker"));
    fireEvent.change(await screen.findByTestId("blocker-date"), { target: { value: "2026-12-02" } });
    await pressSave();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive", title: "availability.couldNotSaveTitle" }))
    );
    expect(api.createBlocker).not.toHaveBeenCalled();
    expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull();
  });
});
