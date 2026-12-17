import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/auth/AuthContext";
import { acceptPushAction, claimTheAsk, clearPushActions, parsePushAction } from "@/lib/pushActions";

/**
 * notifications.push-actions rule 12 (PAD-936): the page's end of a web push's Yes/No. The service
 * worker hands `{messageId, conversationId, action}` to an open window by `postMessage`, or keeps it
 * for a window it opened, which asks once it has loaded. A signed-in page opens that conversation and
 * the message's bubble answers (`usePushAction`, `@/lib/usePushAction`); a signed-out page drops it, and never asks, so
 * nothing is posted after a later sign-in.
 */
export function PushActionBridge() {
  const { isAuthenticated, loading } = useAuth();
  const navigate = useNavigate();
  const signedIn = useRef(false);
  signedIn.current = isAuthenticated && !loading;

  useEffect(() => {
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const onMessage = (event: MessageEvent) => {
      const msg = parsePushAction(event.data);
      if (!msg || !signedIn.current) return;
      if (!acceptPushAction(msg)) return;
      navigate(`/messages/${msg.conversationId}?message=${msg.messageId}`);
    };
    sw.addEventListener("message", onMessage as EventListener);
    return () => sw.removeEventListener("message", onMessage as EventListener);
  }, [navigate]);

  // A sign-out forgets any answer still waiting for its bubble.
  useEffect(() => {
    if (!loading && !isAuthenticated) clearPushActions();
  }, [loading, isAuthenticated]);

  useEffect(() => {
    if (loading || !claimTheAsk() || !isAuthenticated) return;
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    sw?.ready
      .then((registration) => registration.active?.postMessage({ type: "push-action-pending?" }))
      .catch(() => undefined);
  }, [loading, isAuthenticated]);

  return null;
}
