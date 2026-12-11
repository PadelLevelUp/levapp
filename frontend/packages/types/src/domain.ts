// Core domain types for LevelUp

export type ClassType = 'academy' | 'private';
export type ClassInstanceStatus = 'scheduled' | 'canceled' | 'completed';
export type PresenceStatus = 'present' | 'absent';
export type AbsenceJustification = 'justified' | 'unjustified';
export type CalendarBlockType = 'break' | 'holiday' | 'off_work' | 'personal';
export type PlayerSide = 'left' | 'right' | 'both';

/**
 * i18n keys for a player's court side (PAD-182).
 *
 * The labels themselves live in the shared locale tree
 * (`src/locales/{pt,en}/players.json`) like every other user-facing string, so a
 * badge reads "Direita" in a Portuguese app and "Right" in an English one on both
 * shells. Call sites render them with react-i18next:
 *
 *     const { t } = useTranslation();
 *     t(SIDE_LABEL_KEYS[player.side])
 *
 * `PlayerSide` is a closed union, so this map is exhaustive — there is no
 * unknown-value branch to fall back on.
 */
export const SIDE_LABEL_KEYS: Record<PlayerSide, string> = {
  left: 'players.sideLeft',
  right: 'players.sideRight',
  both: 'players.sideBoth',
};

export interface PlayerEvaluation {
  categoryId: number;
  categoryName: string;
  score: number;
  scaleMin: number;
  scaleMax: number;
  evaluatedAt: string;
}

export interface EvaluationCategory {
  id: string;
  name: string;
  scaleMin: number;
  scaleMax: number;
}

export interface EvaluationEntryPayload {
  playerId: string;
  scores: { categoryId: string; value: number }[];
  strengths: CoachNote[];
  weaknesses: CoachNote[];
}

export interface CoachNote {
  id: number;
  text: string;
}

export interface PlayerProfile {
  playerId: string;
  evaluations: PlayerEvaluation[];
  strengths: CoachNote[];
  weaknesses: CoachNote[];
}

/**
 * The PUBLIC user shape (`GET /app/users`, `GET /app/messageable-users`,
 * `GET /app/register/user/:id`): messaging.conversations rule 15 (PAD-227).
 * Contact details are never on it — they only ride on `/auth/me` and on a
 * coach's own roster payloads.
 */
export interface User {
  id: string;
  name: string;
  username?: string;
  role?: "coach" | "player";
  /** @deprecated not sent since PAD-227; kept optional so old readers compile. */
  email?: string;
  /** @deprecated not sent since PAD-227; kept optional so old readers compile. */
  phone?: string;
  avatarUrl?: string;
  abbreviation: string;
  isActive?: boolean;
}

/** Entry in the blocked-users list (GET /app/blocked-users). */
export interface BlockedUser {
  id: string;
  name: string;
}

export interface Coach {
  id: string;
  userId: string;
  user?: User;
}

export interface Player {
  id: string;
  userId: string;
  user?: User;
}

export interface CoachLevel {
  id: string;
  coachId: string;
  code: string;
  label: string;
  displayOrder: number;
}

/**
 * calendar.seasons (PAD-82): the coach's single recurring day/month season, as
 * `GET /app/season` answers it (null when none is defined).
 */
export interface SeasonOccurrence {
  /** Inclusive first day, "YYYY-MM-DD". */
  startDate: string;
  /** Inclusive last day, "YYYY-MM-DD". */
  endDate: string;
  label: string;
}

export interface SeasonDefinition {
  label: string | null;
  startDay: number;
  startMonth: number;
  endDay: number;
  endMonth: number;
  wrapsYear: boolean;
  needsReview: boolean;
  /** The occurrence containing today, or null in the gap. */
  current: SeasonOccurrence | null;
  /** The next occurrence starting after today. */
  upcoming: SeasonOccurrence | null;
}

/** The fields the coach edits; `PUT /app/season` body. */
export interface SeasonDefinitionInput {
  label?: string | null;
  startDay: number;
  startMonth: number;
  endDay: number;
  endMonth: number;
}

/**
 * players.remove rule 7 (PAD-274): `GET /app/player/{id}/removal_impact`.
 * `disconnect` for a student with an account (only the link, with this coach's
 * notes and evaluations, goes); `delete` only for an unclaimed placeholder the
 * coach created, which also takes its presences.
 */
export type PlayerRemovalAction = "disconnect" | "delete";

export interface PlayerRemovalImpact {
  action: PlayerRemovalAction;
  notes: number;
  evaluations: number;
  /** Present only when `action` is `delete`. */
  presences?: number;
}

/** evaluations.categories rule 7 (PAD-274): `GET /app/evaluation_category/{id}/impact`. */
export interface EvaluationCategoryImpact {
  name: string;
  /** Scores recorded in the category, all deleted with it. */
  scores: number;
  /** How many of the coach's players have at least one of those scores. */
  players: number;
}

// ── Evaluations v2 (PAD-364) ─────────────────────────────────────────────────
// The record API. The types above (`EvaluationCategory`, `PlayerEvaluation`,
// `EvaluationEntryPayload`) stay exactly as the old screens compile against them
// until slices 3–4 replace those screens; note `EvaluationCategory.id` says
// string there while the server has always sent a number — ids are numbers here.

/** `null` = a legacy category (made by the old editor or the import): it keeps its own scale. */
export type CompetencyGroup = "general" | "technique" | "tactics" | "custom";

export interface EvaluationCompetency {
  id: number;
  /** Catalogue key — translate the label by it (en + pt). `null` for custom and legacy ones: show `name`. */
  key: string | null;
  name: string;
  group: CompetencyGroup | null;
  scaleMin: number;
  scaleMax: number;
  isActive: boolean;
  sortOrder: number | null;
  scoreCount: number;
  /** PAD-431 (evaluations.competencies rule 15): the category a sub-category belongs to; `null` for a
   *  category. Absent only from a server older than PAD-431 (the deploy window): read it as `null`. */
  parentId?: number | null;
}

/** A built-in competency the coach has not switched on. No row exists for it yet. */
export interface EvaluationCatalogueEntry {
  key: string;
  group: Exclude<CompetencyGroup, "custom">;
}

export interface EvaluationCompetencies {
  /** Every row the coach holds, active or not: general, technique, tactics, then custom and legacy; by sortOrder, then name. */
  competencies: EvaluationCompetency[];
  catalogue: EvaluationCatalogueEntry[];
}

/** `PATCH /app/evaluation_competency/:id`. Only the keys present are applied; `false` and `0` mean what they say. */
export interface EvaluationCompetencyPatch {
  name?: string;
  isActive?: boolean;
  sortOrder?: number | null;
  /** PAD-480 (rule 15 "Moving"): a category's id to move under, or `null` for the top level. */
  parentId?: number | null;
}

export interface EvaluationRating {
  categoryId: number;
  name: string;
  key: string | null;
  score: number;
  scaleMin: number;
  scaleMax: number;
}

/** Slice 7 (sharing); always `null` until then. */
export interface EvaluationShare {
  sharedAt: string;
  categoryIds: number[];
  evolution: "last" | "6m" | "1y" | "none";
  includeNote: boolean;
  stale: boolean;
}

export interface EvaluationRecord {
  id: number;
  /** `YYYY-MM-DD`, the club's day. */
  evaluatedOn: string;
  classInstanceId: number | null;
  className: string | null;
  note: string | null;
  /** True only on the day the record was made — the server decides. */
  editable: boolean;
  ratings: EvaluationRating[];
  share: EvaluationShare | null;
}

export interface PlayerEvaluations {
  lastEvaluatedOn: string | null;
  /** Newest first. */
  records: EvaluationRecord[];
  competenciesWithData: number[];
}

/** An occurrence as the calendar identifies it: `CalendarEvent.model` / `originalId` / `date`. */
export interface EvaluationClassRef {
  model: string;
  id: number;
  date?: string | null;
}

/**
 * `PUT /app/evaluation_record` — a merge into today's record. A competency absent
 * from `ratings` is untouched and `null` clears it; an absent `note` is untouched
 * and `""`/`null` clears it. `recordId` names the record the form has open: once
 * its day has passed the server answers 409 instead of starting a new record.
 */
export interface EvaluationRecordInput {
  playerId: number | string;
  classRef?: EvaluationClassRef | null;
  ratings?: Record<string, number | null>;
  note?: string | null;
  recordId?: number;
}

export type PutEvaluationRecordResult = EvaluationRecord | { deleted: true };

/** Computed by the server only (R-048); one decimal everywhere. */
export interface EvaluationEvolution {
  scaleMin: number;
  scaleMax: number;
  series: { month: string; mean: number }[];
  means: { m1: number | null; m6: number | null; m12: number | null };
  delta: { value: number; sinceMonth: string } | null;
}

export interface ClassEvaluationParticipant {
  playerId: number;
  /** `null` when the player is not on this coach's roster: they cannot be rated by this coach. */
  coachPlayerId: number | null;
  name: string;
  absent: boolean;
  due: boolean;
  record: EvaluationRecord | null;
}

export interface ClassEvaluations {
  /** `null` while the occurrence has no row yet; reading never creates one. */
  classInstanceId: number | null;
  /** False only for a past occurrence that has no row: rating it would be refused (409). The server decides — never compare dates on the client. */
  canRate: boolean;
  competencies: EvaluationCompetency[];
  /** Absent last. */
  participants: ClassEvaluationParticipant[];
}

export interface CoachPlayer {
  id: string;
  coachId: string;
  playerId: string;
  userId: string;
  name: string,
  email: string,
  isActive: boolean,
  /**
   * auth.activate rule 3 (PAD-254): the secret the activation link needs
   * (`/register/<userId>?t=<token>`). Present only while the account is
   * inactive and only on the owning coach's roster payload; `null` afterwards.
   */
  activationToken?: string | null,
  /** PAD-30: true once the player completed self-service registration (password set). */
  validated: boolean,
  /**
   * players.claim rule 1 (PAD-213): true while this record is still a
   * coach-created placeholder (no password, generated username) that a
   * student who registered on their own can claim. Absent on older payloads.
   */
  claimable?: boolean,
  /**
   * players.remove rule 5 (PAD-274): true when this coach may delete the record:
   * a placeholder (never activated, no password, whatever the username) that no
   * other coach has. Otherwise the coach can only disconnect. Absent on older payloads.
   */
  deletable?: boolean,
  /**
   * evaluations.reminders rule 4 (PAD-404): the coach's frequency says this player is due an
   * evaluation. Computed by the server only (R-048); optional because older payloads lack it.
   */
  due?: boolean,
  /**
   * players.claim rule 4c (PAD-528): on a claimable row only, the coach's student with the
   * same normalised name — the account this record is probably a duplicate of. `null` or
   * absent otherwise; never on a non-claimable row.
   */
  possibleDuplicateOf?: { playerId: string | number; name: string; displayName?: string } | null,
  /**
   * players.list rule 13 (PAD-834): `const:PENDING_REGISTRATION`, the placeholder (never
   * activated, no password). Not `!validated`: a Google/Apple student has no password and is
   * registered. Absent on older payloads.
   */
  pendingRegistration?: boolean,
  /** players.list rule 13 (PAD-834): the link's creation instant (`…+00:00`), or null. */
  addedAt?: string | null,
  /**
   * PAD-105: internal only. Coaches neither set nor see this — a coach-created
   * player carries a generated `pending-…` placeholder until the player picks
   * their own username at account activation. Do not render it in coach UI.
   */
  username: string,
  levelId?: string;
  side?: PlayerSide;
  notes?: string;
  level?: CoachLevel;
  /**
   * PAD-660 (players.nickname rule 2): this coach's private nickname for the student, sent only
   * on the requesting coach's own roster rows. `name` stays the real name; `displayName` is what
   * the coach's views show (the nickname when `nicknameAsName`, else the name). Older payloads
   * lack them — read through `coachDisplayName` (@levelup/config).
   */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  phone?: string,
  /**
   * PAD-112: the student's own notification block preferences, surfaced to the
   * coach so a silent student reads as a deliberate choice rather than as
   * someone ignoring them. `notificationsBlocked` is derived server-side from
   * the three flags, so it can never disagree with them.
   *
   * Optional because a payload from an older backend simply omits them; the UI
   * treats "absent" as "not blocked".
   */
  notificationsBlocked?: boolean;
  blockAutoInvitations?: boolean;
  blockManualInvitations?: boolean;
  blockAllNotifications?: boolean;
  /** Written by the student, read-only for the coach. */
  notificationBlockReason?: string;
  /** PAD-232: push + email for requests that need you / decisions on yours. */
  requestAlerts?: boolean;
  /** PAD-680: a sound for a new message or notification (notifications.notification-sound). */
  notificationSound?: boolean;
}

export interface RecurrenceRule {
  frequency: 'weekly' | 'biweekly' | 'monthly';
  daysOfWeek: number[]; // 0 = Sunday, 1 = Monday, etc.
  interval?: number;
}

/** PAD-104 (classes.class-requests): a student's ask for a class in the coach's free time. */
export type ClassRequestStatus = "pending" | "countered" | "accepted" | "declined" | "withdrawn";

export interface ClassRequest {
  id: number;
  playerId: string;
  playerName: string;
  coachId: string;
  coachName: string;
  /** The slot currently on the table (moved by a counter-proposal). */
  date: string;
  startTime: string;
  endTime: string;
  note: string | null;
  status: ClassRequestStatus;
  decidedBy: "coach" | "student" | null;
  decidedAt: string | null;
  lessonId: string | null;
  createdAt: string | null;
  /** PAD-357 rule 12: the people the requester brings (invitees only). */
  participants: { playerId: string; name: string; username: string }[];
  /** PAD-357 rule 14: `null` for a single class. */
  recurrence: ClassRequestRecurrence | null;
}

/** PAD-357: one weekly request; weekdays 1..7, Monday = 1. */
export interface ClassRequestRecurrence {
  weekdays: number[];
  startDate: string;
  endDate: string;
}

/** classes.class-requests rule 12: one answer per username, never an oracle. */
export type ParticipantCheck =
  | { username: string; ok: true; playerId: string; name: string }
  | { username: string; ok: false; code: "USERNAME_NOT_FOUND" | "SELF_INVITE" | "DUPLICATE_INVITEE" };

/** A `{"mon": [["08:00","22:00"]], …}` object; a missing day is the default window,
 *  an empty list a day off, `null` not set (settings.coach-working-hours). */
export type CoachWorkingHours = Partial<
  Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>
> | null;

/** settings.coach-presences-view (PAD-837b): the Presences columns the coach shows; `null` is "not set"
 *  and the shells show the column list's defaults. The server checks the shape, never the ids. */
// PAD-837 (attendance.validation rule 17f): `defaultPeriod` is the coach's default period shortcut;
// absent on views saved before it, which read as "thisMonth".
export type CoachPresencesView = { columns: string[]; defaultPeriod?: string } | null;

/** classes.availability rule 2: everyone's free time, and nothing about anyone's busy time. */
export interface AvailabilityResponse {
  coachId: string;
  from: string;
  to: string;
  workingHours: CoachWorkingHours;
  workingHoursSource: "coach" | "default";
  participants: ParticipantCheck[];
  freeWindows: Record<string, { startTime: string; endTime: string }[]>;
}

/** A window the coach's calendar leaves open (classes.class-requests rule 1). */
export interface FreeBlock {
  date: string;
  startTime: string;
  endTime: string;
}

/**
 * PAD-131 (classes.join-requests rule 15): a student's ask to attend an open
 * spot. `pending` until the coach decides; `superseded` when another path
 * filled the spot first.
 */
export interface ClassJoinRequest {
  id: number;
  lessonInstanceId: string;
  playerId: string;
  playerName: string;
  coachId: string;
  status: "pending" | "accepted" | "rejected" | "withdrawn" | "superseded";
  createdAt: string | null;
  decidedAt: string | null;
  /** PAD-358: the student's optional note to the coach. */
  note?: string | null;
  /** PAD-672 (join-requests rule 20): the side asked for; null on a request from before. */
  side?: PlayerSide | null;
  /**
   * PAD-672 (rule 20, Q6): the request's side when it is left/right and the student has no
   * profile side with this coach, else null — the coach may adopt it for the profile.
   */
  suggestedProfileSide?: 'left' | 'right' | null;
}

/** The notice a config save can carry (notifications.config rule 3a). */
export type NotificationConfigNotice = "auto_accept_off";

/**
 * classes.join-requests rule 17 (PAD-460): a row of `GET /app/class-join-requests` —
 * the request plus the class it is for, so the coach's "Pedidos de Aula" and the
 * student's Availability list can show it beside a private `ClassRequest` without a
 * second read.
 */
export interface ClassJoinRequestListRow extends ClassJoinRequest {
  kind: "academy";
  classTitle: string | null;
  date: string | null;
  startTime: string | null;
  endTime: string | null;
}

/**
 * classes.coach-requests-table (PAD-795) rule 1: one row of `GET /app/coach-requests`, a private
 * class request or an academy join request, with the fields of both kinds (null / [] where a field
 * belongs to the other kind). `createdAt` and `decidedAt` carry their UTC offset.
 */
export interface CoachRequestRow {
  kind: "private" | "academy";
  id: number;
  playerId: string;
  playerName: string;
  nickname: string | null;
  nicknameAsName: boolean;
  displayName: string;
  coachId: string;
  date: string | null;
  startTime: string | null;
  endTime: string | null;
  classTitle: string | null;
  recurrence: ClassRequestRecurrence | null;
  createdAt: string | null;
  decidedAt: string | null;
  decidedBy: "coach" | "student" | null;
  note: string | null;
  status: "pending" | "countered" | "accepted" | "declined" | "rejected" | "withdrawn" | "superseded";
  side: PlayerSide | null;
  participants: { playerId: string; name: string; username: string }[];
  lessonId: string | null;
  lessonInstanceId: string | null;
  suggestedProfileSide: "left" | "right" | null;
}

export type CoachRequestsSection = "open" | "history";
export type CoachRequestsSortKey = "class_date" | "class_time" | "requested_at" | "student" | "kind" | "side" | "status";

/** classes.coach-requests-table (PAD-795) rules 3-7: every param is optional; the server's defaults apply. */
/** PAD-772 (`calendar.student-blockers` rule 21): a class a block save marked "Não vai", as the save's answer lists it. */
export interface MarkedClass {
  model: "Lesson" | "LessonInstance";
  originalId: number;
  date: string;
  lessonInstanceId: number;
  title: string | null;
  /** Club wall clock, `YYYY-MM-DDTHH:MM:SS`. */
  start: string;
  end: string;
}

export interface CoachRequestsQuery {
  section?: CoachRequestsSection;
  page?: number;
  perPage?: number;
  sortBy?: CoachRequestsSortKey;
  sortDir?: "asc" | "desc";
  kind?: "private" | "academy";
  /** Statuses of the requested section; sent comma-separated. */
  status?: string[];
  side?: "left" | "right" | "both" | "none";
  classFrom?: string;
  classTo?: string;
  classTimeFrom?: string;
  classTimeTo?: string;
  requestedFrom?: string;
  requestedTo?: string;
  playerId?: string | number;
  /** The student's name or the coach's nickname for them (rule 7 `search`; `players.search`'s one rule, server side). */
  search?: string;
  /** One request, whatever its section (needs `kind`). */
  id?: string | number;
}

export interface CoachRequestsPage {
  items: CoachRequestRow[];
  pagination: { page: number; perPage: number; total: number; pages: number; hasNext: boolean; hasPrev: boolean };
  counts: { open: number; history: number };
}

/**
 * classes.academy-class-booking rule 11 (PAD-504): one of the student's per-class waiting-list
 * places, for their request history (`GET /app/class-waiting-list`). `status` is derived by the
 * server; `createdAt` equals `joinedAt` so the three kinds of row sort by one key.
 */
export interface ClassWaitingListRow {
  kind: "waiting_list";
  id: number;
  lessonInstanceId: number;
  classTitle: string;
  date: string;
  startTime: string;
  endTime: string | null;
  coachName: string;
  status: "active" | "placed" | "left" | "passed" | "canceled";
  joinedAt: string | null;
  createdAt: string | null;
}

/** PAD-548 (calendar.event-detail rule 16): the one word both shells render for an invitee. */
export type InvitationOutcome =
  | 'accepted'
  | 'declined'
  | 'withdrawn'
  | 'pending'
  | 'spot_filled'
  | 'expired'
  // PAD-920 (calendar.event-detail ND1): a new-engine session's outcomes.
  | 'closed_same_hour'
  | 'sorry'
  | 'not_counting'
  | 'cancelled';

export interface ClassInvitation {
  /** A new-engine row's is `-invitationId` (invitations NB6: old iOS builds answer by it). */
  id: number;
  /** New-engine rows only: the invitation's id, the engine routes' key (NB5, NB6). */
  invitationId?: number;
  playerId: string;
  playerName: string;
  status: 'sent' | 'confirmed' | 'expired' | 'queued';
  /** Decided in the backend serializer; clients never derive a label from `status`. */
  outcome: InvitationOutcome;
  answer: 'yes' | 'no' | null;
  /** Who recorded `answer` (invitations rule 9); `coach` adds "recorded by the coach" under the label. */
  answeredBy: 'student' | 'coach' | null;
  /** PAD-719 (invitations rule 18a): when the engine moved it from another spot of the class; null if never. */
  movedAt?: string | null;
  /** PAD-920 (ND1): new-engine sessions only — where the invitation came from; null a manual invitation. */
  tierSource?: import("./engine").InviteeTierSource;
  /** PAD-920 (ND1): with `tierSource` `pool`, the group's number in the coach's order, 1-based. */
  groupNumber?: number | null;
  /** PAD-920 (ND1): new-engine sessions only — set when the invitation was reopened from the waiting list. */
  reopenedAt?: string | null;
}

export interface ClassInstance {
  /** PAD-920 (notifications.config rules 18, 20): the session's engine; absent on older servers. */
  engineVersion?: "old" | "new";
  /** PAD-920 (rule 20): the student picks own/other/both on the waiting list; false on `old`. */
  waitingListSideChoice?: boolean;
  /** PAD-840 (`classes.delete` rule 14): the class this occurrence belongs to; absent on older servers. */
  lessonId?: string;
  /**
   * PAD-551 (`classes.instance-enrollment` rule 13): may the coach set a player's side on this
   * occurrence, materialised or virtual (the server's answer: not ended, not canceled; false for a
   * student and for a series template with no date).
   */
  sideEditable?: boolean;
  id: string;
  originalId: string;
  parentClassId?: string;
  coachId: string;
  date: string;
  startTime: string;
  endTime: string;
  status: ClassInstanceStatus;
  classType?: string;
  /** calendar.event-detail rule 5 (PO M-7512): the class's filled spots, the calendar event's number; one aggregate, no names. */
  participantCount?: number;
  name?: string;
  color?: string;
  levelId?: string;
  /** clubs.courts rule 7 (PAD-194). B-266: the class's own club, whose courts the editor lists. */
  clubId?: number | null;
  clubName?: string | null;
  courtId?: number | null;
  courtName?: string | null;
  maxPlayers: number;
  notes?: string;
  recurrenceEnd?: string;
  isRecurring?: boolean;
  recurrenceRule?: { frequency: string; daysOfWeek: number[] } | null;
  overriddenFields?: string[];
  participants?: Player[];
  presences?: Presence[];
  notificationsEnabled?: boolean;
  /**
   * PAD-129 (eligibility.cascade rule 8). `eligibilityRules` is the bar stored
   * at the tier this payload addresses (`null` = no override there);
   * `effectiveEligibilityRules` is what resolved; `eligibilitySource` says
   * from which tier. Sending `eligibilityRules` on an edit writes the tier the
   * edit scope selects: `null` clears it, `[]` means everyone.
   */
  eligibilityRules?: GroupRule[] | null;
  effectiveEligibilityRules?: GroupRule[] | null;
  eligibilitySource?: "instance" | "lesson" | "coach";
  /** PAD-130: the open-spot toggle at this tier (`null` = inherit), what resolved, and where from. */
  openSpotsVisible?: boolean | null;
  effectiveOpenSpotsVisible?: boolean;
  /** PAD-429: `"type"` is the lesson-type default (private → hidden); gated behind `class-type-defaults`. */
  openSpotsSource?: "instance" | "lesson" | "coach" | "type";
  /**
   * PAD-429 (notifications.toggle-class rule 5/7): the automatic-invitations
   * tri-state at this tier (`null` = inherit), what resolved, and where from.
   * No coach tier — the engine-wide switch is `NotificationConfig.autoNotifyEnabled`.
   */
  autoInvites?: boolean | null;
  effectiveAutoInvites?: boolean;
  autoInvitesSource?: "instance" | "lesson" | "type";
  invitations?: ClassInvitation[];
  /** PAD-547: coach only — the class's waiting list (calendar.event-detail rule 19). */
  waitingList?: CoachClassWaitingListRow[];
  /** PAD-131: coach only — the pending join requests for this class. */
  joinRequests?: ClassJoinRequest[];
  /** PAD-131: student only — their latest join request for this class, or null. */
  myJoinRequest?: ClassJoinRequest | null;
  /**
   * PAD-672 (join-requests rule 20, Q1): the student's profile side with this class's coach —
   * the side picker's default; null/absent means the question is mandatory. Student payloads only.
   */
  profileSide?: PlayerSide | null;
  plannedExerciseIds?: string[];
  /**
   * training.lesson-planning rule 10: the plan's display fields, in plan order, for every viewer who may
   * read the class (a student included). Nothing else of the exercise; absent from an older server.
   */
  plannedExercises?: PlannedExercise[];
  // PAD-43/PAD-46: coach's effective cancellation deadline for this instance so
  // the student view can render deadline-aware cancel UX.
  cancellationDeadlineHours?: number;
  cancellationDeadline?: string | null;
  // PAD-73: the proactive-decline window. `proactiveDeclineDeadline` is the
  // instant the attendance reminder for this instance would fire (derived
  // server-side from the coach's reminder timing, never a fixed interval);
  // `canDeclineProactively` is the server's own answer to "is that window still
  // open right now?", so the UI never offers the action when the server would
  // classify the decline differently.
  proactiveDeclineDeadline?: string | null;
  canDeclineProactively?: boolean;
  /**
   * PAD-570 (`attendance.confirm` rule 27): may the viewing student answer "Vou"
   * now? ONE server predicate (asked, class would ask, still `planned`, not
   * started), the same one the dashboard serves. `false` for a coach viewer.
   */
  pendingConfirmation?: boolean;
  /** PAD-684 (attendance.confirm rule 28): "Afinal vou" state; absent on an older server. */
  comeBack?: "rejoin" | "waiting_list" | "on_waiting_list" | null;
  /** PAD-570 rule 28: the user behind `coachId`, for the chat shortcut after "Não vou". */
  coachUserId?: string | null;
}

export interface Presence {
  id: string;
  lessonInstanceId: string;
  playerId: string;

  status?: 'present' | 'absent';
  justification?: 'justified' | 'unjustified';

  /**
   * Roster membership, NOT a messaging signal: materialisation sets it for
   * every enrolled player before any notification exists (B-017). Never
   * render "reminder sent" off this — use `reminderSentAt`.
   */
  invited: boolean;
  confirmed: boolean;
  validated: boolean;
  /**
   * PAD-199: when the last reminder or invitation message actually reached
   * this player for this instance (ISO), or `null` when none ever did. Derived
   * server-side from the messages themselves (`attendance.presence` rule 1a).
   */
  reminderSentAt?: string | null;
  /**
   * PAD-271 (attendance.presence rule 7): the student's own answer, kept apart
   * from the coach's `status`. `lateCancellation` is derived server-side from
   * `response` + `respondedAt` against the cancellation deadline.
   */
  response?: 'none' | 'confirmed' | 'declined' | 'cancelled' | 'proactive_decline';
  respondedAt?: string | null;
  recordedBy?: 'student' | 'coach' | 'system' | 'import' | null;
  lateCancellation?: boolean;
  /**
   * PAD-313 (`attendance.presence` rule 9): the ONE state of this row, derived
   * server-side — `planned` | `coming` | `not_coming` | `attended` | `missed`.
   * While the coach has not validated it reports the student's intent; once
   * validated it reports the coach's record. Clients render this and never the
   * raw columns below it (`attendance.confirm` rule 25); read it through
   * `@levelup/config`'s `attendanceStateOf`, which also covers a payload served
   * before this field existed.
   */
  attendanceState?: 'planned' | 'coming' | 'not_coming' | 'attended' | 'missed';
  /**
   * PAD-288 (`attendance.confirm` rule 23): derived server-side — the student's
   * own decline, not yet validated by the coach — with the UTC instant of that
   * write. Both shells render "cancelled by the student · <when>" off these.
   */
  cancelledByStudent?: boolean;
  cancelledAt?: string | null;
  /**
   * PAD-772 (`attendance.confirm` rule 30): `availability_block` when the student declined through the
   * dialog after saving a block, else null. Read only while the row is `not_coming` and not validated.
   */
  declineSource?: string | null;
  /**
   * PAD-551 (`classes.instance-enrollment` rule 13): the player's side in this occurrence — the
   * coach's override when `sideOverride`, else their usual side — and whether the coach may still
   * change it (the server's answer: not ended, not canceled).
   */
  side?: 'left' | 'right' | 'both' | null;
  sideOverride?: boolean;
  sideEditable?: boolean;
  /**
   * PAD-672 slice 3 (`classes.instance-enrollment` rule 13a): the side a `both` player is given
   * once the class is full (frozen from its start); null for anyone else or a class not full.
   */
  assignedSide?: 'left' | 'right' | null;

  player?: Player;
}

export interface CalendarBlock {
  id: string;
  coachId: string;
  type: 'break' | 'holiday' | 'off_work' | 'personal';

  date?: string;
  startTime?: string;
  endTime?: string;

  isRecurring: boolean;
  recurrenceRule?: RecurrenceRule;

  title?: string;
  description?: string;
  /**
   * PAD-372 (classes.class-requests rule 3): the OPEN class request this block is the
   * live hold of, else null/absent. A single-occurrence or this-and-following change
   * to such a block is refused by the server (409 HOLD_OCCURRENCE_LOCKED), so the
   * shells do not offer it; the whole block may still be deleted.
   */
  requestHoldOf?: number | null;
}

// Calendar view types
/** clubs.courts (PAD-194): a club's court — a name in a display order. */
export interface Court {
  id: number;
  clubId: number;
  name: string;
  position: number;
}

/** A club or court reference as the calendar event carries it (clubs.courts rule 7). */
export interface NamedRef {
  id: number;
  name: string;
}

export interface CalendarEvent {
  /** PAD-920 (notifications.config rules 18, 20): the session's engine; absent on older servers. */
  engineVersion?: "old" | "new";
  /** PAD-920 (rule 20): the student picks own/other/both on the waiting list; false on `old`. */
  waitingListSideChoice?: boolean;
  /** clubs.courts rule 7: the class's club and court; absent on blocks. */
  club?: NamedRef | null;
  court?: NamedRef | null;
  model: string,
  originalId: number,
  id: string;
  type: 'class' | 'block';
  isRecurring: boolean;
  /** PAD-372: on a block item, the open class request it is the live hold of (see CalendarBlock). */
  requestHoldOf?: number | null;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  color?: string;
  classType?: ClassType;
  blockType?: CalendarBlockType;
  status?: ClassInstanceStatus;
  /** Spots taken: enrolled minus declined. Includes players who have not answered. */
  participantCount?: number;
  /** Of those taken spots, how many are coming or came (calendar.view rule 25). Always <= participantCount. */
  confirmedCount?: number;
  maxPlayers?: number;
  /** Coach level for this class, used for the block's level chip. */
  levelId?: string | number;
  isTemporary?: boolean;
  /**
   * PAD-130 (eligibility.open-spot-visibility rule 10): a class the student is
   * NOT in but could ask to join — visible, with room, and they are eligible.
   * Absent on the student's own classes and on every coach event.
   */
  openSpot?: boolean;
  /**
   * PAD-672 (join-requests rule 20, Q1): on an open-spot event, the student's profile side with the
   * class's coach — the side picker's default. null/absent: mandatory question.
   */
  profileSide?: PlayerSide | null;
  coachName?: string | null;
  /**
   * PAD-611 (calendar.view rule 22): what this class is to the student viewing it. Absent on a
   * coach's calendar and from a server older than PAD-611.
   */
  studentRelation?: StudentRelation;
  /**
   * PAD-664 (eligibility.open-spot-visibility rule 1a): on an offer sent to a client that declares
   * `full-classes`, whether it still has room, and how much.
   */
  state?: "open" | "full";
  spotsLeft?: number;
}

/** PAD-611 (calendar.view rule 22); `full` is PAD-664's eligible-but-full offer (rule 23). */
export type StudentRelation =
  | "enrolled"
  | "not_coming"
  | "attended"
  | "missed"
  | "invited"
  | "waiting"
  | "open_spot"
  | "full";

/**
 * PAD-358 (classes.academy-class-booking rule 9): a class in the "Marcar Aula"
 * wizard's academy step — the calendar event plus its state and what the student
 * already did about it.
 */
export interface AcademyClass extends CalendarEvent {
  state: "open" | "full";
  spotsLeft: number;
  myJoinRequest: { id: number; status: ClassJoinRequest["status"]; side?: PlayerSide | null } | null;
  onWaitingList: boolean;
}

export interface AcademyClassesResponse {
  from: string;
  to: string;
  /** The coach's open-spots toggle: false explains an empty list (rule 2). */
  openSpotsVisible: boolean;
  /** PAD-672 (join-requests rule 20, Q1): the student's profile side with this coach. */
  profileSide?: PlayerSide | null;
  classes: AcademyClass[];
}

export interface TimeSlot {
  hour: number;
  minute: number;
  label: string;
}

export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
export type MessageActionType = 'class_invitation';

export interface MessageAction {
  type: MessageActionType;
  label: string;
  referenceId?: string;
  response?: 'accepted' | 'declined';
}

export interface Message {
  id: string;
  senderId: number;
  conversationId?: string | number;
  content: string;
  timestamp: string;
  isRead: boolean;
  status?: MessageStatus;
  replyTo?: string | number | null;
  edited?: boolean;
  isDeleted?: boolean;
  /**
   * messaging.conversation-detail rule 15 (PAD-325): the class this message
   * points at (`metadata.lessonInstanceId`) was deleted. Derived by the server
   * per conversation page; absent from older servers, so treat as false.
   */
  classDeleted?: boolean;
  /**
   * messaging.messages rule 6 (PAD-492): the app wrote this message (a reminder, an
   * invitation, a notice), not a person. Absent from older servers, so treat as false.
   */
  isAutomatic?: boolean;
  /**
   * messaging.whatsapp-handoff rule 9 (PAD-972): when the coach last opened WhatsApp from this message
   * (UTC ISO), `null` when never. Served only to a coach of the conversation's student; the student and
   * every live event get no key, so keep the value last read.
   */
  whatsappOpenedAt?: string | null;
  reactions?: { emoji: string; userId: string | number }[];
  actions?: MessageAction[];
  messageType?: string;
  /**
   * attendance.confirm rule 32: on a `notification_reminder` read by its student, the same
   * `comeBack` the class payload serves for its occurrence (`ClassInstance.comeBack`); `null` for
   * the coach, other message types, or no recorded no. A live `message_created` / `message_edited`
   * leaves the key OUT (serialized for no viewer): keep the value last read; with none, the bubble
   * keeps its older behaviour (`reminderBubbleComeBack` in `@levelup/config`).
   */
  comeBack?: "rejoin" | "waiting_list" | "on_waiting_list" | null;
  metadata?: {
    notificationEventId?: number;
    lessonInstanceId?: number;
    responded?: boolean;
    response?: string;
    /**
     * notifications.invitations rule 9 (PAD-563): who gave the recorded answer. "coach" makes
     * the invite bubble read "Marcado como aceite/recusado pelo treinador". Absent on older rows
     * and on a student's own answer before PAD-563.
     */
    answeredBy?: "student" | "coach";
    /** ISO start time of the class (on reminder messages), used to gate cancel. */
    startsAt?: string;
    /**
     * ISO cancellation deadline (start - cancellationDeadlineHours) when known.
     * PAD-46: lets the reminder-bubble cancel warn about a late cancellation,
     * consistent with the calendar class-detail view. Absent on older reminders.
     */
    cancellationDeadline?: string;
    superseded?: boolean;
    /**
     * classes.class-requests rule 6 (PAD-281): every class-request message
     * names its request, the status at send time, what happened (`kind`) and
     * the slot it is about, so the proposal bubble can offer the answers.
     */
    classRequest?: {
      id: number;
      status: ClassRequestStatus;
      kind: "requested" | "proposed" | "counter_proposal" | "accepted" | "declined" | "withdrawn";
      slot?: { date: string; startTime: string; endTime: string };
    };
    /**
     * classes.join-requests rule 18 (PAD-461): the academy join-request ask
     * mirrored into the coach ↔ student conversation, status frozen at send
     * time (always `pending` on the ask itself — a decision or "spot taken"
     * reply is a separate, plain message). `lessonInstanceId` above names the
     * class it is for.
     */
    joinRequest?: {
      id: number;
      status: ClassJoinRequest["status"];
    };
    [key: string]: unknown;
  };
}

export interface Conversation {
  id: string;
  /**
   * messaging.whatsapp-handoff criterion 20 (PAD-972): more than two participants. `participantId` is only the
   * first other participant, so a group is known by this flag. Absent from older servers: treat as false.
   */
  isGroup?: boolean;
  /**
   * Null when the other participant is gone (PAD-203 / messaging.conversations
   * rule 10) — a hard-deleted user, or a conversation whose participant row was
   * lost. The conversation is still listed; the server sends no display string
   * because it has no i18n, so render `messages.deletedUser` off
   * `participantDeleted`.
   */
  participantId: string | null;
  participantName: string | null;
  participantAvatar?: string;
  /** Role of the other participant, e.g. "coach" or "player" */
  participantRole?: string | null;
  /** True when there is no other participant left to describe */
  participantDeleted?: boolean;
  /** True when the other participant is the platform assistant (one-way channel) */
  isAssistant?: boolean;
  /**
   * messaging.block-and-report rule 7 (PAD-215): false when, for the viewer, the
   * other participant is not one of their coaches, shares no club with them, and
   * the viewer has never written in this thread. Drives the unknown-sender
   * banner. Absent on list payloads and on older backends → treat as known.
   */
  isKnownContact?: boolean;

  lastMessage: string | null;
  /**
   * messaging.conversations rule 12a (PAD-639, B-547): the last message was deleted, so
   * `lastMessage` is "" and the row shows "Message deleted". Absent from older servers.
   */
  lastMessageDeleted?: boolean;
  lastMessageAt: string | null;

  unreadCount: number;
  /**
   * One page of the thread, ascending, newest last — or the whole history when
   * the request carried no `limit` (messaging.conversation-detail rule 1).
   */
  messages: Message[];
  /**
   * PAD-208. True when there are older messages behind `messages[0]`. Absent on
   * a summary row from the conversation list, which carries no thread at all.
   */
  hasMore?: boolean;
  /**
   * PAD-208. The id of the oldest loaded message — pass it back as `before` to
   * fetch the page before it. Null for an empty thread.
   */
  oldestMessageId?: string | number | null;
  /**
   * PAD-415 (messaging.conversation-detail rule 9a): the caller's earliest
   * unread message in the thread — sent by someone else, not soft-deleted,
   * `sent_at > coalesce(last_read_at, epoch)` — as it stood BEFORE this open,
   * since the client marks the thread read after loading it. `null` when
   * nothing is unread. Absent on older payloads and on list-row summaries;
   * treat as `null`. The client freezes the value from the open response —
   * marking read afterwards makes a refetch answer `null` again — so it
   * anchors the thread and drives the "Unread messages" divider for this
   * visit only.
   */
  firstUnreadMessageId?: string | number | null;
}

export type DashboardIcon =
  | "users"
  | "calendar"
  | "clipboard_check"
  | "trending_up"
  | "user_plus"
  | "check_circle"
  | "x_circle"
  | "mail";

/**
 * One "home" vocabulary for both roles (dashboard.blocks rule 3). The coach
 * gets next_class / needs_you / schedule_7d / week_pulse; the student gets
 * next_class / needs_you / schedule_7d / kpi_grid. `messages_overview` is
 * emitted for both and rendered by neither — the layout's unread badge reads
 * it. Which home a payload is comes from `DashboardDefinition.id`, never from
 * sniffing block types (rule 3b). PAD-202 removed `class_list` and `grid`.
 */
export type DashboardBlock =
  | DashboardMessagesOverviewBlock
  | DashboardKpiGridBlock
  | DashboardNextClassBlock
  | DashboardNeedsYouBlock
  | DashboardSchedule7dBlock
  | DashboardWeekPulseBlock
  | DashboardEvaluationsBlock
  | DashboardIncompletePlayersBlock
  | DashboardProfileIncompleteBlock;

/** Payload ids — the client's switch between the two homes. */
export const COACH_DASHBOARD_ID = "coach_default_v1";
export const PLAYER_DASHBOARD_ID = "player_default_v1";

/**
 * Hero: the class about to start.
 *
 * The backend omits this block entirely when nothing is scheduled — there is no
 * empty state, because the largest card on the screen saying "nothing" is the
 * flaw this redesign removes. Render nothing when it is absent.
 */
export interface DashboardNextClassBlock {
  id: string;
  type: "next_class";
  data: {
    classId: string;
    title: string;
    /** ISO date, `YYYY-MM-DD`. */
    date: string;
    /** `HH:mm`. */
    startTime: string;
    endTime: string;
    isToday: boolean;
    /**
     * PAD-792 (dashboard.blocks rule 12b): the class has started and not ended. The eyebrow reads
     * "A DECORRER · start–end" instead of "A SEGUIR · start".
     */
    inProgress: boolean;
    /** English weekday from the server; clients localise from `date`. */
    weekday: string;
    /**
     * Minutes until it starts, but only when the relative chip should show —
     * today and within two hours. `null` otherwise, so the client never has to
     * re-derive the rule.
     */
    minutesUntil: number | null;
    filled: number;
    capacity: number;
    /** Signed-up players for the avatar stack, already capped by the server. */
    players: Array<{
      id: number;
      name: string;
      initials: string;
      /** PAD-683 (rule 9a): coach dashboard only; `initials` is then of the display name. */
      nickname?: string | null;
      nicknameAsName?: boolean;
      displayName?: string;
    }>;
    href: string;
    /**
     * PAD-202 (student only): the materialised instance behind the class, or
     * `null` for a projected occurrence; and whether the student has been
     * asked to confirm and not yet answered — the switch for the Yes/No.
     */
    lessonInstanceId?: number | null;
    pendingConfirmation?: boolean;
    /** PAD-684: see `ClassInstance.comeBack`. */
    comeBack?: "rejoin" | "waiting_list" | "on_waiting_list" | null;
    /** PAD-570: the student's one state word (`planned` for a projected occurrence). */
    attendanceState?: "planned" | "coming" | "not_coming" | "attended" | "missed";
    /** PAD-570: how to decline a projected occurrence (`cancel_attendance` target). */
    declineTarget?: { model: string; originalId: string | number; date: string } | null;
    /**
     * PAD-797 (dashboard.blocks rule 12c): set only while this class is `inProgress` and others run
     * at the same time — the other running classes, in start order, one hero card each.
     */
    alsoRunning?: Array<Omit<DashboardNextClassBlock["data"], "alsoRunning">>;
  };
}

/** A class in the next 7 days that still has room. */
export interface DashboardNeedsYouEmptySeats {
  kind: "empty_seats";
  id: string;
  classTitle: string;
  seatsMissing: number;
  date: string;
  timeLabel: string;
  filled: number;
  capacity: number;
  href: string;
  /** PAD-933 (DASHBOARD-BLOCKS-58): the class's engine; absent on older servers, read as `old`. */
  engineVersion?: "old" | "new";
  /** PAD-933 (DASHBOARD-BLOCKS-58): new engine only, the class's counting invitations. */
  pendingInvites?: number;
}

/** An unread inbound message — one per conversation, most recent first. */
export interface DashboardNeedsYouReply {
  kind: "reply";
  id: string;
  personName: string;
  /** PAD-683 (rule 9a): the coach's name for a sender who is their student (coach dashboard only). */
  playerId?: number;
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  initials: string;
  preview: string;
  href: string;
}

/**
 * PAD-202: a class the student was invited to and has neither confirmed nor
 * declined. Read from `Presence` — the same rows the Invites KPI counts.
 */
export interface DashboardNeedsYouInvite {
  kind: "invite";
  id: string;
  /** The materialised instance the Yes/No answers for (respond_reminder). */
  lessonInstanceId: number;
  classTitle: string;
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  timeLabel: string;
  filled: number;
  capacity: number;
  href: string;
}

/**
 * Classes still to validate for one Presences-tab week (PAD-190 / PAD-201).
 *
 * `count` is CLASSES, derived by the same helper the Presences trigger reads,
 * so the two surfaces show one number. `weekOffset` is `0` for the current
 * week or `-1` when this week was clean and the card fell back to last week's
 * backlog; `href` opens the tab on that week.
 */
export interface DashboardNeedsYouValidation {
  kind: "validation";
  id: string;
  count: number;
  weekOffset: number;
  href: string;
}

/**
 * PAD-236: an open engine invitation — "a spot opened in {class}, want it?".
 * Answered through `respondToNotification(notificationEventId)`, exactly like
 * the chat bubble; the card exists only while the bubble is still unanswered.
 */
export interface DashboardNeedsYouVacancyInvite {
  kind: "vacancy_invite";
  id: string;
  /** The old engine's card: answered through `respondToNotification`. */
  notificationEventId?: number;
  /** PAD-920 (dashboard.blocks new-engine readings): a new-engine card, answered by this id on `/notify/respond`. */
  invitationId?: number;
  lessonInstanceId: number;
  classTitle: string;
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  timeLabel: string;
  filled: number;
  capacity: number;
  href: string;
}

/**
 * PAD-236: an un-answered waiting-list offer — "that spot was taken, join the
 * list?". Answered through `respondToWaitingList(lessonInstanceId)`.
 */
export interface DashboardNeedsYouWaitingListOffer {
  kind: "waiting_list_offer";
  id: string;
  lessonInstanceId: number;
  classTitle: string;
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  timeLabel: string;
  filled: number;
  capacity: number;
  href: string;
}

export type DashboardNeedsYouItem =
  | import("./engine").DashboardNeedsYouEngineAlert
  | DashboardNeedsYouEmptySeats
  | DashboardNeedsYouInvite
  | DashboardNeedsYouVacancyInvite
  | DashboardNeedsYouWaitingListOffer
  | DashboardNeedsYouReply
  | DashboardNeedsYouValidation;

/**
 * The queue. Every item carries its own resolution, so the list can reach zero —
 * which is the point of a queue, and what a bare counter could never do. Server
 * order is fixed: empty seats (soonest first), then replies, then validation.
 */
export interface DashboardNeedsYouBlock {
  id: string;
  type: "needs_you";
  data: {
    count: number;
    items: DashboardNeedsYouItem[];
  };
}

export interface DashboardSchedule7dBlock {
  id: string;
  type: "schedule_7d";
  data: {
    /** Every class in the window, not just the rows shipped below. */
    totalCount: number;
    items: Array<{
      id: string;
      title: string;
      date: string;
      /** English weekday from the server; clients localise from `date`. */
      weekday: string;
      dayOfMonth: number;
      timeLabel: string;
      filled: number;
      capacity: number;
      href: string;
      /**
       * PAD-792 (rule 12b): the class has started. The row shows no seats badge and no Convidar,
       * and the server sends no `inviteHref` for it.
       */
      inProgress: boolean;
      /** PAD-425: coach rows only, the class with Notificar/Convidar open (the empty-seats link). */
      inviteHref?: string;
      /** PAD-933 (DASHBOARD-BLOCKS-61): the class's engine; absent on older servers, read as `old`. */
      engineVersion?: "old" | "new";
      /** PAD-202 (student only) — see `DashboardNextClassBlock`. */
      lessonInstanceId?: number | null;
      pendingConfirmation?: boolean;
      /** PAD-684: see `ClassInstance.comeBack`. */
      comeBack?: "rejoin" | "waiting_list" | "on_waiting_list" | null;
      /** PAD-570 — see `DashboardNextClassBlock`. */
      attendanceState?: "planned" | "coming" | "not_coming" | "attended" | "missed";
      declineTarget?: { model: string; originalId: string | number; date: string } | null;
    }>;
    calendarHref: string;
  };
}

/**
 * Two metrics, each with a denominator. Never add a third — this block informs
 * without prompting, which is exactly why it sits last.
 */
export interface DashboardWeekPulseBlock {
  id: string;
  type: "week_pulse";
  data: {
    seatsFilled: {
      pct: number;
      filled: number;
      total: number;
      /** `null` when there is no prior week to compare — omit, never "+0%". */
      deltaPct: number | null;
      /** Seven daily fill percentages, oldest first. Desktop only. */
      trend: number[];
    };
    players: {
      active: number;
      total: number;
      idle: number;
    };
  };
}

export interface DashboardDefinition {
  id: string;
  title: string;
  blocks: DashboardBlock[];
}

export interface DashboardMessagesOverviewBlock {
  id: string;
  type: "messages_overview";
  data: {
    unreadMessages: number;
    conversationsToReply: number;
    latest?: {
      sender: string;
      preview: string;
    };
    href: string;
  };
}

export interface DashboardKpiGridBlock {
  id: string;
  type: "kpi_grid";
  data: {
    items: Array<{
      label: string;
      value: number | string;
      prefix?: string;
      icon: DashboardIcon;
      /**
       * PAD-202: the denominator that gives the number meaning — for
       * Attended/Missed, all recorded lessons. Absent on KPIs whose context is
       * fixed copy ("next 30 days", "to confirm").
       */
      total?: number;
      /**
       * Optional: only set when a matching frontend route exists. Items without
       * an href render as non-interactive cards (PAD-76 — a missing page must
       * not send the user to the 404 route).
       */
      href?: string;
    }>;
  };
}

// ── Notification engine types ──────────────────────────────────────────────

// ── Timing types ───────────────────────────────────────────────────────────

export interface TimingHoursBefore {
  type: "hours_before";
  value: number;
}

export interface TimingDaysBeforeAtTime {
  type: "days_before_at_time";
  days: number;
  time: string; // "HH:MM"
}

export type ReminderTiming = TimingHoursBefore | TimingDaysBeforeAtTime;

// ── Reminder config ────────────────────────────────────────────────────────

export interface ReminderConfig {
  firstReminder: ReminderTiming;
  reminderCount: number;
  hoursBetweenReminders: number;
  invitationStart: ReminderTiming;
}

// ── Invitation groups (replaces rounds + priority criteria) ────────────────

export interface GroupRule {
  attribute: string;
  operation: string;
  value?: string | number;
}

export interface InvitationGroup {
  id: string;
  rules: GroupRule[];
}

// ── Tiebreakers (replaces PriorityCriterion) ───────────────────────────────

export interface Tiebreaker {
  id: string;
  label: string;
  enabled: boolean;
}

// ── Restrictions (modified) ────────────────────────────────────────────────

export interface NotificationRestrictions {
  maxSimultaneous: { enabled: boolean; value: number };
  maxTotal: { enabled: boolean; value: number };
  maxInactiveTime: { enabled: boolean; value: number };
  minTimeBeforeClass: { enabled: boolean; value: number };
  maxInvitesPerStudentPerDay: { enabled: boolean; value: number };
  /** PAD-451 (notifications.config rule 6a): the coach's window, "HH:00"/"HH:30", club-local. A
   * server from before PAD-451 omits start/end; read them through quietWindowOf (@levelup/config). */
  quietHours: { enabled: boolean; start?: string; end?: string };
  excludedPlayers: { enabled: boolean; playerIds: string[] };
  /** PAD-132: reads `users.status` (account activation), never payment — labelled "Exclude inactive accounts"; id kept. */
  excludeUnpaidSubscription: { enabled: boolean };
  /** PAD-523 (notifications.config rule 6e): skip a student who already holds a spot in another class that
   * club-local day. On by default (PAD-685, rule 6e). Both settings sections fill it in (on) when a server from before PAD-523 omits it. */
  noSameDayClass: { enabled: boolean };
  // Plain scalar (hours before class start). Cancellations after this window are
  // still allowed but flagged as "late cancellations". Backend key:
  // restrictions.cancellationDeadlineHours (default 24). See PAD-45 / PAD-43.
  cancellationDeadlineHours: number;
}

export interface NotificationGroup {
  id: string;
  label: string;
  enabled: boolean;
}

export interface StudentGroupPlayer {
  id: string;
  name: string;
  levelCode: string | null;
  levelId: string | null;
  /** PAD-497: said "no" to an invitation for this class; the coach may still invite them. Absent from older servers. */
  declinedThisClass?: boolean;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; absent from older servers. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
}

export interface StudentGroup {
  id: string;
  label: string;
  players: StudentGroupPlayer[];
}

// ── Message templates (expanded) ───────────────────────────────────────────

export interface MessageTemplates {
  invite: string;
  confirm: string;
  decline: string;
  spot_filled: string;
  reminder: string;
  reminder_followup: string;
  reminder_confirmed: string;
  reminder_declined: string;
  waiting_list_offer: string;
  /** PAD-940 (rule 28): the confirmation after a yes to the offer. Optional: the server always sends it. */
  waiting_list_confirm?: string;
  /** PAD-446: the waiting list is asked first (replaces `waiting_list_placed`). */
  waiting_list_invite: string;
  /** PAD-330 / PAD-489: the coach put the student in a class. Optional: older configs lack them
   *  and the server falls back to its defaults. */
  added_to_class?: string;
  added_to_class_coming?: string;
  /** PAD-920 (notifications.message-templates N1): the new engine's keys. Optional: older configs lack them. */
  waiting_list_added?: string;
  side_moved?: string;
  /** PAD-928 (notifications.message-templates rule 24): the coach took the student off one date, or off a
   *  recurring class. Optional: older configs lack them and the server falls back to its defaults. */
  removed_from_class?: string;
  removed_from_series?: string;
  /** PAD-840 (rule 26): the coach cancelled a class. Optional, like the two above. */
  class_cancelled?: string;
}

// ── Main config (updated) ──────────────────────────────────────────────────

export type InvitationMode = "automatic" | "semi_automatic";

export interface NotificationConfig {
  autoNotifyEnabled: boolean;
  /** PAD-920 (notifications.config rules 18, 20): which engine runs this coach; absent on older servers. */
  engineVersion?: import("./engine").EngineVersion;
  /** PAD-920 (notifications.config rule 20): the new engine's own settings. */
  engine?: import("./engine").EngineConfig;
  invitationMode?: InvitationMode;
  /**
   * PAD-672 slice 2 (notifications.config rule 3a): accept an eligible student's join request the
   * moment it is made. Off by default; the server refuses it (400) in `semi_automatic` mode.
   */
  autoAcceptJoinRequests?: boolean;
  reminderTiming: ReminderConfig;
  invitationGroups: InvitationGroup[];
  tiebreakers: Tiebreaker[];
  restrictions: NotificationRestrictions;
  notificationGroups: NotificationGroup[];
  messageTemplates: MessageTemplates;
  /**
   * PAD-128 — the coach's standard eligibility bar (the minimum a student must
   * meet to join a class at all), or `null` when no bar is defined.
   *
   * `null` and `[]` both mean "everyone is eligible"; they are NOT the same as
   * a defined-but-unsatisfiable bar, which admits nobody. Never default this to
   * a rule set on the client either — the backend deliberately sends `null`
   * through so the two states stay distinguishable.
   *
   * Reuses `GroupRule`, but with a narrower vocabulary: level operations are
   * anchored to the class (`same_as_class`, `within_n_of_class`, …) rather than
   * to a vacancy, and only level and absence attributes are valid.
   */
  eligibilityRules?: GroupRule[] | null;
  /** PAD-130: the coach standard of "advertise empty spots to eligible students". */
  openSpotsVisible?: boolean;
  /**
   * PAD-433 / B-168 (notifications.config rule 14a): `{playerId: name}` for the excluded
   * players that are still the coach's own. Read-only — GET carries it, POST ignores it.
   */
  excludedPlayerNames?: Record<string, string>;
}

// ── Replacement approval (semi-automatic mode) ─────────────────────────────

export type ApprovalAction = "yes_now" | "yes_at_window" | "dismiss";

export type ApprovalVacancyResult =
  | "approved_now"
  | "approved_at_window"
  | "dismissed"
  | "stale";

export interface ApprovalQueuePlayer {
  /** Player id as serialized by the backend (string) */
  id: string;
  name: string;
  levelCode?: string | null;
  levelId?: string | null;
  roundNumber?: number;
  groupIndex?: number;
  groupLabel?: string;
  /** PAD-446: a waiting-list student, asked first (round 0). */
  fromWaitingList?: boolean;
}

// ---------------------------------------------------------------------------
// PAD-196 — notifications.invite-simulation ("Understand invites" tutorial)
// ---------------------------------------------------------------------------

/**
 * One failed rule, exactly as the backend's shared evaluator records it
 * (PAD-133, eligibility.enforcement rule 7a). `ladder_distance` is signed:
 * negative = the student is STRONGER than the class. `reason` names the
 * fail-closed cases where `actual`/`threshold` cannot be meaningful.
 */
export interface EligibilityFailure {
  attribute: string;
  operation: string;
  actual: string | number | boolean | null;
  threshold: string | number | boolean | null;
  ladder_distance: number | null;
  reason: string | null;
}

/** One failing student from `POST /app/notify/eligibility_check` (PAD-150). */
export interface EligibilityCheckEntry {
  playerId: number;
  name: string | null;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; absent from older servers. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  failures: EligibilityFailure[];
}

export interface EligibilityCheckResult {
  /** Only the students who FAIL — empty means no confirmation is needed. */
  ineligible: EligibilityCheckEntry[];
  /** classes.instance-enrollment rule 16 (PAD-965): students whose side has no open place. */
  sideAsk: SideAskEntry[];
}

/** One student whose side has no open place in a session (rule 16). */
export interface SideAskEntry {
  playerId: number;
  playerSides: Array<"left" | "right">;
  openSides: Array<"left" | "right">;
}

/**
 * One (student, class) pair a newly-saved bar would exclude
 * (`eligibility.enforcement` rule 9a). Rides on the config save response.
 */
export interface EligibilityImpactEntry {
  playerId: number;
  name: string | null;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; absent from older servers. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  instanceId: number;
  classTitle: string | null;
  /** Naive-UTC ISO start of the class. */
  startDatetime: string | null;
  failures: EligibilityFailure[];
}

export interface EligibilityImpact {
  affected: EligibilityImpactEntry[];
}

export type InviteSimulationGateCode =
  | "auto_notify_disabled"
  | "class_notifications_disabled"
  | "class_over"
  | "invitation_window"
  | "quiet_hours"
  | "min_time_before_class"
  | "max_total_reached"
  // PAD-920 (invite-simulation N4): the new engine's dry run.
  | "last_invite_before"
  | "class_auto_invites_off";

export interface InviteSimulationGate {
  code: InviteSimulationGateCode;
  blocked: boolean;
  enabled?: boolean;
  /** invitation_window: naive-UTC ISO instant the window opens */
  opensAt?: string | null;
  /** quiet_hours: club-local wall clock ("07:00") */
  until?: string;
  /** quiet_hours: naive-UTC ISO instant the window ends, when blocked */
  untilAt?: string | null;
  /** min_time_before_class */
  minutes?: number | null;
  /** max_total_reached */
  sent?: number;
  limit?: number | null;
}

export interface InviteSimulationSpot {
  side: PlayerSide | null;
  levelId: string | null;
  levelCode: string | null;
  levelSource: "player" | "class" | "none";
  /** notifications.invite-simulation rule 9 (PAD-565): the numbers rule 2c used to pick `side`
   *  (players going minus the departing player, plus the class's other open freed spots;
   *  never-filled spots are not counted); `chosen` equals `side`. `null` when the coach's roster
   *  has no left/right player. A tutorial shows these, never a recount. */
  sideCounts: {
    left: number;
    right: number;
    leaverSide: PlayerSide | null;
    chosen: PlayerSide | null;
    /** PAD-825: the two parts of left/right — who is going (without the leaver) and the open spots
     * on their reserved side. Absent from a server before PAD-825. */
    going?: { left: number; right: number };
    open?: { left: number; right: number };
  } | null;
}

export type InviteSendStatus = "first_batch" | "queued" | "daily_quota";

export type InviteSimulationPriority =
  | { id: "level"; ladderDistance: number | null; levelCode: string | null }
  /** PAD-505: `owed` is the classes owed (justified absences minus make-ups taken), the value the
   * engine sorts on. A server from before PAD-505 sends only `rate`. */
  | { id: "justified_misses"; owed?: number; rate: number }
  | { id: "attendance"; rate: number }
  | { id: "playing_side"; match: "exact" | "both" | "other"; side: PlayerSide | null }
  | { id: "subscription_status"; active: boolean };

export interface InviteSimulationCandidate {
  playerId: string;
  name: string | null;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; `name` stays real. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  levelCode: string | null;
  levelId: string | null;
  side: PlayerSide | null;
  /** 1-based, within the round */
  rank: number;
  /** The coach's ENABLED priority criteria, in configured order */
  priority: InviteSimulationPriority[];
  sendStatus: InviteSendStatus;
}

export interface InviteSimulationRule {
  attribute: string;
  operation: string;
  value: string | number | null;
}

export interface InviteSimulationRound {
  number: number;
  /** PAD-279: only invitation groups exist; the legacy rounds are gone. */
  kind: "group";
  label: string;
  /** Empty = everyone eligible */
  rules: InviteSimulationRule[];
  candidates: InviteSimulationCandidate[];
}

export interface InviteSimulationWaitingListEntry {
  playerId: string;
  name: string | null;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; `name` stays real. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  standing: boolean;
  /** naive-UTC ISO instant the student joined the list (a standing entry's creation time) */
  joinedAt: string | null;
}

export interface InviteSimulation {
  /** naive-UTC ISO instant the answer was evaluated at */
  evaluatedAt: string;
  approvalRequired: boolean;
  gates: InviteSimulationGate[];
  /** Always null since PAD-446 (nobody is placed); kept because older builds read it. */
  waitingListPlacement: { playerId: string; name: string | null; standing: boolean } | null;
  /**
   * PAD-446 (notifications.invite-simulation rule 8): group 0, the class's waiting-list students
   * the engine would ask first, in its order. Absent from servers older than PAD-446.
   */
  waitingList?: InviteSimulationWaitingListEntry[];
  spot: InviteSimulationSpot;
  rounds: InviteSimulationRound[];
  /** PAD-920 (invite-simulation N2): a new-engine session's answer, per open spot type. */
  engine?: "new";
  spotTypes?: import("./engine").EngineSpotType[];
}

export type InviteExplainStage =
  | "departing_player"
  | "already_enrolled"
  | "declined_this_class"
  | "already_invited"
  | "offered_another_spot"
  | "eligibility"
  | "excluded_by_coach"
  | "inactive_account"
  | "has_class_same_day"
  | "pending_invite_same_day"
  | "unavailable"
  | "auto_invites_off"
  | "no_round_matched"
  | "invited";

export interface InviteExplain {
  /** PAD-920 (invite-simulation N5): a new-engine session's explain, one entry per open spot type. */
  engine?: "new";
  entries?: Array<import("./engine").EngineSpotTypeKey & { stage: string; tier: number | null; reasons?: import("./engine").EngineNotInPoolReason[] }>;
  playerId: string;
  name: string | null;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; `name` stays real. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  stage: InviteExplainStage;
  details: {
    roundNumber?: number;
    rank?: number;
    sendStatus?: InviteSendStatus;
    failures?: EligibilityFailure[];
    rounds?: { number: number; failures: EligibilityFailure[] }[];
  };
}

/** The class is addressed exactly as `eligibility_check` addresses it. */
export interface InviteSimulationRequest {
  model: string;
  originalId: number | string;
  date: string | null;
  departingPlayerId: string | number;
}

export interface ApprovalVacancyInfo {
  vacancyId: number;
  /** null for a spot the class never filled (PAD-574: an open spot, not a decline). */
  declinedPlayerId: number | null;
  declinedPlayerName: string | null;
  /** PAD-574 (semi-auto-approval rule 4): true for a never-filled spot. Absent on older payloads: read `declinedPlayerId == null`. */
  openSpot?: boolean;
  /** PAD-574: the side the spot asks for first (rule 7a's group label). */
  side?: PlayerSide | null;
  queue: ApprovalQueuePlayer[];
  /**
   * PAD-661 (semi-auto-approval rule 4b): why the queue is empty — the roster counted by the first
   * engine stage that dropped each student, in engine order. Present only when `queue` is empty;
   * absent on older payloads.
   */
  emptyQueueReasons?: ApprovalEmptyQueueReason[];
  waitingListPlayerId?: number;
  waitingListPlayerName?: string;
  /**
   * PAD-765 (semi-auto-approval rule 11): set on the Assistant message when the spot filled or
   * expired before the coach decided. The cards count it as stale; absent while it still asks.
   */
  resolved?: "filled" | "expired";
}

/** PAD-661: one line of "why nobody is suggested"; `stage` is a `CANDIDATE_STAGES` key. */
export interface ApprovalEmptyQueueReason {
  stage: string;
  count: number;
}

/** PAD-545 / PAD-542 (semi-auto-approval rule 12): a class's suggestion state for its coach. */
export interface ApprovalSuggestionState {
  state: "pending" | "dismissed" | "none";
  /** The first of `bundles`; older servers send only this one (the newest). */
  bundle?: ApprovalBundle;
  /**
   * PAD-765 (rule 12): every pending bundle of the class, oldest spot first, each listing only its
   * spots still open and pending, with the queue computed when read. Read via `suggestionBundles`.
   */
  bundles?: ApprovalBundle[];
  /** The coach's engine is semi-automatic: the class view shows "preparing suggestions" then. */
  semiAutomatic?: boolean;
}

export interface ApprovalBundle {
  bundleId: string;
  lessonInstanceId: number;
  /** ISO datetime when the invitation window opens; null if already open/unknown */
  windowOpenAt: string | null;
  responded: boolean;
  response?: ApprovalAction;
  vacancies: ApprovalVacancyInfo[];
}

export interface StandingWaitingListEntry {
  id: number;
  playerId: number;
  playerName: string | null;
  creditsUsed: number;
  /** PAD-560 (waiting-list rules 19, 19a): null is no credit limit. */
  creditsTotal: number | null;
  /** PAD-560 (rule 19): the entry covers its whole series; false is a dated window. */
  wholeSeries?: boolean;
  expiresAt: string;
  /** PAD-507: the date the entry runs to, inclusive (club calendar). */
  expiresOn: string | null;
  createdAt: string;
  activeClassCount: number;
  /** PAD-547 (waiting-list rule 19): set when the entry is scoped to one series. */
  lessonId?: number | null;
  lessonTitle?: string | null;
  /** PAD-672 (waiting-list rule 4e, Q4): the side the entry is asked for; null/absent: any. */
  side?: PlayerSide | null;
}

/** PAD-547 (waiting-list rule 20): where a class's waiting-list row came from. */
export type WaitingListOrigin = "standing" | "student" | "coach";

/** PAD-547: one row of a class's waiting list, in the order the engine asks them. */
export interface CoachClassWaitingListRow {
  id: number;
  playerId: number;
  playerName: string | null;
  joinedAt: string | null;
  origin: WaitingListOrigin;
  standingEntryId: number | null;
  seriesScoped: boolean;
  /**
   * PAD-560 (notifications.waiting-list rule 20): how long the student is on this list —
   * `occurrence` (this class only), `series` (the whole series), `period` (a window: written once
   * the scope change lands), `standing` (a coach-wide standing entry, managed in Settings).
   */
  scope: WaitingListScope;
  /** The standing entry's end date (club day, inclusive, `YYYY-MM-DD`); null for `occurrence`. */
  expiresOn: string | null;
  /** PAD-803 (rule 18a): the side the row waits for; null for one stored before it (any spot). */
  side?: PlayerSide | null;
}

export type WaitingListScope = 'occurrence' | 'series' | 'period' | 'standing';

/**
 * PAD-560 (notifications.waiting-list rules 18, 19, 19a, 22): what the coach asks for a row —
 * this class only; the whole series (asks nothing more); a period of `classes` upcoming
 * occurrences OR until `expiresOn` (exactly one).
 */
export type ClassWaitingListScopeRequest =
  | { scope: 'occurrence' }
  | { scope: 'series' }
  | { scope: 'period'; classes: number }
  | { scope: 'period'; expiresOn: string };

export interface NotificationEventItem {
  id: string;
  type: 'manual' | 'auto';
  roundNumber: number;
  status: 'sent' | 'confirmed' | 'expired' | 'queued';
  createdAt: string;
  lessonInstance: { id: string; title: string | null; startDatetime: string | null };
  player: { id: string; name: string | null };
}

export type Phase =
  | "idle"
  | "selecting"
  | "uploading"
  | "processing"
  | "analyzing"
  | "validating"
  | "done";

export interface ThinkingLine {
  text: string;
  done: boolean;
}

export interface ImportTableRow {
  id: string;
  cells: Record<string, string>;
  selected: boolean;
}
export interface ImportTable {
  name: string;
  icon: string;
  columns: string[];
  rows: ImportTableRow[];
  allSelected: boolean;
  expanded: boolean;
}

// ── Attendance history (PAD-114) ────────────────────────────────────────────
// Payload of `GET /app/attendance_history` — the "Presenças" page. The server
// picks the bucket size when the client does not pin one and always echoes the
// one it used, so the chart labels its axis from the response rather than
// re-deriving the rule (spec `attendance.history` rule 4).

export type AttendanceGranularity = "day" | "month" | "year";

export interface AttendanceBucket {
  /** ISO date of the period start (day, first of month, or first of year). */
  start: string;
  count: number;
}

export interface AttendanceSession {
  lessonInstanceId: number;
  /** Calendar event id for this occurrence, always `lessoninstance-<id>`. */
  calendarEventId: string;
  title: string;
  /** ISO datetime (naive UTC) of the class start. */
  startDatetime: string;
  /** `YYYY-MM-DD` of the class. */
  date: string;
  color?: string | null;
  /** Calendar deep link — `dashboard.navigation` rule 8. */
  href: string;
}

export interface AttendanceHistory {
  playerId: number;
  playerName?: string | null;
  from: string;
  to: string;
  granularity: AttendanceGranularity;
  total: number;
  buckets: AttendanceBucket[];
  sessions: AttendanceSession[];
}

// ── Absence history (PAD-141) ───────────────────────────────────────────────
// Payload of `GET /app/absence_history` — the "Faltas" page. Deliberately the
// same shape as the attendance history: the two endpoints share one backend
// code path and differ only in which `Presence.status` they select, so modelling
// them as one shape keeps that guarantee visible in the types.
//
// The only addition is `justification` on each session. It labels a row
// justified/unjustified; it never filters the set, because the dashboard
// "Missed" KPI counts absences regardless of justification and the page must
// agree with the card that links to it (spec `attendance.absences` rule 3).

// `AbsenceJustification` is already declared at the top of this file; PAD-141
// re-declared it here, which is a TS2300 duplicate-identifier error. `vite
// build` strips types without checking them, so it shipped. Removed rather than
// renamed — the original is the one every other consumer imports.

export interface AbsenceSession extends AttendanceSession {
  /** Null when the coach recorded the absence without classifying it. */
  justification?: AbsenceJustification | null;
}

export interface AbsenceHistory extends Omit<AttendanceHistory, "sessions"> {
  sessions: AbsenceSession[];
}

/* ------------------------------------------------------------------ */
/* PAD-140 — the coach-facing Presences tab                            */
/* ------------------------------------------------------------------ */

/** One roster player's aggregates over the selected window. */
export interface PresencePlayerStats {
  playerId: number;
  name: string;
  /** PAD-683 (players.nickname rule 9a): the asking coach's own nickname keys; `name` stays real. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  /** Classes attended (`status === "present"`). Equals private + academy. */
  total: number;
  private: number;
  academy: number;
  justified: number;
  unjustified: number;
  /**
   * Guest appearances — classes the player was invited into without being
   * enrolled in the parent lesson. NOT derived from `Presence.invited`, which
   * is true for every enrolled player and so identifies nobody.
   */
  invitesReceived: number;
  /** Of those, the ones they actually turned up to. */
  invitesJoined: number;
  /**
   * PAD-837 (attendance.validation rule 17d): the hours twins, in whole minutes, of `total`,
   * `justified` and `invitesJoined`, over the same rows. Each class adds its occurrence's
   * length as `{duration}` renders it; the shells format, they never add durations themselves.
   */
  presenceMinutes: number;
  justifiedMinutes: number;
  guestPresenceMinutes: number;
  /**
   * PAD-837 (rule 17d): `guestPresenceMinutes − justifiedMinutes`, signed, computed on the
   * server. Unexcused absences never move it. Optional on the type only so older fixtures and
   * payloads still type-check; the server always sends it and the shells read a missing value as 0.
   */
  balanceMinutes?: number;
}

export interface PresenceStatsTotals {
  presences: number;
  activePlayers: number;
  private: number;
  academy: number;
  /** Whole percent, already guarded against an empty window server-side. */
  academyShare: number;
  guestAttendances: number;
  justified: number;
  unjustified: number;
}

export interface PresenceStats {
  from: string;
  to: string;
  players: PresencePlayerStats[];
  totals: PresenceStatsTotals;
}

export interface PresenceTrend {
  from: string;
  to: string;
  granularity: AttendanceGranularity;
  total: number;
  buckets: AttendanceBucket[];
}

/** How a player answered before the class ran. */
export type PresenceResponse = 'confirmed' | 'declined' | 'none';

export interface PendingValidationPlayer {
  presenceId: number;
  playerId: number;
  name: string;
  /** PAD-683 (rule 9a): the asking coach's nickname keys; `name` stays real. */
  nickname?: string | null;
  nicknameAsName?: boolean;
  displayName?: string;
  /**
   * PAD-313 (`attendance.validation` rule 20): the ONE state this row is in,
   * the same field and the same computation the class-detail presence carries,
   * so the two surfaces cannot disagree about the same student. Rendered through
   * `@levelup/config`'s `attendanceStateOf`.
   */
  attendanceState?: 'planned' | 'coming' | 'not_coming' | 'attended' | 'missed';
  /** How the student answered. Kept for the rule-6 prefill, never rendered as the state. */
  response: PresenceResponse;
  status: PresenceStatus | null;
  justification: AbsenceJustification | null;
  validated: boolean;
  lateCancellation: boolean;
  guest: boolean;
}

export interface PendingValidationClass {
  lessonInstanceId: number;
  calendarEventId: string;
  title: string;
  type: 'academy' | 'private' | null;
  color?: string | null;
  startDatetime: string;
  /** Same wall-clock digits as `startDatetime` (attendance.validation rule 15); null when the class has no end. */
  endDatetime?: string | null;
  date: string;
  players: PendingValidationPlayer[];
  /** How many players never answered — the only thing that blocks validating. */
  unanswered: number;
  ready: boolean;
}

export interface PendingValidation {
  from: string;
  to: string;
  pending: PendingValidationClass[];
  validated: PendingValidationClass[];
  pendingCount: number;
}

/**
 * `GET /class_instances/pending_validation/count` — `attendance.validation` rule 18 (PAD-539):
 * `pendingCount` is the window's count (the week the tab shows); `pendingTotal` is the coach's
 * whole backlog, the number the badge and the dashboard card show.
 */
export interface PendingValidationCount {
  from: string;
  to: string;
  pendingCount: number;
  pendingTotal: number;
}

/**
 * `GET /class_instances/pending_validation/badge` — `attendance.validation` rule 23 (PAD-443;
 * PAD-539): the dashboard validation item's number — the whole backlog, landing on the most recent
 * week with something pending; 0 when nothing is — shown on the Presences badge of both shells.
 */
export interface PendingValidationBadge {
  count: number;
  weekOffset: number;
  href: string;
}

// ── PAD-402 evaluation sharing ──

/** `evaluations.sharing` rule 2. */
export type EvaluationShareEvolution = "last" | "6m" | "1y" | "none";

/** `evaluations.sharing` rule 3: names and numbers only — a player is never sent a competency id. */
export interface EvaluationCardRating {
  name: string;
  key: string | null;
  score: number;
  scaleMin: number;
  scaleMax: number;
}

/** `evaluations.sharing` rule 3: one line per chosen competency, over the chosen period. */
export interface EvaluationCardEvolutionLine {
  name: string;
  key: string | null;
  delta: number;
}

/**
 * `evaluations.sharing` rule 3 — the shape `build_card` (evaluation_share_service.py)
 * returns, used unchanged by the coach's preview, the stored share and the player's
 * read (`evaluations.student-view` rule 6: one card component, one shape).
 */
export interface EvaluationCard {
  recordId: number;
  coachName: string | null;
  evaluatedOn: string;
  className: string | null;
  /** `null` on a preview (never shared); the instant it was shared once stored. */
  sharedAt: string | null;
  ratings: EvaluationCardRating[];
  evolution: EvaluationCardEvolutionLine[];
  evolutionPeriod: EvaluationShareEvolution;
  note: string | null;
}

/** The body of `POST .../share_preview` and `POST .../share` (rules 3, 7, 11): every key required. */
export interface EvaluationShareInput {
  categoryIds: number[];
  evolution: EvaluationShareEvolution;
  includeNote: boolean;
}

/**
 * `evaluations.student-view` rules 4-5: the newest 3 shared cards on the student
 * dashboard, gated server-side by the `evaluations` capability token and omitted
 * entirely (never present, never empty) when the player has no shared card.
 */
export interface DashboardEvaluationsBlock {
  id: string;
  type: "evaluations";
  data: {
    cards: EvaluationCard[];
    href: string;
  };
}

/** dashboard.profile-completeness: what a coach-student link lacks. */
export type ProfileMissing = "level" | "side";

/**
 * dashboard.profile-completeness rule 3 (PAD-486): the coach's students whose link has no
 * level or no side. Omitted entirely when there is none. A top-level block, so old builds
 * (which skip unknown top-level types) are unaffected.
 */
export interface DashboardIncompletePlayersBlock {
  id: string;
  type: "incomplete_players";
  data: {
    count: number;
    missingLevel: number;
    missingSide: number;
    players: {
      playerId: number;
      name: string;
      /** PAD-683 (rule 9a): the coach's own nickname keys; `name` stays real. */
      nickname?: string | null;
      nicknameAsName?: boolean;
      displayName?: string;
      missing: ProfileMissing[];
      href: string;
    }[];
    seeAllHref: string;
  };
}

/**
 * dashboard.profile-completeness rule 4 (PAD-490): the student's coaches whose link to them is
 * incomplete. Omitted entirely when there is none.
 */
export interface DashboardProfileIncompleteBlock {
  id: string;
  type: "profile_incomplete";
  data: {
    coaches: {
      coachId: number;
      coachName: string;
      missing: ProfileMissing[];
      remindedToday: boolean;
      /** False for a blocked pair (either way): the card explains, but offers no button. */
      canRemind?: boolean;
    }[];
  };
}

// ── PAD-404 (evaluations.reminders): the evaluation reminder setting ──
export type EvaluationReminder = "never" | "monthly" | "every_n_classes";

/** `GET/PUT /app/evaluation_settings`. `everyN` is present only for `every_n_classes`. */
/** evaluations.scale rule 1 (PAD-423): the coach's evaluation scale, 1 to `scaleMax`. 5 by default. */
export type EvaluationScaleMax = 5 | 10 | 20 | 100;

export interface EvaluationScale {
  scaleMax: EvaluationScaleMax;
}

export interface EvaluationSettings {
  reminder: EvaluationReminder;
  everyN?: number;
}

/**
 * `GET /class_instance/clone_template` — `classes.clone` (PAD-524): the new-class form's prefill for
 * "Clonar aula", shaped as POST /add_class takes it minus the times. The start is the coach's to
 * pick; `durationMinutes` sets the end from it.
 */
export interface CloneTemplate {
  name: string;
  classType: "academy" | "private";
  levelId: string | null;
  maxPlayers: number;
  color: string | null;
  courtId: number | null;
  date: string;
  durationMinutes: number;
  notificationsEnabled: boolean;
  eligibilityRules: GroupRule[] | null;
  openSpotsVisible: boolean | null;
  autoInvites: boolean | null;
  isRecurring: boolean;
  recurrenceRule: { frequency: string; daysOfWeek: number[] } | null;
  recursUntilSeasonEnd: boolean;
  endDate: string | null;
  playerIds: string[];
}

/** training.lesson-planning rule 10: one planned exercise as a class's payload carries it. */
export interface PlannedExercise {
  id: string;
  name: string;
  type: string;
  customType: string | null;
  difficulty: number;
}
