import type { PlannedExercise } from "@levelup/types";

/** The fields of an exercise the planned list shows, whichever source it came from. */
type PlannedExerciseLike = Pick<PlannedExercise, "id" | "name" | "type" | "difficulty"> & {
  customType?: string | null;
};

/**
 * training.lesson-planning rule 10: the rows of a class's planned list, in plan order. The coach's library
 * wins for an exercise it holds (so one the coach just added while planning shows at once); otherwise the
 * class payload's own row (`plannedExercises`), which is all a student has: they never load the library.
 * An id neither source knows is left out.
 */
export function plannedExerciseRows(
  ids: readonly string[],
  library: readonly PlannedExerciseLike[],
  fromPayload: readonly PlannedExerciseLike[] | null | undefined,
): PlannedExercise[] {
  const out: PlannedExercise[] = [];
  for (const id of ids) {
    const row = library.find((e) => e.id === id) ?? fromPayload?.find((e) => e.id === id);
    if (row) out.push({ id: row.id, name: row.name, type: row.type, customType: row.customType ?? null, difficulty: row.difficulty });
  }
  return out;
}
