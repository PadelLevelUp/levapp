import { Ionicons } from "@expo/vector-icons";
import {
  classRequestBubbleState,
  comeBackFromAnswer,
  engineInviteStartMs,
  engineInviteState,
  engineInviteTestIds,
  isEngineInvite,
  engineApprovalRequest,
  isEngineApproval,
  joinRequestBubbleState,
  lightTheme,
  lisbonNowMs,
  farCancel,
  reminderBubbleComeBack,
  wallClockISOMs,
  type ClassRequestLive,
  type JoinRequestLive,
  retiredInviteLabelKey,
} from "@levelup/config";
import * as academyClassesApi from "@levelup/api/src/resources/academyClasses";
import { useInviteWaitingList } from "@levelup/hooks";
import type { EngineApprovalMeta, Message, MessageStatus } from "@levelup/types";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { lightImpact } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import { useWhatsappOffered } from "@/features/messages/whatsapp-handoff";
import { ReplacementApprovalCard } from "@/features/notifications/replacement-approval-card";
import { BlockReturnQuestion } from "./block-return-question";
import type { EngineAlertClassRoute } from "../engine-message";
import { inviteState } from "../invite-state";
import { reminderState } from "../reminder-state";
import { waitingListOfferState } from "../waiting-list-state";
import { formatMessageTime, formatOpenedAt } from "../utils";
import { EngineAlertLink } from "./engine-alert-link";
import type { ContextMenuAnchor } from "./message-context-menu";

// Mirrors web's hardcoded read-receipt blue (Tailwind's blue-300) — a
// one-off accent, not part of the @levelup/config design tokens.
const READ_ICON_COLOR = "#93c5fd";
// Accepted = done, which is the one job the success token has.
// icon (Ionicons needs a color string, not a class) — same one-off pattern.
const ACCEPTED_ICON_COLOR = "#059669";

/** Appends a CSS Color 4 alpha to a `hsl(h s% l%)` token string. */
function withAlpha(hsl: string, alpha: number): string {
  return hsl.replace(")", ` / ${alpha})`);
}

/** Mirrors apps/web/src/components/messages/MessageBubble.tsx's StatusIcon. */
function StatusIcon({ status }: { status: MessageStatus }) {
  switch (status) {
    case "sending":
      return (
        <Ionicons
          name="time-outline"
          size={12}
          color={withAlpha(lightTheme.primaryForeground, 0.5)}
        />
      );
    case "sent":
      return (
        <Ionicons
          name="checkmark"
          size={12}
          color={withAlpha(lightTheme.primaryForeground, 0.6)}
        />
      );
    case "delivered":
      return (
        <Ionicons
          name="checkmark-done"
          size={12}
          color={withAlpha(lightTheme.primaryForeground, 0.6)}
        />
      );
    case "read":
      return (
        <Ionicons name="checkmark-done" size={12} color={READ_ICON_COLOR} />
      );
    case "failed":
      return (
        <Ionicons
          name="alert-circle"
          size={12}
          color={lightTheme.destructive}
        />
      );
    default:
      return null;
  }
}

// Right-swipe distance (px) past which releasing triggers reply mode.
const REPLY_TRIGGER_DISTANCE = 60;
// Max visual drag before the bubble stops following the finger.
const REPLY_MAX_DRAG = 80;

type MessageBubbleProps = {
  message: Message;
  /** True when the current user sent this message. */
  own: boolean;
  /** Current user id, to highlight reaction pills the user has toggled on
   * and to attribute the quoted reply preview ("You" vs participant name). */
  userId?: number;
  /** Name of the other participant, for the quoted reply preview. */
  participantName?: string;
  /** The message this one is replying to, if any (resolved by the caller). */
  replyToMessage?: Message;
  /** Briefly highlighted after scrolling here from a tapped reply quote. */
  isHighlighted?: boolean;
  /** Long-press opens the context menu (quick reactions + edit/delete).
   * Undefined disables the gesture (deleted / optimistic messages). */
  onLongPressMenu?: (message: Message, anchor: ContextMenuAnchor) => void;
  /** Swipe-right past the threshold enters reply mode for this message.
   * Undefined disables the gesture (deleted / optimistic messages). */
  onReply?: (message: Message) => void;
  /** Toggles the given emoji reaction on this message. */
  onReaction?: (emoji: string) => void;
  /** Tapping the quoted reply-preview block scrolls to the original. */
  onScrollToReply?: (messageId: string | number) => void;
  /** True while a respond-to-invite request for this message is in flight. */
  respondingInvite?: boolean;
  /** Fires when the user taps Yes/No on a notification_invite message. */
  onRespondInvite?: (action: "yes" | "no") => void;
  /** PAD-920 (dashboard.blocks NA3): opens the class an `engine_alert` message links to. */
  onOpenClass?: (route: EngineAlertClassRoute) => void;
  /** True while a notification_reminder answer is in flight (PAD-151). */
  respondingReminder?: boolean;
  /** Fires when the user taps Yes/No on a notification_reminder message. */
  onRespondReminder?: (action: "yes" | "no") => void | Promise<string | null | undefined>;
  /** Fires when a confirmed student cancels their attendance. */
  onCancelAttendance?: () => void;
  /** True while a waiting_list_offer answer is in flight (PAD-124). */
  respondingWaitingList?: boolean;
  /** Fires when the user taps Yes/No on a waiting_list_offer message. */
  onRespondWaitingList?: (action: "yes" | "no") => void;
  /** classes.class-requests rule 6 (PAD-281): the live row of the request a
   * proposal message is about — `undefined` while loading, `null` when the
   * list does not hold it. The bubble derives what it offers from this. */
  classRequestLive?: ClassRequestLive | null;
  /** True while an answer to the proposal is in flight. */
  respondingClassRequest?: boolean;
  /** Accept / decline the coach's proposal from the bubble. */
  onAnswerClassRequest?: (accept: boolean) => void;
  /** "Propose another time": opens the Availability picker on the request. */
  onCounterClassRequest?: () => void;
  /** classes.join-requests rule 18 (PAD-461): the live row of the academy
   * join-request ask this message is about — same loading/absent shape as
   * `classRequestLive`. */
  joinRequestLive?: JoinRequestLive | null;
  /** True while an answer to the join-request ask is in flight. */
  respondingJoinRequest?: boolean;
  /** Accept / decline the academy join-request ask from the bubble. */
  onAnswerJoinRequest?: (accept: boolean) => void;
};

/** PAD-592: a dev-only render counter the measurement reads from the Metro log. */
function countBubbleRender(): void {
  if (typeof __DEV__ !== "undefined" && __DEV__) console.log("[render] bubble");
}

/** Chat bubble: own messages right/brand-colored, others left/muted. */
function MessageBubbleImpl({
  message,
  own,
  userId,
  participantName,
  replyToMessage,
  isHighlighted,
  onLongPressMenu,
  onReply,
  onReaction,
  respondingInvite,
  onRespondInvite,
  onOpenClass,
  respondingReminder,
  onRespondReminder,
  onCancelAttendance,
  respondingWaitingList,
  onRespondWaitingList,
  classRequestLive,
  respondingClassRequest,
  onAnswerClassRequest,
  onCounterClassRequest,
  joinRequestLive,
  respondingJoinRequest,
  onAnswerJoinRequest,
  onScrollToReply,
}: MessageBubbleProps) {
  countBubbleRender();
  const { t, i18n } = useTranslation();
  const whatsappOffered = useWhatsappOffered(message);

  // PAD-281 / B-077 and rule 10a (PAD-461): the coach's proposal AND the
  // student's very first request are both questions in chat, so their answers
  // live on this bubble. Same derivation as web's MessageBubble, off the
  // request's live row the screen fetches (class-request-message.ts).
  const classRequestMeta = message.metadata?.classRequest;
  const isClassRequestProposal =
    classRequestMeta?.kind === "proposed" || classRequestMeta?.kind === "counter_proposal";
  const isClassRequestAsk = classRequestMeta?.kind === "requested";
  const classRequest = classRequestBubbleState(classRequestMeta, classRequestLive, { own });

  // classes.join-requests rule 18 (PAD-461): the coach's view of the student's
  // academy join-request ask. Only the ask carries `status: "pending"` in its
  // frozen metadata — a decision or "spot taken" reply is a separate, plain
  // message — so that gates rendering this block at all.
  const joinRequestMeta = message.metadata?.joinRequest;
  const isJoinRequestAsk = joinRequestMeta?.status === "pending";
  const joinRequest = joinRequestBubbleState(joinRequestMeta, joinRequestLive, { own });

  // Notification-invite response area, mirrors web's MessageBubble.tsx
  // messageType === "notification_invite" block: own messages show a
  // "waiting" status line while unanswered, received invites get Yes/No.
  // The response is written straight into message.metadata by the caller
  // (see conversation/[id].tsx's handleRespondToInvite), so this component
  // just renders off message.metadata like any other steady-state field.
  const isInvite = message.messageType === "notification_invite";
  // PAD-563: the four resolved states and the "by the coach" line live in invite-state.ts.
  const invite = inviteState(message.metadata);
  const alreadyResponded = invite.waiting === false;
  // PAD-920 (notifications.invitations NB1–NB4): a new-engine invitation (`engine: "new"`) reads its
  // state, buttons, label and the shared test ids from the one shared derivation; the coach's copy
  // is their own message. An old-engine invitation never comes here and renders as before.
  const engineInviteView =
    isInvite && isEngineInvite(message.metadata)
      ? engineInviteState(message.metadata, own ? "coach" : "student", new Date())
      : null;
  // NB1: "started" is derived from the time, and this bubble is memoised, so an open bubble
  // re-renders itself at the class's start rather than keep its buttons until something else does.
  const [, setStartTick] = React.useState(0);
  // The instant as the shared derivation reads it (an ISO time with no offset is UTC).
  const openStartMs =
    engineInviteView?.state === "open" && isEngineInvite(message.metadata) ? engineInviteStartMs(message.metadata) : null;
  React.useEffect(() => {
    if (openStartMs === null) return;
    const wait = openStartMs - Date.now();
    if (!(wait > 0) || wait > 2_147_483_647) return;
    const timer = setTimeout(() => setStartTick((n) => n + 1), wait + 50);
    return () => clearTimeout(timer);
  }, [openStartMs]);
  const engineInvite =
    engineInviteView && isEngineInvite(message.metadata)
      ? {
          ...engineInviteView,
          ids: engineInviteTestIds(message.metadata.invitationId),
          // The shown state, not the stored one: a started class's label is never a yes/no chip.
          answered: engineInviteView.state === "answered" ? message.metadata.response ?? null : null,
        }
      : null;
  // PAD-577 (notifications.invitations rule 15a): an invitation retired because someone else took
  // the spot offers that occurrence's waiting list — the student's own join (waiting-list rule 14).
  // The states live in the shared hook; this shell injects its API module and its toast.
  const inviteWaitingList = useInviteWaitingList({
    metadata: message.metadata,
    received: isInvite && !own,
    api: {
      list: academyClassesApi.listClassWaitingList,
      join: academyClassesApi.joinClassWaitingList,
      leave: academyClassesApi.leaveClassWaitingList,
    },
    notify: (key) => toast.error(t(key)),
  });

  // PAD-151: attendance reminders were rendered with no buttons at all, so a
  // student could not answer one from the app. Its state rules (superseded,
  // late cancellation, already-answered) live in reminder-state.ts.
  const isReminder = message.messageType === "notification_reminder";
  const reminder = reminderState(message.metadata, null);
  // PAD-684 / attendance.confirm rule 32: after a recorded "no" on a class that has not started the
  // bubble shows what the `comeBack` served on the reminder says ("Afinal vou" only for `rejoin`,
  // `reminderBubbleComeBack`), and after a tap the SERVER's answer. The screen drops the served value
  // when it records an answer and writes `waiting_list` on a `spot_filled`
  // (`reminderAnswerPatch`), so a no given here falls back to the older button.
  const [comeBackShown, setComeBackShown] = React.useState<"waiting_list" | "on_waiting_list" | null>(null);
  const [comeBackBusy, setComeBackBusy] = React.useState(false);
  const reminderStartsAt = message.metadata?.startsAt as string | undefined;
  const reminderClassInFuture = !reminderStartsAt || wallClockISOMs(reminderStartsAt) > lisbonNowMs();
  // PAD-963 (attendance.confirm rule 33): a class a week or more away asks first, naming it.
  const far = reminderStartsAt
    ? farCancel(reminderStartsAt.slice(0, 10), reminderStartsAt.slice(11, 16), i18n?.language)
    : null;
  const comeBackKind =
    comeBackShown ??
    reminderBubbleComeBack(message.comeBack, {
      recordedNo: reminder.declined && message.metadata?.response === "no",
      classInFuture: reminderClassInFuture,
      noGivenHere: false,
    });
  const handleComeBack = async () => {
    if (comeBackBusy) return;
    setComeBackBusy(true);
    try {
      const action = (await onRespondReminder?.("yes")) as string | null | undefined;
      if (comeBackFromAnswer({ action }) === "waiting_list") setComeBackShown("waiting_list");
    } finally {
      setComeBackBusy(false);
    }
  };
  const handleComeBackWaitingList = async () => {
    const instanceId = Number(message.metadata?.lessonInstanceId);
    if (comeBackBusy || !Number.isFinite(instanceId)) return;
    setComeBackBusy(true);
    try {
      // The reminder names the materialised instance, so the occurrence ref is (LessonInstance, id).
      await academyClassesApi.joinClassWaitingList({ model: "LessonInstance", originalId: instanceId });
      setComeBackShown("on_waiting_list");
      toast.success(t("calendar.waitingList.joined"));
    } catch {
      toast.error(t("calendar.waitingList.failed"));
    } finally {
      setComeBackBusy(false);
    }
  };

  // PAD-124: the `waiting_list_offer` sent on the "that spot was just filled"
  // path is the entire self-service route onto the waiting list, and neither
  // client rendered its Yes/No — so the endpoint behind it was unreachable.
  // Its state rules live in waiting-list-state.ts.
  const isWaitingListOffer = message.messageType === "waiting_list_offer";
  const waitingList = waitingListOfferState(message.metadata, null);

  // messaging.conversation-detail rule 15 (PAD-325): the class this message
  // acts on was deleted. Its answers can only fail, so the reminder and
  // waiting-list buttons give way to a note saying what happened.
  const classDeleted = message.classDeleted === true;
  const classDeletedBadge = (
    <View
      testID="message-class-deleted"
      className="flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 opacity-70"
    >
      <Ionicons
        name="remove-circle-outline"
        size={14}
        color={lightTheme.mutedForeground}
      />
      <Text className="text-xs font-medium text-muted-foreground">
        {t("messages.classDeleted")}
      </Text>
    </View>
  );

  // PAD-920 (semi-auto-approval N4, N5): a new-engine request draws its card. PAD-944: an old
  // `replacement_approval` message (a bundleId, no engine request) shows its stored text only.
  const approvalBundle =
    message.messageType === "replacement_approval" &&
    isEngineApproval(message.metadata) &&
    engineApprovalRequest(message.metadata as EngineApprovalMeta)
      ? (message.metadata as EngineApprovalMeta)
      : null;
  const [confirmingLateCancel, setConfirmingLateCancel] =
    React.useState(false);

  const translateX = useSharedValue(0);
  // PAD-769 (conversation-detail rule 19): one light haptic the moment the swipe crosses the reply
  // threshold, not at the end; once per gesture (dragging back and forth over it does not repeat it).
  const replyHapticPlayed = useSharedValue(false);

  const panGesture = Gesture.Pan()
    .enabled(!!onReply)
    .activeOffsetX(20)
    .failOffsetY([-15, 15])
    .onUpdate((e) => {
      translateX.value = Math.max(0, Math.min(e.translationX, REPLY_MAX_DRAG));
      if (e.translationX > REPLY_TRIGGER_DISTANCE && !replyHapticPlayed.value) {
        replyHapticPlayed.value = true;
        runOnJS(lightImpact)();
      }
    })
    .onEnd((e) => {
      if (e.translationX > REPLY_TRIGGER_DISTANCE && onReply) {
        runOnJS(onReply)(message);
      }
      translateX.value = withSpring(0, { damping: 16, stiffness: 180 });
    })
    .onFinalize(() => {
      replyHapticPlayed.value = false;
    });

  const longPressGesture = Gesture.LongPress()
    .enabled(!!onLongPressMenu)
    .minDuration(450)
    .maxDistance(10)
    .onStart((e) => {
      if (onLongPressMenu) {
        runOnJS(onLongPressMenu)(message, { x: e.absoluteX, y: e.absoluteY });
      }
    });

  const composedGesture = Gesture.Race(longPressGesture, panGesture);

  const swipeStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const replyIconStyle = useAnimatedStyle(() => ({
    opacity: interpolate(
      translateX.value,
      [24, REPLY_TRIGGER_DISTANCE],
      [0, 1],
      Extrapolation.CLAMP
    ),
  }));

  if (message.isDeleted) {
    return (
      <View className={cn("max-w-[80%]", own ? "self-end" : "self-start")}>
        <View
          className={cn(
            "rounded-2xl px-3 py-2",
            own ? "rounded-br-sm bg-muted" : "rounded-bl-sm bg-muted"
          )}
        >
          <Text className="text-base italic text-muted-foreground">
            {t("messages.messageDeleted")}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <GestureDetector gesture={composedGesture}>
      {/* No `accessible`/`accessibilityLabel` on this container: labeling it
          collapses every child (reaction pills, respond buttons) into one
          iOS a11y node, hiding them from VoiceOver and Maestro. The message
          text is a visible Text child and is read natively. */}
      <Animated.View
        testID={`message-item-${message.id}`}
        style={swipeStyle}
        className={cn("max-w-[80%]", own ? "self-end" : "self-start")}
      >
        {/* Reply arrow revealed by the right-swipe, fixed to the right of
            the bubble (mirrors web's absolute left-full reply indicator). */}
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              left: "100%",
              top: "50%",
              marginTop: -16,
              marginLeft: 8,
            },
            replyIconStyle,
          ]}
        >
          <View className="h-8 w-8 items-center justify-center rounded-full bg-primary/10">
            <Ionicons name="arrow-undo" size={16} color={lightTheme.primary} />
          </View>
        </Animated.View>

        <View
          className={cn("relative", message.reactions?.length ? "mb-3" : "")}
        >
          <View
            className={cn(
              "rounded-2xl px-3 py-2",
              own ? "rounded-br-sm bg-primary" : "rounded-bl-sm bg-muted",
              isHighlighted && "opacity-80"
            )}
          >
            {replyToMessage ? (
              <Pressable
                testID={`message-reply-quote-${message.id}`}
                accessibilityLabel={t("messages.reply")}
                role="button"
                disabled={!onScrollToReply}
                onPress={() => onScrollToReply?.(replyToMessage.id)}
                className={cn(
                  "mb-1.5 rounded-sm border-r-2 px-2.5 py-1",
                  own
                    ? "border-primary-foreground/40 bg-primary-foreground/10"
                    : "border-primary bg-foreground/5"
                )}
              >
                <Text
                  className={cn(
                    "text-right text-xs font-semibold",
                    own ? "text-primary-foreground opacity-80" : "text-muted-foreground"
                  )}
                >
                  {Number(replyToMessage.senderId) === userId
                    ? t("messages.you")
                    : participantName}
                </Text>
                <Text
                  numberOfLines={1}
                  className={cn(
                    "text-right text-xs",
                    own ? "text-primary-foreground opacity-80" : "text-muted-foreground"
                  )}
                >
                  {replyToMessage.isDeleted
                    ? t("messages.messageDeleted")
                    : replyToMessage.content}
                </Text>
              </Pressable>
            ) : null}

            <Text
              className={cn(
                "text-base",
                own ? "text-primary-foreground" : "text-foreground"
              )}
            >
              {/* PAD-944: an old approval request with no stored text reads as a neutral line. */}
              {message.messageType === "replacement_approval" && !isEngineApproval(message.metadata) && !message.content?.trim()
                ? t("notificationsUi.replacementApproval.oldRequest")
                : message.content}
            </Text>

            {/* messaging.conversation-detail rule 16 (PAD-492): the time's size and colour. */}
            {message.isAutomatic ? (
              <Text
                testID={`message-automatic-note-${message.id}`}
                className={cn(
                  "mt-0.5 text-[11px]",
                  own ? "text-primary-foreground opacity-70" : "text-muted-foreground"
                )}
              >
                {t("messages.automaticMessage")}
              </Text>
            ) : null}

            <View className="mt-0.5 flex-row items-center gap-1 self-end">
              {/* messaging.whatsapp-handoff rule 8 (PAD-972): this message carries "Enviar por WhatsApp" in its menu. */}
              {whatsappOffered ? (
                <Ionicons
                  testID={`message-whatsapp-mark-${message.id}`}
                  accessibilityLabel={t("messages.whatsapp.mark")}
                  name="logo-whatsapp"
                  size={12}
                  color={own ? withAlpha(lightTheme.primaryForeground, 0.7) : lightTheme.mutedForeground}
                />
              ) : null}
              <Text
                className={cn(
                  "text-[11px]",
                  own
                    ? "text-primary-foreground opacity-70"
                    : "text-muted-foreground"
                )}
              >
                {formatMessageTime(message.timestamp)}
                {message.edited ? ` · ${t("messages.edited")}` : ""}
              </Text>
              {own && message.status ? (
                <StatusIcon status={message.status} />
              ) : null}
            </View>
            {/* messaging.whatsapp-handoff rule 9 (PAD-972): served only to a coach of the student. */}
            {message.whatsappOpenedAt ? (
              <Text
                testID={`message-whatsapp-opened-${message.id}`}
                className={cn(
                  "mt-0.5 self-end text-[11px]",
                  own ? "text-primary-foreground opacity-70" : "text-muted-foreground"
                )}
              >
                {t("messages.whatsapp.opened", { time: formatOpenedAt(message.whatsappOpenedAt) })}
              </Text>
            ) : null}
          </View>

          {message.reactions && message.reactions.length > 0 ? (
            <View
              className={cn(
                "absolute -bottom-2.5 z-10 flex-row flex-wrap gap-1",
                own ? "right-2" : "left-2"
              )}
            >
              {Array.from(new Set(message.reactions.map((r) => r.emoji))).map(
                (emoji, index) => {
                  const count = message.reactions!.filter(
                    (r) => r.emoji === emoji
                  ).length;
                  const mine = message.reactions!.some(
                    (r) => r.emoji === emoji && Number(r.userId) === userId
                  );
                  return (
                    <Pressable
                      key={emoji}
                      testID={`message-reaction-${message.id}-${index}`}
                      accessibilityLabel={t("messages.reactionLabel", {
                        emoji,
                        count,
                      })}
                      accessibilityValue={{ text: emoji }}
                      role="button"
                      disabled={!onReaction}
                      onPress={() => onReaction?.(emoji)}
                      className={cn(
                        "flex-row items-center gap-0.5 rounded-full border px-1.5 py-0.5",
                        mine
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card"
                      )}
                    >
                      <Text className="text-xs">{emoji}</Text>
                      {count > 1 ? (
                        <Text className="text-xs text-muted-foreground">
                          {count}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                }
              )}
            </View>
          ) : null}
        </View>

        {/* Replacement-approval request, semi-automatic mode. Web renders it in
            exactly this slot — after the bubble, before the reminder area. Own
            messages are read-only: a coach looking at the copy they sent has
            nothing to approve on it. */}
        {approvalBundle ? (
          <View className="mt-1.5 self-start">
            <ReplacementApprovalCard bundle={approvalBundle} readOnly={own} />
          </View>
        ) : null}

        {/* calendar.student-blockers rule 28: the coach's Yes/No on a student's block marks (Assistant conversation). */}
        {message.messageType === "block_return_question" && !own ? <BlockReturnQuestion message={message} /> : null}

        {/* Attendance-reminder response area (PAD-151), mirroring web's
            notification_reminder block. Own messages never get buttons — a
            coach's own reminder is not theirs to answer. */}
        {isReminder && !own ? (
          <View className="mt-1.5 flex-row flex-wrap gap-2 self-start">
            {classDeleted ? (
              classDeletedBadge
            ) : reminder.confirmed ? (
              <>
                <View className="flex-row items-center gap-1.5 rounded-full bg-success/15 px-3 py-1.5">
                  <Ionicons
                    name="checkmark"
                    size={14}
                    color={ACCEPTED_ICON_COLOR}
                  />
                  <Text className="text-xs font-medium text-success">
                    {t("messages.confirmed")}
                  </Text>
                </View>

                {reminder.canCancel ? (
                  (reminder.isLateCancellation || far) && confirmingLateCancel ? (
                    <View className="w-full gap-1.5">
                      <View className="flex-row items-center gap-1.5">
                        <Ionicons
                          name="warning-outline"
                          size={14}
                          color={lightTheme.warning}
                        />
                        <Text
                          testID={far ? "far-cancel-body" : undefined}
                          className="flex-1 text-xs font-medium text-warning"
                        >
                          {far ? t("dashboard.farCancel.body", { ...far }) : t("messages.lateCancellationWarning")}
                        </Text>
                      </View>
                      <View className="flex-row gap-2">
                        <Pressable
                          testID="message-cancel-attendance-confirm"
                          accessibilityLabel={t("messages.cancelAttendance")}
                          role="button"
                          disabled={respondingReminder}
                          onPress={() => {
                            setConfirmingLateCancel(false);
                            onCancelAttendance?.();
                          }}
                          className={cn(
                            "flex-row items-center gap-1.5 rounded-full bg-destructive/15 px-3 py-1.5",
                            respondingReminder && "opacity-50"
                          )}
                        >
                          <Ionicons
                            name="close"
                            size={14}
                            color={lightTheme.destructive}
                          />
                          <Text className="text-xs font-medium text-destructive">
                            {far ? t("dashboard.farCancel.confirm") : t("messages.cancelAttendance")}
                          </Text>
                        </Pressable>
                        <Pressable
                          testID="message-cancel-attendance-abort"
                          accessibilityLabel={far ? t("dashboard.farCancel.keep") : t("messages.no")}
                          role="button"
                          disabled={respondingReminder}
                          onPress={() => setConfirmingLateCancel(false)}
                          className={cn(
                            "rounded-full bg-muted px-3 py-1.5",
                            respondingReminder && "opacity-50"
                          )}
                        >
                          <Text className="text-xs font-medium text-foreground">
                            {far ? t("dashboard.farCancel.keep") : t("messages.no")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <Pressable
                      testID="message-cancel-attendance"
                      accessibilityLabel={t("messages.cancelAttendance")}
                      role="button"
                      disabled={respondingReminder}
                      onPress={() =>
                        reminder.isLateCancellation || far
                          ? setConfirmingLateCancel(true)
                          : onCancelAttendance?.()
                      }
                      className={cn(
                        "flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5",
                        respondingReminder && "opacity-50"
                      )}
                    >
                      <Ionicons
                        name="close"
                        size={14}
                        color={lightTheme.mutedForeground}
                      />
                      <Text className="text-xs font-medium text-foreground">
                        {t("messages.cancelAttendance")}
                      </Text>
                    </Pressable>
                  )
                ) : null}
              </>
            ) : reminder.notEnrolled ? (
              <View
                testID="message-reminder-not-enrolled"
                className="flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 opacity-70"
              >
                <Ionicons
                  name="remove-circle-outline"
                  size={14}
                  color={lightTheme.mutedForeground}
                />
                <Text className="text-xs font-medium text-muted-foreground">
                  {t("messages.reminderNotEnrolled")}
                </Text>
              </View>
            ) : reminder.declined ? (
              <>
                <View className="flex-row items-center gap-1.5 rounded-full bg-destructive/15 px-3 py-1.5">
                  <Ionicons name="close" size={14} color={lightTheme.destructive} />
                  <Text className="text-xs font-medium text-destructive">
                    {t("messages.absent")}
                  </Text>
                </View>
                {comeBackKind === "rejoin" ? (
                  <Pressable
                    testID="bubble-come-back"
                    accessibilityLabel={t("calendar.detail.comeBack")}
                    role="button"
                    disabled={comeBackBusy || respondingReminder}
                    onPress={handleComeBack}
                    className={cn(
                      "items-center rounded-full bg-primary px-3 py-1.5",
                      (comeBackBusy || respondingReminder) && "opacity-50"
                    )}
                  >
                    <Text className="text-xs font-medium text-primary-foreground">
                      {t("calendar.detail.comeBack")}
                    </Text>
                  </Pressable>
                ) : null}
                {comeBackKind === "waiting_list" ? (
                  <View className="w-full gap-1.5">
                    <Text className="text-xs text-muted-foreground" testID="bubble-come-back-spot-taken">
                      {t("calendar.detail.spotTaken")}
                    </Text>
                    <Pressable
                      testID="bubble-come-back-waiting-list"
                      accessibilityLabel={t("calendar.waitingList.join")}
                      role="button"
                      disabled={comeBackBusy}
                      onPress={handleComeBackWaitingList}
                      className={cn(
                        "items-center self-start rounded-full bg-muted px-3 py-1.5",
                        comeBackBusy && "opacity-50"
                      )}
                    >
                      <Text className="text-xs font-medium text-foreground">
                        {t("calendar.waitingList.join")}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
                {comeBackKind === "on_waiting_list" ? (
                  <Text className="text-xs text-muted-foreground" testID="bubble-come-back-on-waiting-list">
                    {t("calendar.detail.onWaitingList")}
                  </Text>
                ) : null}
              </>
            ) : reminder.superseded ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 opacity-70">
                <Ionicons
                  name="time-outline"
                  size={14}
                  color={lightTheme.mutedForeground}
                />
                <Text className="text-xs font-medium text-muted-foreground">
                  {t("messages.reminderExpired")}
                </Text>
              </View>
            ) : (
              <>
                <Pressable
                  testID="message-reminder-yes"
                  accessibilityLabel={t("messages.yes")}
                  role="button"
                  disabled={respondingReminder}
                  onPress={() => onRespondReminder?.("yes")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-primary py-1.5",
                    respondingReminder && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">
                    {t("messages.yes")}
                  </Text>
                </Pressable>
                <Pressable
                  testID="message-reminder-no"
                  accessibilityLabel={t("messages.no")}
                  role="button"
                  disabled={respondingReminder}
                  onPress={() => onRespondReminder?.("no")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-muted py-1.5",
                    respondingReminder && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("messages.no")}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        ) : null}

        {/* Waiting-list offer response area (PAD-124), mirroring web's
            waiting_list_offer block. Own messages never get buttons — the
            coach's own offer is not theirs to answer; they see the same
            "waiting for response" line the invite bubble shows them. */}
        {isWaitingListOffer ? (
          <View
            className={cn(
              "mt-1.5 flex-row flex-wrap gap-2",
              own ? "self-end" : "self-start"
            )}
          >
            {classDeleted ? (
              classDeletedBadge
            ) : waitingList.joined ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-success/15 px-3 py-1.5">
                <Ionicons
                  name="checkmark"
                  size={14}
                  color={ACCEPTED_ICON_COLOR}
                />
                <Text className="text-xs font-medium text-success">
                  {t("messages.waitingListJoined")}
                </Text>
              </View>
            ) : waitingList.declined ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-destructive/15 px-3 py-1.5">
                <Ionicons
                  name="close"
                  size={14}
                  color={lightTheme.destructive}
                />
                <Text className="text-xs font-medium text-destructive">
                  {t("messages.declined")}
                </Text>
              </View>
            ) : waitingList.expired ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 opacity-70">
                <Ionicons
                  name="time-outline"
                  size={14}
                  color={lightTheme.mutedForeground}
                />
                <Text className="text-xs font-medium text-muted-foreground">
                  {t("messages.waitingListOfferExpired")}
                </Text>
              </View>
            ) : own ? (
              <Text className="text-xs italic text-muted-foreground">
                {t("messages.waitingForResponse")}
              </Text>
            ) : (
              <>
                <Pressable
                  testID="message-waiting-list-yes"
                  accessibilityLabel={t("messages.yes")}
                  role="button"
                  disabled={respondingWaitingList}
                  onPress={() => onRespondWaitingList?.("yes")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-primary py-1.5",
                    respondingWaitingList && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">
                    {t("messages.yes")}
                  </Text>
                </Pressable>
                <Pressable
                  testID="message-waiting-list-no"
                  accessibilityLabel={t("messages.no")}
                  role="button"
                  disabled={respondingWaitingList}
                  onPress={() => onRespondWaitingList?.("no")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-muted py-1.5",
                    respondingWaitingList && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("messages.no")}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        ) : null}

        {/* Class-request proposal (classes.class-requests rule 6, PAD-281) and
            a brand new request (rule 10a, PAD-461), mirroring web's block: the
            other side answers here or goes to pick another time; the sender
            sees it waiting; a decided or superseded one shows where it ended
            up. */}
        {(isClassRequestProposal || isClassRequestAsk) && classRequest.kind !== "none" ? (
          <View
            testID={`class-request-proposal-actions-${classRequestMeta?.id ?? ""}`}
            accessibilityValue={{ text: classRequest.kind }}
            // The bubble's width, so the flex-1 Accept / Decline row cannot collapse; the waiting
            // line and the outcome chip keep their own width and side.
            className={cn("mt-1.5 gap-2 self-stretch", own ? "items-end" : "items-start")}
          >
            {classRequest.kind === "actions" ? (
              <>
                <View className="flex-row gap-2 self-stretch">
                  <Pressable
                    testID="class-request-bubble-accept"
                    accessibilityLabel={t("classRequests.bubble.accept")}
                    role="button"
                    disabled={respondingClassRequest}
                    onPress={() => onAnswerClassRequest?.(true)}
                    className={cn(
                      "flex-1 items-center rounded-xl bg-primary px-3 py-1.5",
                      respondingClassRequest && "opacity-50"
                    )}
                  >
                    <Text className="text-sm font-medium text-primary-foreground">
                      {t("classRequests.bubble.accept")}
                    </Text>
                  </Pressable>
                  <Pressable
                    testID="class-request-bubble-decline"
                    accessibilityLabel={t("classRequests.bubble.decline")}
                    role="button"
                    disabled={respondingClassRequest}
                    onPress={() => onAnswerClassRequest?.(false)}
                    className={cn(
                      "flex-1 items-center rounded-xl bg-muted px-3 py-1.5",
                      respondingClassRequest && "opacity-50"
                    )}
                  >
                    <Text className="text-sm font-medium text-foreground">
                      {t("classRequests.bubble.decline")}
                    </Text>
                  </Pressable>
                </View>
                <Pressable
                  testID="class-request-bubble-propose"
                  accessibilityLabel={t("classRequests.bubble.propose")}
                  role="button"
                  disabled={respondingClassRequest}
                  onPress={() => onCounterClassRequest?.()}
                  className={cn(
                    "items-center self-stretch rounded-xl border border-border bg-background px-3 py-1.5",
                    respondingClassRequest && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("classRequests.bubble.propose")}
                  </Text>
                </Pressable>
              </>
            ) : classRequest.kind === "waiting" ? (
              <Text className="text-xs italic text-muted-foreground">
                {t(
                  classRequestMeta?.kind === "proposed"
                    ? "classRequests.bubble.waiting"
                    : "classRequests.bubble.outcome.pending"
                )}
              </Text>
            ) : classRequest.kind === "superseded" ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 opacity-70">
                <Ionicons name="time-outline" size={14} color={lightTheme.mutedForeground} />
                <Text className="text-xs font-medium text-muted-foreground">
                  {t("classRequests.bubble.superseded")}
                </Text>
              </View>
            ) : (
              <View
                className={cn(
                  "flex-row items-center gap-1.5 rounded-full px-3 py-1.5",
                  classRequest.status === "accepted" ? "bg-success/15" : "bg-muted"
                )}
              >
                <Ionicons
                  name={classRequest.status === "accepted" ? "checkmark" : "close"}
                  size={14}
                  color={classRequest.status === "accepted" ? ACCEPTED_ICON_COLOR : lightTheme.mutedForeground}
                />
                <Text
                  className={cn(
                    "text-xs font-medium",
                    classRequest.status === "accepted" ? "text-success" : "text-muted-foreground"
                  )}
                >
                  {t(`classRequests.bubble.outcome.${classRequest.status ?? "pending"}`)}
                </Text>
              </View>
            )}
          </View>
        ) : null}

        {/* Academy join-request ask (classes.join-requests rule 18, PAD-461),
            mirroring web's block: the coach answers here — accept or decline,
            no "propose another time"; once decided, withdrawn or superseded
            it shows the outcome. The student's own copy never offers actions
            (joinRequestBubbleState({ own: true }) is always "none"). */}
        {isJoinRequestAsk && joinRequest.kind !== "none" ? (
          <View
            testID={`join-request-bubble-actions-${joinRequestMeta?.id ?? ""}`}
            accessibilityValue={{ text: joinRequest.kind }}
            // A self-start column has no width of its own, so its two flex-1 buttons collapsed to
            // empty pills: the column takes the bubble's width, the outcome chip keeps its own.
            className={cn("mt-1.5 gap-2 self-stretch", own ? "items-end" : "items-start")}
          >
            {joinRequest.kind === "actions" ? (
              <View className="flex-row gap-2 self-stretch">
                <Pressable
                  testID="join-request-bubble-accept"
                  accessibilityLabel={t("calendar.joinRequest.accept")}
                  role="button"
                  disabled={respondingJoinRequest}
                  onPress={() => onAnswerJoinRequest?.(true)}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-primary px-3 py-1.5",
                    respondingJoinRequest && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">
                    {t("calendar.joinRequest.accept")}
                  </Text>
                </Pressable>
                <Pressable
                  testID="join-request-bubble-decline"
                  accessibilityLabel={t("calendar.joinRequest.reject")}
                  role="button"
                  disabled={respondingJoinRequest}
                  onPress={() => onAnswerJoinRequest?.(false)}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-muted px-3 py-1.5",
                    respondingJoinRequest && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("calendar.joinRequest.reject")}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View
                className={cn(
                  "flex-row items-center gap-1.5 rounded-full px-3 py-1.5",
                  joinRequest.status === "accepted" ? "bg-success/15" : "bg-muted"
                )}
              >
                <Ionicons
                  name={joinRequest.status === "accepted" ? "checkmark" : "close"}
                  size={14}
                  color={joinRequest.status === "accepted" ? ACCEPTED_ICON_COLOR : lightTheme.mutedForeground}
                />
                <Text
                  className={cn(
                    "text-xs font-medium",
                    joinRequest.status === "accepted" ? "text-success" : "text-muted-foreground"
                  )}
                >
                  {t(`classRequests.coachStatus.${joinRequest.status ?? "pending"}`)}
                </Text>
              </View>
            )}
          </View>
        ) : null}

        {/* PAD-920 (dashboard.blocks NA3): the coach alert's link to its class. */}
        {message.messageType === "engine_alert" ? (
          <EngineAlertLink messageId={message.id} metadata={message.metadata} onOpenClass={onOpenClass} />
        ) : null}

        {/* PAD-920 (notifications.invitations NB2–NB4): the new-engine invitation. The state's test
            id is always on the row; Yes and No only when the shared derivation offers them. */}
        {engineInvite ? (
          <View
            testID={engineInvite.testId}
            className={cn(
              "mt-1.5 flex-row gap-2",
              own ? "self-end" : "self-start"
            )}
          >
            {engineInvite.buttons ? (
              <>
                <Pressable
                  testID={engineInvite.ids.yes}
                  accessibilityLabel={t("messages.yes")}
                  role="button"
                  disabled={respondingInvite}
                  onPress={() => onRespondInvite?.("yes")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-primary py-1.5",
                    respondingInvite && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">
                    {t("messages.yes")}
                  </Text>
                </Pressable>
                <Pressable
                  testID={engineInvite.ids.no}
                  accessibilityLabel={t("messages.no")}
                  role="button"
                  disabled={respondingInvite}
                  onPress={() => onRespondInvite?.("no")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-muted py-1.5",
                    respondingInvite && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("messages.no")}
                  </Text>
                </Pressable>
              </>
            ) : engineInvite.labelKey === null ? null : engineInvite.answered === "yes" ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-success/15 px-3 py-1.5">
                <Ionicons name="checkmark" size={14} color={ACCEPTED_ICON_COLOR} />
                <Text className="text-xs font-medium text-success">{t(engineInvite.labelKey)}</Text>
              </View>
            ) : engineInvite.answered === "no" ? (
              <View className="flex-row items-center gap-1.5 rounded-full bg-destructive/15 px-3 py-1.5">
                <Ionicons name="close" size={14} color={lightTheme.destructive} />
                <Text className="text-xs font-medium text-destructive">{t(engineInvite.labelKey)}</Text>
              </View>
            ) : engineInvite.state === "open" ? (
              // NB3: the coach's copy of an open invitation, counting or not.
              <Text className="text-xs italic text-muted-foreground">{t(engineInvite.labelKey)}</Text>
            ) : (
              <View className="rounded-full bg-muted px-3 py-1.5">
                <Text className="text-xs font-medium text-muted-foreground">{t(engineInvite.labelKey)}</Text>
              </View>
            )}
          </View>
        ) : isInvite ? (
          <View
            className={cn(
              "mt-1.5 flex-row gap-2",
              own ? "self-end" : "self-start"
            )}
          >
            {alreadyResponded ? (
              invite.accepted ? (
                <View
                  testID={invite.byCoach ? "invite-recorded-by-coach" : "invite-accepted"}
                  className="flex-row items-center gap-1.5 rounded-full bg-success/15 px-3 py-1.5"
                >
                  <Ionicons
                    name="checkmark"
                    size={14}
                    color={ACCEPTED_ICON_COLOR}
                  />
                  <Text className="text-xs font-medium text-success">
                    {t(invite.byCoach ? "messages.acceptedByCoach" : "messages.accepted")}
                  </Text>
                </View>
              ) : invite.declined ? (
                <View
                  testID={invite.byCoach ? "invite-recorded-by-coach" : "invite-declined"}
                  className="flex-row items-center gap-1.5 rounded-full bg-destructive/15 px-3 py-1.5"
                >
                  <Ionicons
                    name="close"
                    size={14}
                    color={lightTheme.destructive}
                  />
                  <Text className="text-xs font-medium text-destructive">
                    {t(invite.byCoach ? "messages.declinedByCoach" : "messages.declined")}
                  </Text>
                </View>
              ) : (
                <View className="flex-row flex-wrap items-center gap-2">
                  <View className="rounded-full bg-warning/15 px-3 py-1.5">
                    <Text className="text-xs font-medium text-warning">
                      {t(retiredInviteLabelKey(message.metadata))}
                    </Text>
                  </View>
                  {/* PAD-577 (rule 15a): the waiting list, from the message that lost the spot. */}
                  {inviteWaitingList.onWaitingList ? (
                    <>
                      <View testID="invite-on-waiting-list" className="rounded-full bg-primary/10 px-3 py-1.5">
                        <Text className="text-xs font-medium text-primary">{t("messages.onWaitingList")}</Text>
                      </View>
                      <Pressable testID="invite-leave-waiting-list" role="button" hitSlop={8} disabled={inviteWaitingList.busy} onPress={() => void inviteWaitingList.leave()}>
                        <Text className="text-xs font-medium text-muted-foreground">{t("messages.leaveWaitingList")}</Text>
                      </Pressable>
                    </>
                  ) : inviteWaitingList.offersJoin ? (
                    <Pressable
                      testID="invite-join-waiting-list"
                      role="button"
                      disabled={inviteWaitingList.busy}
                      onPress={() => void inviteWaitingList.join()}
                      className="rounded-full bg-primary px-3 py-1.5"
                    >
                      <Text className="text-xs font-medium text-primary-foreground">{t("messages.joinWaitingList")}</Text>
                    </Pressable>
                  ) : null}
                </View>
              )
            ) : own ? (
              <Text className="text-xs italic text-muted-foreground">
                {t("messages.waitingForResponse")}
              </Text>
            ) : (
              <>
                <Pressable
                  testID="message-respond-yes"
                  accessibilityLabel={t("messages.yes")}
                  role="button"
                  disabled={respondingInvite}
                  onPress={() => onRespondInvite?.("yes")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-primary py-1.5",
                    respondingInvite && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-primary-foreground">
                    {t("messages.yes")}
                  </Text>
                </Pressable>
                <Pressable
                  testID="message-respond-no"
                  accessibilityLabel={t("messages.no")}
                  role="button"
                  disabled={respondingInvite}
                  onPress={() => onRespondInvite?.("no")}
                  className={cn(
                    "flex-1 items-center rounded-xl bg-muted py-1.5",
                    respondingInvite && "opacity-50"
                  )}
                >
                  <Text className="text-sm font-medium text-foreground">
                    {t("messages.no")}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
}

/**
 * PAD-592: memoised, so a keystroke in the composer (now its own component) or any other state
 * change in the 1,700-line thread screen no longer re-renders every mounted bubble. Props are
 * compared shallowly: the screen passes stable callbacks (useCallback) and a Map-resolved
 * `replyToMessage`, so only the row whose message or live state changed re-renders.
 */
export const MessageBubble = React.memo(MessageBubbleImpl);
