/**
 * PAD-963 (attendance.confirm rule 33): a student's "Não vou" on a class `CANCEL_FAR_DAYS` or more
 * club-local calendar days away asks first, naming the class. One helper for every surface that
 * cancels (home, class detail, chat bubble) on web and iOS, so the threshold and the words agree.
 */
import { clubTodayISO } from "./club-date";
import { parseISODate, weekdayLong } from "./dashboard-format";

/** `const:CANCEL_FAR_DAYS` (specflow/impl/constants.md). */
export const CANCEL_FAR_DAYS = 7;

/** Whole calendar days from `fromISO` to `toISO` (both `YYYY-MM-DD`); DST-free. */
export function calendarDaysBetween(fromISO: string, toISO: string): number {
  const ms = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((ms(toISO) - ms(fromISO)) / 86_400_000);
}

export interface FarCancel {
  /** Club days from today to the class. */
  days: number;
  /** "sexta-feira" / "Friday". */
  weekday: string;
  /** "04/12". */
  date: string;
  /** "09:00", or "" when the caller has no time. */
  time: string;
}

/** The far-cancel warning's values, or null when the class is nearer than `CANCEL_FAR_DAYS` (or has no
 *  date). `classDate` is the class's club-local `YYYY-MM-DD` (a `YYYY-MM-DDTHH:MM…` start is cut to it). */
export function farCancel(
  classDate: string | null | undefined,
  startTime: string | null | undefined,
  language: string | undefined,
  now: Date = new Date(),
): FarCancel | null {
  const iso = (classDate ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const days = calendarDaysBetween(clubTodayISO(now), iso);
  if (days < CANCEL_FAR_DAYS) return null;
  const d = parseISODate(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  const locale = (language ?? "pt").startsWith("en") ? "en-GB" : "pt-PT";
  return {
    days,
    weekday: weekdayLong(iso, locale),
    date: `${p(d.getDate())}/${p(d.getMonth() + 1)}`,
    time: (startTime ?? "").slice(0, 5),
  };
}
