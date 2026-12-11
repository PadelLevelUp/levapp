import type { EligibilityFailure, InviteSimulationGate } from "@levelup/types";

/**
 * PAD-196 — settings.tutorials rules 4–6.
 *
 * The backend emits STRUCTURED codes only (notifications.invite-simulation
 * rule 12; the PAD-133 precedent): gate codes, stage names, failure records,
 * priority values. Turning those into sentences is a client concern, and the
 * two shells must say the same thing about the same student — so the mapping
 * from record to i18n key lives here, once, platform-neutral, and each shell
 * only calls `t(key, params)`.
 *
 * Every function returns `{ key, params }` (or a list of them). Keys point
 * into the `tutorials` locale namespace (`src/locales/{pt,en}/tutorials.json`).
 */
export interface I18nText {
  key: string;
  params?: Record<string, string | number | boolean | null | undefined>;
}

const NS = "tutorials";

/** Club wall-clock "HH:MM" for a naive-UTC ISO instant from the backend. */
export function formatClubTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso.endsWith("Z") || /[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Europe/Lisbon",
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

/**
 * PAD-517 (settings.tutorials rule 3a): a calendar day ("yyyy-MM-dd") as the short weekday and
 * "dd/mm" in the user's language — `{ weekday: "Qua", day: "14/10" }` / `{ weekday: "Wed", ... }` —
 * for the tutorial's class list. Pure date arithmetic on the day itself: no time zone can move it.
 */
// A fixed table, not Intl: ICU's short weekday differs by runtime ("Quarta" on Node, other forms
// on Hermes), and web and iOS must say the same thing. Sunday first, as Date.getUTCDay counts.
const SHORT_WEEKDAYS = {
  pt: ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
} as const;

export function classDayParts(date: string, language: string | undefined): { weekday: string; day: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!m) return { weekday: "", day: date ?? "" };
  const [, y, mo, d] = m;
  const dow = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay();
  const table = (language ?? "pt").startsWith("en") ? SHORT_WEEKDAYS.en : SHORT_WEEKDAYS.pt;
  return { weekday: table[dow], day: `${d}/${mo}` };
}

/** Club-local "DD/MM HH:MM" for a naive-UTC ISO instant. */
export function formatClubDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso.endsWith("Z") || /[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    // en-GB renders "15/07, 16:00"; the comma is noise in a sentence.
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Europe/Lisbon",
    })
      .format(date)
      .replace(",", "");
  } catch {
    return date.toISOString().slice(5, 16).replace("T", " ");
  }
}

// ---------------------------------------------------------------------------
// Eligibility failures (PAD-133 records) — the ONE renderer both shells use
// ---------------------------------------------------------------------------

export function describeEligibilityFailure(f: EligibilityFailure): I18nText {
  const params = {
    actual: f.actual ?? "",
    threshold: f.threshold ?? "",
  };
  // eligibility.rules rule 12: a rule the server does not know fails everyone, whatever its attribute;
  // an unknown level operation keeps its own sentence below.
  if (f.reason === "unknown_attribute" || (f.reason === "unknown_operation" && f.attribute !== "level")) {
    return { key: `${NS}.eligibility.unknownRule` };
  }
  if (f.attribute === "level") {
    if (f.reason === "class_has_no_level") return { key: `${NS}.eligibility.classHasNoLevel` };
    if (f.reason === "student_has_no_level") return { key: `${NS}.eligibility.studentHasNoLevel` };
    if (f.reason === "level_not_in_ladder") return { key: `${NS}.eligibility.levelNotInLadder` };
    if (f.reason === "unknown_operation") return { key: `${NS}.eligibility.unknownOperation` };
    const distance = f.ladder_distance;
    if (typeof distance === "number" && distance !== 0) {
      // Positive = weaker than the class (a higher ladder index) = "below".
      const n = Math.abs(distance);
      const direction = distance > 0 ? "levelBelow" : "levelAbove";
      return { key: `${NS}.eligibility.${direction}${n === 1 ? "One" : ""}`, params: { n } };
    }
    return { key: `${NS}.eligibility.levelNotSame`, params };
  }
  if (f.attribute === "unjustified_absences") {
    return { key: `${NS}.eligibility.absencesOver`, params };
  }
  if (f.attribute === "justified_absences") {
    return { key: `${NS}.eligibility.justifiedAbsences`, params };
  }
  if (f.attribute === "attendance_rate") {
    return { key: `${NS}.eligibility.attendanceUnder`, params };
  }
  if (f.attribute === "side") {
    return { key: `${NS}.eligibility.sideMismatch`, params };
  }
  if (f.attribute === "has_makeups") {
    return { key: `${NS}.eligibility.noMakeups` };
  }
  if (f.attribute === "subscription_status") {
    return { key: `${NS}.eligibility.subscription`, params };
  }
  return { key: `${NS}.eligibility.generic`, params: { attribute: f.attribute } };
}

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

/** Every gate code this build has words for; a code a newer server adds falls back to a neutral
 * line instead of its raw key (settings.tutorials rule 6). */
const KNOWN_GATES: ReadonlySet<string> = new Set<InviteSimulationGate["code"]>([
  "auto_notify_disabled", "class_notifications_disabled", "class_over", "invitation_window",
  "quiet_hours", "min_time_before_class", "last_invite_before",
  "class_auto_invites_off", "not_planned",
]);

export function describeGate(g: InviteSimulationGate): I18nText {
  return {
    key: `${NS}.gates.${KNOWN_GATES.has(g.code) ? g.code : "unknown"}`,
    params: {
      until: g.until ?? "",
      opensAt: formatClubDateTime(g.opensAt),
      minutes: g.minutes ?? "",
    },
  };
}

/** Blocked gates first, in the engine's own order otherwise. */
export function sortGates(gates: InviteSimulationGate[]): InviteSimulationGate[] {
  return [...gates].sort((a, b) => Number(b.blocked) - Number(a.blocked));
}

/**
 * Render an `I18nText` with a shell's `t`. Any param whose name ends in `Key`
 * is itself a translation key: it is translated first and handed back under
 * the name without the suffix (`statusKey` → `status`), so nested sentences
 * ("Invited in round 1, position 3 — waiting") stay one locale entry.
 */
export function resolveText(
  t: (key: string, params?: Record<string, unknown>) => string,
  text: I18nText,
): string {
  const entries = Object.entries(text.params ?? {});
  const params: Record<string, unknown> = {};
  for (const [name, value] of entries) {
    if (!name.endsWith("Key")) params[name] = value;
  }
  // Nested keys are translated with the plain params already in place, so a
  // reason such as "{{n}} levels below" inside a round line still gets `n`.
  for (const [name, value] of entries) {
    if (name.endsWith("Key") && typeof value === "string") {
      params[name.slice(0, -3)] = t(value, params);
    }
  }
  return t(text.key, params);
}
