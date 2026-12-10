/**
 * PAD-966 (notifications.manual NM4, MANUAL-17): the engine refused a manual invitation with
 * `no_open_spot` and the coach read "marked himself unavailable". Each refusal now reads as its own
 * cause; an unknown cause is neutral. Asserted by key (`t` returns the key).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CoachPlayer, StudentGroup } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const api = vi.hoisted(() => ({
  getNotificationGroups: vi.fn(),
  sendManualNotifications: vi.fn(),
  checkEligibility: vi.fn(),
}));
vi.mock("@/api/notificationEngine", () => api);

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

const refusal = (status: number, code?: string) =>
  Object.assign(new Error("refused"), { response: { status, data: { error: code, code } } });

async function send(onClose: () => void) {
  render(
    <ManualNotificationModal
      open
      onClose={onClose}
      eventModel="LessonInstance"
      eventOriginalId="5"
      eventDate="2027-07-13"
      coachPlayers={roster}
      existingPlayerIds={[]}
    />
  );
  await screen.findByText("settings.notificationGroups.labels.allStudents");
  fireEvent.change(screen.getByPlaceholderText("calendar.notify.searchPlaceholder"), { target: { value: "R" } });
  fireEvent.click(await screen.findByText("Rui Fine", { exact: true }));
  fireEvent.click(screen.getByRole("button", { name: /calendar\.notify\.sendToCount|calendar\.notify\.send$/ }));
}

beforeEach(() => {
  api.getNotificationGroups.mockResolvedValue(groups);
  api.checkEligibility.mockResolvedValue({ ineligible: [] });
  api.sendManualNotifications.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
});

describe("a refused manual invitation says why (PAD-966)", () => {
  it("[NOTIFICATIONS-MANUAL-17] web says no open spot, not unavailable", async () => {
    api.sendManualNotifications.mockResolvedValue({
      sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "no_open_spot" }],
    });
    await send(vi.fn());
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("calendar.notify.refusedNoOpenSpot", expect.anything()));
    expect(toast.warning).not.toHaveBeenCalledWith("calendar.unavailable.blocked", expect.anything());
  });

  it("[NOTIFICATIONS-MANUAL-17] a real block still reads as unavailable", async () => {
    api.sendManualNotifications.mockResolvedValue({
      sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "unavailable" }],
    });
    await send(vi.fn());
    // MANUAL-22: one toast for the send; a cause makes it a warning, and its line is today's "indisponível" one.
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("calendar.unavailable.blocked", expect.anything()));
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it("[NOTIFICATIONS-MANUAL-18] an unknown cause is neutral", async () => {
    api.sendManualNotifications.mockResolvedValue({
      sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "something_new" }],
    });
    await send(vi.fn());
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("calendar.notify.refusedOther", expect.anything()));
    expect(toast.warning).not.toHaveBeenCalledWith("calendar.unavailable.blocked", expect.anything());
  });

  it("[NOTIFICATIONS-MANUAL-20] web says the class has no open spot on a 409 NO_OPEN_SPOT", async () => {
    api.sendManualNotifications.mockRejectedValue(refusal(409, "NO_OPEN_SPOT"));
    const onClose = vi.fn();
    await send(onClose);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("calendar.notify.noOpenSpot"));
    expect(toast.error).not.toHaveBeenCalledWith("calendar.notify.failedSendInvitations");
    expect(onClose).not.toHaveBeenCalled();
  });
});
