import { describe, expect, it } from "vitest";
import type { EngineExplain } from "@levelup/types";
import { describeEngineExplain, isEngineExplain } from "./engine-explain";

const answer: EngineExplain = {
  engine: "new",
  playerId: "7",
  name: "Student Seven",
  spotTypes: [
    {
      side: "left", levelId: 3, levelLabel: "B1", stage: "not_in_pool", tier: null, rank: null,
      reasons: [{ code: "eligibility", failures: [{ attribute: "level", operation: "same_as_class", reason: "above", distance: 1 } as never] }],
    },
    { side: "right", levelId: null, levelLabel: null, stage: "waiting", tier: 3, rank: 2 },
    { side: null, levelId: null, levelLabel: null, stage: "a_stage_nobody_knows", tier: null, rank: null },
  ],
};

describe("describeEngineExplain", () => {
  it("[SETTINGS-TUTORIALS-17] a new-engine lookup answer reads per spot type", () => {
    const [left, right, either] = describeEngineExplain(answer);

    expect(left.sideKey).toBe("players.sideLeft");
    expect(left.levelLabel).toBe("B1");
    expect(left.lines).toHaveLength(1);
    expect(left.lines[0].key).not.toBe("tutorials.engine.other");          // the failure's own sentence
    expect(left.rank).toBeNull();

    expect(right.sideKey).toBe("players.sideRight");
    expect(right.lines).toEqual([{ key: "tutorials.engine.stage.waiting" }]);
    expect(right.rank).toEqual({ key: "tutorials.understandInvites.rank", params: { rank: 2 } });
    expect(right.tier).toEqual({ key: "calendar.detail.tierGroup", params: { n: 2 } });

    expect(either.sideKey).toBe("tutorials.engine.sideEither");
    expect(either.lines).toEqual([{ key: "tutorials.engine.other" }]);
  });

  it("[SETTINGS-TUTORIALS-17] tells the new engine's answer from the old one", () => {
    expect(isEngineExplain(answer)).toBe(true);
    expect(isEngineExplain({ stage: "eligibility", details: {} })).toBe(false);
    expect(isEngineExplain(null)).toBe(false);
  });
});
