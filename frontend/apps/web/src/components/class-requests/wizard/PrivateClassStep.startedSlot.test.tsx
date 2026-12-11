/**
 * classes.class-requests rule 8 / criterion 70, web's half: a send refused as `in_the_past` (a started time was
 * offered; Android flow 62 on main) clears the pick and reads the free times again, so the started time goes.
 * Asserted by test id and call counts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const requests = vi.hoisted(() => ({ createClassRequest: vi.fn() }));
vi.mock("@/api/classRequests", () => ({
  createClassRequest: requests.createClassRequest,
  classRequestRefusal: (err: { code?: string }) => (err?.code ? { code: err.code } : null),
}));
const availabilityApi = vi.hoisted(() => ({ getRequestParticipants: vi.fn(), getCoachAvailability: vi.fn() }));
const academyApi = vi.hoisted(() => ({ listAcademyClasses: vi.fn().mockResolvedValue({ classes: [] }) }));
vi.mock("@levelup/api", () => ({ requestAvailabilityApi: availabilityApi, academyClassesApi: academyApi }));

import { renderPrivateStep } from "@/test/privateStepHost";

const startTimes = () => screen.queryAllByTestId("wizard-slot").map((b) => b.getAttribute("data-start"));
const slotButton = (start: string) =>
  screen.getAllByTestId("wizard-slot").find((b) => b.getAttribute("data-start") === start) as HTMLElement;

let firstStart = "09:00";
beforeEach(() => {
  firstStart = "09:00";
  availabilityApi.getCoachAvailability.mockImplementation(async ({ from }: { from: string }) => ({
    freeWindows: { [from]: [{ startTime: firstStart, endTime: "13:00" }] }, workingHoursSource: "custom",
  }));
  availabilityApi.getRequestParticipants.mockResolvedValue([]);
  requests.createClassRequest.mockReset().mockRejectedValue({ code: "in_the_past" });
});
afterEach(() => {
  availabilityApi.getCoachAvailability.mockReset();
});

describe("a send refused as in the past (rule 8)", () => {
  it("[CLASSES-CLASS-REQUESTS-70] a send refused as in the past reads the free times again", async () => {
    renderPrivateStep("time");
    await waitFor(() => expect(startTimes()).toContain("09:00"));
    const reads = availabilityApi.getCoachAvailability.mock.calls.length;
    fireEvent.click(slotButton("09:00"));
    expect(slotButton("09:00").getAttribute("aria-pressed")).toBe("true");
    firstStart = "09:30"; // the server's next answer: 09:00 has started
    fireEvent.click(screen.getByTestId("wizard-send"));
    await waitFor(() => expect(requests.createClassRequest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(availabilityApi.getCoachAvailability.mock.calls.length).toBe(reads + 1));
    await waitFor(() => expect(startTimes()[0]).toBe("09:30"));
    expect(startTimes()).not.toContain("09:00");
    expect((screen.getByTestId("wizard-send") as HTMLButtonElement).disabled).toBe(true);
  });
});
