import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55) on iOS. The class screen mounts react-query and the live
 * stream, which the unit harness cannot, so this reads the source, as `notifications-switch-wiring.test.ts` does;
 * the decision is `invitationLiveAction` (@levelup/config) and its effect `applyLiveInvitationEvent`, both tested behaviourally. Before, iOS re-read the open class
 * and opened its invited list on ANY class's `notify_sent`, and did nothing for an answer whose row was not on screen.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_ROOT = path.resolve(HERE, "../../..");
const DETAIL = fs.readFileSync(path.join(MOBILE_ROOT, "app/class/[id].tsx"), "utf8");

describe("the iOS class screen's live invitations (ND6, PAD-773)", () => {
  it("[CALENDAR-EVENT-DETAIL-55] the class screen hands every live event to the tested module", () => {
    expect(DETAIL).toMatch(/applyLiveInvitationEvent\(evt, \{\s*queryClient,\s*key: queryKeys\.classInstance\(event\),\s*openInstanceId: liveInstanceId,/);
    expect(DETAIL).toMatch(/invalidate: \(\) => void invalidateClassInstance\(queryClient, event\),/);
    expect(DETAIL).toMatch(/openInvitations: \(\) => setInvitationsOpen\(true\),/);
    // Its own matching is gone: no handler of its own for either event.
    expect(DETAIL).not.toMatch(/evt\.type === "notify_sent"/);
    expect(DETAIL).not.toMatch(/evt\.type === "notification_responded"/);
  });

  it("[CALENDAR-EVENT-DETAIL-55] the open class's id falls back as web's does", () => {
    expect(DETAIL).toMatch(/const liveInstanceId = suggestionsInstanceId \?\? liveInstanceIdOf\(instance, event\);/);
  });
});
