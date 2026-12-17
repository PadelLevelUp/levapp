import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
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

import { EligibilityConfirmDialog } from "./eligibility-confirm-dialog";

describe("EligibilityConfirmDialog side ask", () => {
  it("[CLASSES-INSTANCE-ENROLLMENT-46] asks the side, preselected on the open one", async () => {
    const onConfirm = vi.fn();
    const ui = await renderNative(
      <EligibilityConfirmDialog
        open
        ineligible={[]}
        sideAsk={[{ playerId: 7, name: "Student", playerSides: ["right"], openSides: ["left"] }]}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />
    );
    expect(ui.byTestId("add-side-ask-7-left").props.accessibilityState).toEqual({ checked: true });
    expect(ui.byTestId("add-side-ask-7-right").props.accessibilityState).toEqual({ checked: false });
    expect(ui.queryByTestId("add-side-ask-over-7")).toBeNull();

    await ui.press("eligibility-confirm-proceed");
    expect(onConfirm).toHaveBeenLastCalledWith({ "7": "left" });

    await ui.press("add-side-ask-7-right");
    expect(ui.byTestId("add-side-ask-over-7")).toBeTruthy();
    await ui.press("eligibility-confirm-proceed");
    expect(onConfirm).toHaveBeenLastCalledWith({ "7": "right" });
  });
});
