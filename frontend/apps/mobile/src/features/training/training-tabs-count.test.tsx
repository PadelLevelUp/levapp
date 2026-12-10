/**
 * training.exercises TRAINING-EXERCISES-10 (iOS): the Exercises and Groups tabs' count lines read through
 * `training.folder.exerciseCount` and `training.groups.count` with i18next's plurals, never the English literals
 * "{n} exercises" / "{n} groups". A real i18next instance reads the real pt locale file, so the plural forms are
 * resolved as on a phone.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import i18next from "i18next";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import { renderNative } from "@/test/render-native";

const state = vi.hoisted(() => ({
  exercises: [] as unknown[],
  groups: [] as unknown[],
  t: ((key: string) => key) as (key: string, options?: Record<string, unknown>) => string,
  mutation: () => ({ mutate: () => undefined, mutateAsync: async () => undefined, isPending: false }),
}));

const pt = i18next.createInstance();
await pt.init({
  lng: "pt",
  resources: {
    pt: { translation: JSON.parse(readFileSync(resolve(__dirname, "../../../../../src/locales/pt/training.json"), "utf8")) },
  },
  interpolation: { escapeValue: false },
});
state.t = pt.t.bind(pt) as typeof state.t;

vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExercises: () => ({ data: state.exercises, isLoading: false, isError: false, refetch: () => undefined }),
  useExerciseGroups: () => ({ data: state.groups, isLoading: false, isError: false, refetch: () => undefined }),
  useCoachLevels: () => ({ data: [] }),
  useCreateExercise: state.mutation,
  useUpdateExercise: state.mutation,
  useDeleteExercise: state.mutation,
  useCreateExerciseGroup: state.mutation,
  useUpdateExerciseGroup: state.mutation,
  useDeleteExerciseGroup: state.mutation,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: state.t, i18n: { language: "pt" } }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("./board/exercise-thumbnail", () => ({ ExerciseThumbnail: () => null }));
vi.mock("./exercise-form", () => ({ ExerciseForm: () => null }));
vi.mock("./group-form", () => ({ GroupForm: () => null }));
vi.mock("./exercise-group-folder", () => ({ ExerciseGroupFolder: () => null }));

import { ExercisesTab } from "./exercises-tab";
import { GroupsTab } from "./groups-tab";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

const exercise = (id: string) => ({ id, name: `Drill ${id}`, description: "", type: "attack", customType: null, difficulty: 2, levelIds: [] });
const group = (id: string) => ({ id, name: `Group ${id}`, exerciseIds: [] });

describe("the iOS Training tabs' count lines", () => {
  beforeEach(() => {
    state.exercises = [];
    state.groups = [];
  });

  it("[TRAINING-EXERCISES-10] the Exercises tab counts in Portuguese, one and two", async () => {
    state.exercises = [exercise("1")];
    expect(textOf((await renderNative(<ExercisesTab />)).byTestId("exercises-count"))).toBe("1 exercício");
    state.exercises = [exercise("1"), exercise("2")];
    expect(textOf((await renderNative(<ExercisesTab />)).byTestId("exercises-count"))).toBe("2 exercícios");
  });

  it("[TRAINING-EXERCISES-10] the Groups tab counts in Portuguese, one and two", async () => {
    state.groups = [group("1")];
    expect(textOf((await renderNative(<GroupsTab />)).byTestId("groups-count"))).toBe("1 grupo");
    state.groups = [group("1"), group("2")];
    expect(textOf((await renderNative(<GroupsTab />)).byTestId("groups-count"))).toBe("2 grupos");
  });
});
