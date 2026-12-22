/**
 * PAD-920 (notifications.config rule 20; notifications.engine-settings rule 4): with the coach's
 * `waitingListSideChoice` on, a student joining a new-engine class's waiting list picks their side
 * relative to their own, "my side", "the other side" or "both". The join sends the absolute side that
 * choice means (engine-settings rule 4, the orchestrator, 22 Dec 2026: a side choice is fixed when it is
 * made). Otherwise (the setting off, or an old-engine class) the choice is today's absolute one, and
 * `waitingListSideChoice` returns null.
 */
import type { PlayerSide, WaitingListSides } from "@levelup/types";

export interface WaitingListSideOption {
  value: WaitingListSides;
  labelKey: string;
  testId: string;
}

export const WAITING_LIST_SIDE_OPTIONS: WaitingListSideOption[] = [
  { value: "own", labelKey: "calendar.waitingList.sideChoice.own", testId: "waiting-list-side-own" },
  { value: "other", labelKey: "calendar.waitingList.sideChoice.other", testId: "waiting-list-side-other" },
  { value: "both", labelKey: "calendar.waitingList.sideChoice.both", testId: "waiting-list-side-both" },
];

export function waitingListSideChoice(cls: {
  engineVersion?: "old" | "new" | null;
  waitingListSideChoice?: boolean | null;
}): WaitingListSideOption[] | null {
  return cls.engineVersion === "new" && cls.waitingListSideChoice === true ? WAITING_LIST_SIDE_OPTIONS : null;
}

/**
 * The absolute side a relative choice means for this student now (notifications.config rule 20,
 * criterion 73): own is their side, other the opposite one, both is both; a student who plays both
 * sides (or has none) gets both for own and other. The join sends this as `side`, never `sides`.
 */
export function waitingListAbsoluteSide(
  choice: WaitingListSides,
  profileSide: PlayerSide | null | undefined,
): PlayerSide {
  if (choice === "both" || (profileSide !== "left" && profileSide !== "right")) return "both";
  if (choice === "own") return profileSide;
  return profileSide === "left" ? "right" : "left";
}

/**
 * After a `side_full` refusal (notifications.config rule 20, criterion 76), waiting joins the list of
 * the side the student asked for, sent as that absolute side, whatever the coach's side-choice setting.
 */
export function sideFullWaitingSide(requested: PlayerSide): PlayerSide {
  return requested;
}
