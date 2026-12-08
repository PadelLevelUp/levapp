/**
 * PAD-963 (attendance.confirm rule 33): the class detail asks before a student cancels a class a week or
 * more away, naming it; keeping the place sends nothing. Clock pinned to Thursday 26/11/2026 22:14 Lisbon.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { CalendarEvent } from "@levelup/types";

vi.mock("react-i18next", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
      i18n: { language: "pt" },
    }),
  };
});
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ token: "t", user: { id: 1, roles: ["player"] } }) }));
vi.mock("@/api/events", () => ({ subscribeAppEvents: () => () => undefined }));
const api = vi.hoisted(() => ({ getClassInstance: vi.fn(), cancelAttendance: vi.fn() }));
vi.mock("@/api/classes", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getClassInstance: api.getClassInstance }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cancelAttendance: api.cancelAttendance,
}));

import { ClassDetailSheet } from "./ClassDetailSheet";

const event = {
  model: "LessonInstance", originalId: 7, id: "lessoninstance-7", type: "class", isRecurring: false,
  title: "Treino", date: "2026-12-04", startTime: "09:00", endTime: "10:30", color: "#1355DC",
} as unknown as CalendarEvent;

const instance = {
  id: 7, date: "2026-12-04", startTime: "09:00", endTime: "10:30", status: "scheduled", maxPlayers: 4,
  cancellationDeadline: "2026-12-03T09:00:00", cancellationDeadlineHours: 24,
  participants: [{ id: 11, name: "Aluno" }],
  presences: [{ playerId: 11, lessonInstanceId: 7, status: null, confirmed: true, response: "none" }],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 26, 22, 14)));
  api.getClassInstance.mockReset().mockResolvedValue({ ...instance });
  api.cancelAttendance.mockReset().mockResolvedValue({ action: "cancelled", proactive: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("PAD-963 the far cancel on the web class detail", () => {
  it("[ATTENDANCE-CONFIRM-50] the class detail asks before a far cancel", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ClassDetailSheet event={event} open onClose={() => undefined} players={[]} levels={[]} canManage={false}
            onDelete={() => undefined} onEdit={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByTestId("class-cancel-attendance"));
    expect(await screen.findByTestId("far-cancel-title")).toHaveTextContent('dashboard.farCancel.title {"days":8');
    expect(screen.getByTestId("far-cancel-body")).toHaveTextContent('"date":"04/12"');
    fireEvent.click(screen.getByTestId("class-cancel-attendance-keep"));
    expect(api.cancelAttendance).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByTestId("class-cancel-attendance"));
    fireEvent.click(await screen.findByTestId("class-cancel-attendance-confirm"));
    await vi.waitFor(() => expect(api.cancelAttendance).toHaveBeenCalledTimes(1));
  });
});
