/**
 * settings.tutorials NT5 (invite-simulation N5): the tutorial lookup's words for a new-engine answer, one
 * entry per open spot type: the side word (NT1's), the level when the type has one, the entry's lines
 * (N6's: the stage, or each `not_in_pool` reason) and, when ranked, "#rank" with the tier's name.
 * Shared by the shells: the web lookup renders it, and so does the iOS lookup on a new-engine class
 * (`EngineLookupVerdict`, mounted under the new-engine results: SETTINGS-TUTORIALS-21).
 */
import type { EngineExplain } from "@levelup/types";
import { engineSideKey, engineTierLabel } from "./engine-approval-display";
import { engineVerdictLines } from "./engine-verdict-copy";
import type { I18nText } from "./invite-simulation";

export interface EngineExplainLine {
  sideKey: string;
  levelLabel: string | null;
  lines: I18nText[];
  rank: I18nText | null;
  tier: I18nText | null;
}

/** Whether an explain answer is the new engine's (one entry per spot type) rather than the old one. */
export function isEngineExplain(answer: unknown): answer is EngineExplain {
  return !!answer && typeof answer === "object" && (answer as { engine?: unknown }).engine === "new"
    && Array.isArray((answer as { spotTypes?: unknown }).spotTypes);
}

export function describeEngineExplain(answer: EngineExplain): EngineExplainLine[] {
  return answer.spotTypes.map((entry) => ({
    sideKey: engineSideKey(entry.side),
    levelLabel: entry.levelLabel ?? null,
    lines: engineVerdictLines(entry),
    rank: entry.rank != null ? { key: "tutorials.understandInvites.rank", params: { rank: entry.rank } } : null,
    tier: entry.rank != null && entry.tier != null ? engineTierLabel(entry.tier) : null,
  }));
}
