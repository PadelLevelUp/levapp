import { classBarRefusal, endsAfterStart, isHhMm } from "@levelup/config";
import type { GroupRule } from "@levelup/types";
import { buildClassEditChanges } from "./edit-class-diff";
import { unavailableBeforeSave } from "./unavailable-check";

/**
 * The class screens' save sequences (classes.create rule 10, classes.edit rule 9,
 * PAD-474), kept out of the screens so they can be tested: the screens mount
 * native pieces the unit harness cannot. new.tsx and [id].tsx decide whether and
 * when to save only through these, never on their own.
 */

export interface CreateFlowDeps<B> {
  hasConflict: () => boolean;
  /** The class's slot, or null while the form lacks one. */
  slot: () => { date: string; startTime: string; endTime: string } | null;
  playerIds: () => string[];
  acknowledged: () => boolean;
  api: {
    checkAvailabilityConflicts: (date: string, startTime: string, endTime: string, playerIds: string[]) => Promise<B[]>;
  };
  save: () => Promise<void>;
  ui: { askOverlap: () => void; askUnavailable: (students: B[]) => void; acknowledgeUnavailable: () => void };
}

/**
 * Create, as web's AddClassSheet: the overlap warning (PAD-159), then the
 * unavailable-student warning (calendar.student-blockers rule 9), then save.
 * Neither warning blocks; create runs no eligibility check and applies no cap.
 */
export function createClassCreateFlow<B>(deps: CreateFlowDeps<B>) {
  const afterOverlap = async () => {
    const slot = deps.slot();
    const blocked = slot
      ? await unavailableBeforeSave({
          acknowledged: deps.acknowledged(),
          playerIds: deps.playerIds(),
          lookup: () =>
            deps.api.checkAvailabilityConflicts(slot.date, slot.startTime, slot.endTime, deps.playerIds()),
        })
      : [];
    if (blocked.length > 0) {
      deps.ui.askUnavailable(blocked);
      return;
    }
    await deps.save();
  };
  return {
    start: async () => {
      if (deps.hasConflict()) {
        deps.ui.askOverlap();
        return;
      }
      await afterOverlap();
    },
    afterOverlap,
    confirmUnavailable: async () => {
      deps.ui.acknowledgeUnavailable();
      await deps.save();
    },
  };
}

type Participants = { participants?: { id: string }[] };

/** Whether an edit has anything to save — the participant diff included. */
export function hasClassEditChanges<T extends Participants>(original: T, draft: T): boolean {
  return Object.keys(buildClassEditChanges(original, draft)).length > 0;
}

/**
 * eligibility.rules rule 13 (eligibility.cascade), as web's ClassDetailSheet.saveEdit: the class's own
 * bar holding a rule with no value refuses the Save before any dialog, but only when this edit sends
 * the bar. Returns the reason key, or null.
 */
export function classEditRefusal<T extends Participants>(original: T, draft: T): string | null {
  // classes.edit rule 7c (CLASSES-EDIT-29): an end at or before the start is refused with the
  // new-class screen's reason, only when this edit changes the times. A 00:00 end is refused as
  // the new-class screen refuses it (classes.create rule 8f leaves midnight as each form has it).
  const before = original as unknown as { startTime?: unknown; endTime?: unknown };
  const after = draft as unknown as { startTime?: unknown; endTime?: unknown };
  const timesChanged = after.startTime !== before.startTime || after.endTime !== before.endTime;
  if (timesChanged && isHhMm(after.startTime) && isHhMm(after.endTime) && !endsAfterStart(after.startTime, after.endTime)) {
    return "classDetail.new.mustBeAfterStart";
  }
  return classBarRefusal(buildClassEditChanges(original, draft) as { eligibilityRules?: GroupRule[] | null });
}

export interface EditFlowDeps<T extends Participants, E, S = never> {
  original: T;
  draft: T;
  /** `sideAsk` (classes.instance-enrollment rule 16, PAD-965) is optional: absent from older servers. */
  eligibility: (added: string[]) => Promise<{ ineligible: E[]; sideAsk?: S[] }>;
  finalize: (changes: Record<string, unknown>) => Promise<void>;
  /** Only a `single`-scope save asks the side; a series add ignores `sideAsk`. */
  scope?: "single" | "future";
  ui: {
    nothingToSave: () => void;
    askEligibility: (failing: E[], changes: Record<string, unknown>, sideAsk: S[]) => void;
  };
}

/**
 * Edit, as web's ClassDetailSheet.commitEdit: build the change set (fields and
 * participants), save nothing when it is empty, and ask first when an added
 * student fails the bar (eligibility.enforcement rule 7d) or, for one occurrence,
 * when the student's side has no open place (rule 16: `sideAsk`). A failed check saves.
 */
export async function commitClassEdit<T extends Participants, E, S = never>(deps: EditFlowDeps<T, E, S>): Promise<void> {
  const changes = buildClassEditChanges(deps.original, deps.draft);
  if (Object.keys(changes).length === 0) {
    deps.ui.nothingToSave();
    return;
  }
  const added = Array.isArray(changes.addPlayers) ? (changes.addPlayers as string[]) : [];
  if (added.length > 0) {
    try {
      const { ineligible, sideAsk } = await deps.eligibility(added);
      const asks = deps.scope === "single" ? (sideAsk ?? []) : [];
      if (ineligible.length > 0 || asks.length > 0) {
        deps.ui.askEligibility(ineligible, changes, asks);
        return;
      }
    } catch {
      // eligibility.enforcement rule 6: the warning is a courtesy, the enrolment is the coach's.
    }
  }
  await deps.finalize(changes);
}

export interface FinalizeEditDeps<B> {
  save: () => Promise<unknown>;
  /** The same-hour clash an add was refused for (PAD-920), or null for any other failure. */
  busy: (err: unknown) => B | null;
  ui: { saved: () => void; busy: (clash: B) => void; failed: () => void };
}

/**
 * classes.edit rule 11 (PAD-941): what the coach is told once the edit is sent. Success only when the
 * server answered success; a same-hour clash is named (PAD-920); any other failure, an answer or none,
 * is an error. Never both, never neither. Returns which one it said.
 */
export async function finalizeClassEdit<B>(deps: FinalizeEditDeps<B>): Promise<"saved" | "busy" | "failed"> {
  try {
    await deps.save();
  } catch (err) {
    const clash = deps.busy(err);
    if (clash) {
      deps.ui.busy(clash);
      return "busy";
    }
    deps.ui.failed();
    return "failed";
  }
  deps.ui.saved();
  return "saved";
}
