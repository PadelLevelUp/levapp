import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { ACROSS_SIDES_LINE_KEY, acrossSidesLine } from "./manual-across-sides";
import { runManualInviteFlow } from "./manual-invite-flow";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const locale = (lang: string) =>
  JSON.parse(fs.readFileSync(path.resolve(HERE, `../../../src/locales/${lang}/calendar.json`), "utf8")).calendar.notify.acrossSides;

describe("the across-sides confirmation (notifications.manual NM5)", () => {
  it("[NOTIFICATIONS-MANUAL-26] the across-sides line names the student, their side and the open side", () => {
    const line = acrossSidesLine({ playerId: 5, playerSides: ["left"], openSides: ["right"] }, "Rita");
    expect(line).toEqual({
      key: ACROSS_SIDES_LINE_KEY, name: "Rita",
      sideKey: "calendar.notify.acrossSides.left", openSideKey: "calendar.notify.acrossSides.right",
    });
    for (const lang of ["pt", "en"]) {
      const copy = locale(lang);
      for (const k of ["title", "body", "line", "left", "right", "confirm", "cancel"]) expect(copy[k], `${lang}.${k}`).toBeTruthy();
      expect(copy.line).toContain("{{name}}");
      expect(copy.line).toContain("{{side}}");
      expect(copy.line).toContain("{{open}}");
    }
  });

  it("[NOTIFICATIONS-MANUAL-26] the flow asks after the bar, and sends the confirmed students in acrossSides", async () => {
    const send = vi.fn(async (_ids: string[], _across?: string[]) => {});
    const failing = [{ playerId: "7" }];
    let eligibilityYes: (() => Promise<void>) | null = null;
    let sidesYes: (() => Promise<void>) | null = null;
    const askAcrossSides = vi.fn((_a: unknown, p: () => Promise<void>) => { sidesYes = p; });
    const outcome = await runManualInviteFlow({
      playerIds: ["7", "8"],
      check: async () => ({ ineligible: failing, sideAsk: [
        { playerId: 8, playerSides: ["left"], openSides: ["right"] },
        { playerId: 99, playerSides: ["left"], openSides: ["right"] },   // not chosen: never asked
      ] }),
      send,
      ui: { askEligibility: (_f, p) => { eligibilityYes = p; }, askAcrossSides },
    });
    expect(outcome).toBe("asked");
    expect(askAcrossSides).not.toHaveBeenCalled();             // the bar first
    await eligibilityYes!();
    expect(askAcrossSides).toHaveBeenCalledWith([{ playerId: 8, playerSides: ["left"], openSides: ["right"] }], expect.any(Function));
    expect(send).not.toHaveBeenCalled();                      // nothing until the coach's yes
    await sidesYes!();
    expect(send).toHaveBeenCalledWith(["7", "8"], ["8"]);
  });

  it("[NOTIFICATIONS-MANUAL-26] with no askAcrossSides (or nobody across sides) the send is as before", async () => {
    const send = vi.fn(async () => {});
    const sideAsk = [{ playerId: 8, playerSides: ["left" as const], openSides: ["right" as const] }];
    expect(await runManualInviteFlow({ playerIds: ["8"], check: async () => ({ ineligible: [], sideAsk }), send,
      ui: { askEligibility: vi.fn() } })).toBe("sent");
    expect(send).toHaveBeenCalledWith(["8"]);
  });
});
