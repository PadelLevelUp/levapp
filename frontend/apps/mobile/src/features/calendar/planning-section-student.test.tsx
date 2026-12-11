/**
 * training.lesson-planning rule 10 / TRAINING-LESSON-PLANNING-12 (iOS): a student's class screen lists the planned
 * exercises from the class payload, read-only, without the coach-only library; the screen mounts the section for
 * every viewer.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { renderNative } from "@/test/render-native";

const hooks = vi.hoisted(() => ({
  useExercises: vi.fn((_o?: { enabled?: boolean }) => ({ data: [] })),
  useExerciseGroups: vi.fn((_o?: { enabled?: boolean }) => ({ data: [] })),
}));
vi.mock("@levelup/hooks", async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...hooks }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

import { PlanningSection } from "./planning-section";

const planned = [{ id: "1", name: "Planned drill", type: "custom", customType: "Bandeja", difficulty: 2 }];
const SCREEN = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../app/class/[id].tsx"),
  "utf8",
);

describe("the planned list a student sees on iOS", () => {
  it("[TRAINING-LESSON-PLANNING-12] lists the payload's planned exercise, read-only, with the library queries off", async () => {
    hooks.useExercises.mockClear();
    const ui = await renderNative(
      <PlanningSection
        exerciseIds={["1"]}
        plannedExercises={planned}
        canManage={false}
        onChange={() => undefined}
        disabled
        isEditing={false}
        onEditStart={() => undefined}
      />,
    );
    expect(ui.byTestId("class-planning-item-1")).toBeTruthy();
    expect(ui.queryByTestId("class-planning-edit")).toBeNull();
    expect(hooks.useExercises.mock.calls.every(([o]) => o?.enabled === false)).toBe(true);
    expect(hooks.useExerciseGroups.mock.calls.every(([o]) => o?.enabled === false)).toBe(true);
  });

  it("[TRAINING-LESSON-PLANNING-12] the class screen mounts the planning section for a student too", () => {
    // The section is no longer wrapped in the coach-only branch, and it gets the payload's rows.
    expect(SCREEN).toMatch(/<PlanningSection[\s\S]{0,400}plannedExercises=\{instance\?\.plannedExercises\}/);
    expect(SCREEN).toMatch(/<PlanningSection[\s\S]{0,400}canManage=\{isCoach\}/);
  });
});
