/**
 * Engine plan item #16 (notifications.class-reminders-manual rule 7): after "send reminders" the sheet
 * names every student the send did not ask, under their cause's words — answered, not coming, or at the
 * reminder limit — and never says "reminders sent to 0". Located by test id; the words are the
 * locale's own (R-013).
 *
 * MANUAL-8: both of the app's toasters are mounted as App.tsx mounts them (shadcn's and sonner's), and
 * the lines are read from the DOM. Before, the report went through useToast, whose TOAST_LIMIT of 1 left
 * one line of four on screen.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { CalendarEvent } from "@levelup/types";
import i18n from "@/i18n";

vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ token: "t", user: { id: 1, roles: ["coach"] } }) }));
vi.mock("@/api/events", () => ({ subscribeAppEvents: () => () => undefined }));
const api = vi.hoisted(() => ({ getApprovalState: vi.fn(), getClassInstance: vi.fn(), sendClassReminders: vi.fn() }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getApprovalState: api.getApprovalState,
  sendClassReminders: api.sendClassReminders,
}));
vi.mock("@/api/classes", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getClassInstance: api.getClassInstance,
}));

import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { ClassDetailSheet } from "./ClassDetailSheet";

const event = {
  model: "LessonInstance",
  originalId: 7,
  id: "class-7-2099-10-19",
  type: "class",
  isRecurring: false,
  title: "Class",
  date: "2099-10-19",
  startTime: "09:00",
  endTime: "10:30",
  color: "#1355DC",
  openSpot: false,
} as unknown as CalendarEvent;

beforeEach(() => {
  api.getApprovalState.mockReset().mockResolvedValue({ state: "none" });
  api.getClassInstance.mockReset().mockResolvedValue({
    id: 7, date: "2099-10-19", startTime: "09:00", endTime: "10:30", status: "scheduled",
    presences: [], participants: [], maxPlayers: 16, invitations: [],
  });
  api.sendClassReminders.mockReset();
});

function renderSheet() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Toaster />
      <Sonner />
      <MemoryRouter>
        <ClassDetailSheet
          event={event}
          open
          onClose={() => undefined}
          players={[]}
          levels={[]}
          canManage
          onDelete={() => undefined}
          onEdit={() => undefined}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** Every one of these lines is on screen. */
function allShown(lines: string[]) {
  for (const line of lines) expect(lineShown(line), line).toBe(true);
}

/** Is this line on screen, in a toast of either toaster? */
const lineShown = (text: string) => screen.queryAllByText(text, { exact: false }).length > 0;

describe("send reminders names the students not asked (engine #16)", () => {
  it("[NOTIFICATIONS-CLASS-REMINDERS-MANUAL-6] names the students not asked under each cause", async () => {
    api.sendClassReminders.mockResolvedValue({
      sent: 0,
      blocked: [
        { playerId: 4, name: "Duarte", cause: "already_confirmed" },
        { playerId: 5, name: "Eva", cause: "not_coming" },
        { playerId: 6, name: "Filipe", cause: "reminder_limit" },
      ],
    });
    renderSheet();
    fireEvent.click(await screen.findByTestId("class-send-reminders"));

    await waitFor(() => expect(api.sendClassReminders).toHaveBeenCalledWith("LessonInstance", "7", "2099-10-19"));
    const lines = [
      i18n.t("calendar.notify.remindAlreadyConfirmed", { names: "Duarte" }),
      i18n.t("calendar.notify.remindNotComing", { names: "Eva" }),
      i18n.t("calendar.notify.remindLimitReached", { names: "Filipe" }),
    ];
    // Each cause has its own words, never a raw key.
    for (const line of lines) expect(line).not.toMatch(/^calendar\./);
    await waitFor(() => allShown(lines));
    // Nothing reads as "unavailable", and no "reminders sent to 0".
    expect(lineShown(i18n.t("calendar.unavailable.title"))).toBe(false);
    expect(lineShown(i18n.t("calendar.detail.remindersSent", { count: 0 }))).toBe(false);
  });

  it("[NOTIFICATIONS-CLASS-REMINDERS-MANUAL-8] web shows every outcome line of a four-outcome report and the sent count", async () => {
    api.sendClassReminders.mockResolvedValue({
      sent: 1,
      blocked: [
        { playerId: 3, name: "Carla", cause: "reminder_limit" },
        { playerId: 4, name: "Duarte", cause: "already_confirmed" },
        { playerId: 5, name: "Eva", cause: "not_coming" },
        { playerId: 6, name: "Filipe", cause: "preference", reason: "" },
      ],
    });
    renderSheet();
    fireEvent.click(await screen.findByTestId("class-send-reminders"));
    await waitFor(() => expect(api.sendClassReminders).toHaveBeenCalled());
    await waitFor(() =>
      allShown([
        i18n.t("calendar.notify.blockedByPreference", { names: "Filipe" }),
        i18n.t("calendar.notify.remindAlreadyConfirmed", { names: "Duarte" }),
        i18n.t("calendar.notify.remindNotComing", { names: "Eva" }),
        i18n.t("calendar.notify.remindLimitReached", { names: "Carla" }),
        i18n.t("calendar.detail.remindersSent", { count: 1 }),
      ])
    );
    // All five in ONE toast: sonner's stack shows only its front toast, and a stack's toasts time out together.
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
  });

  it("still says the reminders went out when some were sent", async () => {
    api.sendClassReminders.mockResolvedValue({ sent: 2, blocked: [{ playerId: 5, name: "Eva", cause: "not_coming" }] });
    renderSheet();
    fireEvent.click(await screen.findByTestId("class-send-reminders"));
    await waitFor(() =>
      allShown([
        i18n.t("calendar.detail.remindersSent", { count: 2 }),
        i18n.t("calendar.notify.remindNotComing", { names: "Eva" }),
      ])
    );
  });
});
