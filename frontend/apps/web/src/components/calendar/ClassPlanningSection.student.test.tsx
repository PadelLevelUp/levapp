/**
 * training.lesson-planning rule 10 / TRAINING-LESSON-PLANNING-12 (web): a student's class sheet lists the planned
 * exercises from the class payload, read-only, and never asks for the coach-only library (a 403 for them).
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ getExercises: vi.fn(async () => []), getExerciseGroups: vi.fn(async () => []) }));
vi.mock("@/api/training", () => api);
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

import { ClassPlanningSection } from "./ClassPlanningSection";

const planned = [{ id: "1", name: "Planned drill", type: "custom", customType: "Bandeja", difficulty: 2 }];

function mount(canManage: boolean) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ClassPlanningSection
        exerciseIds={["1"]}
        plannedExercises={planned}
        canManage={canManage}
        onChange={() => undefined}
        disabled={!canManage}
        isEditing={false}
        onEditStart={() => undefined}
      />
    </QueryClientProvider>,
  );
}

describe("the planned list a student sees", () => {
  it("[TRAINING-LESSON-PLANNING-12] lists the planned exercise from the payload, with no edit and no library request", async () => {
    api.getExercises.mockClear();
    api.getExerciseGroups.mockClear();
    mount(false);
    await waitFor(() => expect(screen.getAllByTestId("class-planning-item")).toHaveLength(1));
    expect(screen.getByText("Planned drill")).toBeTruthy();
    expect(screen.queryByText("calendar.planning.edit")).toBeNull();
    expect(api.getExercises).not.toHaveBeenCalled();
    expect(api.getExerciseGroups).not.toHaveBeenCalled();
  });

  it("[TRAINING-LESSON-PLANNING-12] the coach still loads the library to plan", async () => {
    api.getExercises.mockClear();
    mount(true);
    await waitFor(() => expect(api.getExercises).toHaveBeenCalled());
    expect(screen.getAllByTestId("class-planning-item")).toHaveLength(1);
  });
});
