/**
 * PAD-770 (semi-auto-approval rule 12b, B-692): the class screen's approval cards follow the class.
 * The screen has no render harness, so its wiring is read from the source.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(join(__dirname, "../../../app/class/[id].tsx"), "utf8");

describe("the class screen re-reads its approval state with the class (PAD-770)", () => {
  it("reads it again whenever the class query is read again", () => {
    expect(src).toContain("dataUpdatedAt: instanceReadAt");
    expect(src).toMatch(/\[isCoach, suggestionsInstanceId, instanceReadAt\]\);/);
  });
});
