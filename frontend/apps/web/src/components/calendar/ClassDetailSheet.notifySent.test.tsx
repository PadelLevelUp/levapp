/**
 * PAD-773: a batch the engine sends publishes `notify_sent`, and the open class re-reads its
 * invited list on it — only for this class; another class's batch leaves this list alone.
 * Located by test id (R-013).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { CalendarEvent } from "@levelup/types";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ token: "t", user: { id: 1, roles: ["coach"] } }) }));
const live = vi.hoisted(() => ({ handler: null as null | ((data: unknown) => void) }));
vi.mock("@/api/events", () => ({
  subscribeAppEvents: (_token: string, handler: (data: unknown) => void) => {
    live.handler = handler;
    return () => undefined;
  },
}));
const api = vi.hoisted(() => ({ getApprovalState: vi.fn(), getClassInstance: vi.fn() }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getApprovalState: api.getApprovalState,
}));
vi.mock("@/api/classes", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getClassInstance: api.getClassInstance,
}));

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
  live.handler = null;
  api.getApprovalState.mockReset().mockResolvedValue({ state: "none" });
  api.getClassInstance.mockReset().mockResolvedValue({
    id: 7, date: "2099-10-19", startTime: "09:00", endTime: "10:30", status: "scheduled",
    presences: [], participants: [], maxPlayers: 16, invitations: [],
  });
});

async function openSheet() {
  render(
    <QueryClientProvider client={new QueryClient()}>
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
  await waitFor(() => expect(api.getClassInstance).toHaveBeenCalled());
  await waitFor(() => expect(live.handler).not.toBeNull());
  api.getClassInstance.mockClear();
}

const readIds = () => api.getClassInstance.mock.calls.map(([ev]) => Number((ev as { originalId: unknown }).originalId));

describe("notify_sent re-reads the open class only (PAD-773)", () => {
  it("[CALENDAR-EVENT-DETAIL-4] a batch for this class re-reads its invited list", async () => {
    await openSheet();
    await act(async () => {
      live.handler!({ type: "notify_sent", payload: { lessonInstanceId: 7, count: 2, type: "auto" } });
    });
    await waitFor(() => expect(readIds()).toContain(7));
  });

  it("[CALENDAR-EVENT-DETAIL-4] a batch for another class leaves this list alone", async () => {
    await openSheet();
    await act(async () => {
      live.handler!({ type: "notify_sent", payload: { lessonInstanceId: 8, count: 2, type: "auto" } });
    });
    expect(readIds()).not.toContain(8);
  });
});

describe("an engine answer touches the open class only (calendar.event-detail ND6)", () => {
  it("[CALENDAR-EVENT-DETAIL-56] an answer for this class whose row is not shown re-reads this class", async () => {
    await openSheet();
    await act(async () => {
      live.handler!({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: -31, response: "yes" } });
    });
    await waitFor(() => expect(readIds()).toContain(7));
  });

  it("[CALENDAR-EVENT-DETAIL-56] an answer in another class reads nothing and leaves this list alone", async () => {
    await openSheet();
    await act(async () => {
      live.handler!({ type: "notification_responded", payload: { lessonInstanceId: 8, notificationEventId: -40, response: "no" } });
    });
    expect(api.getClassInstance).not.toHaveBeenCalled();
  });
});

describe("an engine answer patches the row on screen, in the component (calendar.event-detail ND6)", () => {
  const row = (id: number, playerId: string) => ({
    id, invitationId: -id, playerId, playerName: `Player ${playerId}`, status: "open", outcome: "pending",
    answer: null, answeredBy: null, movedAt: null, reopenedAt: null, tierSource: "pool", groupNumber: 1,
  });
  const withRows = (instanceId: number, rows: unknown[]) => ({
    id: instanceId, date: "2099-10-19", startTime: "09:00", endTime: "10:30", status: "scheduled",
    presences: [], participants: [], maxPlayers: 16, invitations: rows,
  });

  it("[CALENDAR-EVENT-DETAIL-29] an answer whose row is shown patches that row and reads nothing", async () => {
    api.getClassInstance.mockResolvedValue(withRows(7, [row(-31, "5"), row(-32, "6")]));
    await openSheet();
    const view = document.body;
    await act(async () => {
      (view.querySelector('[data-testid="class-invited-toggle"]') as HTMLButtonElement).click();
    });
    await waitFor(() => expect(view.querySelector('[data-testid="invitee-outcome-5-pending"]')).not.toBeNull());
    await act(async () => {
      live.handler!({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: "-31", response: "yes" } });
    });
    await waitFor(() => expect(view.querySelector('[data-testid="invitee-outcome-5-accepted"]')).not.toBeNull());
    expect(view.querySelector('[data-testid="invitee-outcome-6-pending"]')).not.toBeNull();
    expect(api.getClassInstance).not.toHaveBeenCalled();
  });

  it("[CALENDAR-EVENT-DETAIL-56] a re-read that lands after the sheet moved to another class leaves its list alone", async () => {
    let land: (value: unknown) => void = () => undefined;
    api.getClassInstance.mockResolvedValue(withRows(7, []));
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ClassDetailSheet event={event} open onClose={() => undefined} players={[]} levels={[]} canManage
            onDelete={() => undefined} onEdit={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(live.handler).not.toBeNull());
    api.getClassInstance.mockReset().mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    await act(async () => {
      live.handler!({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: -31, response: "yes" } });
    });
    // The sheet moves to class 9 before class 7's read lands.
    const other = { ...event, originalId: 9, id: "class-9-2099-10-19" } as unknown as CalendarEvent;
    api.getClassInstance.mockResolvedValue(withRows(9, []));
    view.rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ClassDetailSheet event={other} open onClose={() => undefined} players={[]} levels={[]} canManage
            onDelete={() => undefined} onEdit={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(readIds()).toContain(9));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));   // class 9's own read settles first
    });
    await act(async () => {
      land(withRows(7, [row(-31, "5")]));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(document.body.querySelector('[data-testid="class-invited-toggle"]')).toBeNull();
  });
});
