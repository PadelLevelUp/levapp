import type { TFunction } from "i18next";

/**
 * An exercise's type and difficulty in the user's language, through the keys the web uses
 * (TRAINING-EXERCISES-9, TRAINING-LESSON-PLANNING-13). EXERCISE_TYPE_OPTIONS / DIFFICULTY_OPTIONS in
 * @levelup/types carry English labels; never render those. A value with no key shows as it is.
 */
export function exerciseTypeLabel(t: TFunction, type: string): string {
  return t(`training.exerciseType.${type}`, { defaultValue: type });
}

export function exerciseDifficultyLabel(t: TFunction, difficulty: number): string {
  return t(`training.difficulty.${difficulty}`, { defaultValue: String(difficulty) });
}
