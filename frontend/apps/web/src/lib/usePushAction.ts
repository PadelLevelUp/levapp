import { useEffect, useState } from "react";
import { claimPushAction, subscribePushActions, type PushAnswer } from "@/lib/pushActions";

/** The push answer waiting for this message's bubble, once (rule 12). */
export function usePushAction(messageId: string | number): PushAnswer | null {
  const [action, setAction] = useState<PushAnswer | null>(null);
  useEffect(() => {
    const take = () => {
      const pending = claimPushAction(messageId);
      if (pending) setAction(pending);
    };
    take();
    return subscribePushActions(take);
  }, [messageId]);
  return action;
}
