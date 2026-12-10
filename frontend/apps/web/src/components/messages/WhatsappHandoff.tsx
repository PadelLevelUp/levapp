/**
 * messaging.whatsapp-handoff (PAD-972) on web: which of the open conversation's messages offer "send by
 * WhatsApp", and what the action does. The decision and the link are `@levelup/config`'s (wave 1), so web and
 * iOS decide alike; this provider gives them the conversation and the coach's roster row for the student.
 *
 * - A usable number: WhatsApp opens in a new tab with the bubble's text and one link line (rules 7, 10).
 * - No usable number: the student's phone field opens (rule 6, criterion 8), with the country list (rule 5,
 *   criterion 13); saving goes through the coach's edit of the student (`POST /app/edit_player`) and reads
 *   the roster again, so the same action then opens WhatsApp.
 * - Once WhatsApp opened, the server records it (rule 9, criteria 11 and 19) and the page's copy of the message
 *   takes the time (`onRecorded`), so the bubble's "Aberto no WhatsApp" line appears without a reload.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  buildWhatsappLink,
  openThenRecord,
  splitStoredPhone,
  tidyPhoneField,
  toWhatsappNumber,
  whatsappHandoffLink,
  whatsappHandoffOffered,
  whatsappHandoffText,
  type HandoffLinkKind,
  type PhoneFieldValue,
} from "@levelup/config";
import { queryKeys } from "@levelup/hooks";
import type { CoachPlayer, Conversation, Message } from "@/types";
import { editPlayer } from "@/api/players";
import { recordWhatsappOpened } from "@/api/messages";
import { usePublicWebOrigin } from "@/lib/publicWebLink";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PhoneWithCountryField } from "@/components/players/PhoneWithCountryField";

interface Handoff {
  offered: (message: Message) => boolean;
  send: (message: Message) => void;
}

const HandoffContext = createContext<Handoff | null>(null);

/** The action for a message, or null when this conversation offers none (a student viewing, no roster row). */
export function useWhatsappHandoff(): Handoff | null {
  return useContext(HandoffContext);
}

const INTRO_KEY: Record<HandoffLinkKind, string> = {
  activation: "messages.whatsapp.introActivation",
  class: "messages.whatsapp.introClass",
  app: "messages.whatsapp.introApp",
};

interface ProviderProps {
  conversation: Conversation;
  roster: CoachPlayer[] | undefined;
  isCoach: boolean;
  children: ReactNode;
  /** The clock; tests pin it. */
  now?: () => Date;
  /** The opening was recorded (rule 9): the page puts the time on its copy of the message. */
  onRecorded?: (messageId: string, whatsappOpenedAt: string) => void;
}

export function WhatsappHandoffProvider({
  conversation, roster, isCoach, children, now = () => new Date(), onRecorded,
}: ProviderProps) {
  const { t } = useTranslation();
  // Criterion 22: the links start with the server's public web origin (null while it is read: no action yet).
  const webOrigin = usePublicWebOrigin();
  const [phoneOpen, setPhoneOpen] = useState(false);
  const student = useMemo(
    () =>
      conversation.participantId == null
        ? null
        : (roster ?? []).find((row) => String(row.userId) === String(conversation.participantId)) ?? null,
    [roster, conversation.participantId],
  );
  const messages = conversation.messages;

  const offered = useCallback(
    (message: Message) =>
      whatsappHandoffOffered(message, {
        viewerIsCoach: isCoach,
        // Criterion 20: the payload's own word on a group; participantId is only the first other participant.
        isGroup: conversation.isGroup === true,
        participantId: conversation.participantId,
        student,
        messages: messages ?? [],
        now: now(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `now` is a clock, not a dependency
    [isCoach, conversation.isGroup, conversation.participantId, student, messages],
  );

  const send = useCallback(
    (message: Message) => {
      if (!student || !webOrigin) return;
      const digits = toWhatsappNumber(student.phone);
      if (!digits) {
        setPhoneOpen(true);
        return;
      }
      const link = whatsappHandoffLink(message, student, webOrigin);
      const text = whatsappHandoffText(message.content ?? "", t(INTRO_KEY[link.kind]), link.url);
      // Criterion 19: opened without `noopener` so a blocked tab reads as null (not opened, not recorded); the
      // new tab's link back to this page is cut by hand instead.
      void openThenRecord(
        () => {
          const tab = window.open(buildWhatsappLink(digits, text), "_blank");
          if (!tab) throw new Error("blocked");
          tab.opener = null;
        },
        async () => {
          const { whatsappOpenedAt } = await recordWhatsappOpened(message.id);
          onRecorded?.(String(message.id), whatsappOpenedAt);
        },
      ).then((opened) => {
        if (!opened) toast.error(t("messages.whatsapp.openFailed"));
      });
    },
    [student, webOrigin, t, onRecorded],
  );

  const value = useMemo<Handoff | null>(
    () => (isCoach && student && webOrigin ? { offered, send } : null),
    [isCoach, student, webOrigin, offered, send],
  );

  return (
    <HandoffContext.Provider value={value}>
      {children}
      {student && (
        <StudentPhoneDialog
          open={phoneOpen}
          onOpenChange={setPhoneOpen}
          student={student}
          name={conversation.participantName ?? ""}
        />
      )}
    </HandoffContext.Provider>
  );
}

function StudentPhoneDialog({
  open,
  onOpenChange,
  student,
  name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  student: CoachPlayer;
  name: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [value, setValue] = useState<PhoneFieldValue>(() => splitStoredPhone(student.phone));
  const [saving, setSaving] = useState(false);
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    // Each opening starts from what is stored.
    setLastOpen(open);
    if (open) setValue(splitStoredPhone(student.phone));
  }
  // Rule 5 / criterion 21: what is saved goes through the shared tidying; an unusable number is not saved.
  const tidied = tidyPhoneField(value);
  const usable = tidied.ok && tidied.phone !== "";

  const save = async () => {
    setSaving(true);
    try {
      if (!tidied.ok) return;
      await editPlayer(student, { userId: student.userId, phone: tidied.phone });
      await queryClient.invalidateQueries({ queryKey: queryKeys.coachRoster });
      toast.success(t("messages.whatsapp.saved"));
      onOpenChange(false);
    } catch {
      toast.error(t("messages.whatsapp.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="whatsapp-phone-dialog">
        <DialogHeader>
          <DialogTitle>{t("messages.whatsapp.phoneTitle", { name })}</DialogTitle>
          <DialogDescription>{t("messages.whatsapp.phoneDescription")}</DialogDescription>
        </DialogHeader>
        <PhoneWithCountryField value={value} onChange={setValue} disabled={saving} testId="whatsapp-phone" />
        {value.number.trim() !== "" && !usable && (
          <p className="text-sm text-destructive" data-testid="whatsapp-phone-unusable">
            {t("messages.whatsapp.unusable")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("messages.cancel")}
          </Button>
          <Button data-testid="whatsapp-phone-save" onClick={() => void save()} disabled={saving || !usable}>
            {t("messages.whatsapp.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
