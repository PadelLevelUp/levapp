/**
 * classes.class-requests rule 8 / criterion 70, the phone's half: a send refused as `in_the_past` (a started time
 * was offered; Android flow 62 on main) clears the pick and reads the free times again, so the started time goes.
 * Located by test id; `t` returns the key.
 */
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderNative, type Native } from "@/test/render-native";

vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/date-picker-input", () => ({
  DatePickerInput: ({ testID }: { testID: string }) => <View testID={testID} />,
}));
const requests = vi.hoisted(() => ({ createClassRequest: vi.fn() }));
vi.mock("@levelup/api/src/resources/classRequests", () => ({
  createClassRequest: requests.createClassRequest,
  classRequestRefusal: (err: { code?: string }) => (err?.code ? { code: err.code } : null),
}));
const availabilityApi = vi.hoisted(() => ({ getRequestParticipants: vi.fn(), getCoachAvailability: vi.fn() }));
const academyApi = vi.hoisted(() => ({ listAcademyClasses: vi.fn().mockResolvedValue({ classes: [] }) }));
vi.mock("@levelup/api", () => ({ requestAvailabilityApi: availabilityApi, academyClassesApi: academyApi }));

import { PrivateStepHost } from "@/test/privateStepHost";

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

async function mount(): Promise<Native> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await renderNative(
    <QueryClientProvider client={client}>
      <PrivateStepHost step="time" coachId="ana-id" onDone={vi.fn()} />
    </QueryClientProvider>,
  );
  await view.flush();
  await view.flush();
  return view;
}

describe("a send refused as in the past (rule 8)", () => {
  it("[CLASSES-CLASS-REQUESTS-70] a send refused as in the past reads the free times again", async () => {
    const view = await mount();
    expect(view.queryByTestId("wizard-slot-09:00")).not.toBeNull();
    const reads = availabilityApi.getCoachAvailability.mock.calls.length;
    await view.press("wizard-slot-09:00");
    expect(view.byTestId("wizard-slot-09:00").props.accessibilityState?.selected).toBe(true);
    firstStart = "09:30"; // the server's next answer: 09:00 has started
    await view.press("wizard-send");
    await view.flush();
    await view.flush();
    expect(requests.createClassRequest).toHaveBeenCalledTimes(1);
    expect(availabilityApi.getCoachAvailability.mock.calls.length).toBe(reads + 1);
    expect(view.queryByTestId("wizard-slot-09:00")).toBeNull();
    expect(view.queryByTestId("wizard-slot-09:30")).not.toBeNull();
    expect(view.byTestId("wizard-send").props.disabled).toBe(true);
  });
});
