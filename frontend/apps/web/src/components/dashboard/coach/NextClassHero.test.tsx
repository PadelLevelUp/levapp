/**
 * PAD-963 (dashboard.blocks rule 12f): the student's hero names the date of a class that is not today;
 * the coach's hero and today's eyebrow are unchanged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { DashboardNextClassBlock } from "@levelup/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
    i18n: { language: "pt" },
  }),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("./useDeclineFromDashboard", () => ({ useDeclineFromDashboard: () => ({ decline: vi.fn(), busyKey: null }) }));
vi.mock("./useAnswerReminder", () => ({ useAnswerReminder: () => ({ answer: vi.fn(), busyId: null }) }));
import { NextClassHero } from "./NextClassHero";

afterEach(cleanup);

const block = (over: Record<string, unknown>) =>
  ({
    id: "next_class",
    type: "next_class",
    data: {
      classId: "lessoninstance-7", title: "Treino", date: "2026-12-04", startTime: "09:00", endTime: "10:30",
      isToday: false, inProgress: false, weekday: "Friday", minutesUntil: null, filled: 3, capacity: 4,
      players: [], href: "/calendar?classId=lessoninstance-7&date=2026-12-04", ...over,
    },
  }) as unknown as DashboardNextClassBlock;

describe("PAD-963 the student's hero names the date", () => {
  it("[DASHBOARD-BLOCKS-70] the student's hero names the date", () => {
    render(<MemoryRouter><NextClassHero block={block({})} student /></MemoryRouter>);
    expect(screen.getByTestId("dashboard-next-class")).toHaveTextContent('dashboard.hero.nextClass {"weekday":"sexta-feira, 04/12"}');
    cleanup();
    render(<MemoryRouter><NextClassHero block={block({ isToday: true, date: "2026-11-26", startTime: "19:30" })} student /></MemoryRouter>);
    expect(screen.getByTestId("dashboard-next-class")).toHaveTextContent('dashboard.hero.upNext {"time":"19:30"}');
    cleanup();
    render(<MemoryRouter><NextClassHero block={block({})} /></MemoryRouter>);      // the coach's: unchanged
    expect(screen.getByTestId("dashboard-next-class")).toHaveTextContent('dashboard.hero.nextClass {"weekday":"sexta-feira"}');
  });
});
