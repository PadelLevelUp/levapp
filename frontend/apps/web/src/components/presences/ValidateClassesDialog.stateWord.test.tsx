/** PAD-962: see the describe block below. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import type { PendingValidationClass } from "@/types";

vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<typeof import("@levelup/hooks")>()),
  useCoachDisplayName: () => (_id: unknown, real: string | null | undefined) => real ?? "",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

import { ValidateClassesDialog } from "./ValidateClassesDialog";
const Dialog = ValidateClassesDialog as unknown as ComponentType<Record<string, unknown>>;

beforeAll(() => {
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  class RO { observe() {} unobserve() {} disconnect() {} }
  (window as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
});

const row = (over: Record<string, unknown>) => ({
  presenceId: 1, playerId: 1, name: "A", response: "none", status: null, justification: null,
  validated: false, lateCancellation: false, guest: false, ...over,
});
const klass = (id: number, players: unknown[]) => ({
  lessonInstanceId: id, calendarEventId: `lessoninstance-${id}`, title: `Class ${id}`, type: "academy", color: null,
  startDatetime: "2026-12-04T09:00:00", date: "2026-12-04", unanswered: 0, ready: true, players,
}) as unknown as PendingValidationClass;

/** PAD-962 (attendance.validation rule 20, ATTENDANCE-VALIDATION-80): web's rows already show the shared state
 *  word; this pins it beside iOS's test, so neither shell goes back to the raw `response` ("Sem resposta"). */
describe("PAD-962: the validation rows' state word on web", () => {
  it("[ATTENDANCE-VALIDATION-80] web rows show the shared state word, never the raw response", () => {
    const open = klass(781, [row({ presenceId: 21, playerId: 21, name: "Said yes", response: "confirmed",
                                    confirmed: true, attendanceState: "coming", guest: true })]);
    render(<Dialog pending={[open]} validated={[]} pendingCount={1} weekOffset={0} onWeekChange={() => {}}
      roster={[]} onValidate={async () => {}} onUnvalidate={async () => {}} busyClassIds={[]} />);
    fireEvent.click(screen.getByTestId("presences-validate-trigger"));
    fireEvent.click(screen.getByTestId("presences-open-class"));
    const text = document.body.textContent ?? "";
    expect(text).toContain("calendar.attendanceState.coming.coach · presences.guest");
    expect(text).not.toContain("presences.response.");
  });
});

/** Rule 24a (the orchestrator's word, 11 Dec 2026): the "all answered" banner only before validation. */
describe("attendance.validation rule 24a on web", () => {
  it("[ATTENDANCE-VALIDATION-81] web shows the ready banner only for a class not validated yet", () => {
    const decided = row({ presenceId: 31, playerId: 31, name: "Came", response: "confirmed", confirmed: true,
                          attendanceState: "coming" });
    const { unmount } = render(<Dialog pending={[klass(790, [decided])]} validated={[]} pendingCount={1} weekOffset={0}
      onWeekChange={() => {}} roster={[]} onValidate={async () => {}} onUnvalidate={async () => {}} busyClassIds={[]} />);
    fireEvent.click(screen.getByTestId("presences-validate-trigger"));
    fireEvent.click(screen.getByTestId("presences-open-class"));
    expect(screen.getByTestId("validate-ready-banner").textContent).toBe("presences.validate.readyBanner");
    unmount();

    const done = row({ presenceId: 32, playerId: 32, name: "Came", status: "present", validated: true,
                       attendanceState: "attended" });
    render(<Dialog pending={[]} validated={[klass(791, [done])]} pendingCount={0} weekOffset={-1} onWeekChange={() => {}}
      roster={[]} onValidate={async () => {}} onUnvalidate={async () => {}} busyClassIds={[]} />);
    fireEvent.click(screen.getByTestId("presences-validate-trigger"));
    fireEvent.click(screen.getByRole("button", { name: "presences.validate.edit" }));
    expect(screen.queryByTestId("validate-ready-banner")).toBeNull();
    expect(document.body.textContent).not.toContain("presences.validate.readyBanner");
  });
});
