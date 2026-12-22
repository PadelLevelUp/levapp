/**
 * The queue. Each item carries its own resolution, so the list can reach zero —
 * which a counter never could. Server order is fixed (empty seats soonest-first,
 * then replies, then validation), so this renders in the order it receives.
 *
 * Mobile: one card per row; the reply card has no buttons and the whole card
 * opens the thread. Desktop: two columns, the reply card gains inline actions
 * because the width is there, and a single-line card spans both columns so the
 * grid never leaves a ragged half-row.
 */
import type {
  DashboardNeedsYouEngineAlert,
  DashboardNeedsYouBlock,
  DashboardNeedsYouEmptySeats,
  DashboardNeedsYouInvite,
  DashboardNeedsYouItem,
  DashboardNeedsYouReply,
  DashboardNeedsYouValidation,
  DashboardNeedsYouVacancyInvite,
  DashboardNeedsYouWaitingListOffer,
} from "@levelup/types";
import { useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { snoozeNeedsYouItem } from "@levelup/api/src/resources/dashboard";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ActionCard, Eyebrow } from "./primitives";
import { AnswerButtons } from "./AnswerButtons";
import { useAnswerReminder } from "./useAnswerReminder";
import { useAnswerEngineInvite, useAnswerVacancyInvite, useAnswerWaitingListOffer } from "./useAnswerAsk";
import { engineAlertCopy, inviteAnywayAnswer, resolveText, shortDate, validationTier, type HeldStudentRow } from "@levelup/config";
import { sendManualNotifications } from "@/api/notificationEngine";
import { PresencesBadge } from "@/components/layout/PresencesBadge";

export function NeedsYouQueue({
  block,
  onAnswered,
}: {
  block: DashboardNeedsYouBlock;
  /**
   * Refetch after an in-place action: a student answering an invite (PAD-202),
   * a coach pressing "Later" on an empty-seats card (rule 3c). The card leaves
   * because the new payload says so.
   */
  onAnswered?: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const { items, count } = block.data;

  return (
    <section className="flex flex-col gap-2.5" data-testid="dashboard-needs-you">
      <div className="flex items-center justify-between px-1">
        <Eyebrow>{t("dashboard.needsYou.eyebrow", { count })}</Eyebrow>
      </div>

      {items.length === 0 ? (
        // One quiet sunken row. No illustration — an empty queue is a good
        // outcome, not an occasion.
        <div className="rounded-2xl bg-muted px-4 py-5 text-center text-sm text-muted-foreground">
          {t("dashboard.needsYou.empty")}
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-2.5 lg:grid-cols-2">
          {items.map((item) => (
            <QueueItem key={item.id} item={item} onAnswered={onAnswered} />
          ))}
        </div>
      )}
    </section>
  );
}

function QueueItem({
  item,
  onAnswered,
}: {
  item: DashboardNeedsYouItem;
  onAnswered?: () => void | Promise<void>;
}) {
  switch (item.kind) {
    case "engine_alert":
      return <EngineAlertCard item={item} onSnoozed={onAnswered} />;
    case "empty_seats":
      return <EmptySeatsCard item={item} onSnoozed={onAnswered} />;
    case "invite":
      return <InviteCard item={item} onAnswered={onAnswered} />;
    case "vacancy_invite":
      return <VacancyInviteCard item={item} onAnswered={onAnswered} />;
    case "waiting_list_offer":
      return <WaitingListOfferCard item={item} onAnswered={onAnswered} />;
    case "reply":
      return <ReplyCard item={item} />;
    case "validation":
      return <ValidationCard item={item} />;
    default:
      return null;
  }
}

/**
 * Dashboard.blocks rule 14 (UI idea 1): the title, the detail line and "Abrir" at the right of the title,
 * its touch area 44px high. The Yes / No strip is the card's foot, outside its padding.
 */
function AskHead({
  title,
  detail,
  openLabel,
  onOpen,
}: {
  title: string;
  detail: string;
  openLabel: string;
  onOpen: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[15px] font-bold">{title}</span>
        <span className="text-[13px] text-muted-foreground tabular-nums">{detail}</span>
      </div>
      <Button variant="ghost" size="sm" className="-mr-2 -mt-2 h-11 shrink-0" onClick={onOpen}>
        {openLabel}
      </Button>
    </div>
  );
}

/**
 * PAD-920 (dashboard.blocks NA1–NA2): the new engine found nobody left to invite for a spot type.
 * First in the queue; the card opens the class, and "Mais tarde" snoozes it as it snoozes
 * `empty_seats`. Its words come from the copy helper iOS shares.
 */
function EngineAlertCard({
  item,
  onSnoozed,
}: {
  item: DashboardNeedsYouEngineAlert;
  onSnoozed?: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [snoozing, setSnoozing] = useState(false);
  const [inviting, setInviting] = useState<number | null>(null);
  const copy = engineAlertCopy(item, i18n.language);

  // dashboard.blocks NA6 (the owner, 10 Dec 2026): the row names the student, their side and the open side, so this
  // one tap is the coach's confirmation of notifications.manual NM5; no dialog. One toast, then the dashboard again.
  const inviteAnyway = async (e: MouseEvent, row: HeldStudentRow) => {
    e.stopPropagation();
    setInviting(row.playerId);
    const id = String(row.playerId);
    let answer;
    try {
      const res = await sendManualNotifications("LessonInstance", String(item.lessonInstanceId), item.date, [id], [id]);
      answer = inviteAnywayAnswer(res, row.displayName);
    } catch (err) {
      const code = (err as { response?: { data?: { code?: string } } }).response?.data?.code;
      answer = inviteAnywayAnswer({ errorCode: code }, row.displayName);
    }
    toast({ description: resolveText(t, answer.text), ...(answer.ok ? {} : { variant: "destructive" as const }) });
    try {
      await onSnoozed?.();
    } finally {
      setInviting(null);
    }
  };

  const later = async (e: MouseEvent) => {
    e.stopPropagation();
    setSnoozing(true);
    try {
      await snoozeNeedsYouItem(item.id);
      await onSnoozed?.();
    } catch {
      toast({ description: t("dashboard.needsYou.laterFailed"), variant: "destructive" });
    } finally {
      setSnoozing(false);
    }
  };

  return (
    <ActionCard accent="attention" className="flex flex-col gap-3.5" testId={copy.testId} onClick={() => navigate(item.href)}>
      <div className="flex flex-col gap-0.5">
        <span className="text-[15px] font-bold">{t(copy.titleKey)}</span>
        <span className="text-[13px] text-muted-foreground tabular-nums">{resolveText(t, copy.line)}</span>
        {copy.heldBySide ? (
          <span className="text-[13px] text-muted-foreground" data-testid={copy.heldBySideTestId}>
            {resolveText(t, copy.heldBySide)}
          </span>
        ) : null}
        {copy.heldStudents.map((row) => (
          <div key={row.playerId} className="mt-1 flex flex-wrap items-center justify-between gap-2" data-testid={row.testId}>
            <span className="text-[13px]">{resolveText(t, row.text)}</span>
            <Button
              variant="secondary"
              className="h-11 lg:h-10"
              disabled={inviting !== null}
              onClick={(e) => inviteAnyway(e, row)}
              data-testid={row.buttonTestId}
            >
              {t(row.buttonKey)}
            </Button>
          </div>
        ))}
        <span className="text-[13px] text-muted-foreground">{t(copy.hintKey)}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="h-11 lg:h-10" disabled={snoozing} onClick={later} data-testid="needs-you-later">
          {t("dashboard.needsYou.later")}
        </Button>
      </div>
    </ActionCard>
  );
}

function EmptySeatsCard({
  item,
  onSnoozed,
}: {
  item: DashboardNeedsYouEmptySeats;
  onSnoozed?: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [snoozing, setSnoozing] = useState(false);

  // "Later" (dashboard.blocks rule 3c): the server hides this occurrence for
  // 24 hours on every device; the card goes when the refetched payload says so.
  const later = async () => {
    setSnoozing(true);
    try {
      await snoozeNeedsYouItem(item.id);
      await onSnoozed?.();
    } catch {
      toast({ description: t("dashboard.needsYou.laterFailed"), variant: "destructive" });
    } finally {
      setSnoozing(false);
    }
  };

  const pending = item.engineVersion === "new" ? item.pendingInvites ?? 0 : 0;

  return (
    <ActionCard
      accent="attention"
      className="flex flex-col gap-3.5"
      testId={`needs-you-empty-seats-${item.id}`}
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-[15px] font-bold">
          {t("dashboard.needsYou.emptySeats.title", {
            class: item.classTitle,
            count: item.seatsMissing,
          })}
        </span>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {t("dashboard.needsYou.emptySeats.detail", {
            date: shortDate(item.date, i18n.language),
            time: item.timeLabel,
            filled: item.filled,
            capacity: item.capacity,
          })}
          {/* PAD-933 (DASHBOARD-BLOCKS-59): on a new-engine class, the engine's pending invitations. */}
          {pending > 0 && (
            <span data-testid={`needs-you-pending-${item.id}`}>
              {" · "}
              {t("dashboard.needsYou.emptySeats.pending", { count: pending })}
            </span>
          )}
        </span>
      </div>
      {/* PAD-424: the pair wraps. With the sidebar open the card is narrow and neither
          nowrap button can shrink past its label, so "Mais tarde" used to leave the card. */}
      <div className="flex flex-wrap gap-2">
        <Button
          className="h-11 flex-1 lg:h-10"
          data-testid={`needs-you-invite-${item.id}`}
          onClick={() => navigate(item.href)}
        >
          {t("dashboard.needsYou.emptySeats.invite", { count: item.seatsMissing })}
        </Button>
        <Button
          variant="outline"
          className="h-11 lg:h-10"
          disabled={snoozing}
          onClick={later}
          data-testid="needs-you-later"
        >
          {t("dashboard.needsYou.later")}
        </Button>
      </div>
    </ActionCard>
  );
}

/**
 * PAD-202: the student's counterpart of the empty-seats card. Amber because it
 * is the student's to resolve — and it resolves right here: Yes / No record the
 * reminder answer (dashboard.blocks rule 3a); "Open" still lands on the class
 * (dashboard.navigation rule 8) for anyone who wants the detail first.
 */
function InviteCard({
  item,
  onAnswered,
}: {
  item: DashboardNeedsYouInvite;
  onAnswered?: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { answer, busyId } = useAnswerReminder(onAnswered);
  const canAnswer = typeof item.lessonInstanceId === "number";

  return (
    <ActionCard
      accent="attention"
      className="flex flex-col gap-3.5"
      testId="dashboard-queue-invite"
      foot={
        canAnswer ? (
          <AnswerButtons
            layout="strip"
            busy={busyId === item.lessonInstanceId}
            onAnswer={(action) => answer(item.lessonInstanceId as number, action)}
          />
        ) : undefined
      }
    >
      <AskHead
        title={t("dashboard.needsYou.invite.title", { class: item.classTitle })}
        detail={t("dashboard.needsYou.invite.detail", {
          date: shortDate(item.date, i18n.language),
          time: item.timeLabel,
          filled: item.filled,
          capacity: item.capacity,
        })}
        openLabel={t("dashboard.needsYou.invite.open")}
        onOpen={() => navigate(item.href)}
      />
    </ActionCard>
  );
}

/**
 * PAD-236: the engine's "a spot opened" invitation, answered here with the same
 * Yes/No the chat bubble offers (`respondToNotification`). Amber: it is the
 * most time-sensitive ask a student gets.
 */
function VacancyInviteCard({
  item,
  onAnswered,
}: {
  item: DashboardNeedsYouVacancyInvite;
  onAnswered?: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const oldEngine = useAnswerVacancyInvite(onAnswered);
  const newEngine = useAnswerEngineInvite(onAnswered);
  // PAD-920: a new-engine card carries `invitationId` and answers by it; the old one by its event.
  const [answer, busyId, answerId] =
    item.invitationId !== undefined
      ? [newEngine.answer, newEngine.busyId, item.invitationId]
      : [oldEngine.answer, oldEngine.busyId, item.notificationEventId];

  return (
    <ActionCard
      accent="attention"
      className="flex flex-col gap-3.5"
      testId="dashboard-queue-vacancy-invite"
      foot={
        <AnswerButtons
          layout="strip"
          busy={busyId === answerId}
          onAnswer={(action) => answerId !== undefined && answer(answerId, action)}
        />
      }
    >
      <AskHead
        title={t("dashboard.needsYou.vacancyInvite.title", { class: item.classTitle })}
        detail={t("dashboard.needsYou.vacancyInvite.detail", {
          date: shortDate(item.date, i18n.language),
          time: item.timeLabel,
          filled: item.filled,
          capacity: item.capacity,
        })}
        openLabel={t("dashboard.needsYou.vacancyInvite.open")}
        onOpen={() => navigate(item.href)}
      />
    </ActionCard>
  );
}

/** PAD-236: the waiting-list offer, answered with `respondToWaitingList`. */
function WaitingListOfferCard({
  item,
  onAnswered,
}: {
  item: DashboardNeedsYouWaitingListOffer;
  onAnswered?: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { answer, busyId } = useAnswerWaitingListOffer(onAnswered);

  return (
    <ActionCard
      accent="attention"
      className="flex flex-col gap-3.5"
      testId="dashboard-queue-waiting-list-offer"
      foot={
        <AnswerButtons
          layout="strip"
          busy={busyId === item.lessonInstanceId}
          onAnswer={(action) => answer(item.lessonInstanceId, action)}
        />
      }
    >
      <AskHead
        title={t("dashboard.needsYou.waitingListOffer.title", { class: item.classTitle })}
        detail={t("dashboard.needsYou.waitingListOffer.detail", {
          date: shortDate(item.date, i18n.language),
          time: item.timeLabel,
        })}
        openLabel={t("dashboard.needsYou.waitingListOffer.open")}
        onOpen={() => navigate(item.href)}
      />
    </ActionCard>
  );
}

function ReplyCard({ item }: { item: DashboardNeedsYouReply }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const open = () => navigate(item.href);

  return (
    // Mobile has no buttons at all — the card IS the target, which keeps the
    // touch area far larger than 44px. Desktop adds inline actions but the card
    // stays clickable, so the behaviour never contradicts itself.
    <ActionCard accent="accent" className="flex items-center gap-3" onClick={open} testId="dashboard-queue-reply">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground">
        {item.initials}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-bold">
          {t("dashboard.needsYou.reply.title", { name: item.displayName ?? item.personName })}
        </span>
        <span className="truncate text-[13px] text-muted-foreground">
          {item.preview}
        </span>
      </div>
      <div className="hidden shrink-0 gap-2 lg:flex">
        <Button
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
        >
          {t("dashboard.needsYou.reply.open")}
        </Button>
      </div>
    </ActionCard>
  );
}

function ValidationCard({ item }: { item: DashboardNeedsYouValidation }) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    // No edge accent (those stay for classes needing players and replies); PAD-443 gives it the
    // Presences badge's tiered number instead (dashboard.blocks rule 11), so the card and the badge
    // read the same. A single line, so on desktop it spans both columns.
    <ActionCard
      className="flex items-center gap-3.5 lg:col-span-2"
      testId="dashboard-queue-validation"
    >
      <PresencesBadge
        count={item.count}
        testId="dashboard-queue-validation-tier"
        className="h-7 min-w-[28px] shrink-0 px-2 text-[13px]"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className="text-[15px] font-bold tabular-nums"
          data-testid="dashboard-queue-validation-count"
          data-tier={validationTier(item.count)}
        >
          {t("dashboard.needsYou.validation.title", { count: item.count })}
        </span>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {/* PAD-539: the number is the whole backlog; this names the most recent week with
              work — the week the tab opens on. */}
          {item.weekOffset === 0
            ? t("dashboard.needsYou.validation.thisWeek")
            : item.weekOffset === -1
              ? t("dashboard.needsYou.validation.lastWeek")
              : t("dashboard.needsYou.validation.weeksAgo", { count: -item.weekOffset })}
        </span>
      </div>
      <Button variant="secondary" className="h-11 shrink-0 lg:h-10" onClick={() => navigate(item.href)}>
        {t("dashboard.needsYou.validation.review")}
      </Button>
    </ActionCard>
  );
}
