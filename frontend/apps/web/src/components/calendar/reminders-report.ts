import {
  REFUSAL_GROUPS,
  REFUSAL_NOTICE_KEYS,
  blockedNames,
  shouldReportSent,
  splitBlockedByCause,
  type BlockedLike,
} from "@levelup/config";
import { sendReport, type SendReport } from "./send-report";

type Translate = (key: string, options?: Record<string, unknown>) => string;
type NameOf = (playerId: string | number | undefined, fallback: string | null | undefined) => string;

/**
 * notifications.class-reminders-manual rule 7, MANUAL-8: what the web class sheet tells the coach after
 * "send reminders", as one toast (`send-report.tsx`). Same texts and order as before; the grouping is the
 * shared `splitBlockedByCause`.
 */
export function reminderReport(
  { sent, blocked }: { sent: number; blocked: BlockedLike[] | null | undefined },
  t: Translate,
  nameOf?: NameOf
): SendReport | null {
  const split = splitBlockedByCause(blocked);
  const causes: string[] = [];
  // PAD-107: whoever marked themselves unavailable for this slot.
  if (split.unavailable.length > 0) {
    causes.push(
      t("calendar.unavailable.blocked", { count: split.unavailable.length, names: blockedNames(split.unavailable, nameOf) })
    );
  }
  // PAD-112: a student who blocked all notifications, so the short count reads as their choice.
  if (split.optedOut.length > 0) {
    causes.push(t("calendar.notify.blockedByPreference", { names: blockedNames(split.optedOut, nameOf) }));
  }
  // Engine #16 (rule 6): every going student not asked, one line per cause.
  const notAsked = [
    [split.alreadyConfirmed, "calendar.notify.remindAlreadyConfirmed"],
    [split.notComing, "calendar.notify.remindNotComing"],
    [split.reminderLimit, "calendar.notify.remindLimitReached"],
  ] as const;
  for (const [rows, key] of notAsked) {
    if (rows.length > 0) causes.push(t(key, { names: blockedNames(rows, nameOf) }));
  }
  // NM4 (PAD-966): any other cause in its own words, never "indisponível".
  for (const group of REFUSAL_GROUPS) {
    if (split[group].length > 0) causes.push(t(REFUSAL_NOTICE_KEYS[group], { names: blockedNames(split[group], nameOf) }));
  }
  // PAD-107's ordering: no "reminders sent to 0" when everyone was skipped.
  const sentLine = shouldReportSent(sent, blocked) ? t("calendar.detail.remindersSent", { count: sent }) : null;
  return sendReport(causes, sentLine);
}
