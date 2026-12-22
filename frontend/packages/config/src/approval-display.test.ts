import { describe, expect, it } from "vitest";

import { approvalQueuePreview } from "./approval-display";

describe("PAD-574 the approval card's queue preview (semi-auto-approval rule 7)", () => {
  it("[NOTIFICATIONS-SEMI-AUTO-APPROVAL-9] previews the first five of a list and says how many are hidden; expanded shows all", () => {
    const q = [1, 2, 3, 4, 5, 6, 7];
    expect(approvalQueuePreview(q, false)).toEqual({ shown: q.slice(0, 5), hidden: 2 });
    expect(approvalQueuePreview(q, true)).toEqual({ shown: q, hidden: 0 });
    expect(approvalQueuePreview(q.slice(0, 5), false)).toEqual({ shown: q.slice(0, 5), hidden: 0 });
  });
});
