/**
 * PAD-478, review of #496: the REAL reminders form inside the REAL engine card, with only the API
 * mocked. Since PAD-506 (settings.explicit-save) a timing change is held and sent by the tab's one
 * Save — here the test harness's `harness-save`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { NotificationConfig } from "@/types";

// `t` shows its variables, so a test can see what is shown.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
    i18n: { language: "en" },
  }),
}));

const api = vi.hoisted(() => ({
  getNotificationConfig: vi.fn(),
  updateNotificationConfig: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/api/notificationEngine", () => api);

// Every other sub-panel is out of the picture; RemindersSection is NOT mocked.
vi.mock("./InvitationGroupsSection", () => ({ DEFAULT_INVITATION_GROUPS: [], InvitationGroupsSection: () => null }));
vi.mock("./EligibilitySection", () => ({ EligibilitySection: () => null }));
vi.mock("./EligibilityImpactNote", () => ({ EligibilityImpactNote: () => null }));
vi.mock("./TiebreakersSection", () => ({ DEFAULT_TIEBREAKERS: [], TiebreakersSection: () => null }));
vi.mock("./RestrictionsPanel", () => ({ RestrictionsPanel: () => null }));
vi.mock("./NotificationGroupsSection", () => ({ NotificationGroupsSection: () => null }));
vi.mock("./MessageTemplatesSection", () => ({ MessageTemplatesSection: () => null }));
vi.mock("./StandingWaitingListSection", () => ({ StandingWaitingListSection: () => null }));

import { NotificationsEngineSection } from "./NotificationsEngineSection";
import { SettingsUnsavedTestHarness } from "@/test/settingsUnsavedTestHarness";

const TIMING = {
  firstReminder: { type: "hours_before", value: 48 },
  reminderCount: 1,
  hoursBetweenReminders: 4,
  invitationStart: { type: "hours_before", value: 24 },
};
const CONFIG = {
  autoNotifyEnabled: true,
  invitationMode: "automatic",
  openSpotsVisible: false,
  invitationGroups: [],
  eligibilityRules: null,
  tiebreakers: [],
  restrictions: {},
  notificationGroups: [],
  reminderTiming: TIMING,
  messageTemplates: {},
} as unknown as NotificationConfig;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const perStudent = () => within(screen.getByTestId("reminder-per-student"));
const shown = () => Number(perStudent().getByText(/^\d+$/).textContent);
const minus = () => fireEvent.click(perStudent().getAllByRole("button")[0]);
const plus = () => fireEvent.click(perStudent().getAllByRole("button")[1]);
const toggleReminders = () => fireEvent.click(screen.getByText("settings.engine.reminders"));
const save = () => fireEvent.click(screen.getByTestId("harness-save"));
const unsavedIds = () => screen.getByTestId("unsaved-ids").textContent;
const sentCounts = () =>
  api.updateNotificationConfig.mock.calls.map(
    ([patch]) => (patch as { reminderTiming: { reminderCount: number } }).reminderTiming.reminderCount,
  );

const settle = () => new Promise((r) => setTimeout(r, 50));

beforeEach(() => {
  localStorage.setItem("accessToken", "t");
  api.getNotificationConfig.mockReset().mockResolvedValue(CONFIG);
  api.updateNotificationConfig.mockReset().mockImplementation(async (patch: object) => ({ ...CONFIG, ...patch }));
  toast.mockReset();
});

async function mountOpen() {
  render(
    <SettingsUnsavedTestHarness>
      <NotificationsEngineSection />
    </SettingsUnsavedTestHarness>,
  );
  await screen.findByTestId("notification-engine-auto-notify-toggle");
  toggleReminders();
  await screen.findByTestId("reminder-per-student");
}

describe("the reminders form inside the engine card (settings.explicit-save, PAD-506)", () => {
  it("[NOTIFICATIONS-CONFIG-22] a timing change is held: nothing is sent until Save, which sends it once and leaves the card clean", async () => {
    await mountOpen();
    plus();
    expect(shown()).toBe(2);
    await settle();
    expect(api.updateNotificationConfig).not.toHaveBeenCalled();
    expect(unsavedIds()).toBe("notificationEngine");

    save();
    await waitFor(() => expect(sentCounts()).toEqual([2]));
    await waitFor(() => expect(unsavedIds()).toBe(""));
    expect(shown()).toBe(2);
  });

  it("[SETTINGS-EXPLICIT-SAVE-7] changed and changed back is clean, and Save sends nothing", async () => {
    await mountOpen();
    plus();
    minus();
    await waitFor(() => expect(unsavedIds()).toBe(""));
    save();
    await settle();
    expect(api.updateNotificationConfig).not.toHaveBeenCalled();
  });

  it("[SETTINGS-EXPLICIT-SAVE-3] a failed Save keeps the coach's value on screen and unsaved; a second Save sends it again", async () => {
    await mountOpen();
    api.updateNotificationConfig.mockRejectedValueOnce(new Error("offline"));
    plus();
    save();
    await waitFor(() => expect(screen.getByTestId("save-failed")).toHaveTextContent("notificationEngine"));
    expect(shown()).toBe(2);
    expect(unsavedIds()).toBe("notificationEngine");

    save();
    await waitFor(() => expect(sentCounts()).toEqual([2, 2]));
    await waitFor(() => expect(unsavedIds()).toBe(""));
  });

  it("[NOTIFICATIONS-CONFIG-22] closed with a held value: the value is kept and shown on reopen, and Save sends it", async () => {
    await mountOpen();
    plus();
    toggleReminders();
    await waitFor(() => expect(screen.queryByTestId("reminder-per-student")).toBeNull());
    toggleReminders();
    await screen.findByTestId("reminder-per-student");
    expect(shown()).toBe(2);
    expect(api.updateNotificationConfig).not.toHaveBeenCalled();

    save();
    await waitFor(() => expect(sentCounts()).toEqual([2]));
  });
});
