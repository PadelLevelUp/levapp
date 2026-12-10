/**
 * PAD-966 (notifications.manual NM4, MANUAL-17), the iOS twin of web's
 * ManualNotificationModal.refusals.test.tsx: each refusal of a manual invitation reads as its own
 * cause, never "marked himself unavailable" unless it is a real block; an unknown cause is neutral.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, CoachPlayer, StudentGroup } from "@levelup/types";

import { renderNative } from "@/test/render-native";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@rn-primitives/portal", () => ({ PortalHost: () => null }));
vi.mock("./eligibility-confirm-dialog", () => ({ EligibilityConfirmDialog: () => null }));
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
vi.mock("@/components/ui/spinner", () => ({ Spinner: () => null }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast }));

const groups = [
  { id: "all_students", label: "All students", players: [{ id: "8", name: "Rui Fine", levelCode: "B2", levelId: "2" }] },
] as unknown as StudentGroup[];
const roster = [
  { id: "c8", coachId: "1", playerId: "8", userId: "18", name: "Rui Fine", email: "", isActive: true },
] as unknown as CoachPlayer[];

const mutateAsync = vi.hoisted(() => vi.fn());
vi.mock("./hooks", () => ({
  useNotificationGroups: () => ({ data: groups, isPending: false }),
  useSendManualNotifications: () => ({ mutateAsync, isPending: false }),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: roster }) }));
vi.mock("@levelup/api", () => ({
  playersApi: { getCoachPlayers: vi.fn() },
  notificationEngineApi: { checkEligibility: vi.fn().mockResolvedValue({ ineligible: [] }) },
}));

import { NotifyModal } from "./notify-modal";

const event = { model: "LessonInstance", originalId: "5", date: "2027-07-13" } as unknown as CalendarEvent;
const refusal = (status: number, code?: string) =>
  Object.assign(new Error("refused"), { response: { status, data: { error: code, code } } });

async function send(onClose: () => void) {
  const ui = await renderNative(createElement(NotifyModal, { open: true, onClose, event, existingPlayerIds: [] }));
  await ui.changeText("class-notify-search", "R");
  await ui.press("notify-player-8");
  await ui.press("class-notify-send");
  return ui;
}

beforeEach(() => {
  mutateAsync.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
});

describe("NotifyModal: a refused manual invitation says why (PAD-966)", () => {
  it("[NOTIFICATIONS-MANUAL-17] iOS says no open spot, not unavailable", async () => {
    mutateAsync.mockResolvedValue({ sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "no_open_spot" }] });
    await send(vi.fn());
    expect(toast.warning).toHaveBeenCalledWith("calendar.notify.refusedNoOpenSpot");
    expect(toast.error).not.toHaveBeenCalledWith("calendar.unavailable.blocked");
  });

  it("[NOTIFICATIONS-MANUAL-17] a real block still reads as unavailable", async () => {
    mutateAsync.mockResolvedValue({ sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "unavailable" }] });
    await send(vi.fn());
    expect(toast.error).toHaveBeenCalledWith("calendar.unavailable.blocked");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-MANUAL-18] an unknown cause is neutral", async () => {
    mutateAsync.mockResolvedValue({ sent: 0, blocked: [{ playerId: "8", name: "Rui Fine", cause: "something_new" }] });
    await send(vi.fn());
    expect(toast.warning).toHaveBeenCalledWith("calendar.notify.refusedOther");
    expect(toast.error).not.toHaveBeenCalledWith("calendar.unavailable.blocked");
  });

  it("[NOTIFICATIONS-MANUAL-20] iOS says the class has no open spot on a 409 NO_OPEN_SPOT", async () => {
    mutateAsync.mockRejectedValue(refusal(409, "NO_OPEN_SPOT"));
    const onClose = vi.fn();
    await send(onClose);
    expect(toast.error).toHaveBeenCalledWith("calendar.notify.noOpenSpot");
    expect(toast.error).not.toHaveBeenCalledWith("calendar.notify.failedSendInvitations");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-MANUAL-21] the send puts the keyboard away first", async () => {
    const { Keyboard } = await import("react-native");
    const dismiss = vi.spyOn(Keyboard, "dismiss");
    mutateAsync.mockRejectedValue(refusal(409, "NO_OPEN_SPOT"));
    await send(vi.fn());
    expect(dismiss).toHaveBeenCalled();
    expect(dismiss.mock.invocationCallOrder[0]).toBeLessThan(mutateAsync.mock.invocationCallOrder[0]);
    dismiss.mockRestore();
  });
});
