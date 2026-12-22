/**
 * calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026): the coach's Yes/No question, in their
 * Assistant conversation, about a student whose removed block had marked them "Não vai". What its bubble shows
 * is decided here once, for both shells (CALENDAR-STUDENT-BLOCKERS-50).
 *
 * The state lives on the message: `metadata.blockReturn {state, answer, classes[{lessonInstanceId, start,
 * title, outcome}]}`, updated by the server on the answer (`message_edited`).
 */
import { lisbonNowMs, wallClockISOMs } from "./club-date";

export const BLOCK_RETURN_MESSAGE_TYPE = "block_return_question";

export type BlockReturnOutcome = "restored" | "kept_full" | "not_needed" | "failed";

export interface BlockReturnClass {
  lessonInstanceId: number;
  start: string;
  title?: string | null;
  outcome?: BlockReturnOutcome | null;
}

export interface BlockReturnMeta {
  state: "open" | "answered" | "expired";
  answer?: "yes" | "no" | null;
  classes?: BlockReturnClass[];
}

export type BlockReturnBubble =
  | { kind: "none" }
  /** Sim / Não. */
  | { kind: "ask" }
  /** Answered: one line per class (a No: one line for all). */
  | { kind: "answered"; answer: "yes" | "no"; lines: BlockReturnLine[] }
  /** Every listed class has started, or the server closed it: no buttons. */
  | { kind: "expired" };

export interface BlockReturnLine {
  lessonInstanceId: number;
  /** "Treino A · 02/12 19:00" */
  label: string;
  key: string;
}

/** A listed class as one short label: its title and its wall-clock day and time ("02/12 19:00"). */
export function blockReturnClassLabel(c: Pick<BlockReturnClass, "start" | "title">): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(c.start ?? "");
  const when = m ? `${m[3]}/${m[2]} ${m[4]}:${m[5]}` : "";
  return [c.title, when].filter(Boolean).join(" · ");
}

const OUTCOME_KEY: Record<BlockReturnOutcome, string> = {
  restored: "messages.blockReturn.restored",
  kept_full: "messages.blockReturn.keptFull",
  not_needed: "messages.blockReturn.notNeeded",
  failed: "messages.blockReturn.outcomeFailed",
};

/** Whether the class's wall-clock start (the club's time, Lisbon) is at or before `now`. */
function startedBy(start: string, now: Date): boolean {
  const at = wallClockISOMs(start);
  return Number.isFinite(at) && at <= lisbonNowMs(now);
}

export function blockReturnBubble(
  messageType: string | null | undefined,
  metadata: { blockReturn?: BlockReturnMeta | null } | null | undefined,
  now: Date = new Date(),
): BlockReturnBubble {
  const meta = messageType === BLOCK_RETURN_MESSAGE_TYPE ? metadata?.blockReturn : undefined;
  if (!meta) return { kind: "none" };
  const classes = meta.classes ?? [];
  if (meta.state === "answered" && (meta.answer === "yes" || meta.answer === "no")) {
    const lines = classes.map((c) => ({
      lessonInstanceId: c.lessonInstanceId,
      label: blockReturnClassLabel(c),
      key: meta.answer === "no" ? "messages.blockReturn.notBack" : c.outcome ? OUTCOME_KEY[c.outcome] : "messages.blockReturn.pending",
    }));
    return { kind: "answered", answer: meta.answer, lines };
  }
  if (meta.state === "expired") return { kind: "expired" };
  if (classes.length > 0 && classes.every((c) => startedBy(c.start, now))) return { kind: "expired" };
  return { kind: "ask" };
}
