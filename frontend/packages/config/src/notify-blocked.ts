/**
 * Splitting the notify/reminder `blocked` list by CAUSE (PAD-170 C6).
 *
 * `POST /app/notify/manual` and `/app/notify/send_reminders` both answer with
 * `{ sent, blocked }`, and a student lands in `blocked` for two unrelated
 * reasons that the coach must be told apart:
 *
 *  - `unavailable` (PAD-107) — they marked themselves unavailable for that slot.
 *  - `preference`  (PAD-112) — they turned invitations off altogether, and
 *    `reason` may carry their own words.
 *  - `already_invited` (PAD-620, manual notify only) — they already hold a live
 *    invitation for that class, so no second one was sent.
 *  - `already_confirmed`, `not_coming`, `reminder_limit` (engine plan item #16,
 *    `send_reminders` on a new-engine class, class-reminders-manual rules 6-7) —
 *    the student answered (or the coach marked them present), is not coming (or
 *    was marked absent), or was already asked the maximum number of times.
 *
 * Split on `cause`, NEVER on `reason` being empty: a student can block
 * notifications without giving a reason, and treating them as "unavailable"
 * tells the coach the wrong story about why the count came up short.
 *
 * Web derived this inline in two components (`ManualNotificationModal` and
 * `ClassDetailSheet`) and iOS did not derive it at all — the phone reported
 * "sent to N" with no hint that anyone was skipped. Sharing it here is what
 * stops the third copy from drifting.
 */

/** The little a blocked-student row has to expose to be classified. */
export interface BlockedLike {
  playerId?: string | number;
  name?: string | null;
  /** Absent, or unknown to the client: the neutral `other` group (NM4). */
  cause?: string | null;
  /** `preference` only: the student's own free-text reason, when they gave one. */
  reason?: string | null;
}

export interface BlockedByCause<T> {
  /** PAD-107: unavailable for this slot (cause `unavailable` only). */
  unavailable: T[];
  /** PAD-112: opted out of invitations entirely. */
  optedOut: T[];
  /** PAD-620: already holding a live invitation for the class; not invited twice. */
  alreadyInvited: T[];
  /** Engine #16: answered, or marked present by the coach; not reminded. */
  alreadyConfirmed: T[];
  /** Engine #16: said they are not coming, or marked absent by the coach. */
  notComing: T[];
  /** Engine #16: already asked the maximum number of times. */
  reminderLimit: T[];
  /** NM1 (PAD-966): no open place on a side the student plays. */
  noOpenSpot: T[];
  /** NM1 (PAD-966): already in the class. */
  alreadyInClass: T[];
  /** NM1 (PAD-966): already in another class at that hour. */
  sameHour: T[];
  /** NM4 (PAD-966): any cause the client does not know, or none. Never read as `unavailable`. */
  other: T[];
}

/**
 * Every cause the backend can put in `blocked`, with its group (notifications.manual NM4, PAD-966).
 * Any other value, or none, goes to `other`: a neutral line, never "indisponível". The backend test
 * `test_pad966_blocked_causes_covered.py` fails when the backend can return a cause missing here.
 */
export const OWN_GROUP: Record<string, Exclude<keyof BlockedByCause<unknown>, "other">> = {
  unavailable: "unavailable",
  preference: "optedOut",
  already_invited: "alreadyInvited",
  already_confirmed: "alreadyConfirmed",
  not_coming: "notComing",
  reminder_limit: "reminderLimit",
  no_open_spot: "noOpenSpot",
  already_in_class: "alreadyInClass",
  same_hour: "sameHour",
};

/**
 * The text of each group a consumer does not word itself (NM4): one warning line each, naming the
 * students. The keys live in the `calendar` namespace, pt and en.
 */
export const REFUSAL_NOTICE_KEYS = {
  noOpenSpot: "calendar.notify.refusedNoOpenSpot",
  alreadyInClass: "calendar.notify.refusedAlreadyInClass",
  sameHour: "calendar.notify.refusedSameHour",
  other: "calendar.notify.refusedOther",
} as const;

/** The groups `REFUSAL_NOTICE_KEYS` words, in the order a consumer shows them. */
export const REFUSAL_GROUPS = ["noOpenSpot", "alreadyInClass", "sameHour", "other"] as const;

/**
 * Partition `blocked` by cause, each row in exactly one group.
 *
 * A row with no `cause`, or one not in `OWN_GROUP`, goes to `other` (NM4, PAD-966): reading it as
 * `unavailable` told a coach a student "marked himself unavailable" when the engine had found no open
 * place on his side.
 */
export function splitBlockedByCause<T extends BlockedLike>(
  blocked: T[] | null | undefined
): BlockedByCause<T> {
  const out: BlockedByCause<T> = {
    unavailable: [],
    optedOut: [],
    alreadyInvited: [],
    alreadyConfirmed: [],
    notComing: [],
    reminderLimit: [],
    noOpenSpot: [],
    alreadyInClass: [],
    sameHour: [],
    other: [],
  };
  for (const row of blocked ?? []) {
    const group = row?.cause && Object.prototype.hasOwnProperty.call(OWN_GROUP, row.cause)
      ? OWN_GROUP[row.cause] : undefined;
    out[group ?? "other"].push(row);
  }
  return out;
}

/**
 * The names in a blocked list, comma-joined for the `{{names}}` interpolation
 * both `calendar.unavailable.blocked` and `calendar.notify.blockedByPreference`
 * expect. Nameless rows are dropped rather than rendered as a gap.
 */
/**
 * PAD-683 (players.nickname rule 9b): a coach's view passes `nameOf` (its `useCoachDisplayName`
 * resolver) so each student reads by the coach's display name; the rows carry only the real name.
 */
export function blockedNames(
  blocked: BlockedLike[] | null | undefined,
  nameOf?: (playerId: string | number | undefined, fallback: string | null | undefined) => string
): string {
  return (blocked ?? [])
    .map((b) => (nameOf && b ? nameOf(b.playerId, b.name) : b?.name))
    .filter((name): name is string => Boolean(name))
    .join(", ");
}

/**
 * The reasons students gave for blocking notifications, joined for a toast's
 * secondary line. Empty string when nobody gave one — callers pass `undefined`
 * rather than an empty description.
 */
export function blockedReasons(blocked: BlockedLike[] | null | undefined): string {
  return (blocked ?? [])
    .map((b) => b?.reason)
    .filter((reason): reason is string => Boolean(reason))
    .join(" · ");
}

/**
 * Whether the "sent to N" confirmation should still be shown.
 *
 * PAD-107's ordering: do not crow "reminders sent to 0 students" when everyone
 * was skipped — the blocked toasts already told the whole story.
 */
export function shouldReportSent(
  sent: number,
  blocked: BlockedLike[] | null | undefined
): boolean {
  return sent > 0 || (blocked ?? []).length === 0;
}
