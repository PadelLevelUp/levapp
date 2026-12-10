/**
 * training.lesson-planning TRAINING-LESSON-PLANNING-13 (iOS): the planning list's type and difficulty badges read
 * in the user's language through the keys the web uses (`training.exerciseType.*`, `training.difficulty.*`),
 * not the English labels of EXERCISE_TYPE_OPTIONS / DIFFICULTY_OPTIONS. `t` reads the real pt locale file.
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

vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExercises: () => ({ data: [] }),
  useExerciseGroups: () => ({ data: [] }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

import { PlanningSection } from "./planning-section";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

async function rowText(planned: { id: string; name: string; type: string; difficulty: number }) {
  const ui = await renderNative(
    <PlanningSection
      exerciseIds={[planned.id]}
      plannedExercises={[planned as never]}
      canManage={false}
      onChange={() => undefined}
      disabled
      isEditing={false}
      onEditStart={() => undefined}
    />,
  );
  return textOf(ui.byTestId(`class-planning-item-${planned.id}`));
}

describe("the iOS planning list's badges", () => {
  it("[TRAINING-LESSON-PLANNING-13] name the type and difficulty in Portuguese, as the web does", async () => {
    const text = await rowText({ id: "1", name: "Drill", type: "attack", difficulty: 2 });
    expect(text).toContain("Ataque");
    expect(text).toContain("Básico");
    expect(text).not.toContain("Attack");
    expect(text).not.toContain("Basic");
  });

  it("[TRAINING-LESSON-PLANNING-13] a type or difficulty with no key shows its raw value", async () => {
    const text = await rowText({ id: "2", name: "Drill", type: "mystery", difficulty: 9 });
    expect(text).toContain("mystery");
    expect(text).toContain("9");
  });
});
