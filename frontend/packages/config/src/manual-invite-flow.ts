/**
 * eligibility.enforcement rule 6a / notifications.manual rule 8 (PAD-562): a manual invitation
 * asks first when any selected student fails the class's bar, through the same check and the
 * same dialog the manual add uses — one dialog for the whole selection. Kept out of the two
 * modals (web ManualNotificationModal, iOS NotifyModal) so the sequence is one contract with one
 * test: check, ask when anyone fails, send on confirm, nothing on cancel. A failed check falls
 * through to the send: the warning never blocks (rule 6).
 *
 * notifications.manual NM5 (the owner, 10 Dec 2026: never refuse a manual invitation for side when any
 * place is open, but ask if the coach is sure): when the check's `sideAsk` names chosen students, a
 * second confirmation names them, after the eligibility one; its yes sends them in `acrossSides`, its no
 * sends nothing. A modal with no `askAcrossSides` sends as before (the server then refuses them for side).
 */
import type { SideAskEntry } from "@levelup/types";

export interface ManualInviteCheck<F> {
  ineligible: F[];
  sideAsk?: SideAskEntry[];
}

export interface ManualInviteFlowDeps<F> {
  /** The students the coach selected. */
  playerIds: string[];
  /** `POST /api/app/notify/eligibility_check` for the selection — the students who FAIL (an array), or
   * the whole answer with its `sideAsk` (NM5). */
  check: (playerIds: string[]) => Promise<F[] | ManualInviteCheck<F>>;
  /** `POST /api/app/notify/manual` for the selection; `acrossSides` only when the coach confirmed some (NM5). */
  send: (playerIds: string[], acrossSides?: string[]) => Promise<void>;
  ui: {
    /** Open the confirmation; `proceed` is what its confirm button calls. */
    askEligibility: (failing: F[], proceed: () => Promise<void>) => void;
    /** NM5: open the across-sides confirmation; `proceed` is what its yes calls. */
    askAcrossSides?: (asked: SideAskEntry[], proceed: () => Promise<void>) => void;
  };
}

export type ManualInviteFlowOutcome = "sent" | "asked" | "empty";

export async function runManualInviteFlow<F>(deps: ManualInviteFlowDeps<F>): Promise<ManualInviteFlowOutcome> {
  const ids = deps.playerIds;
  if (ids.length === 0) return "empty"; // nothing checked, nothing sent
  let failing: F[] = [];
  let sideAsk: SideAskEntry[] = [];
  try {
    const answer = await deps.check(ids);
    failing = Array.isArray(answer) ? answer : answer.ineligible ?? [];
    sideAsk = Array.isArray(answer) ? [] : answer.sideAsk ?? [];
  } catch {
    failing = []; // rule 6: the warning is a courtesy; a failed check never blocks the send
  }
  const chosen = new Set(ids.map(String));
  const asked = deps.ui.askAcrossSides ? sideAsk.filter((e) => chosen.has(String(e.playerId))) : [];
  let outcome: ManualInviteFlowOutcome = "sent";
  // The send after the eligibility step: straight on, or through the across-sides confirmation (NM5).
  const afterEligibility = async () => {
    if (asked.length > 0 && deps.ui.askAcrossSides) {
      outcome = "asked";
      deps.ui.askAcrossSides(asked, () => deps.send(ids, asked.map((e) => String(e.playerId))));
      return;
    }
    await deps.send(ids);
  };
  if (failing.length > 0) {
    deps.ui.askEligibility(failing, afterEligibility);
    return "asked";
  }
  await afterEligibility();
  return outcome;
}
