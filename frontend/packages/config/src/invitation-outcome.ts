/**
 * PAD-548 (calendar.event-detail rules 16–18): the invitee outcome table, read by both shells.
 * The outcome itself is decided by the backend serializer; these maps only turn it into an i18n
 * key, a tone, and the next outcome after a live event or a coach action.
 */
import type { InvitationOutcome } from "@levelup/types";

export const INVITATION_OUTCOME_KEY: Record<InvitationOutcome, string> = {
  accepted: "calendar.detail.outcomeAccepted",
  declined: "calendar.detail.outcomeDeclined",
  withdrawn: "calendar.detail.outcomeWithdrawn",
  pending: "calendar.detail.outcomePending",
  spot_filled: "calendar.detail.outcomeSpotFilled",
  expired: "calendar.detail.outcomeExpired",
  // PAD-920 (ND1): a new-engine session's outcomes.
  closed_same_hour: "calendar.detail.outcomeClosedSameHour",
  sorry: "calendar.detail.outcomeSorry",
  not_counting: "calendar.detail.outcomeNotCounting",
  cancelled: "calendar.detail.outcomeCancelled",
};

export type InvitationOutcomeTone = "success" | "destructive" | "warning" | "muted" | "outline";

export const INVITATION_OUTCOME_TONE: Record<InvitationOutcome, InvitationOutcomeTone> = {
  accepted: "success",
  declined: "destructive",
  withdrawn: "muted",
  pending: "outline",
  spot_filled: "warning",
  expired: "muted",
  closed_same_hour: "muted",
  sorry: "warning",
  not_counting: "outline",
  cancelled: "muted",
};

/**
 * Rule 17: which actions a row offers. `accepted`, `withdrawn`, `spot_filled`, `expired` offer none.
 * PAD-920: a new-engine invitation that stopped counting is still open, so it offers what `pending`
 * does; `sorry`, `closed_same_hour` and `cancelled` are closed and offer none.
 */
export function inviteeActionsFor(outcome: InvitationOutcome): Array<"accept" | "decline" | "delete"> {
  if (outcome === "pending" || outcome === "not_counting") return ["accept", "decline", "delete"];
  if (outcome === "declined") return ["accept"];
  return [];
}

/** The `notification_responded` live event's `response` → the row's new outcome (null: unknown, re-fetch). */
export function outcomeAfterResponse(response: string): InvitationOutcome | null {
  switch (response) {
    case "yes":
      return "accepted";
    case "no":
      return "declined";
    case "spot_filled":
      return "spot_filled";
    case "withdrawn":
      return "withdrawn";
    case "expired":
      return "expired";
    // calendar.event-detail ND6: the engine's transitions, published after its unit commits.
    case "sorry":
      return "sorry";
    case "closed_same_hour":
      return "closed_same_hour";
    case "reopened":
      return "pending"; // a reopened invitation counts again
    default:
      return null;
  }
}

/** What an open class does with a live invitation event (calendar.event-detail ND6, PAD-773). */
export type InvitationLiveAction = "refetch_and_open" | "patch" | "refetch" | null;

/**
 * calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55): `notify_sent` re-reads the class and opens its invited list
 * only when it is about the open class (PAD-773); a `notification_responded` patches the row on screen, re-reads the
 * open class when its row is not there yet, and leaves another class's answer alone. `openInstanceId` is the open
 * class's instance id (null while it has none); `rowIds` are the ids of the invited rows on screen.
 */
export function invitationLiveAction(
  evt: { type?: unknown; payload?: unknown } | null | undefined,
  openInstanceId: number | string | null | undefined,
  rowIds: ReadonlyArray<number | string>
): InvitationLiveAction {
  if (!evt) return null;
  const payload = (evt.payload ?? {}) as { lessonInstanceId?: unknown; notificationEventId?: unknown };
  const forOpenClass =
    openInstanceId != null && payload.lessonInstanceId != null && String(payload.lessonInstanceId) === String(openInstanceId);
  if (evt.type === "notify_sent") return forOpenClass ? "refetch_and_open" : null;
  if (evt.type !== "notification_responded") return null;
  // A reopened row gains its "reopened" note and a new counting time, which the event does not carry: re-read.
  if ((evt.payload as { response?: unknown } | undefined)?.response === "reopened") return forOpenClass ? "refetch" : null;
  if (payload.notificationEventId != null && rowIds.some((id) => sameInvitationId(id, payload.notificationEventId))) {
    return "patch";
  }
  return forOpenClass ? "refetch" : null;
}

/** One comparison for a row's id and a live event's `notificationEventId`, wherever a shell matches them. */
export function sameInvitationId(a: unknown, b: unknown): boolean {
  return a != null && b != null && String(a) === String(b);
}

/**
 * calendar.event-detail ND6: the invited rows after a live answer: the row with the event's id takes the outcome
 * the response means (its `status` in step); an unknown response, or no such row, leaves the list as it is.
 */
export function patchInvitations<T extends { id: unknown; outcome?: unknown; status?: unknown }>(
  rows: ReadonlyArray<T>,
  notificationEventId: unknown,
  response: string
): T[] {
  const outcome = outcomeAfterResponse(response);
  return rows.map((inv) =>
    outcome && sameInvitationId(inv.id, notificationEventId)
      ? ({ ...inv, outcome, status: statusForOutcome(outcome) } as T)
      : inv
  );
}

/** A coach action's server answer (`coach_respond`, or the DELETE) → the row's new outcome. */
export function outcomeAfterCoachAction(action: string): InvitationOutcome | null {
  switch (action) {
    case "confirmed":
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "withdrawn":
      return "withdrawn";
    case "spot_filled":
      return "spot_filled";
    case "expired":
      return "expired";
    case "pending":
      return "pending";
    // PAD-920: the new engine's answers (`{action}` of /coach_respond); the old engine never sends these.
    case "sorry":
      return "sorry";
    case "closed_same_hour":
      return "closed_same_hour";
    case "class_started":
      return "expired";
    default:
      return null;
  }
}

/** The `status` that goes with an outcome, kept in step so older readers of `status` stay right. */
export function statusForOutcome(outcome: InvitationOutcome): "sent" | "confirmed" | "expired" {
  if (outcome === "accepted") return "confirmed";
  if (outcome === "pending" || outcome === "not_counting") return "sent";
  return "expired";
}

/**
 * The small notes under an invitee's outcome label, in order (calendar.event-detail rule 16):
 * "recorded by the coach" (invitations rule 9) and, PAD-719, "moved from the previous spot" for an
 * invitation the engine moved to this class's other spot (invitations rule 18a). PAD-920 (ND1): a
 * new-engine invitation reopened from the waiting list after a sorry reads "reopened" in place of the
 * moved note. `id` is the
 * testID stem both shells render as `invitee-<id>-<playerId>`.
 */
export type InviteeNoteId = "recorded-by-coach" | "moved-from-spot" | "reopened";

export function inviteeNotes(inv: {
  answeredBy: "student" | "coach" | null;
  movedAt?: string | null;
  reopenedAt?: string | null;
}): Array<{ id: InviteeNoteId; key: string }> {
  const notes: Array<{ id: InviteeNoteId; key: string }> = [];
  if (inv.answeredBy === "coach") notes.push({ id: "recorded-by-coach", key: "calendar.detail.recordedByCoach" });
  if (inv.reopenedAt) notes.push({ id: "reopened", key: "calendar.detail.reopened" });
  else if (inv.movedAt) notes.push({ id: "moved-from-spot", key: "calendar.detail.movedFromPreviousSpot" });
  return notes;
}

/** PAD-920 (ND1): a new-engine session's invitee always carries `tierSource` (null for a manual one). */
/** invitations NB6: a new-engine row's engine key. Its `id` is `-invitationId` (the old iOS builds'
 *  key); a row from a server before NB6 has no `invitationId`, and its `id` is the invitation's. */
export function engineInvitationId(inv: { id: number; invitationId?: number }): number {
  return inv.invitationId ?? inv.id;
}

export function isNewEngineInvitee(inv: object): boolean {
  return "tierSource" in inv && (inv as { tierSource?: unknown }).tierSource !== undefined;
}

/**
 * PAD-920 (ND2): "N pending" counts the invitations that still hold a spot — `pending` only, never
 * `not_counting`. An old-engine list has no `not_counting`, so its count is unchanged.
 */
export function pendingInviteCount(invitees: Array<{ outcome: InvitationOutcome }>): number {
  return invitees.filter((i) => i.outcome === "pending").length;
}

/**
 * PAD-920 (ND1): the row's secondary text for a new-engine invitation, from where it came from: the
 * coach's list, the students' waiting list, the coach's group N (1-based), or a manual invitation
 * (`tierSource` null). An old-engine row carries no `tierSource` key at all and gets no text.
 */
export function inviteeTierText(inv: {
  tierSource?: "coach_list" | "students_list" | "pool" | null;
  groupNumber?: number | null;
}): { key: string; params?: { n: number } } | null {
  if (!("tierSource" in inv) || inv.tierSource === undefined) return null;
  if (inv.tierSource === "coach_list") return { key: "calendar.detail.tierCoachList" };
  if (inv.tierSource === "students_list") return { key: "calendar.detail.tierWaitingList" };
  if (inv.tierSource === "pool") return inv.groupNumber ? { key: "calendar.detail.tierGroup", params: { n: inv.groupNumber } } : null;
  return { key: "calendar.detail.tierManual" };
}
