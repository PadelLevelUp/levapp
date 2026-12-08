/**
 * PAD-963 (attendance.confirm rule 33, dashboard.blocks rule 12f) on iOS: the student home's "Avisar que
 * não vou" on a class a week or more away asks first, naming the class, in the words of the real pt
 * locale; keeping the place sends nothing. Clock pinned to Thursday 26/11/2026 22:14 in Lisbon.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import type { DashboardNextClassBlock } from "@levelup/types";
import { renderNative } from "@/test/render-native";

const PT = JSON.parse(readFileSync(resolve(__dirname, "../../../../../src/locales/pt/dashboard.json"), "utf8"));
function ptT(key: string, params?: Record<string, unknown>): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), PT);
  if (typeof raw !== "string") return key;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ""));
}

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/alert-dialog", () => import("@/test/alert-dialog-mock"));
vi.mock("@/features/calendar/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useDeclineFromDashboard: () => ({ mutate, isPending: false }),
}));

import { NextClassHero } from "./blocks";

const text = (node: ReactTestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

const hero = (date: string) =>
  ({
    id: "next_class",
    type: "next_class",
    data: {
      classId: "lessoninstance-7", title: "Treino", date, startTime: "09:00", endTime: "10:30", isToday: false,
      inProgress: false, weekday: "Friday", minutesUntil: null, filled: 3, capacity: 4, players: [],
      href: `/calendar?classId=lessoninstance-7&date=${date}`, lessonInstanceId: 7, attendanceState: "planned",
      pendingConfirmation: false,
    },
  }) as unknown as DashboardNextClassBlock;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 26, 22, 14)));
  mutate.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("PAD-963 the far Não vou on the iOS home", () => {
  it("[ATTENDANCE-CONFIRM-51] the iOS home asks before a far Não vou", async () => {
    const n = await renderNative(createElement(NextClassHero, { block: hero("2026-12-04"), student: true }));
    await n.press("dashboard-decline-open");
    expect(text(n.byTestId("far-cancel-title"))).toBe("Esta aula é só daqui a 8 dias");
    expect(text(n.byTestId("far-cancel-body"))).toContain("à aula de sexta-feira, 04/12 às 09:00");
    expect(text(n.byTestId("dashboard-decline-keep"))).toBe("Manter a minha vaga");
    await n.press("dashboard-decline-keep");                       // keeping the place sends nothing
    expect(mutate).not.toHaveBeenCalled();
    expect(n.queryByTestId("far-cancel-title")).toBeNull();

    await n.press("dashboard-decline-open");
    await n.press("dashboard-decline-confirm");
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toBe(7);
  });

  it("[ATTENDANCE-CONFIRM-51] a class 6 days away keeps today's dialog", async () => {
    const n = await renderNative(createElement(NextClassHero, { block: hero("2026-12-02"), student: true }));
    await n.press("dashboard-decline-open");
    expect(n.queryByTestId("far-cancel-title")).toBeNull();
    expect(text(n.byTestId("alert-dialog-content"))).toContain(ptT("dashboard.answer.notGoingTitle"));
  });

  it("[DASHBOARD-BLOCKS-70] the iOS hero names the date", async () => {
    const n = await renderNative(createElement(NextClassHero, { block: hero("2026-12-04"), student: true }));
    expect(text(n.byTestId("dashboard-next-class"))).toContain("PRÓXIMA AULA · sexta-feira, 04/12");
    const coach = await renderNative(createElement(NextClassHero, { block: hero("2026-12-04") }));
    expect(text(coach.byTestId("dashboard-next-class"))).toContain("PRÓXIMA AULA · sexta-feira");
    expect(text(coach.byTestId("dashboard-next-class"))).not.toContain("04/12");
  });
});
