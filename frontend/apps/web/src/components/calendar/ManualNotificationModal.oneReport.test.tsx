/**
 * notifications.manual MANUAL-22: a Notificar send whose answer has four causes and a sent count shows every
 * line in ONE toast. The real sonner Toaster is mounted (as App.tsx mounts it) and the lines are read from the
 * DOM. Before, one toast per cause left sonner's front toast readable and hid the fourth (real browser,
 * build-41 pass). `t` returns the key, so each line is located by its key.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CoachPlayer, StudentGroup } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const api = vi.hoisted(() => ({
  getNotificationGroups: vi.fn(),
  sendManualNotifications: vi.fn(),
  checkEligibility: vi.fn(),
}));
vi.mock("@/api/notificationEngine", () => api);

import { Toaster as Sonner } from "@/components/ui/sonner";
import { ManualNotificationModal } from "./ManualNotificationModal";

beforeAll(() => {
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.scrollIntoView = () => {};
});

const groups = [
  { id: "all_students", label: "All students", players: [{ id: "8", name: "Rui Fine", levelCode: "B2", levelId: "2" }] },
] as unknown as StudentGroup[];
const roster = [
  { id: "c8", coachId: "1", playerId: "8", userId: "18", name: "Rui Fine", email: "", isActive: true },
] as unknown as CoachPlayer[];

describe("a Notificar send reports every outcome in one toast (MANUAL-22)", () => {
  it("[NOTIFICATIONS-MANUAL-22] web shows every line of a four-cause send and the sent count in one toast", async () => {
    api.getNotificationGroups.mockResolvedValue(groups);
    api.checkEligibility.mockResolvedValue({ ineligible: [] });
    api.sendManualNotifications.mockResolvedValue({
      sent: 1,
      blocked: [
        { playerId: "11", name: "Ana", cause: "preference", reason: "" },
        { playerId: "12", name: "Bruno", cause: "already_invited" },
        { playerId: "13", name: "Carla", cause: "same_hour" },
        { playerId: "14", name: "Duarte", cause: "no_open_spot" },
      ],
    });
    render(
      <>
        <Sonner />
        <ManualNotificationModal
          open
          onClose={() => undefined}
          eventModel="LessonInstance"
          eventOriginalId="5"
          eventDate="2027-07-13"
          coachPlayers={roster}
          existingPlayerIds={[]}
        />
      </>
    );
    await screen.findByText("settings.notificationGroups.labels.allStudents");
    fireEvent.change(screen.getByPlaceholderText("calendar.notify.searchPlaceholder"), { target: { value: "R" } });
    fireEvent.click(await screen.findByText("Rui Fine", { exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /calendar\.notify\.sendToCount|calendar\.notify\.send$/ }));

    const lines = [
      "calendar.notify.invitationSent",
      "calendar.notify.blockedByPreference",
      "calendar.notify.alreadyInvited",
      "calendar.notify.refusedSameHour",
      "calendar.notify.refusedNoOpenSpot",
    ];
    await waitFor(() => {
      for (const line of lines) expect(screen.queryAllByText(line).length, line).toBeGreaterThan(0);
    });
    // All five in ONE toast: the sent line its title, each cause its own list item.
    const toasts = document.querySelectorAll("[data-sonner-toast]");
    expect(toasts).toHaveLength(1);
    expect(toasts[0].querySelectorAll('[data-testid="send-report-lines"] li')).toHaveLength(4);
  });
});
