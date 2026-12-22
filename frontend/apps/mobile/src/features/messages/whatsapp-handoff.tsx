/**
 * messaging.whatsapp-handoff (PAD-972) on iOS: which of the open conversation's messages offer "send by
 * WhatsApp" (the long-press menu's item and the small mark beside the time, rule 8), and what the action does.
 * The decision and the link are `@levelup/config`'s, shared with web; this provider gives them the
 * conversation and the coach's roster row for the student (the shared `useCoachRoster`, the same
 * `["coach-players"]` entry the players tab reads).
 *
 * - A usable number: WhatsApp opens through the system (`Linking`, WhatsApp's own https universal link).
 * - No usable number: the student's phone field opens over the conversation (rule 6, criterion 8), with the
 *   country list (criterion 13); saving goes through the coach's edit of the student (`useEditPlayer`, which
 *   invalidates the roster), so the same action then opens WhatsApp. A failed save keeps the field open
 *   with what was typed. The keyboard can be put away from inside the dialog and the buttons stay pinned
 *   under the body (the PAD-948 lesson, as the class-delete dialog).
 * - Once `Linking.openURL` resolved, the server records the opening (rule 9, criteria 11 and 19) and the cached
 *   conversation takes the time, so the bubble's "Aberto no WhatsApp" line appears without a reload.
 */
import * as React from "react";
import { Keyboard, Linking, Pressable, ScrollView, View } from "react-native";
import { useTranslation } from "react-i18next";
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
import { messagesApi } from "@levelup/api";
import { useCoachRoster } from "@levelup/hooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getPublicWebOrigin } from "@levelup/api/src/resources/publicWebOrigin";
import type { CoachPlayer, Message } from "@levelup/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { useEditPlayer } from "@/features/players/hooks";
import { PhoneWithCountryField } from "@/features/players/phone-with-country-field";
import { updateMessageInCache } from "./utils";

export interface WhatsappHandoff {
  offered: (message: Message) => boolean;
  send: (message: Message) => void;
}

/**
 * A stable store, not a changing context value: every new message changes what is offered, and a context
 * value that changed with it would render every memoised bubble again (mobile.interaction-performance rule 1,
 * PAD-592). Each bubble subscribes to its own yes/no instead.
 */
class HandoffStore {
  private current: WhatsappHandoff | null = null;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set(next: WhatsappHandoff | null) {
    this.current = next;
    this.listeners.forEach((l) => l());
  }
  get = () => this.current;
}

const HandoffContext = React.createContext<HandoffStore | null>(null);

/** The action, or null when this conversation offers none (a student viewing, no roster row). Read at render. */
export function useWhatsappHandoff(): WhatsappHandoff | null {
  const store = React.useContext(HandoffContext);
  const subscribe = React.useCallback((cb: () => void) => store?.subscribe(cb) ?? (() => undefined), [store]);
  return React.useSyncExternalStore(subscribe, () => store?.get() ?? null);
}

/** Whether `message` carries the action; a bubble re-renders only when this answer changes. */
export function useWhatsappOffered(message: Message): boolean {
  const store = React.useContext(HandoffContext);
  const subscribe = React.useCallback((cb: () => void) => store?.subscribe(cb) ?? (() => undefined), [store]);
  return React.useSyncExternalStore(subscribe, () => {
    const handoff = store?.get();
    return !!handoff && !message.isDeleted && handoff.offered(message);
  });
}

const INTRO_KEY: Record<HandoffLinkKind, string> = {
  activation: "messages.whatsapp.introActivation",
  class: "messages.whatsapp.introClass",
  app: "messages.whatsapp.introApp",
};

interface ProviderProps {
  isCoach: boolean;
  /** The cached conversation (`queryKeys.conversation`) the recorded opening is written into. */
  conversationId: string;
  /** Criterion 20: the payload says the conversation is a group (participantId is only the first other one). */
  isGroup?: boolean;
  /**
   * Criterion 22: the links start with the server's public web origin (`GET /public-web-origin`); this is used
   * only when the server names none or cannot be read (the screen passes the build's web address).
   */
  fallbackOrigin?: string;
  participantId: string | number | null | undefined;
  participantName: string;
  messages: readonly Message[] | undefined;
  children: React.ReactNode;
  /** The clock; tests pin it. */
  now?: () => Date;
}

export function WhatsappHandoffProvider({
  isCoach, conversationId, isGroup = false, fallbackOrigin, participantId, participantName, messages, children,
  now = () => new Date(),
}: ProviderProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const origin = useQuery({
    queryKey: ["public-web-origin"], queryFn: getPublicWebOrigin, staleTime: Infinity, gcTime: Infinity, retry: 1,
    enabled: isCoach,
  });
  const webOrigin = origin.isPending ? null : (origin.data ?? fallbackOrigin ?? null);
  const { data: roster } = useCoachRoster({ enabled: isCoach });
  const [phoneOpen, setPhoneOpen] = React.useState(false);
  const student = React.useMemo(
    () => (participantId == null ? null : (roster ?? []).find((row) => String(row.userId) === String(participantId)) ?? null),
    [roster, participantId],
  );

  const offered = React.useCallback(
    (message: Message) =>
      whatsappHandoffOffered(message, {
        viewerIsCoach: isCoach, isGroup, participantId: participantId ?? null, student, messages: messages ?? [], now: now(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `now` is a clock, not a dependency
    [isCoach, isGroup, participantId, student, messages],
  );

  const send = React.useCallback(
    (message: Message) => {
      if (!student || !webOrigin) return;
      const digits = toWhatsappNumber(student.phone);
      if (!digits) {
        setPhoneOpen(true);
        return;
      }
      const link = whatsappHandoffLink(message, student, webOrigin);
      const text = whatsappHandoffText(message.content ?? "", t(INTRO_KEY[link.kind]), link.url);
      void openThenRecord(
        () => Linking.openURL(buildWhatsappLink(digits, text)),
        async () => {
          const { whatsappOpenedAt } = await messagesApi.recordWhatsappOpened(message.id);
          updateMessageInCache(queryClient, conversationId, message.id, (m) => ({ ...m, whatsappOpenedAt }));
        },
      ).then((opened) => {
        if (!opened) toast.error(t("messages.whatsapp.openFailed"));
      });
    },
    [student, webOrigin, t, queryClient, conversationId],
  );

  const [store] = React.useState(() => new HandoffStore());
  React.useLayoutEffect(() => {
    store.set(isCoach && student && webOrigin ? { offered, send } : null);
  }, [store, isCoach, student, webOrigin, offered, send]);

  return (
    <HandoffContext.Provider value={store}>
      {children}
      {student ? (
        <StudentPhoneDialog open={phoneOpen} onOpenChange={setPhoneOpen} student={student} name={participantName} />
      ) : null}
    </HandoffContext.Provider>
  );
}

/** The dialog's own portal host: the country list opens above the panel (B-295), not behind it. */
const PHONE_LIST_HOST = "whatsapp-phone-list";

function StudentPhoneDialog({
  open, onOpenChange, student, name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  student: CoachPlayer;
  name: string;
}) {
  const { t } = useTranslation();
  const editPlayer = useEditPlayer();
  const keyboardUp = useKeyboardVisible();
  const [value, setValue] = React.useState<PhoneFieldValue>(() => splitStoredPhone(student.phone));
  const [lastOpen, setLastOpen] = React.useState(open);
  if (open !== lastOpen) {
    // Each opening starts from what is stored.
    setLastOpen(open);
    if (open) setValue(splitStoredPhone(student.phone));
  }
  // Rule 5 / criterion 21: what is saved goes through the shared tidying; an unusable number is not saved.
  const tidied = tidyPhoneField(value);
  const usable = tidied.ok && tidied.phone !== "";
  const saving = editPlayer.isPending;

  const save = async () => {
    Keyboard.dismiss();
    if (!tidied.ok) return;
    try {
      await editPlayer.mutateAsync({ player: student, updates: { userId: student.userId, phone: tidied.phone } });
      toast.success(t("messages.whatsapp.saved"));
      onOpenChange(false);
    } catch {
      toast.error(t("messages.whatsapp.saveFailed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent testID="whatsapp-phone-dialog" innerPortalHost={PHONE_LIST_HOST}>
        {keyboardUp ? (
          <View className="-mb-2 flex-row justify-end pr-10">
            <Pressable
              testID="whatsapp-phone-hide-keyboard"
              accessibilityRole="button"
              accessibilityLabel={t("calendar.deleteDialog.hideKeyboard")}
              hitSlop={8}
              onPress={() => Keyboard.dismiss()}
              className="rounded-sm px-1 py-0.5"
            >
              <Text className="text-xs font-medium text-primary">{t("calendar.deleteDialog.hideKeyboard")}</Text>
            </Pressable>
          </View>
        ) : null}
        <ScrollView testID="whatsapp-phone-body" style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
          <View className="gap-4">
            <DialogHeader>
              <DialogTitle>{t("messages.whatsapp.phoneTitle", { name })}</DialogTitle>
              <DialogDescription>{t("messages.whatsapp.phoneDescription")}</DialogDescription>
            </DialogHeader>
            <PhoneWithCountryField
              value={value}
              onChange={setValue}
              disabled={saving}
              testID="whatsapp-phone"
              portalHost={PHONE_LIST_HOST}
            />
            {value.number.trim() !== "" && !usable ? (
              <Text testID="whatsapp-phone-unusable" className="text-sm text-destructive">
                {t("messages.whatsapp.unusable")}
              </Text>
            ) : null}
          </View>
        </ScrollView>
        <DialogFooter>
          <Button testID="whatsapp-phone-save" disabled={saving || !usable} onPress={() => void save()}>
            <Text>{t("messages.whatsapp.save")}</Text>
          </Button>
          <Button testID="whatsapp-phone-cancel" variant="outline" disabled={saving} onPress={() => onOpenChange(false)}>
            <Text>{t("messages.cancel")}</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
