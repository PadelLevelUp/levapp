/**
 * PAD-839 (dashboard.student-setup-guide rules 8, 10, 18) on iOS: step 3. "Estou sempre disponível"
 * and a preset each save and move on; a saved schedule shows its end, and "Prolongar" PUTs every row
 * with the new end. Mounts the step screen over the real `useSetupGuide` and the real
 * `useSaveSchedule` (fixtures in `src/test/setup-guide-fixtures.tsx`). `t` returns
 * `key|value…` so the end date can be read.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${Object.values(o).join("|")}` : key) }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("expo-router", async () => ({ router: (await import("@/test/setup-guide-fixtures")).nav }));
vi.mock("expo-notifications", async () => (await import("@/test/setup-guide-fixtures")).notifications);
vi.mock("@/lib/push", async () => {
  const f = await import("@/test/setup-guide-fixtures");
  return { getPushRegistrar: () => f.registrar };
});
vi.mock("@/auth/AuthContext", async () => (await import("@/test/setup-guide-fixtures")).authModule);
vi.mock("@levelup/api/src/resources/auth", async (orig) => {
  const f = await import("@/test/setup-guide-fixtures");
  return { ...(await orig<object>()), updateMe: f.api.updateMe };
});
vi.mock("@levelup/api/src/resources/availability", async (orig) => {
  const f = await import("@/test/setup-guide-fixtures");
  return {
    ...(await orig<object>()),
    listBlockers: f.api.listBlockers, putSchedule: f.api.putSchedule, previewSchedule: f.api.previewSchedule, deleteSchedule: f.api.deleteSchedule,
  };
});
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@levelup/api/src/resources/dashboard", async (orig) => {
  const f = await import("@/test/setup-guide-fixtures");
  return { ...(await orig<object>()), getDashboard: f.api.getDashboard, sendProfileReminder: f.api.sendProfileReminder };
});

import { api, blockerRow, makeMe, mount, nav, resetGuideFixtures, setUser, settle, textOf } from "@/test/setup-guide-fixtures";
import { SetupGuideScreen } from "./SetupGuideScreen";

beforeEach(async () => {
  await resetGuideFixtures();
  // No coach yet: after step 3 the next pending step is step 4.
  setUser(makeMe({ coaches: [] }));
});
afterEach(() => {
  vi.useRealTimers();
});

const openStep3 = () => mount(createElement(SetupGuideScreen, { step: "unavailability" }));

describe("step 3, unavailability (iOS)", () => {
  it("[DASHBOARD-STUDENT-SETUP-GUIDE-15] always available saves and moves on", async () => {
    const n = await openStep3();
    await n.press("setup-always-available");
    await settle(n);
    expect(api.updateMe).toHaveBeenCalledTimes(1);
    expect(api.updateMe).toHaveBeenCalledWith({ alwaysAvailable: true });
    expect(api.putSchedule).not.toHaveBeenCalled();
    expect(nav.replace).toHaveBeenLastCalledWith("/setup-guide?step=coach_link");
  });

  // Rule 8 (the owner, 10 Dec 2026: "'sempre disponível' removes a block saved just before").
  it("[DASHBOARD-STUDENT-SETUP-GUIDE-33] always available deletes the schedule this guide saved, and only that one", async () => {
    // The list answers with whatever schedule was saved, as the server would.
    api.listBlockers.mockImplementation(async () => {
      const call = api.putSchedule.mock.calls.at(-1) as unknown as [string] | undefined;
      return call ? [blockerRow({ id: 30, scheduleId: call[0], recurrenceEnd: "2099-01-01" })] : [];
    });
    const order: string[] = [];
    api.deleteSchedule.mockImplementation(async (...args: unknown[]) => { order.push(`delete:${String(args[0])}`); return undefined; });
    api.updateMe.mockImplementation(async () => { order.push("alwaysAvailable"); return makeMe({ coaches: [] }); });

    const n = await openStep3();
    await n.press("setup-preset-work_weekdays");
    await n.press("setup-unavailability-save");
    await settle(n);
    const [id] = api.putSchedule.mock.calls[0] as unknown as [string];
    await settle(n);
    expect(n.queryByTestId("setup-saved-schedule")).not.toBeNull();
    await n.press("setup-always-available");
    await settle(n);
    expect(order).toEqual([`delete:${id}`, "alwaysAvailable"]);
  });

  it("[DASHBOARD-STUDENT-SETUP-GUIDE-33] a schedule saved before the guide opened is not deleted", async () => {
    api.listBlockers.mockResolvedValue([blockerRow({ id: 31, scheduleId: "older", recurrenceEnd: "2099-01-01" })]);
    const n = await openStep3();
    await n.press("setup-always-available");
    await settle(n);
    expect(api.deleteSchedule).not.toHaveBeenCalled();
    expect(api.updateMe).toHaveBeenCalledWith({ alwaysAvailable: true });
  });

  it("[DASHBOARD-STUDENT-SETUP-GUIDE-16] a preset saves one schedule and moves on", async () => {
    const n = await openStep3();
    expect(n.byTestId("setup-unavailability-save").props.disabled).toBe(true);
    await n.press("setup-preset-work_weekdays");
    expect(n.queryByTestId("setup-schedule-preview")).not.toBeNull();
    expect(n.byTestId("setup-unavailability-save").props.disabled).toBe(false);

    await n.press("setup-unavailability-save");
    await settle(n);
    expect(api.putSchedule).toHaveBeenCalledTimes(1);
    const [id, body] = api.putSchedule.mock.calls[0] as unknown as [string, { title: string; blockers: Record<string, unknown>[] }];
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(body.title).toBe("Trabalho");
    expect(body.blockers).toHaveLength(1);
    expect(body.blockers[0]).toMatchObject({
      title: "Trabalho",
      startTime: "09:00",
      endTime: "18:00",
      isRecurring: true,
      recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 2, 3, 4, 5] },
    });
    expect(api.updateMe).not.toHaveBeenCalled();
    expect(nav.replace).toHaveBeenLastCalledWith("/setup-guide?step=coach_link");
  });

  it("[DASHBOARD-STUDENT-SETUP-GUIDE-31] a saved Varia schedule's card lists each day with its hours", async () => {
    // Criterion 11's rows: one schedule whose days differ, so it reopens in "Varia".
    api.listBlockers.mockResolvedValue([
      blockerRow({ id: 20, scheduleId: "v", startTime: "09:00", endTime: "11:00", recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 3, 4, 5] }, recurrenceEnd: "2099-01-01" }),
      blockerRow({ id: 21, scheduleId: "v", startTime: "09:00", endTime: "20:00", recurrenceRule: { frequency: "weekly", daysOfWeek: [2] }, recurrenceEnd: "2099-01-01" }),
      blockerRow({ id: 22, scheduleId: "v", startTime: "15:00", endTime: "20:00", recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 4, 5] }, recurrenceEnd: "2099-01-01" }),
    ]);
    const n = await openStep3();
    const text = textOf(n.byTestId("setup-saved-schedule-text"));
    expect(text).toBe("seg 09–11 · 15–20; ter 09–20; qua 09–11; qui 09–11 · 15–20; sex 09–11 · 15–20");
    expect(text).not.toContain("setupGuide.editor.weekFree");
  });

  it("[DASHBOARD-STUDENT-SETUP-GUIDE-28] shows the end and Prolongar extends every row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-19T12:00:00Z"));
    const rowsA = [
      blockerRow({ id: 10, scheduleId: "a", title: "Trabalho", date: "2026-11-19", startTime: "09:00", endTime: "11:00", recurrenceEnd: "2027-02-19" }),
      blockerRow({ id: 11, scheduleId: "a", title: "Trabalho", date: "2026-11-19", startTime: "15:00", endTime: "20:00", recurrenceEnd: "2027-02-19" }),
    ];
    api.listBlockers.mockResolvedValue(rowsA);
    const n = await openStep3();
    expect(n.byTestId("setup-schedule-end").props.accessibilityValue).toEqual({ text: "ends" });
    expect(textOf(n.byTestId("setup-schedule-end"))).toBe("setupGuide.unavailability.ends|19/02/2027");

    await n.press("setup-schedule-extend");
    await settle(n);
    expect(api.putSchedule).toHaveBeenCalledTimes(1);
    const [idA, bodyA] = api.putSchedule.mock.calls[0] as unknown as [string, { blockers: Record<string, unknown>[] }];
    expect(idA).toBe("a");
    expect(bodyA.blockers.map((b) => [b.startTime, b.endTime, b.endDate])).toEqual([
      ["09:00", "11:00", "2027-05-19"],
      ["15:00", "20:00", "2027-05-19"],
    ]);
    // The rows are otherwise unchanged.
    for (const b of bodyA.blockers) expect(b).toMatchObject({ title: "Trabalho", date: "2026-11-19", recurrenceRule: { daysOfWeek: [1, 2, 3, 4, 5] } });

    // A schedule that ended: "Terminou a", and Prolongar starts from today.
    api.putSchedule.mockClear();
    api.listBlockers.mockResolvedValue([
      blockerRow({ id: 5, scheduleId: "b", title: null, date: "2026-08-10", recurrenceEnd: "2026-11-10" }),
    ]);
    const ended = await openStep3();
    expect(ended.byTestId("setup-schedule-end").props.accessibilityValue).toEqual({ text: "ended" });
    expect(textOf(ended.byTestId("setup-schedule-end"))).toBe("setupGuide.unavailability.ended|10/11/2026");
    await ended.press("setup-schedule-extend");
    await settle(ended);
    const [idB, bodyB] = api.putSchedule.mock.calls[0] as unknown as [string, { blockers: Record<string, unknown>[] }];
    expect(idB).toBe("b");
    expect(bodyB.blockers.map((b) => b.endDate)).toEqual(["2027-02-19"]);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-26] a schedule over a class saves and moves on without asking", async () => {
    const n = await openStep3();
    const invalidated = vi.spyOn(n.client, "invalidateQueries");
    await n.press("setup-preset-work_weekdays");
    await n.press("setup-unavailability-save");
    await settle(n);
    // Only the PUT is made, no dialog appears, and the guide moved on once it succeeded.
    expect(api.putSchedule).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("blocker-covered-dialog")).toBeNull();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(nav.replace).toHaveBeenLastCalledWith("/setup-guide?step=coach_link");
    // The server marked the classes the rows cover; the calendar, class screens and dashboard are read again.
    const keys = invalidated.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining([JSON.stringify(["calendar-events"]), JSON.stringify(["dashboard"])]));
  });

  it("[CALENDAR-STUDENT-BLOCKERS-32] the schedule step says classes in the period are marked", async () => {
    const n = await openStep3();
    expect(textOf(n.byTestId("blocker-covered-notice"))).toContain("availability.covered.notice");
    expect(api.putSchedule).not.toHaveBeenCalled();
  });
});
