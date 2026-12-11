import { describe, expect, it } from "vitest";
import { iconColor } from "./icon-color";

describe("iconColor: a navigator tint as an icon colour (RN 0.88 ColorValue)", () => {
  it("passes a theme string through unchanged", () => {
    expect(iconColor("#1e3a8a")).toBe("#1e3a8a");
  });
  it("gives the icon's default for null and processed numbers", () => {
    expect(iconColor(null)).toBeUndefined();
    expect(iconColor(0xff0000ff)).toBeUndefined();
  });
});
