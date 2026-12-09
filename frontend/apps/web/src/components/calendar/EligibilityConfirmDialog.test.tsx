import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EligibilityConfirmDialog } from "./EligibilityConfirmDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

describe("EligibilityConfirmDialog side ask", () => {
  it("[CLASSES-INSTANCE-ENROLLMENT-44] asks the side, preselected on the open one", () => {
    const onConfirm = vi.fn();
    render(
      <EligibilityConfirmDialog
        open
        ineligible={[]}
        sideAsk={[{ playerId: 7, name: "Student", playerSides: ["right"], openSides: ["left"] }]}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />
    );
    expect(screen.getByTestId("add-side-ask-7-left").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("add-side-ask-7-right").getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("add-side-ask-over-7")).toBeNull();

    fireEvent.click(screen.getByTestId("eligibility-confirm-proceed"));
    expect(onConfirm).toHaveBeenLastCalledWith({ "7": "left" });

    fireEvent.click(screen.getByTestId("add-side-ask-7-right"));
    expect(screen.getByTestId("add-side-ask-over-7")).toBeTruthy();
    fireEvent.click(screen.getByTestId("eligibility-confirm-proceed"));
    expect(onConfirm).toHaveBeenLastCalledWith({ "7": "right" });
  });
});
