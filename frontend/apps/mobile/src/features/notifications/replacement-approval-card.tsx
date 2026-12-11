import type { ApprovalAction } from "@levelup/types";
import * as React from "react";

import { EngineApprovalCard, type EngineApprovalSource } from "./engine-approval-card";

type Props = {
  /** PAD-920 (semi-auto-approval N5): a new-engine request. */
  bundle: EngineApprovalSource;
  /** Render without action buttons (viewing your own message). */
  readOnly?: boolean;
  /** Fires after the server records an answer, for cache/toast follow-up. */
  onResult?: (action: ApprovalAction) => void;
  /** PAD-545 (semi-auto-approval rule 8): "Ignorar" exists only on the class's card; the
   * conversation offers the send buttons alone. */
  allowDismiss?: boolean;
};

/**
 * Coach's approve/dismiss surface for semi-automatic invitation mode: the new engine's request
 * card. PAD-944: the old bundle card is gone; an old `replacement_approval` message shows its
 * stored text only.
 */
export function ReplacementApprovalCard({ bundle, readOnly, onResult, allowDismiss }: Props) {
  return <EngineApprovalCard source={bundle} readOnly={readOnly} onResult={onResult} allowDismiss={allowDismiss} />;
}
