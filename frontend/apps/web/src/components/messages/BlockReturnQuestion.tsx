/**
 * calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026): the coach's Yes/No on a student whose
 * removed block had marked them "Não vai" (CALENDAR-STUDENT-BLOCKERS-51). The message's own text lists the
 * classes; this adds "Sim" / "Não" while it is open, and each class's outcome once answered. What to show is
 * the shared `blockReturnBubble` (CSB-50).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { blockReturnBubble, type BlockReturnMeta } from "@levelup/config";
import { answerBlockReturnQuestion } from "@/api/notificationEngine";
import type { Message } from "@/types";

export function BlockReturnQuestion({ message }: { message: Message }) {
  const { t } = useTranslation();
  const stored = (message.metadata as { blockReturn?: BlockReturnMeta } | null | undefined)?.blockReturn;
  const [answered, setAnswered] = useState<BlockReturnMeta | null>(null);
  const [busy, setBusy] = useState(false);
  const meta = answered ?? stored;
  const bubble = blockReturnBubble(message.messageType, meta ? { blockReturn: meta } : null);
  if (bubble.kind === "none") return null;

  const answer = async (value: "yes" | "no") => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await answerBlockReturnQuestion(Number(message.id), value);
      const titles = new Map((stored?.classes ?? []).map((c) => [c.lessonInstanceId, c.title]));
      setAnswered({
        state: res.state,
        answer: res.answer,
        classes: res.classes.map((c) => ({ ...c, title: titles.get(c.lessonInstanceId) ?? null })),
      });
    } catch {
      toast.error(t("messages.blockReturn.failed"));
    } finally {
      setBusy(false);
    }
  };

  if (bubble.kind === "ask") {
    return (
      <div className="mt-1.5 ml-1 flex gap-2" data-testid="block-return-actions">
        <button type="button" data-testid="block-return-yes" disabled={busy} onClick={() => answer("yes")}
          className="rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-60">
          {t("messages.blockReturn.yes")}
        </button>
        <button type="button" data-testid="block-return-no" disabled={busy} onClick={() => answer("no")}
          className="rounded-full border border-border px-4 py-1.5 text-sm font-medium disabled:opacity-60">
          {t("messages.blockReturn.no")}
        </button>
      </div>
    );
  }
  if (bubble.kind === "expired") {
    return <p className="mt-1.5 ml-1 text-xs text-muted-foreground" data-testid="block-return-expired">{t("messages.blockReturn.expired")}</p>;
  }
  return (
    <ul className="mt-1.5 ml-1 space-y-0.5 text-xs text-muted-foreground" data-testid="block-return-outcome">
      {bubble.lines.map((line) => (
        <li key={line.lessonInstanceId} data-testid={`block-return-outcome-${line.lessonInstanceId}`}>
          {line.label} — {t(line.key)}
        </li>
      ))}
    </ul>
  );
}
