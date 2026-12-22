/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): before a save that will mark the student's
 * own classes "Não vai", the student is warned and asked. Every form that saves or widens a blocker reads its save
 * route's preview first (`classesToMark`, written nowhere). This is the one decision web and iOS share: no class,
 * save at once; one or more, ask with the count and every class, and save only on "Sim, guardar".
 */
import type { ClassToMark } from "@levelup/types";
import { formatShortDate } from "./dateLocale";

export type { ClassToMark };

/**
 * The other half's rule 28: a block's mark younger than this comes back by itself when the block is deleted; an
 * older one asks the coach. The warning's last line (`availability.warning.later`) names it.
 */
export const BLOCK_MARK_SELF_UNDO_MINUTES = 10;

function isClassToMark(c: unknown): c is ClassToMark {
  if (!c || typeof c !== "object") return false;
  const x = c as Record<string, unknown>;
  return (
    (x.model === "Lesson" || x.model === "LessonInstance") &&
    typeof x.originalId === "number" &&
    typeof x.date === "string" &&
    typeof x.start === "string" &&
    typeof x.end === "string"
  );
}

/** The classes a preview says the save would mark, ordered by start: none for an old server or a malformed answer. */
export function classesToMarkOf(answer: { classesToMark?: unknown } | null | undefined): ClassToMark[] {
  const list = answer?.classesToMark;
  if (!Array.isArray(list)) return [];
  return list.filter(isClassToMark).slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * What kind of save is asked about (rule 27): a block the student adds, or a change to one they have (the blocker
 * `PUT`, the calendar's block sheet, the drag, "Prolongar", the editor on a saved schedule). A change is not
 * "adding", and its list holds only what it newly covers (rule 20), so it has its own sentence.
 */
export type SaveKind = "new" | "change";

export type SaveWarning = { ask: false } | { ask: true; count: number; classes: ClassToMark[]; kind: SaveKind };

/** What comes before the save (rule 27): nothing, or the warning with the count and every class. */
export function warningOfPreview(
  answer: { classesToMark?: unknown } | null | undefined,
  kind: SaveKind = "new"
): SaveWarning {
  const classes = classesToMarkOf(answer);
  return classes.length === 0 ? { ask: false } : { ask: true, count: classes.length, classes, kind };
}

/** The warning's sentence key (pluralised by `count`): `body` for a new block, `bodyChange` for a change. */
export function warningBodyKey(warning: { kind: SaveKind }): string {
  return warning.kind === "change" ? "availability.warning.bodyChange" : "availability.warning.body";
}

/** The parts of one warning line (`availability.warning.item`): weekday, date, start time and the class's title. */
export function warningLineParts(c: ClassToMark, localeTag: string) {
  const weekday = new Date(`${c.date}T12:00:00`).toLocaleDateString(localeTag, { weekday: "short" });
  return { weekday, date: formatShortDate(c.date, localeTag), time: c.start.slice(11, 16), title: c.title ?? "" };
}

export type GuardedSave<T> = { saved: true; result: T } | { saved: false };

/**
 * Rule 27's order, shared: read the preview, ask when it names classes, and only then save. "Não" (``ask`` resolving
 * false) sends nothing. A preview that fails throws before anything is sent, so the caller shows its ordinary
 * "could not save" error and no class is declined unseen.
 */
export async function saveAfterWarning<T>(
  preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
  ask: (warning: Extract<SaveWarning, { ask: true }>) => Promise<boolean>,
  save: () => Promise<T>,
  kind: SaveKind = "new"
): Promise<GuardedSave<T>> {
  const warning = warningOfPreview(await preview(), kind);
  if (warning.ask && !(await ask(warning))) return { saved: false };
  return { saved: true, result: await save() };
}
