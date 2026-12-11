/**
 * notifications.manual NM5 (PAD-965; the owner, 10 Dec 2026: "Yes: never refuse a manual invitation for
 * side when any place is open", "But we should ask if the coach is sure."), the iOS twin of web's
 * ManualNotificationModal.acrossSides.test.tsx: when the check's sideAsk names a chosen student, the modal
 * asks before the send; yes sends them in acrossSides, no sends nothing and keeps the choice. Harness from
 * notify-modal.eligibility.test.tsx.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, CoachPlayer, StudentGroup } from "@levelup/types";
import { renderNative } from "@/test/render-native";
import { act } from "react-test-renderer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@rn-primitives/portal", () => ({ PortalHost: () => null }));
vi.mock("@/components/ui/input", async () => {
  const { TextInput } = await import("react-native");
  return { Input: (p: Record<string, unknown>) => createElement(TextInput, p) };
});
vi.mock("@/components/ui/checkbox", async () => {
  const { Pressable } = await import("react-native");
  return {
    Checkbox: (p: { checked: boolean; onCheckedChange: () => void }) =>
      createElement(Pressable, { role: "checkbox", "aria-checked": p.checked, onPress: p.onCheckedChange }),
  };
});
vi.mock("@/components/ui/dialog", async () => {
  const { View } = await import("react-native");
  const pass = (p: { children?: ReactNode }) => createElement(View, null, p.children);
  return { Dialog: pass, DialogContent: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass };
});
vi.mock("@/components/ui/alert-dialog", async () => {
  const { Pressable, View } = await import("react-native");
  const pass = (p: { children?: ReactNode; testID?: string }) => createElement(View, { testID: p.testID }, p.children);
  const press = (p: { children?: ReactNode; testID?: string; onPress?: () => void }) =>
    createElement(Pressable, { testID: p.testID, onPress: p.onPress }, p.children);
  return {
    AlertDialog: (p: { open: boolean; children?: ReactNode }) => (p.open ? createElement(View, null, p.children) : null),
    AlertDialogContent: pass, AlertDialogHeader: pass, AlertDialogTitle: pass, AlertDialogDescription: pass,
    AlertDialogFooter: pass, AlertDialogCancel: press, AlertDialogAction: press,
  };
});
vi.mock("@/components/ui/spinner", () => ({ Spinner: () => null }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const groups: StudentGroup[] = [
  {
    id: "all_students",
    label: "All students",
    players: [
      { id: "7", name: "Rita Below", levelCode: "B1", levelId: "1" },
      { id: "8", name: "Rui Fine", levelCode: "B2", levelId: "2" },
    ],
  } as StudentGroup,
];
const roster = [
  { id: "c7", coachId: "1", playerId: "7", userId: "17", name: "Rita Below", email: "", isActive: true },
  { id: "c8", coachId: "1", playerId: "8", userId: "18", name: "Rui Fine", email: "", isActive: true },
] as unknown as CoachPlayer[];

const mutateAsync = vi.hoisted(() => vi.fn());
const checkEligibility = vi.hoisted(() => vi.fn());
vi.mock("./hooks", () => ({
  useNotificationGroups: () => ({ data: groups, isPending: false }),
  useSendManualNotifications: () => ({ mutateAsync, isPending: false }),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: roster }) }));
vi.mock("@levelup/api", () => ({
  playersApi: { getCoachPlayers: vi.fn() },
  notificationEngineApi: { checkEligibility },
}));

import { NotifyModal } from "./notify-modal";

const event = { model: "LessonInstance", originalId: "5", date: "2026-06-11" } as unknown as CalendarEvent;
const failingRita = [
  {
    playerId: "7",
    name: "Rita Below",
    failures: [{ attribute: "level", operation: "same_as_class", actual: "B1", threshold: "B2", ladder_distance: 1, reason: null }],
  },
];

async function openAndSend(ids: string[]) {
  const ui = await renderNative(<NotifyModal open onClose={() => {}} event={event} existingPlayerIds={[]} />);
  await ui.changeText("class-notify-search", "R");
  for (const id of ids) await ui.press(`notify-player-${id}`);
  await ui.press("class-notify-send");
  return ui;
}

beforeEach(() => {
  mutateAsync.mockReset().mockResolvedValue({ sent: 1, blocked: [] });
  checkEligibility.mockReset();
});

const sideAskRui = [{ playerId: 8, playerSides: ["left"], openSides: ["right"] }];

describe("NotifyModal: inviting across sides (NM5)", () => {
  it("[NOTIFICATIONS-MANUAL-25] iOS asks before inviting across sides and sends only on yes", async () => {
    checkEligibility.mockResolvedValue({ ineligible: [], sideAsk: sideAskRui });
    const ui = await openAndSend(["8"]);
    expect(ui.byTestId("notify-across-sides-dialog")).toBeTruthy();
    expect(ui.byTestId("notify-across-sides-8")).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();

    await ui.press("notify-across-sides-cancel");
    expect(ui.queryByTestId("notify-across-sides-dialog")).toBeNull();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(ui.byTestId("class-notify-send")).toBeTruthy(); // the modal and its selection stay

    await ui.press("class-notify-send");
    await ui.press("notify-across-sides-confirm");
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync).toHaveBeenCalledWith({
      model: "LessonInstance", originalId: "5", date: "2026-06-11", playerIds: ["8"], acrossSides: ["8"],
    });
  });

  it("[NOTIFICATIONS-MANUAL-25] nobody across sides: the send is today's, with no acrossSides", async () => {
    checkEligibility.mockResolvedValue({ ineligible: [], sideAsk: [] });
    const ui = await openAndSend(["8"]);
    expect(ui.queryByTestId("notify-across-sides-dialog")).toBeNull();
    expect(mutateAsync).toHaveBeenCalledWith({ model: "LessonInstance", originalId: "5", date: "2026-06-11", playerIds: ["8"] });
  });
});
