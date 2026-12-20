import { describe, expect, it } from "vitest";

import { blockReturnBubble } from "./block-return-question";

const TYPE = "block_return_question";
const NOW = new Date("2026-12-01T10:00:00Z");
const classes = [
  { lessonInstanceId: 1, start: "2026-12-02T19:00:00", title: "A", outcome: null },
  { lessonInstanceId: 2, start: "2026-12-03T19:00:00", title: "B", outcome: null },
];

describe("blockReturnBubble", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-50] the bubble's state from the question's metadata", () => {
    expect(blockReturnBubble(TYPE, { blockReturn: { state: "open", classes } }, NOW)).toEqual({ kind: "ask" });

    const yes = blockReturnBubble(TYPE, {
      blockReturn: { state: "answered", answer: "yes", classes: [
        { ...classes[0], outcome: "restored" }, { ...classes[1], outcome: "kept_full" }] },
    }, NOW);
    expect(yes.kind).toBe("answered");
    expect(yes.kind === "answered" && yes.lines.map((l) => l.key)).toEqual([
      "messages.blockReturn.restored", "messages.blockReturn.keptFull"]);

    const no = blockReturnBubble(TYPE, { blockReturn: { state: "answered", answer: "no", classes } }, NOW);
    expect(no.kind === "answered" && no.lines.map((l) => l.key)).toEqual([
      "messages.blockReturn.notBack", "messages.blockReturn.notBack"]);

    expect(blockReturnBubble(TYPE, { blockReturn: { state: "expired", classes } }, NOW)).toEqual({ kind: "expired" });
    expect(blockReturnBubble(TYPE, { blockReturn: { state: "open", classes } }, new Date("2026-12-03T19:30:00Z")))
      .toEqual({ kind: "expired" });
    expect(blockReturnBubble(TYPE, { blockReturn: { state: "open", classes } }, new Date("2026-12-02T19:30:00Z")))
      .toEqual({ kind: "ask" });

    expect(yes.kind === "answered" && yes.lines[0].label).toBe("A · 02/12 19:00");

    expect(blockReturnBubble("text", { blockReturn: { state: "open", classes } }, NOW)).toEqual({ kind: "none" });
    expect(blockReturnBubble(TYPE, null, NOW)).toEqual({ kind: "none" });
  });

  it("[CALENDAR-STUDENT-BLOCKERS-54] a failed give-back reads failed", () => {
    const b = blockReturnBubble(TYPE, {
      blockReturn: { state: "answered", answer: "yes", classes: [{ ...classes[0], outcome: "failed" }] },
    }, NOW);
    expect(b.kind === "answered" && b.lines.map((l) => l.key)).toEqual(["messages.blockReturn.outcomeFailed"]);
  });
});
