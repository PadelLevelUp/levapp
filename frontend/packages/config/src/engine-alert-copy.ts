/**
 * PAD-920 / PAD-960 (dashboard.blocks NA2): the coach alert card's words, the same on web
 * (`NeedsYouQueue`) and iOS (`blocks.tsx`). One card per class: the line sums the class's spots,
 * names each side's ("1 esquerda, 1 direita"), or the one side all of them have, and always the class's
 * day and start time.
 */
import type { DashboardNeedsYouEngineAlert, EngineAlertSpot, HeldBySideStudent } from "@levelup/types";
import { classDayParts, type I18nText } from "./invite-simulation";
import { REFUSAL_NOTICE_KEYS, splitBlockedByCause, type BlockedLike } from "./notify-blocked";

/** NA6: one held student's row on the card, with its "Convidar na mesma" (the one tap of notifications.manual NM5). */
export interface HeldStudentRow {
  playerId: number;
  /** The coach's display name, for the answer's toast. */
  displayName: string;
  text: I18nText;
  testId: string;
  buttonKey: string;
  buttonTestId: string;
}

export interface EngineAlertCopy {
  titleKey: string;
  line: I18nText;
  hintKey: string;
  testId: string;
  /** NA6: the held-by-side line, or null when the coach's list holds nobody kept out by side. */
  heldBySide: I18nText | null;
  heldBySideTestId: string;
  /** NA6: the held students' rows, at most three; [] for none or an older server. */
  heldStudents: HeldStudentRow[];
}

const BASE = "dashboard.needsYou.engineAlert";
const SIDE_KEY = { left: `${BASE}.sideLeft`, right: `${BASE}.sideRight` } as const;
const HELD_SIDE_KEY = { left: `${BASE}.heldSideLeft`, right: `${BASE}.heldSideRight` } as const;
const PART_KEY = { left: `${BASE}.partLeft`, right: `${BASE}.partRight`, either: `${BASE}.partEither` } as const;
const PARAM = ["a", "b", "c"] as const;
const N_PARAM = { left: "nLeft", right: "nRight", either: "nEither" } as const;

/** The item's spots; a server before PAD-960 sent one side and one count instead. */
function spotsOf(item: DashboardNeedsYouEngineAlert): EngineAlertSpot[] {
  if (item.spots?.length) return item.spots;
  return [{ side: item.side, count: item.count, levelId: item.levelId, levelLabel: item.levelLabel }];
}

export function engineAlertCopy(item: DashboardNeedsYouEngineAlert, language: string | undefined): EngineAlertCopy {
  const { weekday, day } = classDayParts(item.date, language);
  const spots = spotsOf(item);
  const count = spots.reduce((sum, s) => sum + s.count, 0);
  const params: Record<string, string | number> = {
    count,
    class: item.classTitle,
    weekday,
    day,
    time: item.timeLabel ?? item.startTime ?? "",
  };
  // One entry per side: the server sends one per spot type, and two levels on one side still read as one side.
  const bySide = new Map<"left" | "right" | "either", number>();
  for (const s of spots) bySide.set(s.side ?? "either", (bySide.get(s.side ?? "either") ?? 0) + s.count);
  const sides = [...bySide.keys()];
  let line: I18nText;
  if (sides.length === 1 && sides[0] === "either") {
    line = { key: `${BASE}.line`, params };
  } else if (sides.length === 1) {
    line = { key: `${BASE}.lineSided`, params: { ...params, sideKey: SIDE_KEY[sides[0] as "left" | "right"] } };
  } else {
    const parts: Record<string, string | number> = {};
    sides.forEach((side, i) => {
      parts[N_PARAM[side]] = bySide.get(side) ?? 0;
      parts[`${PARAM[i]}Key`] = PART_KEY[side];
    });
    line = { key: `${BASE}.lineParts${sides.length}`, params: { ...params, ...parts } };
  }
  return {
    titleKey: `${BASE}.title`,
    line,
    hintKey: `${BASE}.hint`,
    testId: `needs-you-engine-alert-${item.lessonInstanceId}`,
    heldBySide: item.heldBySide && item.heldBySide > 0 ? { key: `${BASE}.heldBySide`, params: { count: item.heldBySide } } : null,
    heldBySideTestId: `needs-you-held-by-side-${item.lessonInstanceId}`,
    heldStudents: (item.heldBySideStudents ?? []).slice(0, HELD_ROWS_MAX).map((s) => heldRow(item, s)),
  };
}

/** NA6: the card names at most three held students; the count line gives the total. */
export const HELD_ROWS_MAX = 3;

function heldRow(item: DashboardNeedsYouEngineAlert, s: HeldBySideStudent): HeldStudentRow {
  const displayName = s.displayName || s.name;
  return {
    playerId: s.playerId,
    displayName,
    text: { key: `${BASE}.heldStudent`, params: { name: displayName, sideKey: HELD_SIDE_KEY[s.side], openKey: HELD_SIDE_KEY[s.openSide] } },
    testId: `needs-you-held-student-${item.lessonInstanceId}-${s.playerId}`,
    buttonKey: `${BASE}.inviteAnyway`,
    buttonTestId: `needs-you-invite-anyway-${item.lessonInstanceId}-${s.playerId}`,
  };
}

/** What a "Convidar na mesma" send came back with: the route's answer, or the error code of a refused call. */
export type InviteAnywayOutcome =
  | { sent: number; blocked?: BlockedLike[] | null }
  | { errorCode: string | undefined };

/**
 * NA6: the one toast a "Convidar na mesma" send ends with, the same on web and iOS. Sent: "Convite enviado a
 * {name}."; a refusal: the Notificar picker's own line for its cause (notifications.manual NM4); a refused call:
 * the picker's no-open-spot, class-started or generic-failure line.
 */
export function inviteAnywayAnswer(outcome: InviteAnywayOutcome, name: string): { ok: boolean; text: I18nText } {
  if ("errorCode" in outcome) {
    const key = outcome.errorCode === "NO_OPEN_SPOT" ? "calendar.notify.noOpenSpot"
      : outcome.errorCode === "CLASS_STARTED" ? "calendar.notify.classStarted"
      : "calendar.notify.failedSendInvitations";
    return { ok: false, text: { key } };
  }
  if (outcome.sent > 0) return { ok: true, text: { key: `${BASE}.inviteAnywaySent`, params: { name } } };
  const split = splitBlockedByCause(outcome.blocked);
  const names = { names: name };
  if (split.unavailable.length) return { ok: false, text: { key: "calendar.unavailable.blocked", params: { count: 1, ...names } } };
  if (split.optedOut.length) return { ok: false, text: { key: "calendar.notify.blockedByPreference", params: names } };
  if (split.alreadyInvited.length) return { ok: false, text: { key: "calendar.notify.alreadyInvited", params: names } };
  for (const group of ["noOpenSpot", "alreadyInClass", "sameHour"] as const) {
    if (split[group].length) return { ok: false, text: { key: REFUSAL_NOTICE_KEYS[group], params: names } };
  }
  return { ok: false, text: { key: REFUSAL_NOTICE_KEYS.other, params: names } };
}
