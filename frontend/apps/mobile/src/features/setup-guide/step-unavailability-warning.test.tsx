/**
 * calendar.student-blockers rule 27, criterion -42 on iOS: the setup guide's step 3 reads the schedule save's
 * preview first; when it names classes the warning asks, "Não" sends no PUT and keeps the step, "Sim, guardar"
 * sends the PUT and moves on; a preview naming none saves at once. Same fixtures as `step-unavailability.test.tsx`.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${Object.values(o).join("|")}` : key), i18n: { language: "pt" } }),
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
vi.mock("@levelup/api/src/resources/dashboard", async (orig) => {
  const f = await import("@/test/setup-guide-fixtures");
  return { ...(await orig<object>()), getDashboard: f.api.getDashboard, sendProfileReminder: f.api.sendProfileReminder };
});
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/alert-dialog", () => import("@/test/alert-dialog-mock"));

import { api, makeMe, mount, nav, resetGuideFixtures, setUser, settle } from "@/test/setup-guide-fixtures";
import { SetupGuideScreen } from "./SetupGuideScreen";

const wed = { model: "Lesson", originalId: 7, date: "2026-12-02", title: "Quarta", start: "2026-12-02T19:00:00", end: "2026-12-02T20:00:00" };
const tue = { model: "LessonInstance", originalId: 9, date: "2026-12-08", title: "Terça", start: "2026-12-08T18:00:00", end: "2026-12-08T19:00:00" };

beforeEach(async () => {
  await resetGuideFixtures();
  setUser(makeMe({ coaches: [] }));
});
afterEach(() => {
  vi.useRealTimers();
});

const openStep3 = () => mount(createElement(SetupGuideScreen, { step: "unavailability" }));

describe("step 3 warns before a schedule that marks classes (iOS, rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-42] the setup guide warns before a schedule that marks classes", async () => {
    api.previewSchedule.mockResolvedValue({ classesToMark: [wed, tue] });
    const n = await openStep3();
    await n.press("setup-preset-work_weekdays");
    await n.press("setup-unavailability-save");
    await settle(n);

    // The preview is read, the dialog lists both classes and no PUT is sent.
    expect(api.previewSchedule).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("blocker-warning-dialog")).not.toBeNull();
    // On the step itself (no editor open) it draws on the root host.
    expect((n.queryByTestId("blocker-warning-dialog") as { props: { portalHost?: string } }).props.portalHost).toBeUndefined();
    expect(n.queryByTestId("blocker-warning-item-1")).not.toBeNull();
    expect(api.putSchedule).not.toHaveBeenCalled();

    // "Não": no PUT, no failure line, still on the step.
    await n.press("blocker-warning-cancel");
    await settle(n);
    expect(api.putSchedule).not.toHaveBeenCalled();
    expect(n.queryByTestId("setup-unavailability-failed")).toBeNull();
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(n.queryByTestId("setup-unavailability")).not.toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();

    // "Sim, guardar": the PUT, and the guide moves on.
    await n.press("setup-unavailability-save");
    await settle(n);
    await n.press("blocker-warning-confirm");
    await settle(n);
    expect(api.putSchedule).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenLastCalledWith("/setup-guide?step=coach_link");
  });

  it("[CALENDAR-STUDENT-BLOCKERS-42] a preview naming no class saves at once, with no dialog", async () => {
    const n = await openStep3();
    await n.press("setup-preset-work_weekdays");
    await n.press("setup-unavailability-save");
    await settle(n);
    expect(n.queryByTestId("blocker-warning-dialog")).toBeNull();
    expect(api.putSchedule).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenLastCalledWith("/setup-guide?step=coach_link");
  });

  it("[CALENDAR-STUDENT-BLOCKERS-42] a preview that fails sends no PUT and shows the ordinary failure", async () => {
    api.previewSchedule.mockRejectedValue(new Error("network"));
    const n = await openStep3();
    await n.press("setup-preset-work_weekdays");
    await n.press("setup-unavailability-save");
    await settle(n);
    expect(api.putSchedule).not.toHaveBeenCalled();
    expect(n.queryByTestId("setup-unavailability-failed")).not.toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
