import { describe, expect, it } from "vitest";
import { plannedExerciseRows } from "./planned-exercises";

/** training.lesson-planning rule 10: the planned list's rows, from the coach's library or the class payload. */
describe("plannedExerciseRows", () => {
  const fromPayload = [{ id: "1", name: "Bandeja", type: "custom", customType: "Bandeja", difficulty: 2 }];

  it("[TRAINING-LESSON-PLANNING-12] a student (no library) gets the payload's rows, in plan order", () => {
    expect(plannedExerciseRows(["1"], [], fromPayload)).toEqual(fromPayload);
  });

  it("[TRAINING-LESSON-PLANNING-12] the coach's library wins for an exercise it has, so a just-added one shows too", () => {
    const library = [
      { id: "1", name: "Bandeja (edited)", type: "custom", customType: "Bandeja", difficulty: 3 },
      { id: "2", name: "Volley", type: "volley", customType: null, difficulty: 1 },
    ];
    expect(plannedExerciseRows(["2", "1"], library, fromPayload).map((r) => r.name)).toEqual(["Volley", "Bandeja (edited)"]);
  });

  it("[TRAINING-LESSON-PLANNING-12] an id neither source knows is left out, and an older server (no payload rows) gives none", () => {
    expect(plannedExerciseRows(["9"], [], fromPayload)).toEqual([]);
    expect(plannedExerciseRows(["1"], [], undefined)).toEqual([]);
  });
});
