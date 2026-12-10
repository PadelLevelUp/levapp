import { describe, it, expect } from "vitest";
import type { EligibilityFailure } from "@levelup/types";
import { describeEligibilityFailure, describeGate, sortGates } from "./invite-simulation";

// PAD-196 (spec: settings.tutorials rules 4–6, notifications.invite-simulation
// rule 12). The backend emits structured codes; this module is the ONE place
// both shells turn them into locale keys, so the eligibility sentence the
// tutorial shows is the sentence the manual-add warning will show.

const failure = (over: Partial<EligibilityFailure>): EligibilityFailure => ({
  attribute: "level",
  operation: "within_n_of_class",
  actual: null,
  threshold: null,
  ladder_distance: null,
  reason: null,
  ...over,
});

describe("describeEligibilityFailure", () => {
  it("says '2 levels below this class' for a positive ladder distance", () => {
    expect(
      describeEligibilityFailure(failure({ threshold: 1, ladder_distance: 2, actual: "5-" })),
    ).toEqual({ key: "tutorials.eligibility.levelBelow", params: { n: 2 } });
  });

  it("uses the singular key for one step and 'above' for a negative distance", () => {
    expect(describeEligibilityFailure(failure({ ladder_distance: -1 }))).toEqual({
      key: "tutorials.eligibility.levelAboveOne",
      params: { n: 1 },
    });
  });

  it("names the fail-closed level cases by their reason code", () => {
    expect(describeEligibilityFailure(failure({ reason: "class_has_no_level" })).key).toBe(
      "tutorials.eligibility.classHasNoLevel",
    );
    expect(describeEligibilityFailure(failure({ reason: "student_has_no_level" })).key).toBe(
      "tutorials.eligibility.studentHasNoLevel",
    );
    expect(describeEligibilityFailure(failure({ reason: "level_not_in_ladder" })).key).toBe(
      "tutorials.eligibility.levelNotInLadder",
    );
  });

  it("names an unknown level operation instead of reading it as a level mismatch (B-257)", () => {
    expect(
      describeEligibilityFailure(
        failure({ reason: "unknown_operation", operation: "made_up", ladder_distance: null }),
      ).key,
    ).toBe("tutorials.eligibility.unknownOperation");
  });

  it("[SETTINGS-TUTORIALS-16] names a rule the server does not know in one sentence, whatever its attribute", () => {
    for (const f of [
      failure({ attribute: "language", operation: "equals", reason: "unknown_attribute", threshold: "en" }),
      failure({ attribute: "unjustified_absences", operation: "made_up", reason: "unknown_operation", threshold: 0 }),
      failure({ attribute: "has_makeups", operation: "made_up", reason: "unknown_operation" }),
    ]) {
      expect(describeEligibilityFailure(f)).toEqual({ key: "tutorials.eligibility.unknownRule" });
    }
    // An unknown level operation keeps its own sentence (B-257).
    expect(describeEligibilityFailure(failure({ reason: "unknown_operation", operation: "made_up" })).key).toBe(
      "tutorials.eligibility.unknownOperation",
    );
  });

  it("renders 'over the unjustified-absence limit (4, limit is 2)' from the record", () => {
    expect(
      describeEligibilityFailure(
        failure({
          attribute: "unjustified_absences",
          operation: "less_than_or_equal",
          actual: 4,
          threshold: 2,
        }),
      ),
    ).toEqual({
      key: "tutorials.eligibility.absencesOver",
      params: { actual: 4, threshold: 2 },
    });
  });

  it("falls back to a generic key for an attribute it does not know", () => {
    expect(describeEligibilityFailure(failure({ attribute: "mystery" })).key).toBe(
      "tutorials.eligibility.generic",
    );
  });
});

describe("gates", () => {
  it("keys on the gate code and formats the window-open instant on the club clock", () => {
    const text = describeGate({
      code: "invitation_window",
      blocked: true,
      opensAt: "2026-07-15T15:00:00",
    });
    expect(text.key).toBe("tutorials.gates.invitation_window");
    // 15:00 UTC in July is 16:00 in Lisbon (WEST).
    expect(text.params?.opensAt).toBe("15/07 16:00");
  });

  it("puts blocked gates first and keeps the engine's order otherwise", () => {
    const sorted = sortGates([
      { code: "auto_notify_disabled", blocked: false },
      { code: "quiet_hours", blocked: true },
      { code: "class_over", blocked: false },
      { code: "invitation_window", blocked: true },
    ]);
    expect(sorted.map((g) => g.code)).toEqual([
      "quiet_hours",
      "invitation_window",
      "auto_notify_disabled",
      "class_over",
    ]);
  });
});

describe("describeGate fallback (settings.tutorials rule 6)", () => {
  it("names a known gate and falls back to a neutral line for a code this build does not know", () => {
    expect(describeGate({ code: "quiet_hours", blocked: true }).key).toBe("tutorials.gates.quiet_hours");
    expect(describeGate({ code: "some_future_gate" as never, blocked: true }).key).toBe("tutorials.gates.unknown");
  });
});
