import { useEffect, useState, useRef } from 'react';
import { motion, useMotionValue, useTransform, PanInfo } from 'framer-motion';
import { Check, CheckCheck, ChevronRight, Clock, AlertCircle, Reply, X, AlertTriangle, MinusCircle, MessageCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { EligibilityCheckEntry, Message, MessageStatus } from '@/types';
import type { EngineApprovalMeta } from '@levelup/types';
import { MessageActionMenu } from './MessageActionMenu';
import { ReportMessageDialog } from './ReportMessageDialog';
import { ReplacementApprovalCard } from '@/components/notifications/ReplacementApprovalCard';
import { BlockReturnQuestion } from './BlockReturnQuestion';
import { respondToNotification, respondToReminder, cancelAttendance, respondToWaitingList, isStaleAnswer, type PushAnswerOptions } from '@/api/notificationEngine';
import { usePushAction } from '@/lib/usePushAction';
import { reminderAnswerOutcome, reminderRecordedState } from './reminder-answer';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys, refreshAfterRequestChange, useInviteWaitingList } from '@levelup/hooks';
import { farCancel, classRequestRefusalLines, comeBackFromAnswer, lisbonNowMs, reminderBubbleComeBack, resolveText, retiredInviteLabelKey, wallClockISOMs } from "@levelup/config";
import { classRequestBubbleState, isEngineApproval, isEngineInvite, joinRefusalKey, joinRequestBubbleState } from '@levelup/config';
import { EngineInviteResponse } from './EngineInviteResponse';
import { useWhatsappHandoff } from './WhatsappHandoff';
import { busySameHourDescription } from '@/components/calendar/busySameHourDescription';
import { acceptClassRequest, answerClassRequestProposal, classRequestRefusal, declineClassRequest, listClassRequests } from '@/api/classRequests';
import { acceptClassJoinRequest, joinRequestRefusal, listClassJoinRequests, rejectClassJoinRequest, sideGoneOf } from '@/api/classJoinRequests';
import { joinClassWaitingList, leaveClassWaitingList, listClassWaitingList } from '@/api/academyClasses';
import { EligibilityConfirmDialog } from '@/components/calendar/EligibilityConfirmDialog';

/** PAD-920 (dashboard.blocks NA3): the alert's class link, from `href`, else from `lessonInstanceId`. */
function engineAlertHref(meta: Message["metadata"]): string | null {
  if (typeof meta?.href === "string") return meta.href;
  if (meta?.lessonInstanceId == null) return null;
  const date = typeof meta.date === "string" ? `&date=${meta.date}` : "";
  return `/calendar?classId=lessoninstance-${meta.lessonInstanceId}${date}`;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** messaging.whatsapp-handoff rule 9: the opening's time; on another local day than today, its short date too. */
export function formatOpenedAt(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return formatTime(iso);
  return `${at.toLocaleDateString([], { day: '2-digit', month: '2-digit' })} ${formatTime(iso)}`;
}

interface Props {
  message: Message;
  isMine: boolean;
  userId: number;
  participantName: string;
  isHighlighted?: boolean;
  showTail?: boolean;
  replyToMessage?: Message;
  onReply: (msg: Message) => void;
  onEdit: (msg: Message) => void;
  onDelete: (msgId: string) => void;
  onReaction: (msgId: string, emoji: string) => void;
  onScrollToMessage?: (msgId: string) => void;
}

function StatusIcon({ status }: { status: MessageStatus }) {
  switch (status) {
    case 'sending':   return <Clock       className="h-3 w-3 text-primary-foreground/80" />;
    case 'sent':      return <Check       className="h-3 w-3 text-primary-foreground/60" />;
    case 'delivered': return <CheckCheck  className="h-3 w-3 text-primary-foreground/60" />;
    case 'read':      return <CheckCheck  className="h-3 w-3 text-blue-300" />;
    case 'failed':    return <AlertCircle className="h-3 w-3 text-destructive" />;
    default:          return null;
  }
}

function WhatsAppHoverButton({ label, id, onPress }: { label: string; id: string; onPress: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={`message-whatsapp-${id}`}
      onClick={onPress}
      className="pointer-events-none flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
    >
      <MessageCircle className="h-4 w-4" />
    </button>
  );
}

export function MessageBubble({
  message, isMine, userId, participantName, isHighlighted, showTail, replyToMessage,
  onReply, onEdit, onDelete, onReaction, onScrollToMessage,
}: Props) {
  const { t, i18n } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [reportOpen, setReportOpen] = useState(false);
  // messaging.whatsapp-handoff rules 1-5 and 8 (PAD-972): the action, on the messages that carry it.
  const handoff = useWhatsappHandoff();
  const sendByWhatsApp = handoff && !message.isDeleted && handoff.offered(message) ? () => handoff.send(message) : null;
  const [responding, setResponding] = useState(false);
  // PAD-124: 'expired' is set only by the waiting-list offer, whose backend can
  // reject a late answer (PAD-68) — the invite and reminder branches never see it.
  const [localResponse, setLocalResponse] = useState<'accepted' | 'declined' | 'not_enrolled' | 'expired' | null>(null);
  // PAD-46: when the cancellation deadline has passed, require an explicit
  // confirmation of the "late cancellation" before cancelling (still allowed).
  const [confirmingLateCancel, setConfirmingLateCancel] = useState(false);

  const isInvite = message.messageType === "notification_invite";
  const isReminder = message.messageType === "notification_reminder";
  const isReplacementApproval = message.messageType === "replacement_approval";
  // PAD-124: the offer sent on the "that spot was just filled" path is the whole
  // self-service route onto the waiting list, and it rendered as plain text — so
  // `POST /app/notify/respond_waiting_list` had no caller in either client.
  const isWaitingListOffer = message.messageType === "waiting_list_offer";
  // messaging.conversation-detail rule 15 (PAD-325): the class this message
  // acts on was deleted. Its answers can only fail, so the reminder and
  // waiting-list buttons give way to a note saying what happened.
  const classDeleted = message.classDeleted === true;
  const classDeletedBadge = (
    <span
      data-testid="message-class-deleted"
      className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground opacity-70"
    >
      <MinusCircle className="w-3.5 h-3.5" />
      {t("messages.classDeleted")}
    </span>
  );
  const alreadyResponded = !!message.metadata?.responded;
  // notifications.invitations rule 9 (PAD-563): an answer the coach recorded says so. Mirrors
  // iOS's invite-state.ts `byCoach`.
  const answeredByCoach = alreadyResponded && message.metadata?.answeredBy === "coach";

  // classes.class-requests rule 6 (PAD-281, B-077) and rule 10a (PAD-461): the
  // coach's proposal AND the student's very first request are both questions
  // in chat, so their answers live on this bubble. What it offers is derived
  // from the request's LIVE row (the request moves on; the bubble does not),
  // which is why the list is fetched here and refreshed by
  // `class_request_changed` in AppLayout. A stale answer gets the server's 409
  // and the bubble re-reads — never an error page.
  // `proposed` is the coach's proposal (the student answers); `counter_proposal`
  // is the student's counter-proposal and `requested` is the student's first
  // ask (the coach answers both, rules 10 and 10a).
  const classRequestMeta = message.metadata?.classRequest;
  const isClassRequestProposal = classRequestMeta?.kind === "proposed" || classRequestMeta?.kind === "counter_proposal";
  const isClassRequestAsk = classRequestMeta?.kind === "requested";
  const studentAnswers = classRequestMeta?.kind === "proposed";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const liveRequests = useQuery({
    queryKey: queryKeys.classRequests,
    queryFn: listClassRequests,
    enabled: isClassRequestProposal || isClassRequestAsk,
  });
  const liveRequest = liveRequests.data === undefined
    ? undefined
    : (liveRequests.data.find((r) => r.id === classRequestMeta?.id) ?? null);
  const classRequestState = classRequestBubbleState(classRequestMeta, liveRequest, { own: isMine });

  // PAD-577 (notifications.invitations rule 15a): an invitation retired because someone else took
  // the spot offers that occurrence's waiting list — the student's own join (waiting-list rule 14).
  // The states live in the shared hook; this shell injects its API module and its toast.
  const inviteWaitingList = useInviteWaitingList({
    metadata: message.metadata,
    received: isInvite && !isMine,
    api: { list: listClassWaitingList, join: joinClassWaitingList, leave: leaveClassWaitingList },
    notify: (key) => toast.error(t(key)),
  });

  const handleAnswerProposal = async (accept: boolean) => {
    if (!classRequestMeta || responding) return;
    setResponding(true);
    try {
      // The slot the bubble shows travels with the answer (rule 5): a stale bubble gets 409 slot_changed.
      if (studentAnswers) await answerClassRequestProposal(classRequestMeta.id, accept, classRequestMeta.slot);
      else if (accept) await acceptClassRequest(classRequestMeta.id, classRequestMeta.slot);
      else await declineClassRequest(classRequestMeta.id);
      toast.success(t(accept ? "classRequests.accepted" : studentAnswers ? "classRequests.answered" : "classRequests.declined"));
    } catch (err) {
      // B-729 (classes.class-requests rule 4a): a same-hour refusal names each clash.
      const lines = classRequestRefusalLines(err, studentAnswers ? "student" : "coach", i18n.language);
      const refusal = classRequestRefusal(err);
      toast.error(lines ? lines.map((line) => resolveText(t, line)).join("\n")
        : refusal ? t(`classRequests.refusal.${refusal.code}`) : t("messages.somethingWentWrong"));
    } finally {
      setResponding(false);
      // classes.class-requests rule 19 (PAD-488): the calendar follows the answer.
      await refreshAfterRequestChange(queryClient);
    }
  };

  // classes.join-requests rule 18 (PAD-461): the coach's view of the student's
  // academy join-request ask offers Accept / Decline while it is live pending.
  // Only the ask itself carries `status: "pending"` in its frozen metadata — a
  // decision or "spot taken" reply is a separate, plain message — so that is
  // the gate for rendering this block at all (never duplicated on those).
  const joinRequestMeta = message.metadata?.joinRequest;
  const isJoinRequestAsk = joinRequestMeta?.status === "pending";
  const liveJoinRequests = useQuery({
    queryKey: queryKeys.classJoinRequests,
    queryFn: listClassJoinRequests,
    enabled: isJoinRequestAsk,
  });
  const liveJoinRequest = liveJoinRequests.data === undefined
    ? undefined
    : (liveJoinRequests.data.find((r) => r.id === joinRequestMeta?.id) ?? null);
  const joinRequestState = joinRequestBubbleState(joinRequestMeta, liveJoinRequest, { own: isMine });
  // Rule 7: accepting is a manual add — the same named-reason confirmation the
  // class sheet and "Pedidos de Aula" ask (ClassRequestsSection).
  // PAD-808 (rule 7a): with the side asked for when no spot of it is open any more.
  const [pendingJoinIneligible, setPendingJoinIneligible] = useState<{
    ineligible: EligibilityCheckEntry[];
    sideGone: "left" | "right" | null;
  } | null>(null);

  // The request lists, the class sheet and, rule 19 (PAD-488), the calendar and dashboard.
  const invalidateJoinRequestQueries = () => refreshAfterRequestChange(queryClient);

  const handleAnswerJoinRequest = async (accept: boolean, confirm = false) => {
    if (!joinRequestMeta || responding) return;
    setResponding(true);
    try {
      if (accept) {
        await acceptClassJoinRequest(joinRequestMeta.id, confirm);
        toast.success(t("calendar.joinRequest.acceptedToast", { name: participantName }));
      } else {
        await rejectClassJoinRequest(joinRequestMeta.id);
        toast.success(t("calendar.joinRequest.rejectedToast", { name: participantName }));
      }
    } catch (err) {
      const refusal = joinRequestRefusal(err);
      if (accept && refusal?.code === "ineligible") {
        setPendingJoinIneligible({ ineligible: refusal.ineligible ?? [], sideGone: sideGoneOf(refusal) });
      } else {
        toast.error(
          refusal?.code === "spot_filled"
            ? t("calendar.joinRequest.spotFilledToast")
            : refusal?.code === "class_closed"
              ? t("calendar.joinRequest.classClosedToast")
              : t("calendar.joinRequest.decideFailed"),
          // PAD-920 (classes.instance-enrollment rule 15): a same-hour clash names the other class.
          { description: busySameHourDescription(err, t, i18n.language) ?? undefined },
        );
      }
    } finally {
      setResponding(false);
      await invalidateJoinRequestQueries();
    }
  };

  const handleRespond = async (action: "yes" | "no", push?: PushAnswerOptions) => {
    const eventId = message.metadata?.notificationEventId;
    if (!eventId || responding) return;
    setResponding(true);
    try {
      const result = await (push ? respondToNotification(eventId, action, push) : respondToNotification(eventId, action));
      // notifications.push-actions rule 12: a push answer to a message no longer live changed nothing.
      if (isStaleAnswer(result)) return;
      if (result.action === "spot_filled") {
        toast.info(t("messages.spotJustFilled"));
        setLocalResponse('declined');
      } else if (result.action === "confirmed") {
        setLocalResponse('accepted');
      } else if (result.action === "declined") {
        setLocalResponse('declined');
      }
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setResponding(false);
    }
  };

  // PAD-684 / attendance.confirm rule 32: after a recorded "no" on a class that has not started the
  // bubble shows what the `comeBack` served on the reminder says ("Afinal vou" only for `rejoin`,
  // `reminderBubbleComeBack`), and after a tap the SERVER's answer.
  const [comeBackShown, setComeBackShown] = useState<'waiting_list' | 'on_waiting_list' | null>(null);
  const handleComeBack = async () => {
    const instanceId = message.metadata?.lessonInstanceId;
    if (!instanceId || responding) return;
    setResponding(true);
    try {
      const result = await respondToReminder(instanceId, "yes");
      const outcome = reminderAnswerOutcome(result.action);
      // Rule 32: a place that went before the tap is information, never an error.
      if (outcome.toastKey) (result.action === "spot_filled" ? toast.info : toast.error)(t(outcome.toastKey));
      if (outcome.local !== null) setLocalResponse(outcome.local);
      if (comeBackFromAnswer(result) === "waiting_list") setComeBackShown("waiting_list");
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setResponding(false);
    }
  };
  const handleComeBackWaitingList = async () => {
    const instanceId = message.metadata?.lessonInstanceId;
    if (!instanceId || responding) return;
    setResponding(true);
    try {
      // The reminder names the materialised instance, so the occurrence ref is (LessonInstance, id).
      await joinClassWaitingList({ model: "LessonInstance", originalId: instanceId });
      setComeBackShown("on_waiting_list");
      toast.success(t("calendar.waitingList.joined"));
    } catch (err) {
      // PAD-920 (NJ2): a refused waiting-list join says why.
      const refusal = joinRequestRefusal(err);
      toast.error(t("calendar.waitingList.failed"), refusal ? { description: t(joinRefusalKey(refusal.code)) } : undefined);
    } finally {
      setResponding(false);
    }
  };

  const handleRespondReminder = async (action: "yes" | "no", push?: PushAnswerOptions) => {
    const instanceId = message.metadata?.lessonInstanceId;
    if (!instanceId || responding) return;
    setResponding(true);
    try {
      const result = await (push ? respondToReminder(instanceId, action, push) : respondToReminder(instanceId, action));
      if (isStaleAnswer(result)) return;
      // Trust the SERVER's action, not the tap (PAD-68 "expired" records
      // nothing; PAD-259 "not_enrolled" settles without an absent badge).
      const outcome = reminderAnswerOutcome(result.action);
      if (outcome.toastKey) (result.action === "spot_filled" ? toast.info : toast.error)(t(outcome.toastKey));
      if (outcome.local !== null) setLocalResponse(outcome.local);
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setResponding(false);
    }
  };
  // PAD-124: answering the waiting-list offer. Same shape as the reminder, but
  // the server can also answer "unknown" (the instance has no coach), which
  // records nothing — so, like PAD-68's "expired", it must not paint a badge.
  const handleRespondWaitingList = async (action: "yes" | "no", push?: PushAnswerOptions) => {
    const instanceId = message.metadata?.lessonInstanceId;
    if (!instanceId || responding) return;
    setResponding(true);
    try {
      const result = await (push ? respondToWaitingList(instanceId, action, push) : respondToWaitingList(instanceId, action));
      if (isStaleAnswer(result)) return;
      if (result.action === "expired") {
        toast.error(t("messages.waitingListOfferExpired"));
        setLocalResponse('expired');
        return;
      }
      if (result.action === "added_to_waiting_list") {
        setLocalResponse('accepted');
      } else if (result.action === "declined") {
        setLocalResponse('declined');
      } else if (result.action === "refused") {
        // invitations NB7: the engine refused the join; nothing was recorded and the offer stays open.
        toast.error(t("calendar.waitingList.failed"), { description: t(joinRefusalKey(result.code)) });
      } else {
        toast.error(t("messages.somethingWentWrong"));
      }
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setResponding(false);
    }
  };

  // notifications.push-actions rule 12 (PAD-936): a web push's Yes or No for this message, handed over
  // by the service worker, is answered here through the bubble's own handler (its own call, toasts and
  // badge), with `messageId` so the server applies it only while the question is live. Once.
  const pushAction = usePushAction(message.id);
  const pushAnswered = useRef(false);
  useEffect(() => {
    if (!pushAction || isMine || pushAnswered.current) return;
    if (isInvite && isEngineInvite(message.metadata)) return; // EngineInviteResponse answers it
    pushAnswered.current = true;
    const push = { messageId: Number(message.id) };
    if (isReminder) void handleRespondReminder(pushAction, push);
    else if (isWaitingListOffer) void handleRespondWaitingList(pushAction, push);
    else if (isInvite) void handleRespond(pushAction, push);
    // The handlers read the message at call time; the answer fires once, when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushAction]);

  const handleCancelAttendance = async () => {
    const instanceId = message.metadata?.lessonInstanceId;
    if (!instanceId || responding) return;
    setResponding(true);
    try {
      await cancelAttendance(instanceId);
      setLocalResponse('declined');
      toast.success(t("messages.attendanceCancelled"));
    } catch {
      toast.error(t("messages.cancelAttendanceFailed"));
    } finally {
      setResponding(false);
    }
  };

  const longPressTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const x = useMotionValue(0);
  const replyOpacity = useTransform(x, [40, 80], [0, 1]);
  const hasSwipedRef = useRef(false);

  const handlePanEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x > 60 && !hasSwipedRef.current) {
      hasSwipedRef.current = true;
      onReply(message);
      setTimeout(() => { hasSwipedRef.current = false; }, 300);
    }
  };

  const openMenuAt = (clientX: number, clientY: number) => {
    setMenuPosition({ x: clientX, y: clientY });
    setMenuOpen(true);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    const tx = touch.clientX;
    const ty = touch.clientY;
    longPressTimer.current = setTimeout(() => openMenuAt(tx, ty), 500);
  };
  const handleTouchEnd = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
  };

  if (message.isDeleted) {
    return (
      <div className={`flex ${isMine ? 'justify-end' : 'justify-start'} px-3 ${showTail ? 'mt-2.5' : 'mt-1.5'}`}>
        <div
          className={`rounded-2xl px-3.5 py-2 italic text-sm text-muted-foreground bg-muted border border-border shadow-sm ${
            isMine ? (showTail ? 'rounded-br-md' : '') : (showTail ? 'rounded-bl-md' : '')
          }`}
          data-testid="message-bubble-deleted"
        >
          {t("messages.messageDeleted")}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`message-item-${message.id}`}
      className={`group flex items-center gap-1.5 ${isMine ? 'justify-end' : 'justify-start'} px-3 ${showTail ? 'mt-2.5' : 'mt-1.5'}`}
    >
      {/* messaging.whatsapp-handoff rule 8: beside the message while the pointer is over it (or focus is in it);
          a touch screen has no hover and uses the menu's item. */}
      {sendByWhatsApp && (
        <WhatsAppHoverButton label={t('messages.whatsapp.action')} id={String(message.id)} onPress={sendByWhatsApp} />
      )}
      <motion.div
        className={`relative max-w-[80%] md:max-w-[65%] ${message.reactions?.length ? 'pb-4' : ''}`}
        drag="x"
        dragConstraints={{ left: 0, right: 80 }}
        dragElastic={0.1}
        onDragEnd={handlePanEnd}
        style={{ x }}
        whileDrag={{ cursor: 'grabbing' }}
        dragSnapToOrigin
      >
        {/* Reply indicator on swipe */}
        <motion.div
          className="absolute left-full top-1/2 -translate-y-1/2 ml-2"
          style={{ opacity: replyOpacity }}
        >
          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
            <Reply className="h-4 w-4 text-primary" />
          </div>
        </motion.div>

        <div
          onContextMenu={e => { e.preventDefault(); openMenuAt(e.clientX, e.clientY); }}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onTouchMove={handleTouchEnd}
          className={`relative rounded-2xl px-3.5 py-2 animate-message-in transition-all duration-200 ${
            menuOpen ? 'ring-2 ring-primary/40 scale-[1.02]' : ''
          } ${
            isHighlighted ? 'brightness-95' : ''
          } ${
            isMine
              ? `bg-primary text-primary-foreground ${showTail ? 'rounded-br-md' : ''}`
              : `bg-muted shadow-sm ${showTail ? 'rounded-bl-md' : ''}`
          }`}
        >
          {/* Reply preview */}
          {replyToMessage && (
            <button
              onClick={() => onScrollToMessage?.(String(replyToMessage.id))}
              className={`block w-full text-left mb-1.5 px-2.5 py-1.5 border-l-[3px] rounded-lg text-xs transition-colors ${
                isMine
                  // A LIGHTER wash, not a heavier one: the quote text is
                  // primary-foreground, which is designed to contrast with
                  // primary — so the closer the wash stays to the bubble, the
                  // better it reads. /20 measured 4.18:1; /12 gives 4.9 light
                  // and 5.54 dark. A dark scrim would invert on the dark theme,
                  // where the bubble is light blue and the text is dark.
                  ? 'border-primary-foreground/60 text-primary-foreground bg-primary-foreground/20 hover:bg-primary-foreground/25'
                  : 'border-primary text-foreground/80 bg-foreground/10 hover:bg-foreground/[0.14]'
              }`}
            >
              <span className="font-semibold block">
                {Number(replyToMessage.senderId) === Number(userId) ? t('messages.you') : participantName}
              </span>
              {/* messaging.messages rule 3 (PAD-639): a deleted original is never quoted. */}
              <span className="line-clamp-1">
                {replyToMessage.isDeleted ? t('messages.messageDeleted') : replyToMessage.content}
              </span>
            </button>
          )}

          <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
            {/* PAD-944: an old approval request with no stored text reads as a neutral line. */}
            {isReplacementApproval && !isEngineApproval(message.metadata) && !message.content?.trim()
              ? t('notificationsUi.replacementApproval.oldRequest')
              : message.content}
          </p>

          {/* messaging.conversation-detail rule 16 (PAD-492): the time's size and colour. */}
          {message.isAutomatic && (
            <p
              data-testid="message-automatic-note"
              className={`text-[10px] mt-1 ${isMine ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}
            >
              {t('messages.automaticMessage')}
            </p>
          )}

          <div className={`flex items-center gap-1 mt-1 ${isMine ? 'justify-end' : 'justify-start'}`}>
            {message.edited && (
              <span className={`text-[10px] ${isMine ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>
                {t('messages.edited')}
              </span>
            )}
            <span className={`text-[10px] ${isMine ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>
              {formatTime(message.timestamp)}
            </span>
            {isMine && message.status && <StatusIcon status={message.status} />}
          </div>
          {/* messaging.whatsapp-handoff rule 9 (PAD-972): served only to a coach of the student. */}
          {message.whatsappOpenedAt && (
            <p
              data-testid={`message-whatsapp-opened-${message.id}`}
              className={`text-[10px] mt-0.5 ${isMine ? 'text-right text-primary-foreground/80' : 'text-muted-foreground'}`}
            >
              {t('messages.whatsapp.opened', { time: formatOpenedAt(message.whatsappOpenedAt) })}
            </p>
          )}
        </div>

        {/* PAD-920: a new-engine invitation reads its state from the metadata (NB1–NB4). */}
        {isInvite && isEngineInvite(message.metadata) && (
          <EngineInviteResponse meta={message.metadata} isMine={isMine} pushAction={pushAction}
                                messageId={Number(message.id)} />
        )}

        {/* Notification invite response area */}
        {isInvite && !isEngineInvite(message.metadata) && (
          <div className="flex gap-2 mt-1.5 ml-1">
            {localResponse === 'accepted' ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-success/15 text-success">
                <Check className="w-3.5 h-3.5" />
                {t("messages.accepted")}
              </span>
            ) : localResponse === 'declined' ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-destructive/15 text-destructive">
                <X className="w-3.5 h-3.5" />
                {t("messages.declined")}
              </span>
            ) : alreadyResponded ? (
              // notifications.invitations rule 9 (PAD-563): an answer the coach recorded says so,
              // to the student and to the coach alike; the buttons are gone either way.
              message.metadata?.response === "yes" ? (
                <span
                  data-testid={answeredByCoach ? "invite-recorded-by-coach" : "invite-accepted"}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-success/15 text-success"
                >
                  <Check className="w-3.5 h-3.5" />
                  {t(answeredByCoach ? "messages.acceptedByCoach" : "messages.accepted")}
                </span>
              ) : message.metadata?.response === "no" ? (
                <span
                  data-testid={answeredByCoach ? "invite-recorded-by-coach" : "invite-declined"}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-destructive/15 text-destructive"
                >
                  <X className="w-3.5 h-3.5" />
                  {t(answeredByCoach ? "messages.declinedByCoach" : "messages.declined")}
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium px-3 py-1.5 rounded-full bg-warning/15 text-warning">
                    {t(retiredInviteLabelKey(message.metadata))}
                  </span>
                  {/* PAD-577 (rule 15a): the waiting list, from the message that lost the spot. */}
                  {inviteWaitingList.onWaitingList ? (
                    <>
                      <span data-testid="invite-on-waiting-list" className="text-xs font-medium px-3 py-1.5 rounded-full bg-primary/10 text-primary">
                        {t("messages.onWaitingList")}
                      </span>
                      <button
                        type="button"
                        data-testid="invite-leave-waiting-list"
                        className="text-xs font-medium text-muted-foreground hover:underline disabled:opacity-50"
                        disabled={inviteWaitingList.busy}
                        onClick={() => void inviteWaitingList.leave()}
                      >
                        {t("messages.leaveWaitingList")}
                      </button>
                    </>
                  ) : inviteWaitingList.offersJoin ? (
                    <button
                      type="button"
                      data-testid="invite-join-waiting-list"
                      className="text-xs font-medium px-3 py-1.5 rounded-full bg-primary text-primary-foreground disabled:opacity-50"
                      disabled={inviteWaitingList.busy}
                      onClick={() => void inviteWaitingList.join()}
                    >
                      {t("messages.joinWaitingList")}
                    </button>
                  ) : null}
                </span>
              )
            ) : isMine ? (
              <span className="text-xs text-muted-foreground italic">{t("messages.waitingForResponse")}</span>
            ) : (
              <>
                <button
                  data-testid="invite-respond-yes"
                  onClick={() => handleRespond("yes")}
                  disabled={responding}
                  className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                >
                  {responding ? "…" : t("messages.yes")}
                </button>
                <button
                  data-testid="invite-respond-no"
                  onClick={() => handleRespond("no")}
                  disabled={responding}
                  className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
                >
                  {t("messages.no")}
                </button>
              </>
            )}
          </div>
        )}

        {/* PAD-944: an old replacement_approval message (a bundleId, no engine request) shows its stored text only. */}
        {/* PAD-920 (semi-auto-approval N4–N5): a new-engine request; the chat's card offers "Sim" only. */}
        {isReplacementApproval && isEngineApproval(message.metadata) && Array.isArray(message.metadata.spotTypes) && (
          <div className="mt-1.5 ml-1">
            <ReplacementApprovalCard bundle={message.metadata as EngineApprovalMeta} readOnly={isMine} />
          </div>
        )}

        {/* calendar.student-blockers rule 28: the coach's Yes/No on a student's block marks (Assistant conversation). */}
        {message.messageType === "block_return_question" && !isMine && <BlockReturnQuestion message={message} />}

        {/* Reminder response area */}
        {isReminder && !isMine && (() => {
          const { confirmed, declined, notEnrolled } = reminderRecordedState(
            message.metadata,
            localResponse
          );
          const startsAt = message.metadata?.startsAt;
          // PAD-684: only a "no" the student gave (not an unrecognised value that fails safe to absent).
          const recordedNo = localResponse === "declined" || message.metadata?.response === "no";
          // Offer cancellation only while the class is still in the future.
          const classInFuture = !startsAt || wallClockISOMs(startsAt) > lisbonNowMs();
          // PAD-49: a newer reminder for the same class supersedes this one → its
          // Yes/No buttons stop being actionable and show an "expired" indicator.
          // PAD-68: a reminder for a class that has already started is expired for
          // the same reason — answering it can no longer change anything, and the
          // backend rejects late responses. Deriving this from startsAt also
          // retires reminders already sitting in history, with no data migration.
          const superseded = !!message.metadata?.superseded || !classInFuture;
          // PAD-46: past the coach's cancellation deadline (but before start) the
          // cancel is still allowed, but we warn it counts as a late cancellation.
          // The deadline is absent on older reminders → no warning, same as before.
          const deadlineIso = message.metadata?.cancellationDeadline;
          const isLateCancellation =
            !!deadlineIso && wallClockISOMs(deadlineIso) <= lisbonNowMs();
          // PAD-963 (attendance.confirm rule 33): a class a week or more away asks first, naming it.
          const far = startsAt ? farCancel(startsAt.slice(0, 10), startsAt.slice(11, 16), i18n?.language) : null;
          // Rule 32: "Afinal vou" only while the served `comeBack` says a place is free.
          const comeBackKind =
            comeBackShown ??
            reminderBubbleComeBack(message.comeBack, {
              recordedNo,
              classInFuture,
              noGivenHere: localResponse === "declined",
            });

          return (
            <div className="flex flex-wrap gap-2 mt-1.5 ml-1">
              {classDeleted ? (
                classDeletedBadge
              ) : confirmed ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-success/15 text-success">
                    <Check className="w-3.5 h-3.5" />
                    {t("messages.confirmed")}
                  </span>
                  {classInFuture && (
                    (isLateCancellation || far) && confirmingLateCancel ? (
                      <div className="flex flex-col gap-1.5 w-full">
                        <span
                          data-testid={far ? "far-cancel-body" : undefined}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-warning"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          {far ? t("dashboard.farCancel.body", { ...far }) : t("messages.lateCancellationWarning")}
                        </span>
                        <div className="flex gap-2">
                          <button
                            data-testid="message-cancel-attendance-confirm"
                            onClick={handleCancelAttendance}
                            disabled={responding}
                            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-destructive/15 text-destructive hover:bg-destructive/25 disabled:opacity-50 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                            {responding ? "…" : far ? t("dashboard.farCancel.confirm") : t("messages.cancelAttendance")}
                          </button>
                          <button
                            data-testid="message-cancel-attendance-abort"
                            onClick={() => setConfirmingLateCancel(false)}
                            disabled={responding}
                            className="inline-flex items-center text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-foreground disabled:opacity-50 transition-colors"
                          >
                            {far ? t("dashboard.farCancel.keep") : t("messages.no")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        data-testid="message-cancel-attendance"
                        onClick={() =>
                          isLateCancellation || far
                            ? setConfirmingLateCancel(true)
                            : handleCancelAttendance()
                        }
                        disabled={responding}
                        className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                        {responding ? "…" : t("messages.cancelAttendance")}
                      </button>
                    )
                  )}
                </>
              ) : notEnrolled ? (
                <span
                  data-testid="message-reminder-not-enrolled"
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground opacity-70"
                >
                  <MinusCircle className="w-3.5 h-3.5" />
                  {t("messages.reminderNotEnrolled")}
                </span>
              ) : declined ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-destructive/15 text-destructive">
                    <X className="w-3.5 h-3.5" />
                    {t("messages.absent")}
                  </span>
                  {/* PAD-684 / rule 32: a recorded "no" may come back while a place is free. */}
                  {comeBackKind === "rejoin" && (
                    <button
                      data-testid="bubble-come-back"
                      onClick={handleComeBack}
                      disabled={responding}
                      className="inline-flex items-center text-xs font-medium px-3 py-1.5 rounded-full bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                    >
                      {responding ? "…" : t("calendar.detail.comeBack")}
                    </button>
                  )}
                  {comeBackKind === "waiting_list" && (
                    <div className="flex flex-col gap-1.5 w-full">
                      <span data-testid="bubble-come-back-spot-taken" className="text-xs text-muted-foreground">
                        {t("calendar.detail.spotTaken")}
                      </span>
                      <button
                        data-testid="bubble-come-back-waiting-list"
                        onClick={handleComeBackWaitingList}
                        disabled={responding}
                        className="inline-flex items-center self-start text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-foreground disabled:opacity-50 transition-colors"
                      >
                        {t("calendar.waitingList.join")}
                      </button>
                    </div>
                  )}
                  {comeBackKind === "on_waiting_list" && (
                    <span data-testid="bubble-come-back-on-waiting-list" className="text-xs text-muted-foreground">
                      {t("calendar.detail.onWaitingList")}
                    </span>
                  )}
                </>
              ) : superseded ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground opacity-70">
                  <Clock className="w-3.5 h-3.5" />
                  {t("messages.reminderExpired")}
                </span>
              ) : (
                <>
                  <button
                    data-testid="message-reminder-yes"
                    onClick={() => handleRespondReminder("yes")}
                    disabled={responding}
                    className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                  >
                    {responding ? "…" : t("messages.yes")}
                  </button>
                  <button
                    data-testid="message-reminder-no"
                    onClick={() => handleRespondReminder("no")}
                    disabled={responding}
                    className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
                  >
                    {t("messages.no")}
                  </button>
                </>
              )}
            </div>
          );
        })()}

        {/* PAD-920 (dashboard.blocks NA3): the coach alert is a text bubble with a link to the class. */}
        {message.messageType === "engine_alert" && engineAlertHref(message.metadata) && (
          <div className="mt-1.5 ml-1">
            <button
              type="button"
              data-testid={`engine-alert-open-class-${message.id}`}
              onClick={() => navigate(engineAlertHref(message.metadata)!)}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              {t("messages.engineAlert.openClass")}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Waiting-list offer response area (PAD-124). The coach sees their own
            offer as "waiting for response"; the student gets the Yes/No that
            makes `respond_waiting_list` reachable at all. */}
        {isWaitingListOffer && (() => {
          const joined =
            localResponse === 'accepted' ||
            (localResponse === null && alreadyResponded && message.metadata?.response === "yes");
          // PAD-68: the class already started, so the offer can no longer be
          // taken up. The server records "expired" rather than an answer.
          const expired =
            localResponse === 'expired' ||
            (localResponse === null && alreadyResponded && message.metadata?.response === "expired");
          // Same asymmetry as the reminder: any recorded answer that is neither
          // "yes" nor "expired" reads as declined, so an unrecognised value
          // fails safe to "not queued" rather than promising a place on a list.
          const declined =
            !joined && !expired &&
            (localResponse === 'declined' || (localResponse === null && alreadyResponded));

          return (
            <div className="flex flex-wrap gap-2 mt-1.5 ml-1" data-testid="waiting-list-offer-actions">
              {classDeleted ? (
                classDeletedBadge
              ) : joined ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-success/15 text-success">
                  <Check className="w-3.5 h-3.5" />
                  {t("messages.waitingListJoined")}
                </span>
              ) : declined ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-destructive/15 text-destructive">
                  <X className="w-3.5 h-3.5" />
                  {t("messages.declined")}
                </span>
              ) : expired ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground opacity-70">
                  <Clock className="w-3.5 h-3.5" />
                  {t("messages.waitingListOfferExpired")}
                </span>
              ) : isMine ? (
                <span className="text-xs text-muted-foreground italic">{t("messages.waitingForResponse")}</span>
              ) : (
                <>
                  <button
                    onClick={() => handleRespondWaitingList("yes")}
                    disabled={responding}
                    className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                  >
                    {responding ? "…" : t("messages.yes")}
                  </button>
                  <button
                    onClick={() => handleRespondWaitingList("no")}
                    disabled={responding}
                    className="flex-1 py-1.5 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
                  >
                    {t("messages.no")}
                  </button>
                </>
              )}
            </div>
          );
        })()}

        {/* Class-request proposal (classes.class-requests rule 6, PAD-281) and
            a brand new request (rule 10a, PAD-461). The other side answers
            here — accept, decline, or go and pick another time; the sender
            sees it waiting; a decided or superseded one shows where it ended
            up. Same component, same testids: it is the same bubble either way. */}
        {(isClassRequestProposal || isClassRequestAsk) && classRequestState.kind !== "none" && classRequestMeta && (
          <div
            className="flex flex-wrap gap-2 mt-1.5 ml-1"
            data-testid="class-request-proposal-actions"
            data-state={classRequestState.kind}
            data-request-id={classRequestMeta.id}
            // B-188: which message carries it — the request itself (rule 10a) or a proposal (rule 6).
            data-kind={isClassRequestAsk ? "request" : "proposal"}
          >
            {classRequestState.kind === "actions" ? (
              <>
                <button
                  onClick={() => handleAnswerProposal(true)}
                  disabled={responding}
                  className="flex-1 py-1.5 px-3 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                  data-testid="class-request-bubble-accept"
                >
                  {responding ? "…" : t("classRequests.bubble.accept")}
                </button>
                <button
                  onClick={() => handleAnswerProposal(false)}
                  disabled={responding}
                  className="flex-1 py-1.5 px-3 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
                  data-testid="class-request-bubble-decline"
                >
                  {t("classRequests.bubble.decline")}
                </button>
                <button
                  onClick={() => navigate(`${studentAnswers ? "/availability" : "/class-requests"}?proposeFor=${classRequestMeta.id}`)}
                  disabled={responding}
                  className="w-full py-1.5 px-3 text-sm font-medium rounded-xl border border-border bg-background text-foreground disabled:opacity-50 transition-opacity"
                  data-testid="class-request-bubble-propose"
                >
                  {t("classRequests.bubble.propose")}
                </button>
              </>
            ) : classRequestState.kind === "waiting" ? (
              <span className="text-xs text-muted-foreground italic">
                {t(studentAnswers ? "classRequests.bubble.waiting" : "classRequests.bubble.outcome.pending")}
              </span>
            ) : classRequestState.kind === "superseded" ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-muted text-muted-foreground opacity-70">
                <Clock className="w-3.5 h-3.5" />
                {t("classRequests.bubble.superseded")}
              </span>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full ${
                  classRequestState.status === "accepted" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"
                }`}
              >
                {classRequestState.status === "accepted" ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                {t(`classRequests.bubble.outcome.${classRequestState.status ?? "pending"}`)}
              </span>
            )}
          </div>
        )}

        {/* Academy join-request ask (classes.join-requests rule 18, PAD-461).
            The coach answers here — accept or decline, no "propose another
            time" (academy requests don't have one); once decided, withdrawn
            or superseded it shows the outcome. The student's own copy never
            offers actions (joinRequestBubbleState({ own: true }) is always
            "none"). */}
        {isJoinRequestAsk && joinRequestState.kind !== "none" && joinRequestMeta && (
          <div
            className="flex flex-wrap gap-2 mt-1.5 ml-1"
            data-testid="join-request-bubble-actions"
            data-state={joinRequestState.kind}
            data-request-id={joinRequestMeta.id}
          >
            {joinRequestState.kind === "actions" ? (
              <>
                <button
                  onClick={() => handleAnswerJoinRequest(true)}
                  disabled={responding}
                  className="flex-1 py-1.5 px-3 text-sm font-medium rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-opacity"
                  data-testid="join-request-bubble-accept"
                >
                  {responding ? "…" : t("calendar.joinRequest.accept")}
                </button>
                <button
                  onClick={() => handleAnswerJoinRequest(false)}
                  disabled={responding}
                  className="flex-1 py-1.5 px-3 text-sm font-medium rounded-xl bg-muted text-foreground disabled:opacity-50 transition-opacity"
                  data-testid="join-request-bubble-decline"
                >
                  {t("calendar.joinRequest.reject")}
                </button>
              </>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full ${
                  joinRequestState.status === "accepted" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"
                }`}
              >
                {joinRequestState.status === "accepted" ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                {t(`classRequests.coachStatus.${joinRequestState.status ?? "pending"}`)}
              </span>
            )}
          </div>
        )}

        {/* Reactions */}
        {message.reactions && message.reactions.length > 0 && (
          <div className={`absolute bottom-0 z-10 flex flex-wrap gap-1 ${isMine ? 'right-2 justify-end' : 'left-2 justify-start'}`}>
            {Array.from(new Set(message.reactions.map(r => r.emoji))).map(emoji => {
              const count = message.reactions!.filter(r => r.emoji === emoji).length;
              return (
                <button
                  key={emoji}
                  onClick={() => onReaction(String(message.id), emoji)}
                  className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-card border border-border shadow-sm text-xs hover:bg-accent transition-colors"
                >
                  <span>{emoji}</span>
                  {count > 1 && <span className="text-muted-foreground">{count}</span>}
                </button>
              );
            })}
          </div>
        )}

        {menuOpen && (
          <MessageActionMenu
            isMine={isMine}
            position={menuPosition}
            onClose={() => setMenuOpen(false)}
            onReply={() => { setMenuOpen(false); onReply(message); }}
            onEdit={isMine ? () => { setMenuOpen(false); onEdit(message); } : undefined}
            onDelete={isMine ? () => { setMenuOpen(false); onDelete(String(message.id)); } : undefined}
            onCopy={() => { navigator.clipboard.writeText(message.content ?? ''); setMenuOpen(false); }}
            onReport={() => { setMenuOpen(false); setReportOpen(true); }}
            onReaction={(emoji) => { onReaction(String(message.id), emoji); setMenuOpen(false); }}
            onWhatsApp={sendByWhatsApp ? () => { setMenuOpen(false); sendByWhatsApp(); } : undefined}
          />
        )}

        <ReportMessageDialog
          open={reportOpen}
          onOpenChange={setReportOpen}
          messageId={String(message.id)}
        />

        {/* Rule 7: accepting an academy row is a manual add — same warning as
            the class sheet and "Pedidos de Aula" (ClassRequestsSection). */}
        <EligibilityConfirmDialog
          open={pendingJoinIneligible !== null}
          ineligible={pendingJoinIneligible?.ineligible ?? []}
          sideGone={pendingJoinIneligible?.sideGone ? { side: pendingJoinIneligible.sideGone, name: participantName } : null}
          onCancel={() => setPendingJoinIneligible(null)}
          onConfirm={() => {
            setPendingJoinIneligible(null);
            void handleAnswerJoinRequest(true, true);
          }}
        />
      </motion.div>
    </div>
  );
}
