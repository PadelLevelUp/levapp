import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55) on iOS. The class screen mounts react-query and the live
 * stream, which the unit harness cannot, so this reads the source, as `notifications-switch-wiring.test.ts` does;
 * the decision itself is `invitationLiveAction` (@levelup/config), tested there. Before, iOS re-read the open class
 * and opened its invited list on ANY class's `notify_sent`, and did nothing for an answer whose row was not on screen.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_ROOT = path.resolve(HERE, "../../..");
const DETAIL = fs.readFileSync(path.join(MOBILE_ROOT, "app/class/[id].tsx"), "utf8");

describe("the iOS class screen's live invitations (ND6, PAD-773)", () => {
  it("[CALENDAR-EVENT-DETAIL-55] the class screen decides through the shared helper", () => {
    expect(DETAIL).toMatch(/const live = invitationLiveAction\(evt, suggestionsInstanceId, rowIds\);/);
    // A send opens the list only through the helper's answer for this class.
    expect(DETAIL).not.toMatch(/evt\.type === "notify_sent"/);
    expect(DETAIL).toMatch(/if \(live === "refetch_and_open"\) \{\s*void invalidateClassInstance\(queryClient, event\);\s*setInvitationsOpen\(true\);/);
    // An answer patches the row on screen, or re-reads this class when its row is not there.
    expect(DETAIL).not.toMatch(/evt\.type === "notification_responded"/);
    expect(DETAIL).toMatch(/if \(live === "refetch"\) \{\s*void invalidateClassInstance\(queryClient, event\);\s*return;/);
    expect(DETAIL).toMatch(/if \(live === "patch"\) \{/);
  });
});
