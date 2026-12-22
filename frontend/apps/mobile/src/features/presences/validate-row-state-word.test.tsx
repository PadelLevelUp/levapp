/**
 * See the describe block below.
 */
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, type ReactTestInstance } from "react-test-renderer";
import type { PendingValidationClass } from "@levelup/types";

import { renderNative } from "@/test/render-native";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && typeof opts.count === "number" ? `${key}:${opts.count}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@rn-primitives/portal", () => ({ PortalHost: () => null }));
vi.mock("@levelup/hooks", () => ({
  useCoachDisplayName: () => (_id: unknown, real: string | null | undefined) => real ?? "",
}));
vi.mock("@/components/ui/input", async () => {
  const { TextInput } = await import("react-native");
  return { Input: (p: Record<string, unknown>) => createElement(TextInput, p) };
});
vi.mock("@/components/ui/checkbox", async () => {
  const { Pressable } = await import("react-native");
  return {
    Checkbox: (p: { checked: boolean; onCheckedChange: () => void; testID?: string }) =>
      createElement(Pressable, { role: "checkbox", testID: p.testID, onPress: p.onCheckedChange }),
  };
});
vi.mock("@/components/ui/dialog", async () => {
  const { Text, View } = await import("react-native");
  const pass = (p: { children?: ReactNode }) => createElement(View, null, p.children);
  return {
    Dialog: pass,
    DialogContent: pass,
    DialogHeader: pass,
    DialogTitle: (p: { children?: ReactNode }) => createElement(Text, null, p.children),
  };
});
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ValidateClassesSheet } from "./ValidateClassesSheet";

/**
 * PAD-962 (attendance.validation rule 20, ATTENDANCE-VALIDATION-80): the drill-in's rows show the one shared
 * state word (`attendanceStateLabelKey(attendanceStateOf(row), "coach")`), as web's dialog does. They used to
 * show the raw `response`, which the server reports as "none" for every validated row (B-073), so a validated
 * class read "Sem resposta" on every row: case of 4 Dec 2026, class 780, a student placed by an accepted
 * invitation read "Sem resposta · convidado". `t` returns the key, so the words checked are the keys.
 */
const row = (over: Record<string, unknown>) => ({
  presenceId: 1, playerId: 1, name: "A", response: "none", status: null, justification: null,
  validated: false, lateCancellation: false, guest: false, ...over,
});

const klass = (id: number, players: unknown[], over: Record<string, unknown> = {}) =>
  ({
    lessonInstanceId: id, calendarEventId: `lessoninstance-${id}`, title: `Class ${id}`, type: "academy", color: null,
    startDatetime: "2026-12-04T09:00:00", endDatetime: "2026-12-04T10:30:00", date: "2026-12-04",
    unanswered: 0, ready: true, players, ...over,
  }) as unknown as PendingValidationClass;

/** Every host Text's content, joined the way it renders. */
function texts(root: ReactTestInstance): string[] {
  const flat = (c: unknown): string => (Array.isArray(c) ? c.map(flat).join("") : typeof c === "string" ? c : "");
  return root.findAll((n) => (n.type as unknown) === "Text").map((n) => flat(n.props.children));
}

function sheet(pending: PendingValidationClass[], validated: PendingValidationClass[]) {
  return renderNative(
    <ValidateClassesSheet
      open
      onOpenChange={() => {}}
      pending={pending}
      validated={validated}
      weekOffset={-1}
      onWeekChange={() => {}}
      roster={[]}
      onValidate={vi.fn(async () => {})}
      onUnvalidate={vi.fn(async () => {})}
      busy={false}
    />
  );
}

describe("PAD-962: the validation rows' state word on iOS (attendance.validation rule 20)", () => {
  it("[ATTENDANCE-VALIDATION-80] iOS rows show the shared state word, never the raw response", async () => {
    // The validated class of the case: its rows come back with response "none" and the coach's record as the state.
    const done = klass(780, [
      row({ presenceId: 11, playerId: 11, name: "Guest placed by a Yes", status: "present", validated: true,
            guest: true, attendanceState: "attended" }),
      row({ presenceId: 12, playerId: 12, name: "Regular", status: "absent", justification: "justified",
            validated: true, attendanceState: "missed" }),
    ]);
    const v = await sheet([], [done]);
    await v.press("presences-edit-780");
    const shown = texts(v.root.root);
    expect(shown).toContain("calendar.attendanceState.attended.coach · presences.guest");
    expect(shown).toContain("calendar.attendanceState.missed.coach");
    expect(shown.some((s) => s.includes("presences.response."))).toBe(false);

    // A class not validated yet: the student who answered Yes reads "Vai" (coming), as on the class sheet.
    const open = klass(781, [row({ presenceId: 21, playerId: 21, name: "Said yes", response: "confirmed",
                                    confirmed: true, attendanceState: "coming" })], { ready: true });
    const p = await sheet([open], []);
    // The card opens on its header (no test id; it carries `accessibilityState.expanded`), then "Abrir aula".
    const header = p.root.root.findAll((n) => typeof n.type !== "string" && n.props.accessibilityState?.expanded === false)[0];
    await act(async () => { header.props.onPress(); });
    await p.press("presences-open-class");
    const pendingShown = texts(p.root.root);
    expect(pendingShown).toContain("calendar.attendanceState.coming.coach");
    expect(pendingShown.some((s) => s.includes("presences.response."))).toBe(false);
  });
});

describe("attendance.validation rule 24a on iOS", () => {
  it("[ATTENDANCE-VALIDATION-81] iOS shows the ready banner only for a class not validated yet", async () => {
    const done = klass(790, [row({ presenceId: 31, playerId: 31, name: "Came", status: "present", validated: true,
                                    attendanceState: "attended" })]);
    const v = await sheet([], [done]);
    await v.press("presences-edit-790");
    expect(v.queryByTestId("presences-detail-banner")).toBeNull();
    expect(texts(v.root.root)).not.toContain("presences.validate.readyBanner");

    const open = klass(791, [row({ presenceId: 41, playerId: 41, name: "Came", response: "confirmed",
                                    confirmed: true, attendanceState: "coming" })]);
    const p = await sheet([open], []);
    const header = p.root.root.findAll((n) => typeof n.type !== "string" && n.props.accessibilityState?.expanded === false)[0];
    await act(async () => { header.props.onPress(); });
    await p.press("presences-open-class");
    expect(p.queryByTestId("presences-detail-banner")).not.toBeNull();
    expect(texts(p.root.root)).toContain("presences.validate.readyBanner");
  });
});
