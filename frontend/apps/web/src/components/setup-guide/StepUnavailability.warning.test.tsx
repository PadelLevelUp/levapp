/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026), dashboard.student-setup-guide rule 8: step 3
 * reads the schedule's preview before its PUT; when it names classes the warning asks, "Não" leaves the guide on
 * step 3 with nothing sent, "Sim, guardar" sends the PUT and moves on. The schedule editor's save warns the same way.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}|${Object.values(opts).join("|")}` : key) }),
}));
vi.mock("@levelup/api/src/resources/availability", () => ({
  listBlockers: vi.fn(),
  putSchedule: vi.fn().mockResolvedValue([]),
  deleteSchedule: vi.fn().mockResolvedValue(undefined),
  previewSchedule: vi.fn(),
}));

import * as availabilityApi from "@levelup/api/src/resources/availability";
import { StepUnavailability } from "./StepUnavailability";
import { makeGuide, userEvent } from "./guide-fixture";

const cls = (date: string, title: string) => ({
  model: "LessonInstance", originalId: Number(date.slice(-2)), date, title, start: `${date}T19:00:00`, end: `${date}T20:00:00`,
});
const three = { classesToMark: [cls("2026-11-20", "Quinta"), cls("2026-11-23", "Segunda"), cls("2026-11-24", "Terça")] };

const renderStep = () => {
  vi.mocked(availabilityApi.listBlockers).mockResolvedValue([]);
  const guide = makeGuide();
  const onDone = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StepUnavailability guide={guide} onDone={onDone} onLeave={() => {}} />
    </QueryClientProvider>
  );
  return { guide, onDone };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the setup guide warns before a schedule that marks classes (rule 27)", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-42] the setup guide warns before a schedule that marks classes", async () => {
    vi.mocked(availabilityApi.previewSchedule).mockResolvedValue(three as never);
    const { onDone } = renderStep();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("setup-preset-work_weekdays"));

    // "Guardar e continuar": the warning lists the three classes; "Não" sends nothing and stays on step 3.
    await user.click(screen.getByTestId("setup-unavailability-save"));
    const dialog = await screen.findByTestId("blocker-warning-dialog");
    expect(within(dialog).getAllByTestId(/^blocker-warning-item-/)).toHaveLength(3);
    expect(within(dialog).getByText("availability.warning.body|3")).toBeTruthy();
    await user.click(within(dialog).getByTestId("blocker-warning-cancel"));
    await waitFor(() => expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull());
    expect(availabilityApi.putSchedule).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByTestId("setup-unavailability")).toBeTruthy();
    expect(screen.queryByTestId("setup-unavailability-failed")).toBeNull();

    // "Sim, guardar": the PUT, then the guide moves on.
    await user.click(screen.getByTestId("setup-unavailability-save"));
    await user.click(within(await screen.findByTestId("blocker-warning-dialog")).getByTestId("blocker-warning-confirm"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(availabilityApi.putSchedule).toHaveBeenCalledTimes(1);
    const [previewId, previewBody] = vi.mocked(availabilityApi.previewSchedule).mock.calls[1];
    const [putId, putBody] = vi.mocked(availabilityApi.putSchedule).mock.calls[0];
    expect([putId, putBody]).toEqual([previewId, previewBody]);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-42] the schedule editor's save warns the same way", async () => {
    vi.mocked(availabilityApi.previewSchedule).mockResolvedValue(three as never);
    renderStep();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("setup-preset-work_weekdays"));
    await user.click(await screen.findByTestId("setup-preset-work_weekdays-edit"));
    await user.click(await screen.findByTestId("schedule-save"));
    const dialog = await screen.findByTestId("blocker-warning-dialog");
    await user.click(within(dialog).getByTestId("blocker-warning-cancel"));
    await waitFor(() => expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull());
    expect(availabilityApi.putSchedule).not.toHaveBeenCalled();
    expect(screen.getByTestId("schedule-save")).toBeTruthy(); // the editor is still open

    await user.click(screen.getByTestId("schedule-save"));
    await user.click(within(await screen.findByTestId("blocker-warning-dialog")).getByTestId("blocker-warning-confirm"));
    await waitFor(() => expect(availabilityApi.putSchedule).toHaveBeenCalledTimes(1));
  });

  it("[CALENDAR-STUDENT-BLOCKERS-42] a schedule that marks nothing is saved at once, with no dialog", async () => {
    vi.mocked(availabilityApi.previewSchedule).mockResolvedValue({ classesToMark: [] });
    const { onDone } = renderStep();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("setup-preset-work_weekdays"));
    await user.click(screen.getByTestId("setup-unavailability-save"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(availabilityApi.putSchedule).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("blocker-warning-dialog")).toBeNull();
  });
});
