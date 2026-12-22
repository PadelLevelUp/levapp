import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { EngineInviteMeta, EngineRespondAction } from "@levelup/types";
import { engineInviteStartMs, engineInviteState, engineInviteTestIds, joinRefusalOf } from "@levelup/config";
import { isStaleAnswer, respondToEngineInvitation } from "@/api/notificationEngine";

/**
 * PAD-920 (notifications.invitations NB1–NB4): the answer area of a new-engine invitation bubble.
 * The state comes from the message's metadata, which the backend keeps current with
 * `message_edited`; `engineInviteState` (shared with iOS) turns it into buttons or a line. Until the
 * live edit arrives, the answer route's own `action` stands in for it.
 */
const STATE_AFTER: Record<EngineRespondAction, Partial<EngineInviteMeta>> = {
  confirmed: { state: "answered", response: "yes", answeredBy: "student" },
  declined: { state: "answered", response: "no", answeredBy: "student" },
  sorry: { state: "sorry" },
  closed_same_hour: { state: "closed_same_hour" },
  // The class has started: the bubble derives that from `startsAt` on its own.
  class_started: {},
};

export function EngineInviteResponse({ meta, isMine, pushAction = null, messageId }: {
  meta: EngineInviteMeta;
  isMine: boolean;
  /** notifications.push-actions rule 12 (PAD-936): a web push's Yes or No for this bubble, once. */
  pushAction?: "yes" | "no" | null;
  messageId?: number;
}) {
  const { t } = useTranslation();
  const [responding, setResponding] = useState(false);
  // The route's answer for this invitation, until the message's own edit replaces the metadata.
  const [answered, setAnswered] = useState<{ forState: string; patch: Partial<EngineInviteMeta> } | null>(null);
  const shown = answered && answered.forState === meta.state ? { ...meta, ...answered.patch } : meta;
  // "Started" is derived from the clock, so a bubble left open re-renders at the class's start.
  const [, setTick] = useState(0);
  const startMs = engineInviteStartMs(meta);
  useEffect(() => {
    if (startMs === null) return;
    const wait = startMs - Date.now();
    if (wait <= 0 || wait > 2 ** 31 - 1) return;
    const id = setTimeout(() => setTick((n) => n + 1), wait + 50);
    return () => clearTimeout(id);
  }, [startMs]);
  // The coach sent the invitation, so the coach's copy is the sender's (NB3).
  const view = engineInviteState(shown, isMine ? "coach" : "student", new Date());
  const ids = engineInviteTestIds(meta.invitationId);

  const respond = async (action: "yes" | "no", fromPush = false) => {
    if (responding) return;
    setResponding(true);
    try {
      const body = fromPush && messageId != null
        ? { invitationId: meta.invitationId, action, messageId }
        : { invitationId: meta.invitationId, action };
      const result = await respondToEngineInvitation(body);
      // Rule 12: a push answer to an invitation no longer live changed nothing; the bubble stands.
      if (isStaleAnswer(result)) return;
      setAnswered({ forState: meta.state, patch: STATE_AFTER[result.action] ?? {} });
    } catch (err) {
      // NB2: a Yes into a class that was cancelled is refused with 409 class_cancelled; the bubble
      // reads the cancelled line, never a generic error.
      if (joinRefusalOf(err)?.code === "class_cancelled") {
        setAnswered({ forState: meta.state, patch: { state: "class_cancelled" } });
      } else {
        toast.error(t("messages.somethingWentWrong"));
      }
    } finally {
      setResponding(false);
    }
  };

  const pushAnswered = useRef(false);
  useEffect(() => {
    if (!pushAction || isMine || pushAnswered.current) return;
    pushAnswered.current = true;
    void respond(pushAction, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushAction]);

  return (
    <div className="flex gap-2 mt-1.5 ml-1" data-testid={view.testId}>
      {view.buttons ? (
        <>
          <button
            data-testid={ids.yes}
            onClick={() => respond("yes")}
            disabled={responding}
            className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
          >
            {responding ? "…" : t("messages.yes")}
          </button>
          <button
            data-testid={ids.no}
            onClick={() => respond("no")}
            disabled={responding}
            className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
          >
            {t("messages.no")}
          </button>
        </>
      ) : view.labelKey ? (
        <span
          className={
            view.state === "answered" && shown.response === "yes"
              ? "text-xs font-medium px-3 py-1.5 rounded-full bg-success/15 text-success"
              : view.state === "open"
                ? "text-xs text-muted-foreground italic"
                : "text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground"
          }
        >
          {t(view.labelKey)}
        </span>
      ) : null}
    </div>
  );
}
