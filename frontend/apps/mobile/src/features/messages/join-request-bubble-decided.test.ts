import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { joinRequestBubbleState } from "@levelup/config";

/** classes.join-requests NJ7 (PAD-976): a direct join's ask reaches the coach already accepted, and the iOS bubble
 * shows its outcome from the live list, never Accept / Decline (rule 18). Source-reading for the wiring (the bubble
 * pulls in reanimated and gesture-handler); the state itself is the shared helper's. */
const BUBBLE = readFileSync(resolve(__dirname, "components/message-bubble.tsx"), "utf8");
const SCREEN = readFileSync(resolve(__dirname, "../../../app/conversation/[id].tsx"), "utf8");

describe("a direct join's ask on iOS (NJ7, rule 18)", () => {
  it("[CLASSES-JOIN-REQUESTS-65] the coach's bubble reads the live request and shows the outcome", () => {
    expect(SCREEN).toContain('m.metadata?.joinRequest?.status === "pending"');
    expect(SCREEN).toContain("queryFn: classJoinRequestsApi.listClassJoinRequests");
    expect(SCREEN).toContain("joinRequestLive={joinRequestLiveFor(item)}");
    expect(BUBBLE).toContain("joinRequestBubbleState(joinRequestMeta, joinRequestLive, { own })");
    expect(BUBBLE).toMatch(/joinRequest\.kind === "actions" \?[\s\S]*classRequests\.coachStatus\.\$\{joinRequest\.status/);
    expect(joinRequestBubbleState({ id: 77, status: "pending" }, { id: 77, status: "accepted" }, { own: false })).toEqual({
      kind: "outcome",
      status: "accepted",
    });
  });
});
