/**
 * notifications.manual NM5 (PAD-965; the owner, 10 Dec 2026: "Yes: never refuse a manual invitation for
 * side when any place is open", "But we should ask if the coach is sure."): when the check's sideAsk names
 * a chosen student, the picker asks before the send; yes sends them in acrossSides, no sends nothing and
 * keeps the choice. Asserted by test id, never by copy (`t` returns the key). Harness from the eligibility test.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CoachPlayer, StudentGroup } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const groups: StudentGroup[] = [
  {
    id: "all_students",
    label: "All students",
    players: [
      { id: "7", name: "Rita Below", levelCode: "B1", levelId: "1" },
      { id: "8", name: "Rui Fine", levelCode: "B2", levelId: "2" },
    ],
  } as StudentGroup,
];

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

const roster = [
  { id: "c7", coachId: "1", playerId: "7", userId: "17", name: "Rita Below", email: "", isActive: true },
  { id: "c8", coachId: "1", playerId: "8", userId: "18", name: "Rui Fine", email: "", isActive: true },
] as unknown as CoachPlayer[];

const failingRita = [
  {
    playerId: "7",
    name: "Rita Below",
    failures: [{ attribute: "level", operation: "same_as_class", actual: "B1", threshold: "B2", ladder_distance: 1, reason: null }],
  },
];

async function openAndSelect(names: string[]) {
  render(
    <ManualNotificationModal
      open
      onClose={() => {}}
      eventModel="LessonInstance"
      eventOriginalId="5"
      eventDate="2026-06-11"
      coachPlayers={roster}
      existingPlayerIds={[]}
    />
  );
  await screen.findByText("settings.notificationGroups.labels.allStudents");
  fireEvent.change(screen.getByPlaceholderText("calendar.notify.searchPlaceholder"), { target: { value: "R" } });
  for (const name of names) fireEvent.click(await screen.findByText(name, { exact: true }));
  fireEvent.click(screen.getByRole("button", { name: /calendar\.notify\.sendToCount|calendar\.notify\.send$/ }));
}

beforeEach(() => {
  api.getNotificationGroups.mockResolvedValue(groups);
  api.sendManualNotifications.mockResolvedValue({ sent: 1, blocked: [] });
  api.checkEligibility.mockReset();
  api.sendManualNotifications.mockClear();
});

const sideAskRui = [{ playerId: 8, playerSides: ["left"], openSides: ["right"] }];

describe("manual invite across sides (NM5)", () => {
  it("[NOTIFICATIONS-MANUAL-24] web asks before inviting across sides and sends only on yes", async () => {
    api.checkEligibility.mockResolvedValue({ ineligible: [], sideAsk: sideAskRui });
    await openAndSelect(["Rui Fine"]);
    await screen.findByTestId("notify-across-sides-dialog");
    expect(screen.getByTestId("notify-across-sides-8")).toHaveTextContent("calendar.notify.acrossSides.line");
    expect(api.sendManualNotifications).not.toHaveBeenCalled();

    // No: nothing is sent and the picker stays open with the same choice.
    fireEvent.click(screen.getByTestId("notify-across-sides-cancel"));
    await waitFor(() => expect(screen.queryByTestId("notify-across-sides-dialog")).toBeNull());
    expect(api.sendManualNotifications).not.toHaveBeenCalled();
    expect(screen.getByTestId("notify-students-dialog")).toBeTruthy();

    // Send again, yes: the student goes in acrossSides.
    fireEvent.click(screen.getByRole("button", { name: /calendar\.notify\.sendToCount|calendar\.notify\.send$/ }));
    await screen.findByTestId("notify-across-sides-dialog");
    fireEvent.click(screen.getByTestId("notify-across-sides-confirm"));
    await waitFor(() => expect(api.sendManualNotifications).toHaveBeenCalledTimes(1));
    expect(api.sendManualNotifications).toHaveBeenCalledWith("LessonInstance", "5", "2026-06-11", ["8"], ["8"]);
  });

  it("[NOTIFICATIONS-MANUAL-24] the bar's question comes first, then the side's", async () => {
    api.checkEligibility.mockResolvedValue({ ineligible: failingRita, sideAsk: sideAskRui });
    await openAndSelect(["Rita Below", "Rui Fine"]);
    await screen.findByTestId("eligibility-confirm");
    expect(screen.queryByTestId("notify-across-sides-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("eligibility-confirm-proceed"));
    await screen.findByTestId("notify-across-sides-dialog");
    fireEvent.click(screen.getByTestId("notify-across-sides-confirm"));
    await waitFor(() => expect(api.sendManualNotifications).toHaveBeenCalledTimes(1));
    expect(api.sendManualNotifications.mock.calls[0][4]).toEqual(["8"]);
  });
});
