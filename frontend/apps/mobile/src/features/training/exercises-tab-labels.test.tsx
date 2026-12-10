/**
 * training.exercises TRAINING-EXERCISES-9 (iOS): the Exercises tab's cards name the type and difficulty through the
 * web's keys (`training.exerciseType.*`, `training.difficulty.*`), not the English labels of EXERCISE_TYPE_OPTIONS /
 * DIFFICULTY_OPTIONS; a custom exercise keeps its own type name. `t` reads the real pt locale file.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import { renderNative } from "@/test/render-native";

const PT = JSON.parse(readFileSync(resolve(__dirname, "../../../../../src/locales/pt/training.json"), "utf8")) as Record<string, unknown>;

function ptT(key: string, options?: { defaultValue?: string }): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), PT);
  return typeof raw === "string" ? raw : options?.defaultValue ?? key;
}

const data = vi.hoisted(() => ({
  exercises: [
    { id: "1", name: "Drill one", description: "", type: "attack", customType: null, difficulty: 2, levelIds: [] },
    { id: "2", name: "Drill two", description: "", type: "custom", customType: "Bandeja", difficulty: 9, levelIds: [] },
    { id: "3", name: "Drill three", description: "", type: "mystery", customType: null, difficulty: 5, levelIds: [] },
  ],
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));

vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExercises: () => ({ data: data.exercises, isLoading: false, isError: false, refetch: () => undefined }),
  useCoachLevels: () => ({ data: [] }),
  useCreateExercise: data.mutation,
  useUpdateExercise: data.mutation,
  useDeleteExercise: data.mutation,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("./board/exercise-thumbnail", () => ({ ExerciseThumbnail: () => null }));
vi.mock("./exercise-form", () => ({ ExerciseForm: () => null }));
// The react-native stub's FlatList renders no rows: render each item (as coach-requests-screen.test.tsx does).
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const View = actual.View as React.ComponentType<Record<string, unknown>>;
  type ListProps = { data: unknown[]; renderItem: (p: { item: unknown; index: number }) => React.ReactNode; keyExtractor?: (item: unknown) => string };
  const FlatList = (p: ListProps) =>
    React.createElement(
      View,
      null,
      ...p.data.map((item, index) =>
        React.createElement(React.Fragment, { key: p.keyExtractor ? p.keyExtractor(item) : index }, p.renderItem({ item, index })),
      ),
    );
  return { ...actual, FlatList };
});

import { ExercisesTab } from "./exercises-tab";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

describe("the iOS exercise library's cards", () => {
  it("[TRAINING-EXERCISES-9] name the type and difficulty in Portuguese, as the web does", async () => {
    const ui = await renderNative(<ExercisesTab />);
    const attack = textOf(ui.byTestId("exercise-card-1"));
    expect(attack).toContain("Ataque");
    expect(attack).toContain("2 · Básico");
    expect(attack).not.toContain("Attack");
    expect(attack).not.toContain("Basic");
    const custom = textOf(ui.byTestId("exercise-card-2"));
    expect(custom).toContain("Bandeja");
    expect(custom).toContain("9");
    const unknown = textOf(ui.byTestId("exercise-card-3"));
    expect(unknown).toContain("mystery");
    expect(unknown).toContain("5 · Especialista");
  });
});
