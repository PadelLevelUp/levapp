/**
 * classes.instance-enrollment rule 16 (PAD-965): the side a coach's add asks for when the
 * student's side has no open place. Pure helpers shared by web and iOS.
 */
import type { SideAskEntry } from "@levelup/types";

export type AddSide = "left" | "right";

/** The first open side, left before right; null when none is open. */
export function preselectedAddSide(entry: Pick<SideAskEntry, "openSides">): AddSide | null {
  if (entry.openSides.includes("left")) return "left";
  if (entry.openSides.includes("right")) return "right";
  return null;
}

/** True when `side` is not one of the open sides: choosing it puts the class over there. */
export function isOverOnSide(entry: Pick<SideAskEntry, "openSides">, side: AddSide): boolean {
  return !entry.openSides.includes(side);
}

/** The `updates.addPlayerSides` object: `{ [playerId]: side }`. */
export function addPlayerSidesOf(choices: Record<string | number, AddSide>): Record<string, AddSide> {
  const out: Record<string, AddSide> = {};
  for (const [id, side] of Object.entries(choices)) {
    if (side === "left" || side === "right") out[String(id)] = side;
  }
  return out;
}
