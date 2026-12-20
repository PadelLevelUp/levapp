/**
 * calendar.student-blockers CALENDAR-STUDENT-BLOCKERS-33: a block saved or removed when the list cannot be read
 * again reads as done, with a line that the list was not refreshed, never only "could not load". The real
 * toaster is mounted (useToast keeps one toast) and the test reads what it finally shows; `t` returns the key.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
}));
vi.mock("@/components/layout/AppLayout", () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/class-requests/ClassRequestsSection", () => ({ ClassRequestsSection: () => null }));
const api = vi.hoisted(() => ({
  listBlockers: vi.fn(),
  createBlocker: vi.fn(),
  updateBlocker: vi.fn(),
  deleteBlocker: vi.fn(),
  // calendar.student-blockers rule 27: the preview answers no class here, so nothing is asked before the save.
  previewBlocker: vi.fn(async () => ({ classesToMark: [] })),
}));
vi.mock("@/api/availability", () => api);

import { Toaster } from "@/components/ui/toaster";
import AvailabilityPage from "@/pages/AvailabilityPage";

const saved = { id: 5, userId: 1, type: "unavailable", title: null, description: null, isRecurring: false, recurrenceRule: null, recurrenceEnd: null, blocksAutoInvitations: true, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };

afterEach(() => vi.clearAllMocks());

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Toaster />
      <AvailabilityPage />
    </QueryClientProvider>
  );
}

const shown = (text: string) => screen.queryAllByText(text).length > 0;

describe("a block action that worked says so even when the list cannot be read again", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-33] a save, then a failed reload: the save's toast with the not-refreshed line", async () => {
    api.listBlockers.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("reload down"));
    api.createBlocker.mockResolvedValue({ ...saved, markedClasses: [], coveredClasses: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("availability-create-blocker"));
    fireEvent.change(await screen.findByTestId("blocker-date"), { target: { value: "2026-12-02" } });
    fireEvent.click(screen.getByTestId("blocker-save"));

    await waitFor(() => expect(api.listBlockers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(shown("availability.addedToast")).toBe(true));
    expect(shown("common.listNotRefreshed")).toBe(true);
    expect(shown("availability.couldNotLoadTitle")).toBe(false);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-33] a removal, then a failed reload: the removal's toast with the not-refreshed line", async () => {
    api.listBlockers.mockResolvedValueOnce([saved]).mockRejectedValueOnce(new Error("reload down"));
    api.deleteBlocker.mockResolvedValue(undefined);
    renderPage();
    fireEvent.click(await screen.findByTestId(`blocker-delete-${saved.id}`));
    fireEvent.click(await screen.findByTestId("blocker-delete-confirm"));

    await waitFor(() => expect(api.listBlockers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(shown("availability.removedToast")).toBe(true));
    expect(shown("common.listNotRefreshed")).toBe(true);
    expect(shown("availability.couldNotLoadTitle")).toBe(false);
  });

  it("a save whose reload works shows the save's toast alone", async () => {
    api.listBlockers.mockResolvedValue([]);
    api.createBlocker.mockResolvedValue({ ...saved, markedClasses: [], coveredClasses: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("availability-create-blocker"));
    fireEvent.change(await screen.findByTestId("blocker-date"), { target: { value: "2026-12-02" } });
    fireEvent.click(screen.getByTestId("blocker-save"));

    await waitFor(() => expect(shown("availability.addedToast")).toBe(true));
    expect(shown("common.listNotRefreshed")).toBe(false);
  });
});
