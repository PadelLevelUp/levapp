/**
 * PAD-920 / PAD-960 (dashboard.blocks NA2): the coach alert card's words, the same on web
 * (`NeedsYouQueue`) and iOS (`blocks.tsx`). One card per class: the line sums the class's spots,
 * names each side's ("1 esquerda, 1 direita"), or the one side all of them have, and always the class's
 * day and start time.
 */
import type { DashboardNeedsYouEngineAlert, EngineAlertSpot } from "@levelup/types";
import { classDayParts, type I18nText } from "./invite-simulation";

export interface EngineAlertCopy {
  titleKey: string;
  line: I18nText;
  hintKey: string;
  testId: string;
  /** NA6: the held-by-side line, or null when the coach's list holds nobody kept out by side. */
  heldBySide: I18nText | null;
  heldBySideTestId: string;
}

const BASE = "dashboard.needsYou.engineAlert";
const SIDE_KEY = { left: `${BASE}.sideLeft`, right: `${BASE}.sideRight` } as const;
const PART_KEY = { left: `${BASE}.partLeft`, right: `${BASE}.partRight`, either: `${BASE}.partEither` } as const;
const PARAM = ["a", "b", "c"] as const;
const N_PARAM = { left: "nLeft", right: "nRight", either: "nEither" } as const;

/** The item's spots; a server before PAD-960 sent one side and one count instead. */
function spotsOf(item: DashboardNeedsYouEngineAlert): EngineAlertSpot[] {
  if (item.spots?.length) return item.spots;
  return [{ side: item.side, count: item.count, levelId: item.levelId, levelLabel: item.levelLabel }];
}

export function engineAlertCopy(item: DashboardNeedsYouEngineAlert, language: string | undefined): EngineAlertCopy {
  const { weekday, day } = classDayParts(item.date, language);
  const spots = spotsOf(item);
  const count = spots.reduce((sum, s) => sum + s.count, 0);
  const params: Record<string, string | number> = {
    count,
    class: item.classTitle,
    weekday,
    day,
    time: item.timeLabel ?? item.startTime ?? "",
  };
  // One entry per side: the server sends one per spot type, and two levels on one side still read as one side.
  const bySide = new Map<"left" | "right" | "either", number>();
  for (const s of spots) bySide.set(s.side ?? "either", (bySide.get(s.side ?? "either") ?? 0) + s.count);
  const sides = [...bySide.keys()];
  let line: I18nText;
  if (sides.length === 1 && sides[0] === "either") {
    line = { key: `${BASE}.line`, params };
  } else if (sides.length === 1) {
    line = { key: `${BASE}.lineSided`, params: { ...params, sideKey: SIDE_KEY[sides[0] as "left" | "right"] } };
  } else {
    const parts: Record<string, string | number> = {};
    sides.forEach((side, i) => {
      parts[N_PARAM[side]] = bySide.get(side) ?? 0;
      parts[`${PARAM[i]}Key`] = PART_KEY[side];
    });
    line = { key: `${BASE}.lineParts${sides.length}`, params: { ...params, ...parts } };
  }
  return {
    titleKey: `${BASE}.title`,
    line,
    hintKey: `${BASE}.hint`,
    testId: `needs-you-engine-alert-${item.lessonInstanceId}`,
    heldBySide: item.heldBySide && item.heldBySide > 0 ? { key: `${BASE}.heldBySide`, params: { count: item.heldBySide } } : null,
    heldBySideTestId: `needs-you-held-by-side-${item.lessonInstanceId}`,
  };
}
