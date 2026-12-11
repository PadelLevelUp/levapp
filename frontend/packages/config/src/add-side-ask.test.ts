import { describe, expect, it } from "vitest";
import { addPlayerSidesOf, isOverOnSide, preselectedAddSide } from "./add-side-ask";

describe("add side ask", () => {
  it("[CLASSES-INSTANCE-ENROLLMENT-45] preselects the first open side, left before right", () => {
    expect(preselectedAddSide({ openSides: ["right", "left"] })).toBe("left");
    expect(preselectedAddSide({ openSides: ["right"] })).toBe("right");
    expect(preselectedAddSide({ openSides: [] })).toBeNull();
  });
  it("[CLASSES-INSTANCE-ENROLLMENT-45] a side outside openSides is over", () => {
    expect(isOverOnSide({ openSides: ["left"] }, "right")).toBe(true);
    expect(isOverOnSide({ openSides: ["left"] }, "left")).toBe(false);
  });
  it("[CLASSES-INSTANCE-ENROLLMENT-45] builds addPlayerSides keyed by player id", () => {
    expect(addPlayerSidesOf({ 7: "left", 9: "right" })).toEqual({ "7": "left", "9": "right" });
  });
});
