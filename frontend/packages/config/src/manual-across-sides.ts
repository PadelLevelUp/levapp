/**
 * notifications.manual NM5 (PAD-965; the owner, 10 Dec 2026): the across-sides confirmation's line for one
 * student, the same on web and iOS: the student, the side they play with this coach and the open side.
 */
import type { SideAskEntry } from "@levelup/types";

export const ACROSS_SIDES_LINE_KEY = "calendar.notify.acrossSides.line";

const SIDE_KEYS = {
  left: "calendar.notify.acrossSides.left",
  right: "calendar.notify.acrossSides.right",
} as const;

export interface AcrossSidesLine {
  key: typeof ACROSS_SIDES_LINE_KEY;
  name: string;
  /** i18n key of the side they play (the first, when the entry names more). */
  sideKey: string;
  /** i18n key of the open side they would take. */
  openSideKey: string;
}

export function acrossSidesLine(entry: SideAskEntry, name: string): AcrossSidesLine {
  const side = entry.playerSides[0] ?? "left";
  const open = entry.openSides.find((s) => !entry.playerSides.includes(s)) ?? entry.openSides[0] ?? "right";
  return { key: ACROSS_SIDES_LINE_KEY, name, sideKey: SIDE_KEYS[side], openSideKey: SIDE_KEYS[open] };
}
