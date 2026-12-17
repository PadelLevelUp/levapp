import { Ionicons } from "@expo/vector-icons";
import {
  RESYNC_EVENT,
  classJoinRequestsApi,
  classRequestsApi,
  eraseDeletedMessage,
  messagesApi,
  notificationEngineApi,
} from "@levelup/api";
import { classRequestRefusalLines, groupByDay, isEngineInvite, lightTheme, messageDayLabel } from "@levelup/config";
import {
  CONVERSATION_FIRST_PAGE_SIZE,
  applyIncomingMessage,
  mergeNewestPage,
  reconcileSentMessage,
  queryKeys,
  refreshAfterRequestChange,
  shouldShowJumpToBottom,
  openingTarget,
  canRetryThreadLoad,
  threadLoadErrorKey,
} from "@levelup/hooks";
import type { EligibilityCheckEntry, Message } from "@levelup/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { upFromConversation } from "@/features/messages/open-conversation";
import * as React from "react";
import { StatusBar } from "expo-status-bar";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type LayoutChangeEvent,
} from "react-native";
import { useAuth } from "@/auth/AuthContext";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { ErrorState } from "@/components/error-state";
import { answerFromPush, staleAnswerMessage, takePushAnswer } from "@/lib/push/push-actions";
import { EligibilityConfirmDialog } from "@/features/calendar/eligibility-confirm-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { busySameHourToast, showBusySameHourToast } from "@/features/calendar/busy-same-hour-toast";
import { MessageBubble } from "@/features/messages/components/message-bubble";
import { WhatsappHandoffProvider } from "@/features/messages/whatsapp-handoff";
import { WEB_APP_URL } from "@/lib/config";
import { ChatMoreOptionsMenu } from "@/features/messages/components/chat-more-options-menu";
import {
  MessageContextMenu,
  type ContextMenuAnchor,
} from "@/features/messages/components/message-context-menu";
import { ReportMessageDialog } from "@/features/messages/components/report-message-dialog";
import { UnknownSenderBanner } from "@/features/messages/components/unknown-sender-banner";
import { NotificationsBlockedBanner } from "@/features/notifications/notifications-blocked-banner";
import {
  reminderAnswerPatch,
  reminderCancelPatch,
  reminderResponseOutcome,
  reminderToastVariant,
} from "@/features/messages/reminder-state";
import { applyEngineAnswer, engineAnswerPatch, engineRefusalPatch, type EngineAlertClassRoute } from "@/features/messages/engine-message";
import {
  anchorReducer,
  initialAnchorState,
  type AnchorEvent,
} from "@/features/messages/anchor-state";
import { isAtBottomOf } from "@/features/messages/scroll-position";
import { composerBottomPadding } from "@/features/messages/composer-padding";
import { isFirstUnreadMessage } from "@/features/messages/unread-divider";
import { shouldFreezeFirstUnread, shouldMarkRead } from "@/features/messages/open-sequence";
import { useThreadOpen } from "@/features/messages/use-thread-open";
import { followReducer, initialFollowState, type FollowEvent } from "@/features/messages/follow-state";
import {
  LANDING_LATEST,
  LANDING_SETTLE_MS,
  isAtEnd,
  landingReducer,
  type LandingEvent,
  type LandingState,
} from "@/features/messages/landing-state";
import { waitingListResponseOutcome } from "@/features/messages/waiting-list-state";
import {
  invalidateMessagesLists,
  mergeEditedMessage,
  messageCopyText,
  normalizeId,
  roleLabelKey,
  updateConversationCache,
  updateMessageInCache,
} from "@/features/messages/utils";
import { useAppEvents } from "@/lib/sse";
import { keyboardAvoidingBehavior } from "@/lib/keyboard-avoiding";

/**
 * How long the thread may stay hidden waiting to be anchored (PAD-224 rule 9).
 *
 * A backstop, not a schedule. It is generous on purpose: an earlier 300ms
 * version of this constant *pre-empted* the observations it exists to back up.
 * Instrumenting the reducer on a simulator showed the whole event trace for
 * opening a 200-message thread as `reset → data(30) → fallback` — the native
 * `onLayout` and `onContentSizeChange` callbacks had not arrived yet, so the
 * timer revealed a list still sitting at offset 0 and the thread opened on
 * message 171 of 200. The real observations land in tens of milliseconds once
 * the native side reports; the only thing this bound must prevent is a
 * permanently blank thread when they never do.
 */
const ANCHOR_FALLBACK_MS = 2500;

function ChatSkeleton() {
  return (
    <View className="flex-1 justify-end gap-3 p-4">
      <Skeleton className="h-10 w-48 self-start rounded-2xl" />
      <Skeleton className="h-10 w-56 self-end rounded-2xl" />
      <Skeleton className="h-10 w-40 self-start rounded-2xl" />
      <Skeleton className="h-10 w-52 self-end rounded-2xl" />
    </View>
  );
}



/** PAD-592: the per-row callbacks a memoised bubble receives; one stable object per message id. */
type RowHandlers = {
  onReaction: (emoji: string) => void;
  onRespondReminder: (action: "yes" | "no") => void | Promise<string | null>;
  onCancelAttendance: () => void;
  onRespondWaitingList: (action: "yes" | "no") => void;
  onRespondInvite: (action: "yes" | "no") => void;
  onAnswerClassRequest: (accept: boolean) => void;
  onCounterClassRequest: () => void;
  onAnswerJoinRequest: (accept: boolean) => void;
};

/** PAD-920 (dashboard.blocks NA3): an `engine_alert` message's link opens its class. Module-level,
 * so every bubble gets the same reference and its memo holds. */
const openEngineAlertClass = (route: EngineAlertClassRoute) => router.push(route);

/**
 * PAD-767 (messaging.conversation-detail rule 18): the composer's text, placeholder and caret sit
 * on the vertical centre of the 48 px box, level with the send button's centre. A multiline
 * TextInput draws its text from the top on iOS (Android's `textAlignVertical` is ignored there), and
 * the shared Input is a fixed `h-12` with no vertical padding, so one line sat high in the box. The
 * box grows instead: equal top and bottom padding of 14 px around one ~19 px line of 16 px text
 * fills the 48 px minimum, and further lines add height up to `max-h-28` (the row is `items-end`, so
 * the send button stays at the bottom). `textAlignVertical: "center"` is Android's half.
 */
const COMPOSER_INPUT_CLASS = "h-auto min-h-12 py-3.5";
const COMPOSER_INPUT_STYLE = { textAlignVertical: "center" } as const;

/**
 * PAD-592: the composer owns its draft. Before, the draft lived in the 1,700-line screen and
 * every keystroke re-rendered the whole thread — every mounted bubble included. Same test ids
 * and copy as before; the send clears the draft and hands the text up.
 */
function Composer({
  disabled,
  sending,
  onSend,
}: {
  disabled: boolean;
  sending: boolean;
  onSend: (content: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = React.useState("");
  const canSend = !!draft.trim() && !sending && !disabled;
  const send = () => {
    const content = draft.trim();
    if (!content || sending || disabled) return;
    setDraft("");
    void onSend(content);
  };
  return (
    <View className="flex-row items-end gap-2 p-3">
      <Input
        testID="message-input"
        accessibilityLabel={t("messages.messageTextAria")}
        placeholder={t("messages.typePlaceholder")}
        className={`${COMPOSER_INPUT_CLASS} max-h-28 flex-1`}
        style={COMPOSER_INPUT_STYLE}
        value={draft}
        onChangeText={setDraft}
        multiline
        editable={!disabled}
      />
      <Pressable
        testID="message-send"
        accessibilityLabel={t("messages.sendMessageAria")}
        role="button"
        disabled={!canSend}
        onPress={send}
        className={`h-12 w-12 items-center justify-center rounded-md bg-primary active:opacity-90 ${
          canSend ? "" : "opacity-50"
        }`}
      >
        <Ionicons name="paper-plane-outline" size={20} color={lightTheme.primaryForeground} />
      </Pressable>
    </View>
  );
}

export default function ConversationScreen() {
  const { t, i18n } = useTranslation();
  // Pushed route (no tab bar): the composer must clear the home indicator —
  // but only while the keyboard is down. An open keyboard already covers that
  // area, so keeping the inset leaves a visible band above it (PAD-145). The
  // row's own 12pt padding is symmetric; this is only the extra inset under it.
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const composerPaddingBottom = composerBottomPadding(
    keyboardVisible,
    insets.bottom
  );
  const params = useLocalSearchParams<{ id: string; message?: string }>();
  const conversationId = String(params.id);
  // PAD-408 (messaging.push-notifications rule 12): a push tap opens the thread
  // ON the message it announced (`?message=<id>`), consumed once.
  const targetMessageParam = params.message;
  const { user } = useAuth();
  const myId = Number(user?.id);
  const isCoach = user?.roles?.includes("coach") ?? false;
  const queryClient = useQueryClient();

  // The open's four decisions (thread query override, fetch phase, target step, scroll retry)
  // come from `useThreadOpen`, where they are tested mounted (PAD-475).
  const threadOpen = useThreadOpen({ conversationId, target: targetMessageParam ?? null, queryClient });
  const { openPhase } = threadOpen;
  const {
    data: conversation,
    isLoading,
    isError,
    error: loadError,
    refetch,
    hasMore,
    isLoadingOlder,
    loadOlder,
  } = threadOpen.thread;

  const [contextMenu, setContextMenu] = React.useState<{
    message: Message;
    anchor: ContextMenuAnchor;
  } | null>(null);
  const [replyingTo, setReplyingTo] = React.useState<Message | null>(null);
  const [editing, setEditing] = React.useState<Message | null>(null);
  const [editText, setEditText] = React.useState("");
  const [confirmingDelete, setConfirmingDelete] = React.useState<Message | null>(
    null
  );
  const [sending, setSending] = React.useState(false);
  const [savingEdit, setSavingEdit] = React.useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
  const [blockedUserIds, setBlockedUserIds] = React.useState<Set<string>>(
    new Set()
  );
  const [confirmingToggleBlock, setConfirmingToggleBlock] = React.useState(false);
  const [togglingBlock, setTogglingBlock] = React.useState(false);
  const [reportMessageId, setReportMessageId] = React.useState<
    string | number | null
  >(null);
  // messaging.block-and-report rules 7–9 (PAD-215): banner state. `repliedLocally`
  // hides the banner as soon as the viewer sends something, without a refetch.
  const [reportFromBanner, setReportFromBanner] = React.useState(false);
  const [repliedLocally, setRepliedLocally] = React.useState(false);
  React.useEffect(() => {
    setRepliedLocally(false);
    setReportFromBanner(false);
  }, [conversationId]);
  const [highlightedId, setHighlightedId] = React.useState<
    string | number | null
  >(null);
  const highlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  React.useEffect(
    () => () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    },
    []
  );

  // Mark the conversation read once per open (clears badge + list count).
  const markedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const open = { conversationId, hasConversation: !!conversation, phase: openPhase };
    if (!shouldMarkRead(open, markedRef.current)) return;
    markedRef.current = conversationId;
    messagesApi
      .markConversationRead(conversationId)
      .then(() => invalidateMessagesLists(queryClient))
      .catch(() => undefined);
  }, [conversation, conversationId, openPhase, queryClient]);

  // PAD-415 (messaging.conversation-detail rule 9a): the first value this
  // component observes for `conversation.firstUnreadMessageId` from THIS
  // open's own GET once it has settled (B-222; never a cached copy),
  // frozen for the visit — `markConversationRead` above clears it server-side,
  // so a later refetch (or a cache hit on returning to an already-read
  // thread) would read back null. Adjusting a ref during render off changed
  // props is the same pattern React's own docs use for "remember something
  // from a previous render"; it never triggers a render of its own.
  const firstUnreadRef = React.useRef<{
    conversationId: string;
    value: string | number | null;
  } | null>(null);
  if (
    conversation &&
    shouldFreezeFirstUnread(
      { conversationId, hasConversation: true, phase: openPhase },
      firstUnreadRef.current?.conversationId ?? null
    )
  ) {
    firstUnreadRef.current = {
      conversationId,
      value: conversation.firstUnreadMessageId ?? null,
    };
  }
  const firstUnreadMessageId =
    firstUnreadRef.current?.conversationId === conversationId
      ? firstUnreadRef.current.value
      : null;

  // ── Block state: who has the current user blocked? ──
  const participantId = conversation?.participantId
    ? String(conversation.participantId)
    : null;
  const isBlocked = participantId ? blockedUserIds.has(participantId) : false;
  const showUnknownSender =
    !!conversation &&
    conversation.isKnownContact === false &&
    !repliedLocally &&
    !isBlocked &&
    !conversation.isAssistant &&
    !!participantId;

  const blockFromBanner = async () => {
    if (!participantId) return;
    await messagesApi.blockUser(participantId);
    setBlockedUserIds((prev) => new Set(prev).add(participantId));
  };

  // PAD-203: `participantName` is null once the counterpart is gone
  // (messaging.conversations rule 10) — a different thing from "not loaded
  // yet", which is what `conversationFallback` means. The server sends no
  // display string because it has no i18n, so the label is resolved here.
  // Mirrors web's ChatThread/ChatHeader.
  const participantName = conversation
    ? conversation.participantName ?? t("messages.deletedUser")
    : t("messages.conversationFallback");

  React.useEffect(() => {
    let cancelled = false;
    messagesApi
      .getBlockedUsers()
      .then((list) => {
        if (!cancelled) {
          setBlockedUserIds(new Set(list.map((u) => String(u.id))));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [participantId]);

  const handleConfirmToggleBlock = async () => {
    if (!participantId || togglingBlock) return;
    setTogglingBlock(true);
    try {
      if (isBlocked) {
        await messagesApi.unblockUser(participantId);
        setBlockedUserIds((prev) => {
          const next = new Set(prev);
          next.delete(participantId);
          return next;
        });
        toast.success(t("messages.unblockSuccess"));
      } else {
        await messagesApi.blockUser(participantId);
        setBlockedUserIds((prev) => new Set(prev).add(participantId));
        toast.success(t("messages.blockSuccess"));
      }
      setConfirmingToggleBlock(false);
    } catch {
      toast.error(
        t(isBlocked ? "messages.unblockFailed" : "messages.blockFailed")
      );
    } finally {
      setTogglingBlock(false);
    }
  };

  // Most recent message from the other participant — target for the header's
  // "Report" action (deep-links to reporting that message).
  const lastParticipantMessageId = React.useMemo(() => {
    if (!conversation) return null;
    const messages = conversation.messages;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (Number(messages[i].senderId) !== myId) {
        return messages[i].id;
      }
    }
    return null;
  }, [conversation, myId]);

  // ── Live updates over SSE ──
  useAppEvents(
    React.useCallback(
      (evt) => {
        // messaging.sse-realtime rule 19 (PAD-616): the stream re-opened after a drop. The open
        // thread re-reads its newest page and folds it in (`mergeNewestPage`): missed messages are
        // appended, changed ones replaced, older pages kept — then reads them as an arrival would.
        if (evt.type === RESYNC_EVENT) {
          void messagesApi
            .getConversation(conversationId, { limit: CONVERSATION_FIRST_PAGE_SIZE })
            .then((newest) => {
              let added: Message[] = [];
              updateConversationCache(queryClient, conversationId, (c) => {
                const merged = mergeNewestPage(c, newest);
                added = merged.added;
                return merged.conversation;
              });
              const fromOthers = added.some((m) => Number(m.senderId) !== myId);
              if (!fromOthers) return;
              if (!atBottomRef.current) {
                hasNewBelowRef.current = true;
                setHasNewBelow(true);
                setShowJumpToBottom(true);
              }
              void messagesApi.markConversationRead(conversationId);
            })
            .catch(() => undefined); // the next resync or a reopen catches up
          return;
        }
        if (evt.type === "message_created") {
          const message = evt.payload as Message;
          if (normalizeId(message.conversationId) !== conversationId) return;
          const own = Number(message.senderId) === myId;
          // PAD-208 rule 10 — the arrival lands on the newest page, which is the
          // tail of the array; the older pages above it do not move. Shared with
          // web (`applyIncomingMessage`) so the two shells cannot drift.
          updateConversationCache(queryClient, conversationId, (c) =>
            applyIncomingMessage(c, message)
          );
          if (!own && !atBottomRef.current) {
            // Rule 10's unseen flag, which rule 12's control also reads — set
            // through the helper so the ref, the label and the button's
            // visibility cannot drift apart.
            hasNewBelowRef.current = true;
            setHasNewBelow(true);
            setShowJumpToBottom(true);
          }
          if (!own) void messagesApi.markConversationRead(conversationId);
          // PAD-592: the tabs layout invalidates the conversation list and the unread count for
          // every message_* event already; doing it here too refetched both twice per message.
          return;
        }

        if (evt.type === "message_edited") {
          const edited = evt.payload as Message;
          if (normalizeId(edited.conversationId) !== conversationId) return;
          // messaging.sse-realtime rule 18 (PAD-563): the metadata rides along, so a retired,
          // withdrawn or coach-answered invite bubble changes without a refetch.
          updateMessageInCache(queryClient, conversationId, edited.id, (m) =>
            mergeEditedMessage(m, edited)
          );
          return;
        }

        if (evt.type === "message_deleted") {
          const payload = evt.payload as {
            id: string | number;
            conversationId?: string | number;
          };
          if (
            payload.conversationId !== undefined &&
            normalizeId(payload.conversationId) !== conversationId
          ) {
            return;
          }
          // messaging.messages rule 3 (PAD-639): nothing the message said stays cached; the
          // tabs layout refetches the list (PAD-592 rule 2).
          updateMessageInCache(queryClient, conversationId, payload.id, (m) => eraseDeletedMessage(m));
          return;
        }

        if (evt.type === "message_reaction") {
          const updated = evt.payload as Message;
          if (normalizeId(updated.conversationId) !== conversationId) return;
          updateMessageInCache(
            queryClient,
            conversationId,
            updated.id,
            () => updated
          );
        }
      },
      [conversationId, myId, queryClient]
    )
  );

  // ── Send (optimistic) ──
  // PAD-592: the draft lives in `Composer` now, so a keystroke re-renders the input row only.
  const handleSend = async (content: string) => {
    if (!content || sending) return;
    const replyToId = replyingTo ? String(replyingTo.id) : undefined;
    setReplyingTo(null);
    setSending(true);

    const tempId = `temp-${Date.now()}`;
    const optimistic: Message = {
      id: tempId,
      senderId: myId,
      conversationId,
      content,
      timestamp: new Date().toISOString(),
      isRead: false,
      status: "sending",
      edited: false,
      isDeleted: false,
      reactions: [],
      replyTo: replyToId ?? null,
    };
    updateConversationCache(queryClient, conversationId, (c) => ({
      ...c,
      messages: [...c.messages, optimistic],
    }));
    // PAD-208 rule 10 — the user's OWN message always takes them to the bottom,
    // wherever they were reading. This is explicit now that the list no longer
    // follows content unconditionally. B-731: the list does not hold the row yet.
    followOwnMessage();

    try {
      const saved = await messagesApi.sendMessage({
        conversationId,
        content,
        replyToId,
      });
      setRepliedLocally(true);
      // SSE may already have delivered the saved message — shared with web.
      updateConversationCache(queryClient, conversationId, (c) =>
        reconcileSentMessage(c, tempId, saved)
      );
      invalidateMessagesLists(queryClient);
    } catch {
      updateMessageInCache(queryClient, conversationId, tempId, (m) => ({
        ...m,
        status: "failed" as const,
      }));
    } finally {
      setSending(false);
    }
  };

  // ── Edit own message (launched from the long-press context menu) ──
  const startEditing = () => {
    if (!contextMenu) return;
    const message = contextMenu.message;
    setContextMenu(null);
    setReplyingTo(null);
    setEditing(message);
    setEditText(message.content);
  };

  const handleSaveEdit = async () => {
    if (!editing || savingEdit) return;
    const content = editText.trim();
    if (!content) return;
    setSavingEdit(true);
    try {
      await messagesApi.editMessage(String(editing.id), content);
      updateMessageInCache(queryClient, conversationId, editing.id, (m) => ({
        ...m,
        content,
        edited: true,
      }));
      setEditing(null);
      setEditText("");
    } catch {
      // Keep the edit composer open so the user can retry.
    } finally {
      setSavingEdit(false);
    }
  };

  // ── Reactions (any message, own or other's) ──
  // Not optimistic — the message_reaction SSE event above delivers the
  // authoritative reactions array, same as web's handleToggleReaction.
  const handleToggleReaction = (messageId: string | number, emoji: string) => {
    void messagesApi.toggleReaction(String(messageId), emoji);
  };

  const handleMenuReaction = (emoji: string) => {
    if (!contextMenu) return;
    const messageId = contextMenu.message.id;
    setContextMenu(null);
    handleToggleReaction(messageId, emoji);
  };

  // ── Reply (swipe-right gesture, or the context menu since PAD-168) ──
  const handleReply = (message: Message) => {
    setEditing(null);
    setReplyingTo(message);
  };

  const startReplying = () => {
    if (!contextMenu) return;
    const message = contextMenu.message;
    setContextMenu(null);
    handleReply(message);
  };

  // ── Copy (PAD-168; web has it in MessageActionMenu, iOS had nothing) ──
  const handleCopy = () => {
    if (!contextMenu) return;
    const text = messageCopyText(contextMenu.message);
    setContextMenu(null);
    if (text === null) return;
    // expo-clipboard is a native module. Load it lazily so a binary built
    // before the module was added (an older dev client, a stale TestFlight
    // build) fails at the tap with a toast, not at route load with a red
    // screen — `requireNativeModule` throws when the module is absent, and a
    // top-level import would evaluate it while expo-router mounts this screen.
    let clipboard: typeof import("expo-clipboard");
    try {
      clipboard = require("expo-clipboard");
    } catch {
      toast.error(t("messages.somethingWentWrong"));
      return;
    }
    clipboard
      .setStringAsync(text)
      .then(() => toast.success(t("messages.messageCopied")))
      .catch(() => toast.error(t("messages.somethingWentWrong")));
  };

  // NOT an inverted list: on the New Architecture (Fabric), `inverted`
  // FlatLists (scaleY(-1) transforms) report wrong accessibility frames and
  // break hit-testing on iOS — bubbles become untappable for VoiceOver and
  // UI tests. The list keeps natural (oldest-first) order.
  //
  // PAD-208 / B-027 — how it stays anchored, and when it may move at all.
  // It used to call `scrollToEnd` from `onContentSizeChange` AND `onLayout`,
  // both unconditional, which is why the thread scrolled visibly through the
  // whole history on open and snapped back to the bottom whenever anything
  // changed while the user was reading. Three mechanisms replace that:
  //
  //   1. `atBottomRef` — updated from every scroll event. The list follows new
  //      content only while the reader was already at the bottom (rule 10).
  //      Away from the bottom, nothing moves the viewport; the "new messages"
  //      chip appears instead.
  //   2. `maintainVisibleContentPosition` — the native scroll view keeps the
  //      visible cell where it is when content is inserted above it, which is
  //      what makes a prepended older page not jump (rule 11).
  //   3. PAD-224 / B-028 — the list is HIDDEN until it is anchored. PAD-208
  //      positioned it with one `scrollToEnd` on the first content-size change
  //      while it was on screen, which still let the user watch Fabric commit
  //      rows and the viewport chase the end. `anchor-state.ts` decides when the
  //      thread is genuinely at the end — from observations, not a delay — and
  //      only then is it revealed (rule 9).
  const listRef = React.useRef<FlatList<Message>>(null);
  const atBottomRef = React.useRef(true);
  // B-189: rule 10's following, with a programmatic landing protected from it (follow-state.ts).
  // `atBottomRef` mirrors the reducer's `atBottom` for the readers that only need the boolean.
  const followRef = React.useRef(initialFollowState());
  const dispatchFollow = React.useCallback((event: FollowEvent) => {
    const next = followReducer(followRef.current, event);
    followRef.current = next.state;
    atBottomRef.current = next.state.atBottom;
    return next;
  }, []);

  // Rule 9c (B-732, B-733): a landing is repeated until the list settles with its row on screen.
  const landingRef = React.useRef<LandingState>(null);
  const landingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleIdsRef = React.useRef<(string | number)[]>([]);
  const contentHeightRef = React.useRef(0);
  const scrollOffsetRef = React.useRef(0);
  const viewportHeightRef = React.useRef(0);
  // Set below, with `scrollToMessage`; false when the row is no longer loaded.
  const repeatLandingRef = React.useRef<(messageId: string) => boolean>(() => false);
  const dispatchLanding = React.useCallback((event: LandingEvent) => {
    const next = landingReducer(landingRef.current, event);
    landingRef.current = next.state;
    return next.effect;
  }, []);
  const endLanding = React.useCallback(() => {
    if (landingTimerRef.current) clearTimeout(landingTimerRef.current);
    landingTimerRef.current = null;
    dispatchLanding({ type: "end" });
  }, [dispatchLanding]);
  /** The list moved or resized: it has settled once nothing more happens for a moment. */
  const armLandingSettle = React.useCallback(() => {
    if (landingRef.current === null) return;
    if (landingTimerRef.current) clearTimeout(landingTimerRef.current);
    landingTimerRef.current = setTimeout(() => {
      const atEnd = isAtEnd(contentHeightRef.current, scrollOffsetRef.current, viewportHeightRef.current);
      const again = dispatchLanding({
        type: "settled",
        visibleIds: atEnd ? [...visibleIdsRef.current, LANDING_LATEST] : visibleIdsRef.current,
      });
      if (!again) return;
      if (repeatLandingRef.current(again.scrollTo)) armLandingSettle();
      else endLanding();
    }, LANDING_SETTLE_MS);
  }, [dispatchLanding, endLanding]);
  const startLanding = React.useCallback(
    (messageId: string | number) => {
      dispatchLanding({ type: "land", messageId });
      armLandingSettle();
    },
    [armLandingSettle, dispatchLanding]
  );
  // FlatList refuses a changing handler, hence the refs' stable identity.
  const handleViewableItemsChanged = React.useRef(
    ({ viewableItems }: { viewableItems: { item: Message }[] }) => {
      visibleIdsRef.current = viewableItems.map((v) => v.item.id);
    }
  ).current;
  const viewabilityConfig = React.useRef({ itemVisiblePercentThreshold: 1, minimumViewTime: 0 }).current;
  React.useEffect(() => endLanding, [endLanding]);

  const [hasNewBelow, setHasNewBelow] = React.useState(false);
  const hasNewBelowRef = React.useRef(false);
  const [showJumpToBottom, setShowJumpToBottom] = React.useState(false);
  // Latest scroll geometry, kept in a ref: rule 12's visibility is derived from
  // it on every frame, and putting the raw numbers in state would re-render the
  // whole thread at 60fps to change one boolean.
  const scrollMetricsRef = React.useRef({ distanceFromBottom: 0, viewportHeight: 0 });

  const [anchored, setAnchored] = React.useState(false);
  const anchorRef = React.useRef(initialAnchorState());

  const dispatchAnchor = React.useCallback((event: AnchorEvent) => {
    const { state, effect } = anchorReducer(anchorRef.current, event);
    anchorRef.current = state;
    if (effect === "scrollToEnd") {
      // Deferred one frame, deliberately. Called synchronously from inside
      // `onContentSizeChange`, `scrollToEnd` reads VirtualizedList's own
      // `_scrollMetrics.contentLength`, which has not been updated with the
      // size that is being reported — so it scrolls to a stale offset, or to
      // nowhere. Instrumenting the screen showed the call being issued and the
      // list simply not moving, which is the mechanical reason PAD-208's
      // positioning never worked on a device either. The reducer stays pure;
      // only the execution of its effect waits for the frame in which the new
      // content length exists.
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: false });
      });
    } else if (effect === "reveal") {
      setAnchored(true);
    }
    if (event.type === "reset") setAnchored(false);
  }, []);

  const setNewBelow = React.useCallback((value: boolean) => {
    hasNewBelowRef.current = value;
    setHasNewBelow(value);
  }, []);

  /** Rule 12 — recompute the control's visibility from the latest geometry. */
  const syncJumpToBottom = React.useCallback(() => {
    const { distanceFromBottom, viewportHeight } = scrollMetricsRef.current;
    setShowJumpToBottom(
      shouldShowJumpToBottom({
        distanceFromBottom,
        viewportHeight,
        hasUnseen: hasNewBelowRef.current,
      })
    );
  }, []);

  const scrollToBottom = React.useCallback(
    (animated = false) => {
      listRef.current?.scrollToEnd({ animated });
      dispatchFollow({ type: "toLatest" }); // sending or jumping to the latest ends a landing
      endLanding();
      scrollMetricsRef.current = {
        ...scrollMetricsRef.current,
        distanceFromBottom: 0,
      };
      setNewBelow(false);
      setShowJumpToBottom(false);
    },
    [dispatchFollow, endLanding, setNewBelow]
  );

  // Rule 10, B-731: the list follows the newest from now on, and `contentGrew` scrolls once the
  // sent row is laid out; the landing repeats that scroll if the list settles short of the end.
  const followOwnMessage = React.useCallback(() => {
    dispatchFollow({ type: "toLatest" });
    startLanding(LANDING_LATEST);
    setNewBelow(false);
    setShowJumpToBottom(false);
  }, [dispatchFollow, setNewBelow, startLanding]);

  const handleScroll = React.useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const metrics = event.nativeEvent;
      const distanceFromBottom =
        metrics.contentSize.height -
        metrics.contentOffset.y -
        metrics.layoutMeasurement.height;
      scrollOffsetRef.current = metrics.contentOffset.y;
      scrollMetricsRef.current = {
        distanceFromBottom,
        viewportHeight: metrics.layoutMeasurement.height,
      };

      // While a landing is in charge, a frame at the bottom is the list settling (B-189).
      const { atBottom } = dispatchFollow({ type: "scroll", atBottom: isAtBottomOf(metrics) }).state;
      if (atBottom) setNewBelow(false);
      syncJumpToBottom();

      // Rule 9's second observation: a frame confirming the position took
      // effect. Ignored once anchored.
      dispatchAnchor({ type: "scroll", distanceFromBottom });
      armLandingSettle();
    },
    [armLandingSettle, dispatchAnchor, dispatchFollow, setNewBelow, syncJumpToBottom]
  );

  const handleContentSizeChange = React.useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      if (!anchored) {
        // Rule 9: while hidden, the reducer owns the positioning and decides
        // when the list has settled at the end.
        dispatchAnchor({ type: "contentSize", height });
        return;
      }
      armLandingSettle();
      // Rule 10: content grew and the reader was at the bottom — stay pinned.
      // Away from the bottom this is where the snap used to happen, and now it
      // deliberately does nothing — nor while a landing is in charge (B-189).
      // A frame later (B-731): on Android a scroll issued here runs before the grown rows mount,
      // and stops at the old end.
      if (dispatchFollow({ type: "contentGrew" }).effect === "scrollToEnd") {
        requestAnimationFrame(() => {
          listRef.current?.scrollToEnd({ animated: false });
        });
      }
    },
    [anchored, armLandingSettle, dispatchAnchor, dispatchFollow]
  );

  // PAD-569 / B-462 (rule 7): the keyboard opening pads the KeyboardAvoidingView and the
  // list gets SHORTER. The list is not inverted, so the same offset in a shorter viewport
  // shows the same top edge and the newest messages slide under the keyboard. Once anchored,
  // a drop in height is dispatched as `viewportShrank` and, at the bottom (rule 10's gate),
  // the list re-pins to its end — deferred one frame, like the anchor effect above and for the
  // same reason: the shrunk geometry is not readable inside the callback that reports it
  // (PAD-224; the jump control scrolls synchronously, its geometry is). A taller
  // viewport (the keyboard closing) dispatches nothing: the native scroll view clamps the
  // offset itself, so nothing jumps.
  const handleListLayout = React.useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      const previous = viewportHeightRef.current;
      viewportHeightRef.current = height;
      // Rule 9's reducer records the list's height in every phase, as before this change.
      dispatchAnchor({ type: "layout", viewportHeight: height });
      if (anchored && previous > 0 && height < previous) {
        if (dispatchFollow({ type: "viewportShrank" }).effect === "scrollToEnd") {
          requestAnimationFrame(() => {
            listRef.current?.scrollToEnd({ animated: false });
          });
        }
      }
    },
    [anchored, dispatchAnchor, dispatchFollow]
  );

  // Rule 11: reaching the top asks for the page before the oldest loaded
  // message. `useConversationThread` holds the one-page-at-a-time guard.
  const handleStartReached = React.useCallback(() => {
    // While the thread is still being anchored the list sits at offset 0, so
    // `onStartReached` fires on mount — which would fetch the page before the
    // newest one the moment the thread opens, and disturb the anchor rule 9 is
    // in the middle of establishing.
    if (!anchored) return;
    if (!hasMore || isLoadingOlder) return;
    void loadOlder();
  }, [anchored, hasMore, isLoadingOlder, loadOlder]);

  // ── Rule 9's lifecycle: reset per conversation, feed data, bound the wait ──

  // A different thread must be anchored from scratch, hidden again in between.
  React.useEffect(() => {
    dispatchAnchor({ type: "reset" });
    dispatchFollow({ type: "reset" });
    endLanding();
    visibleIdsRef.current = [];
    hasNewBelowRef.current = false;
    scrollMetricsRef.current = { distanceFromBottom: 0, viewportHeight: 0 };
    viewportHeightRef.current = 0;
    setHasNewBelow(false);
    setShowJumpToBottom(false);
  }, [conversationId, dispatchAnchor, dispatchFollow, endLanding]);

  // The first page has arrived — the list can start laying out. Later pages
  // change this count too; the reducer ignores them.
  const loadedMessageCount = conversation?.messages.length;
  React.useEffect(() => {
    if (loadedMessageCount === undefined) return;
    dispatchAnchor({ type: "data", messageCount: loadedMessageCount });
  }, [loadedMessageCount, dispatchAnchor]);

  // The bounded fallback rule 9 requires: a measurement that never settles must
  // reveal an imperfect thread rather than leave a permanently blank one.
  //
  // A plain timer, deliberately, and NOT `InteractionManager.runAfterInteractions`
  // on its own: that fires as soon as no interaction is in flight, which on a
  // freshly mounted screen is almost immediately, so it would pre-empt the
  // observations and turn the whole gate back into the timing heuristic this
  // ticket exists to remove. The observations normally win long before 300ms.
  React.useEffect(() => {
    if (anchored || loadedMessageCount === undefined) return;
    const timer = setTimeout(
      () => dispatchAnchor({ type: "fallback" }),
      ANCHOR_FALLBACK_MS
    );
    return () => clearTimeout(timer);
  }, [anchored, loadedMessageCount, conversationId, dispatchAnchor]);

  // ── Scroll to + briefly highlight a message (tapping a quoted reply) ──
  const scrollToMessage = React.useCallback(
    (messageId: string | number, highlight: boolean = true, animated: boolean = true): boolean => {
      if (!conversation) return false;
      const index = conversation.messages.findIndex(
        (m) => String(m.id) === String(messageId)
      );
      if (index === -1) return false;
      // B-238: a retry of this scroll finds the row again by id (onScrollToIndexFailed).
      threadOpen.scrollStarted(messageId);
      listRef.current?.scrollToIndex({
        index,
        animated,
        viewPosition: 0.5,
      });
      // PAD-415: the first-unread target anchors the thread but does not
      // flash the highlight — that reads as "quoted reply", not "this is
      // where you left off". Only an explicit target (a push, a deep link)
      // highlights, as before.
      if (highlight) {
        setHighlightedId(messageId);
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(
          () => setHighlightedId(null),
          900
        );
      }
      return true;
    },
    [conversation, threadOpen.scrollStarted]
  );

  // ── PAD-408 / PAD-415: land on the message a push named, or — absent one —
  // on the thread's first unread message (rule 12 / rule 9a) ──
  // The thread anchors at the newest message as always (rule 9's gate is not
  // touched); once revealed, older pages are loaded until the target is
  // present — at most MESSAGE_TARGET_MAX_OLDER_PAGES. An EXPLICIT target is
  // scrolled to and highlighted with the same primitive a quoted reply uses;
  // the first-unread target only anchors (see `scrollToMessage`). Not found
  // within the bound: the thread simply stays on the newest message.
  const targetRef = React.useRef<string | null>(null);
  const targetOlderPagesRef = React.useRef(0);
  const targetIsExplicitRef = React.useRef(false);
  // Rule 9c: a repeat is not animated, so nothing can cancel it on its way.
  repeatLandingRef.current = (messageId) => {
    if (messageId !== LANDING_LATEST) return scrollToMessage(messageId, targetIsExplicitRef.current, false);
    listRef.current?.scrollToEnd({ animated: false });
    return true;
  };
  // Recompute whenever the explicit param, the conversation, or the frozen
  // first-unread changes. The first-unread value is only known once the open
  // response has loaded — one render after `conversationId` switches — so
  // this cannot be keyed on `conversationId` alone the way a plain reset is.
  React.useEffect(() => {
    targetRef.current = openingTarget({
      explicit: targetMessageParam,
      firstUnread: firstUnreadMessageId,
    });
    targetIsExplicitRef.current = Boolean(targetMessageParam);
    targetOlderPagesRef.current = 0;
  }, [conversationId, targetMessageParam, firstUnreadMessageId]);

  React.useEffect(() => {
    const target = targetRef.current;
    if (!target || !anchored || !conversation || isLoadingOlder) return;
    // B-237: `targetStep` waits while this open's GET is in flight, so the walk never runs on
    // the cached copy.
    const step = threadOpen.targetStep(target, targetOlderPagesRef.current);
    if (step.kind === "wait") return;
    if (step.kind === "load-older") {
      // A failed page is not fatal: `loadOlder` swallows the error and drops
      // `isLoadingOlder`, which re-runs this effect — each attempt counts
      // against the bound, so failures retry and then fall back to the newest.
      targetOlderPagesRef.current += 1;
      void loadOlder();
      return;
    }
    targetRef.current = null;
    if (step.kind !== "scroll") return;
    // B-189: the landing suspends rule 10's following until the reader acts — a scroll frame
    // at the bottom while the list settles, or a new message, must not re-pin to the newest.
    dispatchFollow({ type: "landing" });
    // The loaded row's own id, not the route's string: the bubble's highlight
    // compares ids strictly (`highlightedId === item.id`).
    const landedId = conversation.messages[step.index].id;
    const highlight = targetIsExplicitRef.current;
    // One frame first — the list reads stale metrics in the commit that
    // delivered the rows (ios-flatlist-fabric-traps); a miss on an unmeasured
    // row is retried by onScrollToIndexFailed.
    requestAnimationFrame(() => {
      scrollToMessage(landedId, highlight);
      startLanding(landedId);
    });
  }, [anchored, conversation, dispatchFollow, isLoadingOlder, loadOlder, scrollToMessage, startLanding, threadOpen.targetStep]);

  // ── Notification-invite respond (Yes/No on notification_invite messages) ──
  // Mirrors web's MessageBubble.tsx handleRespond. Unlike web's ephemeral
  // localResponse state, the result is written into the message's cached
  // metadata (same pattern as edit/delete/reactions above) so MessageBubble
  // renders purely off message.metadata with no local state of its own.
  const [respondingInviteId, setRespondingInviteId] = React.useState<
    string | number | null
  >(null);

  // PAD-936 (notifications.push-actions rule 11): an answer from a notification whose message is no longer
  // a live question changed nothing; the server's reply is the message as it stands, shown with no error.
  const applyStaleReply = (message: Message, result: unknown): boolean => {
    const current = staleAnswerMessage(result);
    if (!current) return false;
    updateMessageInCache(queryClient, conversationId, message.id, (m) => mergeEditedMessage(m, current));
    return true;
  };

  const handleRespondToInvite = async (
    message: Message,
    action: "yes" | "no",
    // PAD-936 (notifications.push-actions rule 11): set only for an answer from a notification button.
    push?: { messageId: number }
  ) => {
    // PAD-920 (notifications.invitations NB5): a new-engine invitation is answered by its
    // invitation id, and the server's action is written as the bubble's state (a Yes answered
    // `sorry` stays sorry, never "declined"). The live `message_edited` keeps it current after.
    const metadata = message.metadata;
    if (isEngineInvite(metadata)) {
      if (respondingInviteId !== null) return;
      const tappedState = metadata.state;
      setRespondingInviteId(message.id);
      try {
        const result = await notificationEngineApi.respondToEngineInvitation({
          invitationId: metadata.invitationId,
          action,
          ...(push ? { messageId: push.messageId } : {}),
        });
        if (applyStaleReply(message, result)) return;
        const patch = engineAnswerPatch(result?.action);
        if (patch) {
          // Only a bubble still in the state it was tapped in takes the answer (as web does).
          updateMessageInCache(queryClient, conversationId, message.id, (m) => applyEngineAnswer(m, tappedState, patch));
        }
      } catch (err) {
        // NB2: a Yes into a cancelled class is refused 409 class_cancelled; the bubble reads it.
        const refused = engineRefusalPatch(err);
        if (refused) {
          updateMessageInCache(queryClient, conversationId, message.id, (m) => applyEngineAnswer(m, tappedState, refused));
        } else {
          toast.error(t("messages.somethingWentWrong"));
        }
      } finally {
        setRespondingInviteId(null);
      }
      return;
    }
    const eventId = message.metadata?.notificationEventId;
    if (!eventId || respondingInviteId !== null) return;
    setRespondingInviteId(message.id);
    try {
      const result = await notificationEngineApi.respondToNotification(
        eventId,
        action,
        push
      );
      if (applyStaleReply(message, result)) return;
      if (result.action === "spot_filled") {
        // No toast.info in the mobile toast primitive (success/error only);
        // error is the closer fit for "this didn't work out" news.
        toast.error(t("messages.spotJustFilled"));
        updateMessageInCache(queryClient, conversationId, message.id, (m) => ({
          ...m,
          metadata: { ...m.metadata, responded: true, response: "no" },
        }));
      } else if (result.action === "confirmed") {
        updateMessageInCache(queryClient, conversationId, message.id, (m) => ({
          ...m,
          metadata: { ...m.metadata, responded: true, response: "yes" },
        }));
      } else if (result.action === "declined") {
        updateMessageInCache(queryClient, conversationId, message.id, (m) => ({
          ...m,
          metadata: { ...m.metadata, responded: true, response: "no" },
        }));
      }
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setRespondingInviteId(null);
    }
  };

  // PAD-151: attendance reminders had no response path on iOS at all. Same
  // shape as the invite handler above — the answer is written into the cached
  // message metadata so MessageBubble renders off metadata, not local state.
  const [respondingReminderId, setRespondingReminderId] = React.useState<
    string | number | null
  >(null);

  const lessonInstanceIdOf = (message: Message): number | null => {
    const raw = message.metadata?.lessonInstanceId;
    const id = Number(raw);
    return Number.isFinite(id) && id > 0 ? id : null;
  };

  const handleRespondToReminder = async (
    message: Message,
    action: "yes" | "no",
    push?: { messageId: number }
  ): Promise<string | null> => {
    const instanceId = lessonInstanceIdOf(message);
    if (!instanceId || respondingReminderId !== null) return null;
    setRespondingReminderId(message.id);
    try {
      const result = await notificationEngineApi.respondToReminder(
        instanceId,
        action,
        push
      );
      if (applyStaleReply(message, result)) return null;
      // Trust the SERVER's action, not the tap: a late or superseded answer is
      // rejected backend-side, and painting the tapped choice would show a
      // state that was never recorded. PAD-68's "expired" writes nothing.
      const outcome = reminderResponseOutcome(result?.action);
      // attendance.confirm rule 32: a place that went before the tap is information, never an error.
      if (outcome.toastKey) toast[reminderToastVariant(result?.action)](t(outcome.toastKey));
      // The recorded answer (dropping the `comeBack` read before it), or on `spot_filled` the
      // server's word that the place went; nothing for an answer that records nothing.
      const patched = reminderAnswerPatch(message, result?.action);
      if (patched !== null) {
        updateMessageInCache(queryClient, conversationId, message.id, (m) => reminderAnswerPatch(m, result?.action) ?? m);
      }
      return result?.action ?? null;
    } catch {
      toast.error(t("messages.somethingWentWrong"));
      return null;
    } finally {
      setRespondingReminderId(null);
    }
  };

  const handleCancelAttendance = async (message: Message) => {
    const instanceId = lessonInstanceIdOf(message);
    if (!instanceId || respondingReminderId !== null) return;
    setRespondingReminderId(message.id);
    try {
      await notificationEngineApi.cancelAttendance(instanceId);
      updateMessageInCache(queryClient, conversationId, message.id, (m) => reminderCancelPatch(m));
      toast.success(t("messages.attendanceCancelled"));
    } catch {
      toast.error(t("messages.cancelAttendanceFailed"));
    } finally {
      setRespondingReminderId(null);
    }
  };

  // PAD-124: the `waiting_list_offer` message had no response path on either
  // client, so the endpoint behind it was unreachable. Same shape as the
  // reminder handler above — the server's action, not the tap, decides what is
  // written into the cached metadata the bubble renders off.
  const [respondingWaitingListId, setRespondingWaitingListId] = React.useState<
    string | number | null
  >(null);

  const handleRespondToWaitingList = async (
    message: Message,
    action: "yes" | "no",
    push?: { messageId: number }
  ) => {
    const instanceId = lessonInstanceIdOf(message);
    if (!instanceId || respondingWaitingListId !== null) return;
    setRespondingWaitingListId(message.id);
    try {
      const result = await notificationEngineApi.respondToWaitingList(
        instanceId,
        action,
        push
      );
      if (applyStaleReply(message, result)) return;
      const outcome = waitingListResponseOutcome(result?.action, result?.code);
      if (outcome.toastKey) toast.error(t(outcome.toastKey));
      if (outcome.write === null) return;
      const response = outcome.write;
      updateMessageInCache(queryClient, conversationId, message.id, (m) => ({
        ...m,
        metadata: { ...m.metadata, responded: true, response },
      }));
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setRespondingWaitingListId(null);
    }
  };

  // ── Class-request proposal (classes.class-requests rule 6, PAD-281) and a
  // brand new request (rule 10a, PAD-461) ──
  // The bubble renders off the request's LIVE row, not the metadata frozen at
  // send time, so the list is fetched here (one row for the whole thread) and
  // refreshed by `class_request_changed` in the tabs layout. Only threads that
  // hold a proposal or a first-ask message pay for it.
  const hasClassRequestProposal = React.useMemo(
    () =>
      (conversation?.messages ?? []).some(
        (m) =>
          m.metadata?.classRequest?.kind === "proposed" ||
          m.metadata?.classRequest?.kind === "counter_proposal" ||
          m.metadata?.classRequest?.kind === "requested"
      ),
    [conversation?.messages]
  );
  const liveClassRequests = useQuery({
    queryKey: queryKeys.classRequests,
    queryFn: classRequestsApi.listClassRequests,
    enabled: hasClassRequestProposal,
  });
  const classRequestLiveFor = React.useCallback((message: Message) => {
    const id = message.metadata?.classRequest?.id;
    if (id == null || liveClassRequests.data === undefined) return undefined;
    return liveClassRequests.data.find((r) => r.id === id) ?? null;
  }, [liveClassRequests.data]);
  const [respondingClassRequestId, setRespondingClassRequestId] = React.useState<
    string | number | null
  >(null);
  const handleAnswerClassRequest = async (message: Message, accept: boolean) => {
    const id = message.metadata?.classRequest?.id;
    if (id == null || respondingClassRequestId !== null) return;
    // `proposed` is the coach's (the student answers); `counter_proposal` is the
    // student's (the coach decides through accept / decline).
    const studentAnswers = message.metadata?.classRequest?.kind === "proposed";
    setRespondingClassRequestId(message.id);
    try {
      const slot = message.metadata?.classRequest?.slot;
      // The slot the bubble shows travels with the answer (rule 5): a stale bubble gets 409 slot_changed.
      if (studentAnswers) await classRequestsApi.answerClassRequestProposal(id, accept, slot);
      else if (accept) await classRequestsApi.acceptClassRequest(id, slot);
      else await classRequestsApi.declineClassRequest(id);
      toast.success(t(accept ? "classRequests.accepted" : studentAnswers ? "classRequests.answered" : "classRequests.declined"));
    } catch (err) {
      // A stale bubble (the request moved on) gets the server's 409 code and
      // re-reads — never an error screen. B-729 (rule 4a): a same-hour refusal names each clash.
      const lines = classRequestRefusalLines(err, studentAnswers ? "student" : "coach", i18n.language);
      const refusal = classRequestsApi.classRequestRefusal(err);
      toast.error(
        lines ? lines.map((line) => t(line.key, line.params)).join("\n")
          : refusal ? t(`classRequests.refusal.${refusal.code}`) : t("messages.somethingWentWrong")
      );
    } finally {
      setRespondingClassRequestId(null);
      // classes.class-requests rule 19 (PAD-488): the calendar follows the answer.
      void refreshAfterRequestChange(queryClient);
    }
  };
  const handleCounterClassRequest = (message: Message) => {
    const id = message.metadata?.classRequest?.id;
    if (id == null) return;
    if (message.metadata?.classRequest?.kind === "proposed") {
      router.push({ pathname: "/(tabs)/availability", params: { proposeFor: String(id) } });
    } else {
      router.push({ pathname: "/class-requests", params: { proposeFor: String(id) } });
    }
  };

  // ── Academy join-request ask (classes.join-requests rule 18, PAD-461) ──
  // Only the ask itself carries `status: "pending"` in its frozen metadata (a
  // decision or "spot taken" reply is a separate, plain message), so that is
  // what gates fetching the live list at all — only threads holding an ask pay
  // for it, mirrored from the classRequest pattern above.
  const hasJoinRequestAsk = React.useMemo(
    () => (conversation?.messages ?? []).some((m) => m.metadata?.joinRequest?.status === "pending"),
    [conversation?.messages]
  );
  const liveJoinRequests = useQuery({
    queryKey: queryKeys.classJoinRequests,
    queryFn: classJoinRequestsApi.listClassJoinRequests,
    enabled: hasJoinRequestAsk,
  });
  const joinRequestLiveFor = React.useCallback((message: Message) => {
    const id = message.metadata?.joinRequest?.id;
    if (id == null || liveJoinRequests.data === undefined) return undefined;
    return liveJoinRequests.data.find((r) => r.id === id) ?? null;
  }, [liveJoinRequests.data]);
  const [respondingJoinRequestId, setRespondingJoinRequestId] = React.useState<
    string | number | null
  >(null);
  // Rule 7: accepting is a manual add — the same named-reason confirmation the
  // class detail screen and "Pedidos de Aula" ask (class-requests-section.tsx).
  const [pendingJoinIneligible, setPendingJoinIneligible] = React.useState<{
    message: Message;
    ineligible: EligibilityCheckEntry[];
    /** PAD-808 (rule 7a): the side asked for, when no spot of it is open any more. */
    sideGone: "left" | "right" | null;
  } | null>(null);
  // The request lists, the class sheet and, rule 19 (PAD-488), the calendar and dashboard.
  const invalidateJoinRequestQueries = () => refreshAfterRequestChange(queryClient);
  const handleAnswerJoinRequest = async (
    message: Message,
    accept: boolean,
    confirm = false
  ) => {
    const id = message.metadata?.joinRequest?.id;
    if (id == null || respondingJoinRequestId !== null) return;
    setRespondingJoinRequestId(message.id);
    try {
      if (accept) {
        await classJoinRequestsApi.acceptClassJoinRequest(id, confirm);
        toast.success(t("calendar.joinRequest.acceptedToast", { name: participantName }));
      } else {
        await classJoinRequestsApi.rejectClassJoinRequest(id);
        toast.success(t("calendar.joinRequest.rejectedToast", { name: participantName }));
      }
    } catch (err) {
      // PAD-920 (classes.instance-enrollment rule 15): accepting is an add, refused at an hour
      // the student is already going elsewhere; say who and where, never the generic line.
      const busy = accept ? busySameHourToast(err, i18n.language) : null;
      const refusal = classJoinRequestsApi.joinRequestRefusal(err);
      if (busy) {
        showBusySameHourToast(busy, t, toast.error);
      } else if (accept && refusal?.code === "ineligible") {
        setPendingJoinIneligible({ message, ineligible: refusal.ineligible ?? [], sideGone: classJoinRequestsApi.sideGoneOf(refusal) });
      } else {
        toast.error(
          refusal?.code === "spot_filled"
            ? t("calendar.joinRequest.spotFilledToast")
            : refusal?.code === "class_closed"
              ? t("calendar.joinRequest.classClosedToast")
              : t("calendar.joinRequest.decideFailed")
        );
      }
    } finally {
      setRespondingJoinRequestId(null);
      void invalidateJoinRequestQueries();
    }
  };

  // ── Delete own message (launched from the long-press context menu) ──
  const handleConfirmDelete = async () => {
    if (!confirmingDelete) return;
    const messageId = confirmingDelete.id;
    setConfirmingDelete(null);
    try {
      await messagesApi.deleteMessage(String(messageId));
      // messaging.messages rule 3 (PAD-639): nothing the message said stays cached.
      updateMessageInCache(queryClient, conversationId, messageId, (m) => eraseDeletedMessage(m));
      invalidateMessagesLists(queryClient);
    } catch {
      // SSE delivers authoritative state on failure races.
    }
  };

  // ── Delete (launched from the long-press context menu) ──
  const startConfirmingDelete = () => {
    if (!contextMenu) return;
    setConfirmingDelete(contextMenu.message);
    setContextMenu(null);
  };

  const isTempId = (id: string | number) => String(id).startsWith("temp-");

  // The badge shows the role to the eye and to VoiceOver, so both must resolve
  // through the same key. An unknown role has no key and falls back to the raw
  // value with `capitalize` — the same behaviour as `ConversationItem` and
  // web's `getRoleLabel`.
  const roleKey = roleLabelKey(conversation?.participantRole);
  const roleLabel = roleKey ? t(roleKey) : conversation?.participantRole;


  // ── PAD-592: a stable renderItem so the memoised bubbles skip re-renders ──
  // Every per-row callback is created once per message id and reads the LATEST handlers through
  // a ref, so their identity never changes while the screen's own functions (recreated on every
  // render, as before) still run with fresh state. `replyById` replaces the per-row linear find.
  const latestRef = React.useRef({
    setContextMenu,
    handleReply,
    scrollToMessage,
    handleToggleReaction,
    handleRespondToReminder,
    handleCancelAttendance,
    handleRespondToWaitingList,
    handleRespondToInvite,
    handleAnswerClassRequest,
    handleCounterClassRequest,
    handleAnswerJoinRequest,
    classRequestLiveFor,
    joinRequestLiveFor,
  });
  latestRef.current = {
    setContextMenu,
    handleReply,
    scrollToMessage,
    handleToggleReaction,
    handleRespondToReminder,
    handleCancelAttendance,
    handleRespondToWaitingList,
    handleRespondToInvite,
    handleAnswerClassRequest,
    handleCounterClassRequest,
    handleAnswerJoinRequest,
    classRequestLiveFor,
    joinRequestLiveFor,
  };
  const messagesById = React.useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of conversation?.messages ?? []) map.set(String(m.id), m);
    return map;
  }, [conversation?.messages]);
  // PAD-676 (messaging.conversation-detail rule 4a): the day separator above the first message of
  // each club date, grouped and labelled as web does (`@levelup/config` message-day). Same dep as
  // `messagesById`, which renderItem already depends on.
  const dayStarts = React.useMemo(() => {
    const starts = new Map<string, string>();
    for (const group of groupByDay(conversation?.messages ?? [], (m) => m.timestamp)) {
      starts.set(String(group.items[0].id), group.day);
    }
    return starts;
  }, [conversation?.messages]);
  const messagesByIdRef = React.useRef(messagesById);
  messagesByIdRef.current = messagesById;
  // PAD-936 (notifications.push-actions rules 9, 11): a Yes or No tapped on this message's notification
  // opened the thread on it; once the message is here its bubble's own handler posts the answer, once,
  // with `messageId` (taken within 60 s of the tap, criterion 20).
  React.useEffect(() => {
    if (!targetMessageParam) return;
    const message = messagesById.get(String(targetMessageParam));
    if (!message) return;
    answerFromPush(message, takePushAnswer(message.id), {
      reminder: (m, action, push) => latestRef.current.handleRespondToReminder(m, action, push),
      waitingList: (m, action, push) => latestRef.current.handleRespondToWaitingList(m, action, push),
      invite: (m, action, push) => latestRef.current.handleRespondToInvite(m, action, push),
    });
  }, [messagesById, targetMessageParam]);
  const stableOnLongPressMenu = React.useCallback(
    (msg: Message, anchor: ContextMenuAnchor) => latestRef.current.setContextMenu({ message: msg, anchor }),
    []
  );
  const stableOnReply = React.useCallback((msg: Message) => latestRef.current.handleReply(msg), []);
  const stableScrollToReply = React.useCallback(
    (id: string | number) => latestRef.current.scrollToMessage(id),
    []
  );
  // One handler set per message id for the screen's lifetime (bounded by the thread; a temp id
  // and its server id each get one). A handler whose message has left the list is a no-op.
  const rowHandlersRef = React.useRef(new Map<string, RowHandlers>());
  const rowHandlersFor = React.useCallback((id: string): RowHandlers => {
    const cached = rowHandlersRef.current.get(id);
    if (cached) return cached;
    const message = () => messagesByIdRef.current.get(id);
    const handlers: RowHandlers = {
      onReaction: (emoji) => latestRef.current.handleToggleReaction(id, emoji),
      onRespondReminder: (action) => {
        const m = message();
        return m ? latestRef.current.handleRespondToReminder(m, action) : Promise.resolve(null);
      },
      onCancelAttendance: () => {
        const m = message();
        if (m) void latestRef.current.handleCancelAttendance(m);
      },
      onRespondWaitingList: (action) => {
        const m = message();
        if (m) void latestRef.current.handleRespondToWaitingList(m, action);
      },
      onRespondInvite: (action) => {
        const m = message();
        if (m) void latestRef.current.handleRespondToInvite(m, action);
      },
      onAnswerClassRequest: (accept) => {
        const m = message();
        if (m) void latestRef.current.handleAnswerClassRequest(m, accept);
      },
      onCounterClassRequest: () => {
        const m = message();
        if (m) latestRef.current.handleCounterClassRequest(m);
      },
      onAnswerJoinRequest: (accept) => {
        const m = message();
        if (m) void latestRef.current.handleAnswerJoinRequest(m, accept);
      },
    };
    rowHandlersRef.current.set(id, handlers);
    return handlers;
  }, []);

  const renderItem = React.useCallback(
    ({ item }: { item: Message }) => {
      const own = Number(item.senderId) === myId;
      const interactive = !item.isDeleted && !isTempId(item.id);
      const temp = isTempId(item.id);
      const replyToMessage = item.replyTo != null ? messagesById.get(String(item.replyTo)) : undefined;
      const row = rowHandlersFor(String(item.id));
      // PAD-415 (rule 9a): the divider sits directly above the frozen first-unread message, for
      // this visit only — gone on re-open once everything is read (`firstUnreadMessageId` is
      // `null` then).
      const isFirstUnread = isFirstUnreadMessage(item.id, firstUnreadMessageId);
      const dayStart = dayStarts.get(String(item.id));
      return (
        <>
          {dayStart ? (
            <View className="items-center py-1">
              <View className="rounded-full bg-muted px-3 py-1">
                <Text
                  testID="message-day-separator"
                  accessibilityValue={{ text: dayStart }}
                  className="text-xs text-muted-foreground"
                >
                  {messageDayLabel(dayStart, {
                    language: i18n.language,
                    todayLabel: t("messages.today"),
                    yesterdayLabel: t("messages.yesterday"),
                  })}
                </Text>
              </View>
            </View>
          ) : null}
          {isFirstUnread ? (
            <View testID="unread-divider" className="flex-row items-center gap-2 py-2">
              <View className="h-px flex-1 bg-border" />
              <Text className="text-xs text-muted-foreground">{t("messages.unreadDivider")}</Text>
              <View className="h-px flex-1 bg-border" />
            </View>
          ) : null}
          <MessageBubble
            message={item}
            own={own}
            userId={myId}
            participantName={participantName}
            replyToMessage={replyToMessage}
            isHighlighted={highlightedId === item.id}
            onLongPressMenu={interactive ? stableOnLongPressMenu : undefined}
            onReply={interactive ? stableOnReply : undefined}
            onScrollToReply={stableScrollToReply}
            onReaction={temp ? undefined : row.onReaction}
            respondingReminder={respondingReminderId === item.id}
            onRespondReminder={row.onRespondReminder}
            onCancelAttendance={row.onCancelAttendance}
            respondingWaitingList={respondingWaitingListId === item.id}
            onRespondWaitingList={temp ? undefined : row.onRespondWaitingList}
            onOpenClass={openEngineAlertClass}
            respondingInvite={respondingInviteId === item.id}
            onRespondInvite={temp ? undefined : row.onRespondInvite}
            classRequestLive={classRequestLiveFor(item)}
            respondingClassRequest={respondingClassRequestId === item.id}
            onAnswerClassRequest={row.onAnswerClassRequest}
            onCounterClassRequest={row.onCounterClassRequest}
            joinRequestLive={joinRequestLiveFor(item)}
            respondingJoinRequest={respondingJoinRequestId === item.id}
            onAnswerJoinRequest={row.onAnswerJoinRequest}
          />
        </>
      );
    },
    [
      myId,
      messagesById,
      rowHandlersFor,
      firstUnreadMessageId,
      dayStarts,
      t,
      i18n.language,
      participantName,
      highlightedId,
      stableOnLongPressMenu,
      stableOnReply,
      stableScrollToReply,
      respondingReminderId,
      respondingWaitingListId,
      respondingInviteId,
      respondingClassRequestId,
      respondingJoinRequestId,
      // The live rows are render-time data, not handlers: when a request query resolves the
      // list must re-render its rows (the memoised bubbles whose row did not change still skip).
      classRequestLiveFor,
      joinRequestLiveFor,
    ]
  );

  return (
    // messaging.whatsapp-handoff (PAD-972): the coach's roster row for the student decides the WhatsApp action.
    <WhatsappHandoffProvider
      isCoach={isCoach}
      conversationId={conversationId}
      isGroup={conversation?.isGroup === true}
      fallbackOrigin={WEB_APP_URL}
      participantId={participantId}
      participantName={participantName}
      messages={conversation?.messages}
    >
    <View className="flex-1 bg-background">
      {/* mobile.status-bar rule 4 (PAD-419): this route paints its own navy top, so it sets light content while shown. */}
      <StatusBar style="light" />
      {/* Custom header: navy chrome, our colours, and the name and role chip
          aligned on one baseline rather than centred as two boxes. */}
      <View
        style={{ paddingTop: insets.top, backgroundColor: lightTheme.sidebarBackground }}
      >
        <View className="h-14 flex-row items-center gap-2 px-2">
          <Pressable
            testID="chat-back"
            accessibilityLabel={t("common.back")}
            role="button"
            hitSlop={10}
            onPress={() => upFromConversation(router)} // PAD-768: up to Mensagens, not back in history
            className="h-10 w-10 items-center justify-center rounded-full active:opacity-60"
          >
            <Ionicons name="chevron-back" size={26} color={lightTheme.sidebarForeground} />
          </Pressable>

          <View className="flex-1 flex-row items-center gap-2">
            <Text
              numberOfLines={1}
              className="shrink text-base font-bold"
              style={{ color: lightTheme.sidebarForeground }}
            >
              {participantName}
            </Text>
            {conversation?.participantRole ? (
              <View
                testID="chat-header-role"
                accessibilityLabel={t("messages.roleLabel", { role: roleLabel })}
                className="shrink-0 rounded-md px-2 py-0.5"
                style={{ backgroundColor: lightTheme.sidebarAccent }}
              >
                <Text
                  className={
                    roleKey
                      ? "text-[11px] font-semibold"
                      : "text-[11px] font-semibold capitalize"
                  }
                  style={{ color: lightTheme.sidebarPrimary }}
                >
                  {roleLabel}
                </Text>
              </View>
            ) : null}
          </View>

          {conversation ? (
            <Pressable
              testID="chat-more-options"
              accessibilityLabel={t("messages.moreOptions")}
              role="button"
              hitSlop={10}
              onPress={() => setMoreMenuOpen(true)}
              className="h-10 w-10 items-center justify-center rounded-full active:opacity-60"
            >
              <Ionicons
                name="ellipsis-horizontal"
                size={22}
                color={lightTheme.sidebarForeground}
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      <Stack.Screen
        options={{
          // headerShown:false — iOS 26 renders UIBarButtonItems inside a
          // translucent glass capsule, which is the grey pill behind the back
          // and options controls. A custom header keeps the navy chrome and
          // the design's colours instead of the platform's.
          // Nothing else belongs here: with the header hidden, `headerTitle`
          // and `headerRight` are never mounted. A previous fix to the role
          // badge landed on that dead `headerTitle` and shipped invisible
          // (PAD-158 / B-019) — the title, the role badge and the options
          // button all live in the custom header above.
          headerShown: false,
        }}
      />

      <KeyboardAvoidingView
        className="flex-1"
        behavior={keyboardAvoidingBehavior()}
        // This screen draws its own header inside the view (headerShown:false
        // above), so this frame already starts below the header and runs to the
        // bottom of the screen. React Native ADDS this offset to the avoided
        // height, so any non-zero value renders as a gap between the composer
        // and the keyboard — which is exactly what PAD-145 reported (the old
        // value, 90, dated from when the navigator header was still shown).
        keyboardVerticalOffset={0}
      >
        {/* PAD-168: mirrors web's MessagesPage banners — a student whose
            notifications are off otherwise gets no prompt to turn them back
            on. Renders nothing when permission is granted. */}
        <NotificationsBlockedBanner />

        {isLoading ? (
          <ChatSkeleton />
        ) : isError || !conversation ? (
          <ErrorState
            // D137: a 403 is a push for another account, not a load failure.
            message={t(threadLoadErrorKey(loadError))}
            // A 403 can never succeed on retry, so it gets no Retry button.
            onRetry={canRetryThreadLoad(loadError) ? () => void refetch() : undefined}
          />
        ) : (
          <>
          {showUnknownSender ? (
            <UnknownSenderBanner
              participantName={
                conversation.participantName ?? t("messages.deletedUser")
              }
              onBlock={() => setConfirmingToggleBlock(true)}
              onReport={() => {
                setReportFromBanner(true);
                setReportMessageId(lastParticipantMessageId);
              }}
            />
          ) : null}
          <View
            className="flex-1"
            // PAD-224 rule 9 — the thread is not SHOWN until it is anchored.
            //
            // It is COVERED, not hidden: the placeholder below is opaque and
            // painted over this. An earlier version set `opacity: 0` here and
            // deadlocked — on Fabric a fully transparent subtree is not laid
            // out, so `onLayout` and `onContentSizeChange` never fired, the
            // reveal had nothing to observe, and every open fell through to the
            // fallback with the list still at offset 0. Instrumenting the
            // reducer on a simulator showed the whole trace as
            // `reset → data(30) → fallback`. The list must stay laid out to be
            // anchorable; only the user's view of it is withheld.
            //
            // `pointerEvents` still goes off while covered, so a tap that lands
            // on the placeholder cannot reach a row underneath it.
            pointerEvents={anchored ? "auto" : "none"}
            accessibilityElementsHidden={!anchored}
            importantForAccessibility={anchored ? "auto" : "no-hide-descendants"}
          >
          <FlatList
            ref={listRef}
            data={conversation.messages}
            keyExtractor={(item) => String(item.id)}
            contentContainerClassName="gap-2 p-4"
            // PAD-224 rule 9 — the whole first page in the first batch. It is
            // 30 now rather than 50: fewer rows is a shorter unanchored
            // interval, and the rest of the history arrives by rule 11.
            initialNumToRender={CONVERSATION_FIRST_PAGE_SIZE}
            onContentSizeChange={handleContentSizeChange}
            onLayout={handleListLayout}
            onScroll={handleScroll}
            onScrollBeginDrag={() => {
              dispatchFollow({ type: "drag" });
              endLanding();
            }}
            onViewableItemsChanged={handleViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            scrollEventThrottle={16}
            // PAD-208 rule 11 — the native scroll view holds the visible cell
            // in place when a page is inserted above it. `minIndexForVisible: 1`
            // because index 0 is `ListHeaderComponent`, the loading indicator,
            // which appears and disappears around exactly this update.
            //
            // PAD-224: only ONCE ANCHORED. While the thread is opening, holding
            // the visible cell in place is precisely wrong — it is what keeps
            // the list pinned near the top while rows commit, so `scrollToEnd`
            // never takes and the thread opens on the middle of its first page
            // (seen on a simulator recording: 200 messages, opened on 171).
            // Nothing prepends before anchoring anyway: `onStartReached` is
            // gated on `anchored` too.
            maintainVisibleContentPosition={
              anchored ? { minIndexForVisible: 1 } : undefined
            }
            onStartReached={handleStartReached}
            onStartReachedThreshold={0.2}
            ListHeaderComponent={
              isLoadingOlder ? (
                <View
                  testID="messages-loading-older"
                  accessibilityRole="progressbar"
                  className="items-center py-2"
                >
                  <Text className="text-xs text-muted-foreground">
                    {t("messages.loadingOlder")}
                  </Text>
                </View>
              ) : undefined
            }
            onScrollToIndexFailed={() => {
              // Item not measured yet (variable bubble heights) — retry
              // once layout settles, standard FlatList workaround.
              // B-238: by message id, in the list as it is at retry time; `info.index`
              // may be out of range once a refetch has replaced the list.
              setTimeout(() => {
                const index = threadOpen.retryIndex();
                if (index === null) return;
                listRef.current?.scrollToIndex({
                  index,
                  animated: true,
                  viewPosition: 0.5,
                });
              }, 50);
            }}
            renderItem={renderItem}
            ListEmptyComponent={
              <View className="flex-1 items-center py-8">
                <Text className="text-muted-foreground">
                  {t("messages.noMessagesSayHi")}
                </Text>
              </View>
            }
          />
          {/* PAD-224 rule 12 — one control, two reasons to show it. Scrolled more
              than a screen back, it is a plain jump-to-bottom chevron: the reader
              asked for a way home from a long scroll and previously had none.
              With unseen messages it is the same button carrying rule 10's "New
              messages" label, so the two never appear as competing chips.
              Mirrors web's MessageList `showScrollDown` control, and like it sits
              inside the list's own box, so the composer never covers it (B-734). */}
          {showJumpToBottom && anchored ? (
            <Pressable
              testID={hasNewBelow ? "messages-new-below" : "messages-jump-to-bottom"}
              accessibilityLabel={t(
                hasNewBelow ? "messages.newMessagesBelow" : "messages.jumpToBottom"
              )}
              role="button"
              hitSlop={8}
              onPress={() => scrollToBottom(true)}
              className={
                hasNewBelow
                  ? "absolute bottom-4 self-center flex-row items-center gap-1 rounded-full px-3 py-2 active:opacity-80"
                  : "absolute bottom-4 right-4 h-11 w-11 items-center justify-center rounded-full active:opacity-80"
              }
              style={{ backgroundColor: lightTheme.sidebarBackground }}
            >
              {hasNewBelow ? (
                <Text
                  className="text-xs font-semibold"
                  style={{ color: lightTheme.sidebarForeground }}
                >
                  {t("messages.newMessagesBelow")}
                </Text>
              ) : null}
              <Ionicons
                name="chevron-down"
                size={hasNewBelow ? 14 : 22}
                color={lightTheme.sidebarForeground}
              />
            </Pressable>
          ) : null}
          </View>
          </>
        )}

        {/* PAD-224 rule 9 — the neutral placeholder standing in front of the
            list while it is being anchored. The same skeleton the initial load
            shows, so opening a thread is one continuous state rather than
            skeleton → blank → thread. */}
        {conversation && !isLoading && !isError && !anchored ? (
          <View
            testID="messages-anchoring"
            className="absolute inset-0 bg-background"
            pointerEvents="none"
          >
            <ChatSkeleton />
          </View>
        ) : null}

        {/* Composer / edit composer */}
        {editing ? (
          <View
            style={{ paddingBottom: composerPaddingBottom }}
            className="flex-row items-center gap-2 border-t border-border bg-card p-3"
          >
            <Pressable
              accessibilityLabel={t("messages.cancelEditingAria")}
              role="button"
              onPress={() => {
                setEditing(null);
                setEditText("");
              }}
              className="p-1"
            >
              <Ionicons
                name="close"
                size={22}
                color={lightTheme.mutedForeground}
              />
            </Pressable>
            <Input
              testID="message-edit-input"
              accessibilityLabel={t("messages.editMessageTextAria")}
              className={`${COMPOSER_INPUT_CLASS} max-h-28 flex-1`}
              style={COMPOSER_INPUT_STYLE}
              value={editText}
              onChangeText={setEditText}
              multiline
            />
            <Button
              size="sm"
              testID="message-edit-save"
              accessibilityLabel={t("messages.saveEditedMessageAria")}
              disabled={!editText.trim() || savingEdit}
              onPress={() => void handleSaveEdit()}
            >
              <Text>{t("common.save")}</Text>
            </Button>
          </View>
        ) : (
          <View
            style={{ paddingBottom: composerPaddingBottom }}
            className="border-t border-border bg-card"
          >
            {/* Reply preview, mirrors web's Composer.tsx */}
            {replyingTo ? (
              <View
                testID="message-reply-preview"
                className="flex-row items-center gap-2 px-3 pt-2"
              >
                <View className="flex-1 border-r-2 border-primary pr-3">
                  <Text className="text-right text-xs font-semibold text-primary">
                    {Number(replyingTo.senderId) === myId
                      ? t("messages.you")
                      : participantName}
                  </Text>
                  <Text
                    numberOfLines={1}
                    className="text-right text-xs text-muted-foreground"
                  >
                    {replyingTo.content}
                  </Text>
                </View>
                <Pressable
                  testID="message-reply-cancel"
                  accessibilityLabel={t("messages.cancelReply")}
                  role="button"
                  onPress={() => setReplyingTo(null)}
                  className="p-1"
                >
                  <Ionicons
                    name="close"
                    size={18}
                    color={lightTheme.mutedForeground}
                  />
                </Pressable>
              </View>
            ) : null}

            {isBlocked ? (
              <View testID="chat-blocked-note" className="px-3 pt-2">
                <Text className="text-xs text-muted-foreground">
                  {t("messages.blockedComposerNote")}
                </Text>
              </View>
            ) : null}

            <Composer
              disabled={isBlocked || !conversation}
              sending={sending}
              onSend={handleSend}
            />
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Header "more options": Block/Unblock + Report */}
      {moreMenuOpen ? (
        <ChatMoreOptionsMenu
          isBlocked={isBlocked}
          onClose={() => setMoreMenuOpen(false)}
          onToggleBlock={() => {
            setMoreMenuOpen(false);
            setConfirmingToggleBlock(true);
          }}
          onReport={() => {
            setMoreMenuOpen(false);
            setReportMessageId(lastParticipantMessageId);
          }}
        />
      ) : null}

      {/* Block / unblock confirmation */}
      <AlertDialog
        open={confirmingToggleBlock}
        onOpenChange={(open) => {
          if (!open && !togglingBlock) setConfirmingToggleBlock(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isBlocked
                ? t("messages.unblockDialogTitle")
                : t("messages.blockDialogTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isBlocked
                ? t("messages.unblockDialogDescription")
                : t("messages.blockDialogDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={togglingBlock}
              accessibilityLabel={t("common.cancel")}
            >
              <Text>{t("common.cancel")}</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={togglingBlock}
              accessibilityLabel={
                isBlocked ? t("messages.unblockConfirm") : t("messages.blockConfirm")
              }
              onPress={() => void handleConfirmToggleBlock()}
            >
              <Text>
                {isBlocked
                  ? t("messages.unblockConfirm")
                  : t("messages.blockConfirm")}
              </Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Report dialog: shared by the header's Report action and the
          long-press context menu's Report action (reportMessageId picks the target). */}
      <ReportMessageDialog
        open={reportMessageId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setReportMessageId(null);
            setReportFromBanner(false);
          }
        }}
        messageId={reportMessageId}
        presetReason={reportFromBanner ? "unsolicited" : "spam"}
        onReportAndBlock={reportFromBanner ? blockFromBanner : undefined}
      />

      {/* Long-press context menu: quick reactions + Edit/Delete (own only) */}
      {contextMenu ? (
        <MessageContextMenu
          anchor={contextMenu.anchor}
          isMine={Number(contextMenu.message.senderId) === myId}
          onClose={() => setContextMenu(null)}
          onReply={startReplying}
          onCopy={
            // Hidden rather than disabled when there is nothing to copy — a
            // Copy row that silently does nothing is worse than no row.
            messageCopyText(contextMenu.message) === null
              ? undefined
              : handleCopy
          }
          onEdit={
            Number(contextMenu.message.senderId) === myId
              ? startEditing
              : undefined
          }
          onReport={() => {
            if (!contextMenu) return;
            setReportMessageId(contextMenu.message.id);
            setContextMenu(null);
          }}
          onDelete={
            Number(contextMenu.message.senderId) === myId
              ? startConfirmingDelete
              : undefined
          }
          onReaction={handleMenuReaction}
          message={contextMenu.message}
        />
      ) : null}

      {/* Delete confirmation */}
      <AlertDialog
        open={!!confirmingDelete}
        onOpenChange={(open) => {
          if (!open) setConfirmingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("messages.deleteMessageTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("messages.deleteMessageDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel accessibilityLabel={t("messages.cancelDeleteAria")}>
              <Text>{t("common.cancel")}</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              testID="message-delete-confirm"
              accessibilityLabel={t("messages.confirmDeleteMessageAria")}
              onPress={() => void handleConfirmDelete()}
            >
              <Text>{t("common.delete")}</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rule 7: accepting an academy join-request ask is a manual add — same
          warning as the class detail screen and "Pedidos de Aula". */}
      <EligibilityConfirmDialog
        open={pendingJoinIneligible !== null}
        ineligible={pendingJoinIneligible?.ineligible ?? []}
        sideGone={pendingJoinIneligible?.sideGone ? { side: pendingJoinIneligible.sideGone, name: participantName } : null}
        onCancel={() => setPendingJoinIneligible(null)}
        onConfirm={() => {
          const parked = pendingJoinIneligible;
          setPendingJoinIneligible(null);
          if (parked) void handleAnswerJoinRequest(parked.message, true, true);
        }}
      />
    </View>
    </WhatsappHandoffProvider>
  );
}
