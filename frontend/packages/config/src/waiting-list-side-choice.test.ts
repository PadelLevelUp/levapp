import { describe, expect, it } from "vitest";

import { sideFullWaitingSide, waitingListAbsoluteSide, waitingListSideChoice } from "./waiting-list-side-choice";
import { localeT } from "./testkit/locale-t";

describe("PAD-920 the student's side choice on the waiting list (notifications.config rule 20)", () => {
  it("[NOTIFICATIONS-CONFIG-73] offers own, other or both only when the coach turned it on, and sends the absolute side", () => {
    const options = waitingListSideChoice({ engineVersion: "new", waitingListSideChoice: true })!;
    expect(options.map((o) => o.value)).toEqual(["own", "other", "both"]);
    expect(options.map((o) => localeT("pt")(o.labelKey))).toEqual(["O meu lado", "O outro lado", "Ambos"]);
    expect(options.map((o) => localeT("en")(o.labelKey))).toEqual(["My side", "The other side", "Both"]);
    // engine-settings rule 4 (22 Dec 2026): the join sends the absolute side the choice means.
    expect(waitingListAbsoluteSide("own", "left")).toBe("left");
    expect(waitingListAbsoluteSide("other", "left")).toBe("right");
    expect(waitingListAbsoluteSide("both", "left")).toBe("both");
    expect(waitingListAbsoluteSide("own", "both")).toBe("both");
    expect(waitingListAbsoluteSide("other", null)).toBe("both");
    // Off, or an old-engine class: today's absolute choice.
    expect(waitingListSideChoice({ engineVersion: "new", waitingListSideChoice: false })).toBeNull();
    expect(waitingListSideChoice({ engineVersion: "old", waitingListSideChoice: true })).toBeNull();
    expect(waitingListSideChoice({})).toBeNull();
  });

  it("[NOTIFICATIONS-CONFIG-76] after side_full waiting joins the asked side, sent as that side", () => {
    // A left-only student asking for the right side; a {left, right} student asking for the left.
    expect(sideFullWaitingSide("right")).toBe("right");
    expect(sideFullWaitingSide("left")).toBe("left");
  });
});
