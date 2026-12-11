import type {
  EngineApprovalRespondBody,
  EngineApprovalRespondResult,
  EngineApprovalState,
  EngineExplain,
  EngineRespondBody,
  EngineRespondResult,
} from "@levelup/types";
import type {
  PlayerSide,
  ApprovalAction,
  ApprovalSuggestionState,
  ApprovalVacancyResult,
  ClassWaitingListScopeRequest,
  CoachClassWaitingListRow,
  EligibilityCheckEntry,
  EligibilityCheckResult,
  EligibilityImpact,
  InviteExplain,
  InviteSimulation,
  InviteSimulationRequest,
  MessageTemplates,
  NotificationConfig,
  NotificationEventItem,
  StandingWaitingListEntry,
  StudentGroup,
} from "@levelup/types";
import { getApi } from "../client";

export async function searchPlayers(query: string): Promise<{
  players: { id: string; name: string; nickname?: string | null; nicknameAsName?: boolean; displayName?: string }[];
}> {
  const res = await getApi().get("/app/notify/player_search", { params: { q: query } });
  return res.data;
}

export async function getNotificationConfig(): Promise<NotificationConfig> {
  const res = await getApi().get("/app/notify/config");
  return res.data;
}

/**
 * Saves a config patch. When the patch touched `eligibilityRules` the server
 * adds `eligibilityImpact.affected` — the enrolled students the new bar would
 * have excluded (PAD-133, `eligibility.enforcement` rule 9a). Informational:
 * nobody is un-enrolled or notified.
 */
export async function updateNotificationConfig(
  data: Partial<NotificationConfig>
): Promise<
  NotificationConfig & {
    eligibilityImpact?: EligibilityImpact;
    /** PAD-478 (notifications.config rule 10c): the configuration is saved, but the server could
     *  not re-arm the reminder and invitation jobs of classes already scheduled. */
    rescheduleFailed?: boolean;
    /** PAD-478 (rule 10f): present on a timing save. The classes whose reminder time is already
     *  past under what was just saved. The save sent nothing for them; the form asks the coach. */
    pastDue?: PastDue;
    /** The timing is saved, but the server could not make that check. */
    pastDueUnknown?: boolean;
    /** PAD-672 (rule 3a): `auto_accept_off` — this save switched the mode to semi-automatic, which
     *  turned automatic acceptance of join requests off in the same save. */
    notice?: "auto_accept_off";
  }
> {
  const res = await getApi().post("/app/notify/config", data);
  return res.data;
}

/** One class the coach is asked about (notifications.config rule 10f). */
export interface PastDueClass {
  /** `i:<instanceId>`, or `o:<lessonId>:<date>` for a class not materialised yet. Opaque to the form. */
  key: string;
  title: string;
  /** The class's wall-clock start, without a zone: `2027-07-12T18:00:00`. */
  startsAt: string;
  students: number;
}

export interface PastDue {
  reminders: PastDueClass[];
  /** Set when sending is not permitted now (the coach's quiet hours): the UTC instant a yes is sent at. */
  quietUntil: string | null;
}

export interface PastDueSendResult {
  sent: number;
  scheduledFor: string | null;
  classes: { key: string; sent: number; scheduledFor: string | null }[];
  skipped: number;
}

/** The most classes one send request may name; the server answers 400 above it
 *  (`MAX_KEYS` in past_due_service.py, tied by test_pad478_ask_before_sending.py). The form
 *  sends a longer list in several requests. */
export const PAST_DUE_SEND_MAX = 200;

/**
 * The coach's explicit yes (rule 10f). The keys are a request, not an instruction: the server
 * checks each class again and runs the ordinary reminder pass for those still past due.
 */
export async function sendPastDueReminders(keys: string[]): Promise<PastDueSendResult> {
  const res = await getApi().post("/app/notify/past_due/send", { reminders: keys });
  return res.data;
}

/**
 * Which of `playerIds` would fail the class's eligibility bar, and why
 * (PAD-133 / PAD-150, `eligibility.enforcement` rules 6–7c). Called BEFORE a
 * manual add so the coach can be asked; an empty `ineligible` means no prompt.
 * Structured reasons only — render them with `describeEligibilityFailure`.
 */
export async function checkEligibility(
  model: string,
  originalId: string | number,
  date: string | null | undefined,
  playerIds: Array<string | number>
): Promise<EligibilityCheckResult> {
  const res = await getApi().post("/app/notify/eligibility_check", {
    model,
    originalId,
    date: date ?? null,
    playerIds,
  });
  return { ineligible: res.data?.ineligible ?? [], sideAsk: res.data?.sideAsk ?? [] };
}

export async function toggleLessonNotifications(
  model: string,
  originalId: string,
  date: string
): Promise<{ notificationsEnabled: boolean }> {
  const res = await getApi().post("/app/notify/toggle_class", { model, originalId, date });
  return res.data;
}

/**
 * A student the backend skipped rather than sent to, so both notify routes
 * report WHO was skipped alongside how many were actually reached. (`sent` used
 * to be the enrolment count on the reminder route, which lied as soon as
 * anybody was skipped.)
 *
 * Two independent reasons a student lands here, and the shape is shared:
 *  - PAD-107 — they marked themselves unavailable for this class slot. The
 *    backend deliberately returns the name only, never the blocker's title,
 *    description or hours: that is the student's private calendar.
 *  - PAD-112 — they opted out of invitations. `reason` carries the student's
 *    own free-text explanation, which IS meant to be coach-visible.
 *
 * So `reason` is present only for the PAD-112 case. PAD-107 and PAD-112 each
 * introduced this interface under a different name; the batch merge kept one
 * declaration and aliased the other so both tickets' components still compile.
 */
export interface BlockedStudent {
  playerId: number;
  name: string;
  /**
   * Which kind of block this is. Split on THIS, never on `reason` being empty —
   * a student can turn invitations off without giving a reason.
   */
  cause?:
    | "unavailable"
    | "preference"
    | "already_invited"
    // Engine #16: `send_reminders` on a new-engine class names every going student not asked.
    | "already_confirmed"
    | "not_coming"
    | "reminder_limit";
  /** PAD-112 only: the student's own free-text reason; absent when they gave none. */
  reason?: string;
}

export type BlockedRecipient = BlockedStudent;

export async function sendClassReminders(
  model: string,
  originalId: string,
  date: string
): Promise<{ sent: number; blocked: BlockedStudent[] }> {
  const res = await getApi().post("/app/notify/send_reminders", { model, originalId, date });
  return { blocked: [], ...res.data };
}

export async function sendManualNotifications(
  model: string,
  originalId: string,
  date: string,
  playerIds: string[],
  /** notifications.manual NM5: the students the coach confirmed across sides; omitted when none. */
  acrossSides?: string[]
): Promise<{ sent: number; blocked: BlockedStudent[] }> {
  const body = acrossSides && acrossSides.length > 0
    ? { model, originalId, date, playerIds, acrossSides }
    : { model, originalId, date, playerIds };
  const res = await getApi().post("/app/notify/manual", body);
  return { blocked: [], ...res.data };
}

/**
 * PAD-107: which of `playerIds` are unavailable for the proposed class window?
 * Called before a class is created, when no LessonInstance exists yet.
 */
export async function checkAvailabilityConflicts(
  date: string,
  startTime: string,
  endTime: string,
  playerIds: string[]
): Promise<BlockedStudent[]> {
  const res = await getApi().post("/app/notify/availability_conflicts", {
    date,
    startTime,
    endTime,
    playerIds,
  });
  return res.data?.blocked ?? [];
}

export async function getNotificationActivity(): Promise<NotificationEventItem[]> {
  const res = await getApi().get("/app/notify/activity");
  return res.data;
}

export async function getNotificationGroups(
  model: string,
  originalId: string,
  date: string
): Promise<StudentGroup[]> {
  const res = await getApi().get("/app/notify/groups", {
    params: { model, originalId, date },
  });
  return res.data;
}

/**
 * notifications.push-actions rules 2 and 12 (PAD-936): an answer given from a push notification's button
 * names the message it came from, and the server applies it only while that message is still a live
 * question. Without `messageId` the body is exactly today's (every bubble tap sends none).
 */
export interface PushAnswerOptions {
  messageId?: number;
}

/** The server's reply to a push answer whose message is no longer a live question: nothing changed. */
export interface PushAnswerStale {
  action: "stale";
  messageId: number;
  message: unknown;
}

export function isStaleAnswer(result: unknown): result is PushAnswerStale {
  return !!result && typeof result === "object" && (result as { action?: unknown }).action === "stale";
}

function withMessageId<T extends object>(body: T, opts?: PushAnswerOptions): T & { messageId?: number } {
  return opts?.messageId != null ? { ...body, messageId: opts.messageId } : body;
}

export async function respondToNotification(
  notificationEventId: number,
  action: "yes" | "no",
  opts?: PushAnswerOptions
  // "expired" is PAD-68 (the class already started; nothing recorded) and
  // "spot_filled_waiting_list_offered" is the "sorry, just filled" path; since
  // PAD-621 it sends no waiting_list_offer (the bubble offers the list) and the
  // string is kept for compatibility — both were always returned by the server;
  // PAD-236 names them so the dashboard cards can react to them.
): Promise<{
  action:
    | "confirmed"
    | "declined"
    | "spot_filled"
    | "spot_filled_waiting_list_offered"
    | "expired"
    | "unknown";
}> {
  const res = await getApi().post("/app/notify/respond", withMessageId({ notificationEventId, action }, opts));
  return res.data;
}

export async function coachRespondToNotification(
  notificationEventId: number,
  action: "yes" | "no"
): Promise<{ action: "confirmed" | "declined" | "spot_filled" | "expired" | "unknown" }> {
  const res = await getApi().post("/app/notify/coach_respond", { notificationEventId, action });
  return res.data;
}

/** PAD-548 (notifications.invitations rule 19): the coach withdraws a live invitation. The answer
 * is `withdrawn` for a live one; `confirmed` when the student's yes won the lock; otherwise the
 * invitation's outcome as the class detail shows it (a repeated delete is a no-op). */
export async function withdrawInvitation(
  notificationEventId: number
): Promise<{ action: "withdrawn" | "confirmed" | "accepted" | "declined" | "spot_filled" | "expired" | "pending" }> {
  const res = await getApi().delete(`/app/notify/invitations/${notificationEventId}`);
  return res.data;
}

export async function respondToApproval(
  bundleId: string,
  action: ApprovalAction
): Promise<{
  action: ApprovalAction;
  /** PAD-545: the bundle was replaced by a recompute; every vacancy answers "stale". */
  superseded?: boolean;
  vacancies: { vacancyId: number; result: ApprovalVacancyResult }[];
}> {
  const res = await getApi().post("/app/notify/approval/respond", { bundleId, action });
  return res.data;
}

/** PAD-545 (semi-auto-approval rule 12): the class's suggestion state, for its coach. */
export async function getApprovalSuggestions(instanceId: number): Promise<ApprovalSuggestionState> {
  const res = await getApi().get(`/app/notify/approval/instance/${instanceId}`);
  return res.data;
}

/** PAD-545: recompute the class's suggestions from its state now; sends nothing. */
export async function recomputeApprovalSuggestions(instanceId: number): Promise<ApprovalSuggestionState> {
  const res = await getApi().post(`/app/notify/approval/instance/${instanceId}/recompute`);
  return res.data;
}

export async function respondToReminder(
  lessonInstanceId: number,
  action: "yes" | "no",
  opts?: PushAnswerOptions
  // The server's full vocabulary, which this type used to under-declare (B-074):
  // - "confirmed" / "declined" — the answer was recorded;
  // - "expired" (PAD-68) — the class already started, nothing was recorded;
  // - "not_enrolled" (PAD-259) — the student is no longer on that occurrence;
  // - "spot_filled" (PAD-315) — a "yes" that would RETAKE a given-up spot, and
  //   the seat has gone; nothing is recorded and both sides are told.
  // `duplicate` marks a repeat of an answer already recorded — still a success.
  // Map it with `reminderAnswerOutcome` from `@levelup/config` rather than
  // branching per call site: four sites branched on three values and turned a
  // refusal into a confident "declined".
): Promise<{
  // PAD-570: a "yes" refused because the student was not asked yet, said no already,
  // or the coach's record stands. Nothing recorded; `reminderAnswerOutcome` explains it.
  action:
    | "confirmed"
    | "declined"
    | "expired"
    | "not_enrolled"
    | "spot_filled"
    | "not_yet_asked"
    | "already_declined"
    | "already_marked";
  duplicate?: boolean;
}> {
  const res = await getApi().post("/app/notify/respond_reminder", withMessageId({ lessonInstanceId, action }, opts));
  return res.data;
}

/**
 * PAD-288 / PAD-282 (`attendance.confirm` rule 18): a cancel on an occurrence
 * that has no instance row yet is addressed the way the calendar event carries
 * it — `model` + `originalId` + `date` — and the server materialises it first.
 */
export interface CancelAttendanceTarget {
  model: string;
  originalId: string | number;
  date: string;
}

export async function cancelAttendance(
  target: number | CancelAttendanceTarget
  // PAD-73: `proactive` is the SERVER's classification — true when the decline
  // landed before the instant this student's attendance reminder would have
  // fired. The client never derives this cutoff itself.
): Promise<{ action: "declined"; proactive?: boolean }> {
  const body =
    typeof target === "number"
      ? { lessonInstanceId: target }
      : { model: target.model, originalId: String(target.originalId), date: target.date };
  const res = await getApi().post("/app/notify/cancel_attendance", body);
  return res.data;
}

export async function respondToWaitingList(
  lessonInstanceId: number,
  action: "yes" | "no",
  opts?: PushAnswerOptions
  // PAD-124: the student answers the `waiting_list_offer` message they get when
  // the spot they wanted was just filled. "expired" mirrors PAD-68 — a class that
  // has already started can no longer take a waiting-list entry, so nothing is
  // recorded. "unknown" is the instance having no coach association. "refused" (invitations NB7): the
  // new engine refused the join, `code` its reason (`join-refusal-copy`); nothing was recorded.
): Promise<{
  action: "added_to_waiting_list" | "declined" | "expired" | "unknown" | "refused";
  code?: string;
  alreadyWaiting?: boolean;
}> {
  const res = await getApi().post("/app/notify/respond_waiting_list", withMessageId({ lessonInstanceId, action }, opts));
  return res.data;
}

export async function updateMessageTemplates(templates: Partial<MessageTemplates>): Promise<NotificationConfig> {
  const res = await getApi().post("/app/notify/config", { messageTemplates: templates });
  return res.data;
}

export async function getStandingWaitingList(): Promise<StandingWaitingListEntry[]> {
  const res = await getApi().get("/app/notify/standing_waiting_list");
  return res.data;
}

/** PAD-507: `expiresOn` is the ISO date the entry runs to (inclusive), at most 12 months ahead. */
export async function addToStandingWaitingList(
  playerId: number,
  credits: number,
  expiresOn: string,
  side?: PlayerSide | null,
): Promise<StandingWaitingListEntry> {
  // PAD-672 (waiting-list rule 4e, Q4): the side the entry is asked for; omitted when none.
  const res = await getApi().post("/app/notify/standing_waiting_list", {
    playerId,
    credits,
    expiresOn,
    ...(side ? { side } : {}),
  });
  return res.data;
}

/** PAD-724 (waiting-list rule 2a): a class a standing entry would reach whose bar the student fails. */
export type StandingEligibilityClass = {
  lessonInstanceId: number;
  title: string | null;
  /** The class's club wall-clock start, ISO without zone (R-023). */
  startDatetime: string;
  ineligible: EligibilityCheckEntry[];
};

/** PAD-724: read-only — before adding to the standing list, the classes whose bar the student fails. */
export async function checkStandingEligibility(
  playerId: number,
  expiresOn: string,
): Promise<{ classes: StandingEligibilityClass[] }> {
  const res = await getApi().post("/app/notify/standing_waiting_list/eligibility_check", { playerId, expiresOn });
  return res.data;
}

/** PAD-507: renew — move an entry's end date; its credits stay. */
export async function renewStandingWaitingListEntry(
  entryId: number,
  expiresOn: string,
): Promise<StandingWaitingListEntry> {
  const res = await getApi().patch(`/app/notify/standing_waiting_list/${entryId}`, { expiresOn });
  return res.data;
}

export async function removeFromStandingWaitingList(entryId: number): Promise<void> {
  await getApi().delete(`/app/notify/standing_waiting_list/${entryId}`);
}

// ---------------------------------------------------------------------------
// PAD-196 — "Understand invites" (notifications.invite-simulation)
// ---------------------------------------------------------------------------

/**
 * Read-only dry run of the invitation engine for a hypothetical vacancy,
 * evaluated as of now. Nothing is sent, placed or created.
 */
export async function simulateInvites(req: InviteSimulationRequest): Promise<InviteSimulation> {
  const res = await getApi().post("/app/notify/invite_simulation", req);
  return res.data;
}

/** Why one roster player is, or is not, invited for that hypothetical vacancy. */
export async function explainInviteCandidate(
  req: InviteSimulationRequest & { playerId: string | number },
  // settings.tutorials NT5: a new-engine class answers per spot type (invite-simulation N5).
): Promise<InviteExplain | EngineExplain> {
  const res = await getApi().post("/app/notify/invite_simulation/explain", req);
  return res.data;
}

/** PAD-547 (notifications.waiting-list rules 18–19): the coach adds a roster student to this
 * class's waiting list — this occurrence, or the whole series (credits + end date, like the
 * standing list). `already_on_list` when an active row exists. */
export async function addToClassWaitingList(
  req: {
    model: string;
    originalId: string | number;
    date: string | null | undefined;
    playerId: number;
    /** PAD-803 (rule 18a): the side the student waits for. */
    side?: PlayerSide | null;
  } & ClassWaitingListScopeRequest,
): Promise<{ action: "added" | "already_on_list"; entryId: number | null; standingEntryId?: number }> {
  const res = await getApi().post("/app/notify/class_waiting_list", { ...req, date: req.date ?? null });
  return res.data;
}

/** PAD-560 (notifications.waiting-list rule 22): move one row between the scopes; 409 coach_wide for a coach-wide standing row. */
export async function changeClassWaitingListScope(
  entryId: number,
  req: ClassWaitingListScopeRequest,
): Promise<CoachClassWaitingListRow> {
  const res = await getApi().patch(`/app/notify/class_waiting_list/${entryId}`, req);
  return res.data;
}

/** PAD-547 (rule 21): take one row off one class's waiting list. */
export async function removeFromClassWaitingList(entryId: number): Promise<{ action: "removed"; entryId: number }> {
  const res = await getApi().delete(`/app/notify/class_waiting_list/${entryId}`);
  return res.data;
}

// ---------------------------------------------------------------------------
// PAD-920 — the new engine (notifications.invitations NB5, semi-auto-approval N1/N2)
// ---------------------------------------------------------------------------

/** A student's Yes/No on a new-engine invitation, by its id (a body with notificationEventId is the old engine's). */
export async function respondToEngineInvitation(body: EngineRespondBody): Promise<EngineRespondResult> {
  const res = await getApi().post("/app/notify/respond", body);
  return res.data;
}

/** The coach records a student's answer on a new-engine invitation. */
export async function coachRespondToEngineInvitation(body: EngineRespondBody): Promise<EngineRespondResult> {
  const res = await getApi().post("/app/notify/coach_respond", body);
  return res.data;
}

/** The coach withdraws a live new-engine invitation (rule 19's route, by the invitation's id). */
export async function withdrawEngineInvitation(invitationId: number): Promise<{ action: string }> {
  const res = await getApi().delete(`/app/notify/invitations/${invitationId}`, { params: { engine: "new" } });
  return res.data;
}

/** A class's approval state; a new-engine session answers `{engine: "new", ...}` (semi-auto-approval N1). */
export async function getApprovalState(instanceId: number): Promise<ApprovalSuggestionState | EngineApprovalState> {
  const res = await getApi().get(`/app/notify/approval/instance/${instanceId}`);
  return res.data;
}

/** Recompute from the class; a dismissed new-engine session is reopened and re-planned (N3). */
export async function recomputeApprovalState(instanceId: number): Promise<ApprovalSuggestionState | EngineApprovalState> {
  const res = await getApi().post(`/app/notify/approval/instance/${instanceId}/recompute`);
  return res.data;
}

/** "Sim" (with the students the coach removed) or "Ignorar" on a new-engine request (N2). */
export async function respondToEngineApproval(body: EngineApprovalRespondBody): Promise<EngineApprovalRespondResult> {
  const res = await getApi().post("/app/notify/approval/respond", body);
  return res.data;
}
