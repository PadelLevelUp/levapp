import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { applyLiveInvitationEvent } from "./class-live-invitations";

/**
 * calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55) on iOS, driven with a real QueryClient: the class screen hands
 * every live event to `applyLiveInvitationEvent` with its cached class (class-live-invitations-wiring.test.ts holds
 * that). A send or an answer acts only for the open class; an answer patches its row on screen.
 */
const KEY = ["classInstance", "LessonInstance", 7];
const row = (id: number, playerId: string) => ({ id, playerId, playerName: `Player ${playerId}`, status: "open", outcome: "pending" });

function screen(rows = [row(-31, "5"), row(-32, "6")]) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(KEY, { id: 7, presences: [], invitations: rows });
  const invalidate = vi.fn();
  const openInvitations = vi.fn();
  const apply = (evt: unknown) =>
    applyLiveInvitationEvent(evt as { type: string }, { queryClient, key: KEY, openInstanceId: 7, invalidate, openInvitations });
  const outcomes = () =>
    (queryClient.getQueryData<{ invitations: Array<{ playerId: string; outcome: string; status: string }> }>(KEY)?.invitations ?? [])
      .map((inv) => `${inv.playerId}:${inv.outcome}:${inv.status}`);
  return { apply, invalidate, openInvitations, outcomes };
}

describe("the iOS class screen's live invitations (ND6, PAD-773)", () => {
  it("[CALENDAR-EVENT-DETAIL-55] an answer for a row on screen patches that row, whatever the id's type, and reads nothing", () => {
    const s = screen();
    expect(s.apply({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: "-31", response: "yes" } })).toBe(true);
    expect(s.outcomes()).toEqual(["5:accepted:confirmed", "6:pending:open"]);
    expect(s.invalidate).not.toHaveBeenCalled();
  });

  it("[CALENDAR-EVENT-DETAIL-55] only this class's send re-reads it and opens the list; another class's changes nothing", () => {
    const s = screen();
    s.apply({ type: "notify_sent", payload: { lessonInstanceId: 8, count: 1, type: "auto" } });
    expect([s.invalidate.mock.calls.length, s.openInvitations.mock.calls.length]).toEqual([0, 0]);
    s.apply({ type: "notify_sent", payload: { lessonInstanceId: 7, count: 1, type: "auto" } });
    expect([s.invalidate.mock.calls.length, s.openInvitations.mock.calls.length]).toEqual([1, 1]);
  });

  it("[CALENDAR-EVENT-DETAIL-55] an answer with no row on screen re-reads this class only; a reopen re-reads it", () => {
    const s = screen();
    s.apply({ type: "notification_responded", payload: { lessonInstanceId: 8, notificationEventId: -40, response: "no" } });
    expect(s.invalidate).not.toHaveBeenCalled();
    s.apply({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: -33, response: "no" } });
    s.apply({ type: "notification_responded", payload: { lessonInstanceId: 7, notificationEventId: -31, response: "reopened" } });
    expect(s.invalidate).toHaveBeenCalledTimes(2);
    expect(s.openInvitations).not.toHaveBeenCalled();
    expect(s.outcomes()).toEqual(["5:pending:open", "6:pending:open"]);
  });
});
