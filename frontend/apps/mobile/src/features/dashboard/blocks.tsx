/**
 * The home blocks both roles share on iOS (PAD-202).
 *
 * Renders the SAME block payload as the web dashboard, from the same shared
 * formatters (`@levelup/config`), so the two shells can never diverge in what
 * they show — only in arrangement and density. `CoachDashboard` and
 * `StudentDashboard` compose these; neither re-decides a rule the blocks
 * already encode:
 *
 * - the hero keeps its navy surface in both themes (`sidebar` tokens);
 * - amber means "needs you", green means "done", nothing else;
 * - a badge appears only when it carries information;
 * - cards in lists use borders, never shadows.
 *
 * Every class-carrying row deep-links into that exact occurrence
 * (dashboard.navigation rule 8): `go()` parses the web href the server sends
 * and opens the class detail screen with the params it needs, the way the
 * calendar does.
 */
import {
  engineAlertCopy,
  inviteAnywayAnswer,
  type HeldStudentRow,
  engineAnswerToast,
  resolveText,
  shortDate,
  validationTier,
  weekdayLong,
  heroDayLabel,
  farCancel,
  weekdayShort,
} from "@levelup/config";
import type {
  DashboardKpiGridBlock,
  DashboardNeedsYouBlock,
  DashboardNeedsYouEngineAlert,
  DashboardNeedsYouEmptySeats,
  DashboardNeedsYouInvite,
  DashboardNeedsYouItem,
  DashboardNeedsYouReply,
  DashboardNeedsYouValidation,
  DashboardNeedsYouVacancyInvite,
  DashboardNeedsYouWaitingListOffer,
  DashboardNextClassBlock,
  DashboardSchedule7dBlock,
  DashboardWeekPulseBlock,
} from "@levelup/types";
import { router } from "expo-router";
import { pushRoute } from "@/features/messages/open-conversation";
import { waitingListResponseOutcome } from "@/features/messages/waiting-list-state";
import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  comeBackAction,
  comeBackFromAnswer,
  reminderAnswerOutcome,
  studentRowAction,
} from "@levelup/config";
import type { ComeBackAction } from "@levelup/config";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Pressable, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { useSnoozeNeedsYouItem } from "@levelup/hooks";
import { useQueryClient } from "@tanstack/react-query";
import {
  useSendManualNotifications,
  useRespondEngineInvite,
  useRespondInvite,
  useRespondReminder,
  useDeclineFromDashboard,
  useJoinWaitingListFromDashboard,
  useRespondWaitingListOffer,
} from "@/features/calendar/hooks";
import { nativeRouteForWebPath } from "@/features/dashboard/routes";
import { cn } from "@/lib/utils";

/**
 * Web hrefs mapped onto mobile routes. A calendar deep link
 * (`/calendar?classId=…&date=…`) opens that class's detail screen, exactly
 * as tapping it on the calendar would; a bare `/calendar` opens the tab.
 * Anything without a screen stays put rather than dumping the user on a 404 —
 * `canGo` is the switch, so a tile can render inert instead of dead.
 */
export function canGo(href: string | undefined): href is string {
  if (!href) return false;
  return nativeRouteForWebPath(href) !== null;
}

export function go(href: string, hint?: { title?: string; timeLabel?: string }) {
  // dashboard.blocks rule 10: the mapping lives in routes.ts (pure, unit-tested).
  const route = nativeRouteForWebPath(href, hint);
  if (!route) return;
  // PAD-768: a thread opens on top of Mensagens (`pushRoute`), anything else is pushed as before.
  if ("params" in route) pushRoute(router, { pathname: route.pathname, params: route.params });
  else pushRoute(router, route.pathname);
}

/* ── primitives ──────────────────────────────────────────────────────────── */

function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <Text className="px-1 text-xs font-sans-semibold uppercase tracking-widest text-muted-foreground">
      {children}
    </Text>
  );
}

/** Amber only when the class still has holes — see the web FillBar. */
function FillBar({
  filled,
  capacity,
  neutral,
}: {
  filled: number;
  capacity: number;
  /** PAD-202: a student's rows never go amber — seats are the coach's problem. */
  neutral?: boolean;
}) {
  const pct = capacity > 0 ? Math.min(100, (filled / capacity) * 100) : 0;
  const short = !neutral && capacity > 0 && filled < capacity;
  return (
    <View className={cn("h-1.5 w-11 overflow-hidden rounded-full", short ? "bg-warning/25" : "bg-muted")}>
      <View
        className={cn("h-full rounded-full", short ? "bg-warning" : "bg-primary")}
        style={{ width: `${pct}%` }}
      />
    </View>
  );
}

function FillCount({
  filled,
  capacity,
  neutral,
}: {
  filled: number;
  capacity: number;
  neutral?: boolean;
}) {
  const short = !neutral && capacity > 0 && filled < capacity;
  return (
    <Text className={cn("text-xs font-sans-bold", short ? "text-warning-strong" : "text-muted-foreground")}>
      {filled}/{capacity}
    </Text>
  );
}

function StatusBadge({ tone, label }: { tone: "attention" | "done"; label: string }) {
  return (
    <View className={cn("rounded-full px-2.5 py-1", tone === "attention" ? "bg-warning/15" : "bg-success/15")}>
      <Text
        className={cn(
          "text-[11px] font-sans-semibold",
          tone === "attention" ? "text-warning-strong" : "text-success-strong",
        )}
      >
        {label}
      </Text>
    </View>
  );
}

/** `onNavy` matches the ring to the hero's navy surface, which stays navy in
 * both themes. */
function AvatarStack({
  people,
  total,
  onNavy,
}: {
  people: Array<{ id: number; initials: string }>;
  total: number;
  onNavy?: boolean;
}) {
  const overflow = Math.max(0, total - people.length);
  return (
    <View className="flex-row items-center">
      {people.map((p, i) => (
        <View
          key={p.id}
          className={cn(
            "h-7 w-7 items-center justify-center rounded-full border-2",
            onNavy ? "border-sidebar" : "border-card",
            i % 2 === 0 ? "bg-primary" : "bg-info",
            i > 0 && "-ml-2",
          )}
        >
          <Text className="text-[10px] font-sans-bold text-primary-foreground">{p.initials}</Text>
        </View>
      ))}
      {overflow > 0 && (
        <View
          className={cn(
            "-ml-2 h-7 w-7 items-center justify-center rounded-full border-2",
            onNavy ? "border-sidebar bg-sidebar-accent" : "border-card bg-muted",
          )}
        >
          <Text
            className={cn(
              "text-[10px] font-sans-bold",
              onNavy ? "text-sidebar-accent-foreground" : "text-muted-foreground",
            )}
          >
            +{overflow}
          </Text>
        </View>
      )}
    </View>
  );
}

/** Border, never shadow — this is a card in a list. */
function ActionCard({
  accent,
  onPress,
  children,
  testID,
  foot,
}: {
  accent?: "attention" | "accent";
  onPress?: () => void;
  children: React.ReactNode;
  testID?: string;
  /**
   * A foot drawn outside the card's padding, edge to edge (dashboard.blocks rule 14: the answer strip).
   * The card then clips to its rounded corners, and the accent bar runs down the whole height past it.
   */
  foot?: React.ReactNode;
}) {
  const body = (
    <View
      className={cn(
        "rounded-2xl border border-border bg-card",
        foot ? "overflow-hidden" : "p-4",
        accent === "attention" && "border-l-4 border-l-warning",
        accent === "accent" && "border-l-4 border-l-primary",
      )}
    >
      {foot ? (
        <>
          <View className="p-4">{children}</View>
          {foot}
        </>
      ) : (
        children
      )}
    </View>
  );

  if (!onPress) return <View testID={testID}>{body}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" testID={testID}>
      {body}
    </Pressable>
  );
}

/**
 * The Yes / No pair. `row` (default): the schedule rows' 36px pair. `strip` (rule 14, UI idea 1): the
 * student's ask cards, a full-width strip at the card's foot. `hero`: the student hero's pair, 44px and
 * sharing the hero's width under its label, with no strip. Test ids and words are rule 3a's.
 */
type AnswerLayout = "row" | "strip" | "hero";

function AnswerPair({
  busy,
  onAnswer,
  onNavy,
  layout = "row",
}: {
  busy: boolean;
  onAnswer: (action: "yes" | "no") => void;
  onNavy?: boolean;
  layout?: AnswerLayout;
}) {
  const { t } = useTranslation();
  // 44px at every width, and an equal share of the pair's width.
  const size = layout === "row" ? undefined : "h-11 flex-1";
  const yes = (
    <Button
      size="sm"
      disabled={busy}
      testID="dashboard-confirm-yes"
      className={cn(size, onNavy && "bg-sidebar-primary")}
      onPress={() => onAnswer("yes")}
    >
      <Text className={cn("font-sans-semibold", onNavy ? "text-sidebar-primary-foreground" : "text-primary-foreground")}>
        {t("dashboard.answer.yes")}
      </Text>
    </Button>
  );
  const no = (
    <Button
      size="sm"
      variant={layout === "strip" ? "ghost" : "outline"}
      disabled={busy}
      testID="dashboard-confirm-no"
      className={cn(size, onNavy && "border-sidebar-foreground/30 bg-transparent")}
      onPress={() => onAnswer("no")}
    >
      <Text className={cn("font-sans-semibold", onNavy ? "text-sidebar-foreground" : "text-foreground")}>
        {t("dashboard.answer.no")}
      </Text>
    </Button>
  );
  if (layout === "strip") {
    return (
      <View testID="dashboard-confirm">
        <View testID="dashboard-answer-strip" className="flex-row items-center gap-2 bg-secondary p-2">
          {yes}
          {no}
        </View>
      </View>
    );
  }
  return (
    <View className={cn("flex-row items-center gap-2", layout === "hero" && "w-full")} testID="dashboard-confirm">
      {yes}
      {no}
    </View>
  );
}

/**
 * Yes / No for a class the student was asked to confirm (PAD-202 correction,
 * dashboard.blocks rule 3a). Same endpoint as the chat's reminder message; the
 * hook's onSuccess invalidates the dashboard (so the buttons disappear because
 * the payload says so) and the unread-count badge (rule 13).
 */
function AnswerButtons({
  lessonInstanceId,
  onNavy,
  layout,
}: {
  lessonInstanceId: number;
  onNavy?: boolean;
  layout?: AnswerLayout;
}) {
  const { t } = useTranslation();
  const respond = useRespondReminder();
  const busy = respond.isPending;
  const answer = (action: "yes" | "no") =>
    respond.mutate(
      { lessonInstanceId, action },
      {
        onSuccess: (result) => {
          // B-074: the ternary here toasted "declined" as a SUCCESS for any
          // answer it did not know — including `spot_filled`, where the student
          // had asked to come back and was refused.
          const outcome = reminderAnswerOutcome(result);
          if (outcome.record === "confirmed") toast.success(t("dashboard.answer.confirmed"));
          else if (outcome.record === "declined") toast.success(t("dashboard.answer.declined"));
          else if (outcome.messageKey) {
            if (outcome.tone === "error") toast.error(t(outcome.messageKey));
            else toast.success(t(outcome.messageKey));
          }
        },
        onError: () => toast.error(t("dashboard.answer.failed")),
      },
    );
  return <AnswerPair busy={busy} onAnswer={answer} onNavy={onNavy} layout={layout} />;
}

/**
 * PAD-684 (attendance.confirm rule 28, dashboard.blocks rule 3a): what a `not_coming` student's hero or
 * row shows, by the SERVER's `comeBack` (`comeBackAction`). "Afinal vou" answers yes through the same
 * reminder endpoint; a refused yes (`spot_filled`) shows the waiting-list branch until the refetch lands;
 * the join is addressed by the item's `declineTarget` (the calendar-event ref, as the class detail uses).
 */
export function ComeBackSlot({
  item,
  onNavy,
}: {
  item: {
    lessonInstanceId?: number | null;
    comeBack?: "rejoin" | "waiting_list" | "on_waiting_list" | null;
    attendanceState?: "planned" | "coming" | "not_coming" | "attended" | "missed";
    declineTarget?: { model: string; originalId: string | number; date: string } | null;
  };
  onNavy?: boolean;
}) {
  const { t } = useTranslation();
  const respond = useRespondReminder();
  const join = useJoinWaitingListFromDashboard();
  const [shown, setShown] = React.useState<ComeBackAction | null>(null);
  const kind = shown ?? comeBackAction(item.comeBack, item.attendanceState);
  const busy = respond.isPending || join.isPending;
  const textCls = cn("text-xs", onNavy ? "text-[13px] text-sidebar-foreground/80" : "text-muted-foreground");

  const comeBack = () => {
    if (typeof item.lessonInstanceId !== "number") return;
    respond.mutate(
      { lessonInstanceId: item.lessonInstanceId, action: "yes" },
      {
        onSuccess: (result) => {
          const outcome = reminderAnswerOutcome(result);
          const next = comeBackFromAnswer(result);
          if (next) setShown(next);
          if (outcome.record === "confirmed") toast.success(t("dashboard.answer.confirmed"));
          else if (outcome.messageKey) {
            if (outcome.tone === "error") toast.error(t(outcome.messageKey));
            else toast.success(t(outcome.messageKey));
          }
        },
        onError: () => toast.error(t("dashboard.answer.failed")),
      },
    );
  };
  const joinWaitingList = () => {
    if (!item.declineTarget) return;
    join.mutate(item.declineTarget, {
      onSuccess: () => {
        setShown("on_waiting_list");
        toast.success(t("calendar.waitingList.joined"));
      },
      onError: () => toast.error(t("calendar.waitingList.failed")),
    });
  };

  if (kind === "final_hint") {
    return (
      <Text className={textCls} testID="dashboard-declined-hint">
        {t("calendar.detail.declinedFinalHint")}
      </Text>
    );
  }
  if (kind === "rejoin") {
    return (
      <View className="flex-row">
        <Button
          size="sm"
          disabled={busy}
          testID="dashboard-come-back"
          accessibilityLabel={t("calendar.detail.comeBack")}
          className={cn(onNavy && "bg-sidebar-primary")}
          onPress={comeBack}
        >
          <Text className={cn("font-sans-semibold", onNavy ? "text-sidebar-primary-foreground" : "text-primary-foreground")}>
            {t("calendar.detail.comeBack")}
          </Text>
        </Button>
      </View>
    );
  }
  if (kind === "waiting_list") {
    return (
      <View className="gap-2">
        <Text className={textCls} testID="dashboard-come-back-spot-taken">
          {t("calendar.detail.spotTaken")}
        </Text>
        <View className="flex-row">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            testID="dashboard-come-back-waiting-list"
            accessibilityLabel={t("calendar.waitingList.join")}
            className={cn(onNavy && "border-sidebar-foreground/30 bg-transparent")}
            onPress={joinWaitingList}
          >
            <Text className={cn("font-sans-semibold", onNavy ? "text-sidebar-foreground" : "text-foreground")}>
              {t("calendar.waitingList.join")}
            </Text>
          </Button>
        </View>
      </View>
    );
  }
  if (kind === "on_waiting_list") {
    return (
      <Text className={textCls} testID="dashboard-come-back-on-waiting-list">
        {t("calendar.detail.onWaitingList")}
      </Text>
    );
  }
  return null;
}

/**
 * PAD-236: Yes / No for the two chat-born asks. Same endpoints the bubble
 * calls; the card leaves when the refetched payload no longer lists it.
 */
function AskButtons({
  busy,
  onAnswer,
  layout,
}: {
  busy: boolean;
  onAnswer: (action: "yes" | "no") => void;
  layout?: AnswerLayout;
}) {
  return <AnswerPair busy={busy} onAnswer={onAnswer} layout={layout} />;
}

/**
 * PAD-570 (dashboard.blocks rule 3a): before the student is asked, or once they said
 * yes, a row offers ONE thing — "Avisar que não vou" — behind a dialog that says the
 * consequence (the spot is freed; there is no way back, attendance.confirm rule 28).
 * `cancel_attendance`, like the class detail, so the server classifies the decline.
 */
function DeclineButton({
  target,
  onNavy,
  classDate,
  startTime,
}: {
  target: number | { model: string; originalId: string | number; date: string };
  onNavy?: boolean;
  /** PAD-963 (attendance.confirm rule 33): the class's date and start, so a far cancel names it. */
  classDate?: string | null;
  startTime?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const far = farCancel(classDate, startTime, i18n?.language);
  const decline = useDeclineFromDashboard();
  const confirm = () => {
    setOpen(false);
    decline.mutate(target, {
      onSuccess: () => toast.success(t("dashboard.answer.notGoingDone")),
      onError: () => toast.error(t("dashboard.answer.notGoingFailed")),
    });
  };
  return (
    <View testID="dashboard-decline">
      <Button
        size="sm"
        variant="outline"
        disabled={decline.isPending}
        testID="dashboard-decline-open"
        className={cn(onNavy && "border-sidebar-foreground/30 bg-transparent")}
        onPress={() => setOpen(true)}
      >
        <Text className={cn("font-sans-semibold", onNavy ? "text-sidebar-foreground" : "text-foreground")}>
          {t("dashboard.answer.notGoing")}
        </Text>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle testID={far ? "far-cancel-title" : undefined}>
              {far ? t("dashboard.farCancel.title", { ...far }) : t("dashboard.answer.notGoingTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription testID={far ? "far-cancel-body" : undefined}>
              {far ? t("dashboard.farCancel.body", { ...far }) : t("dashboard.answer.notGoingBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              testID="dashboard-decline-confirm"
              accessibilityLabel={far ? t("dashboard.farCancel.confirm") : t("dashboard.answer.notGoingConfirm")}
              variant="destructive"
              onPress={confirm}
            >
              <Text>{far ? t("dashboard.farCancel.confirm") : t("dashboard.answer.notGoingConfirm")}</Text>
            </Button>
            <AlertDialogCancel testID="dashboard-decline-keep">
              <Text>{far ? t("dashboard.farCancel.keep") : t("dashboard.answer.notGoingKeep")}</Text>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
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
    <View className="flex-row items-start justify-between gap-2">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-[15px] font-sans-bold text-foreground">{title}</Text>
        <Text className="text-[13px] text-muted-foreground">{detail}</Text>
      </View>
      <Pressable onPress={onOpen} accessibilityRole="button" className="-mr-2 -mt-2 h-11 justify-center px-3">
        <Text className="text-[13px] font-sans-semibold text-primary">{openLabel}</Text>
      </Pressable>
    </View>
  );
}

function VacancyInviteCard({ item }: { item: DashboardNeedsYouVacancyInvite }) {
  const { t, i18n } = useTranslation();
  const respond = useRespondInvite();
  const respondEngine = useRespondEngineInvite();
  const answer = (action: "yes" | "no") => {
    // PAD-920 (DASHBOARD-BLOCKS-57): a card carrying `invitationId` is the new engine's, answered by that
    // id; the route's five actions read through the shared helper, one toast each.
    if (item.invitationId != null) {
      respondEngine.mutate(
        { invitationId: item.invitationId, action },
        {
          onSuccess: (result) => {
            const answerToast = engineAnswerToast(result.action);
            if (!answerToast) toast.error(t("dashboard.answer.failed"));
            else if (answerToast.tone === "good") toast.success(t(answerToast.key));
            else toast.error(t(answerToast.key));
          },
          onError: () => toast.error(t("dashboard.answer.failed")),
        },
      );
      return;
    }
    respond.mutate(
      { notificationEventId: item.notificationEventId!, action },
      {
        onSuccess: (result) => {
          if (result.action === "confirmed") toast.success(t("dashboard.answer.confirmed"));
          else if (result.action === "declined") toast.success(t("dashboard.answer.inviteDeclined"));
          else if (result.action === "expired") toast.error(t("dashboard.answer.expired"));
          // No toast.info on mobile: "just filled" is bad news, so error.
          else if (String(result.action).startsWith("spot_filled")) toast.error(t("dashboard.answer.spotFilled"));
          else toast.error(t("dashboard.answer.failed"));
        },
        onError: () => toast.error(t("dashboard.answer.failed")),
      },
    );
  };
  return (
    <ActionCard
      accent="attention"
      testID="dashboard-queue-vacancy-invite"
      foot={<AskButtons layout="strip" busy={respond.isPending || respondEngine.isPending} onAnswer={answer} />}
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
        onOpen={() => go(item.href, { title: item.classTitle, timeLabel: item.timeLabel })}
      />
    </ActionCard>
  );
}

function WaitingListOfferCard({ item }: { item: DashboardNeedsYouWaitingListOffer }) {
  const { t, i18n } = useTranslation();
  const respond = useRespondWaitingListOffer();
  const answer = (action: "yes" | "no") =>
    respond.mutate(
      { lessonInstanceId: item.lessonInstanceId, action },
      {
        onSuccess: (result) => {
          if (result.action === "added_to_waiting_list") toast.success(t("dashboard.answer.joinedWaitingList"));
          else if (result.action === "declined") toast.success(t("dashboard.answer.offerDeclined"));
          else if (result.action === "expired") toast.error(t("dashboard.answer.expired"));
          // invitations NB7: the engine refused the join; the card stays and the student reads why.
          else if (result.action === "refused") toast.error(t(waitingListResponseOutcome(result.action, result.code).toastKey!));
          else toast.error(t("dashboard.answer.failed"));
        },
        onError: () => toast.error(t("dashboard.answer.failed")),
      },
    );
  return (
    <ActionCard
      accent="attention"
      testID="dashboard-queue-waiting-list-offer"
      foot={<AskButtons layout="strip" busy={respond.isPending} onAnswer={answer} />}
    >
      <AskHead
        title={t("dashboard.needsYou.waitingListOffer.title", { class: item.classTitle })}
        detail={t("dashboard.needsYou.waitingListOffer.detail", {
          date: shortDate(item.date, i18n.language),
          time: item.timeLabel,
        })}
        openLabel={t("dashboard.needsYou.waitingListOffer.open")}
        onOpen={() => go(item.href, { title: item.classTitle, timeLabel: item.timeLabel })}
      />
    </ActionCard>
  );
}

/* ── blocks ──────────────────────────────────────────────────────────────── */

export function NextClassHero({
  block,
  student = false,
}: {
  block: DashboardNextClassBlock;
  /** PAD-570: only a student's hero carries attendance actions; the coach's never does. */
  student?: boolean;
}) {
  const hero = <HeroCard d={block.data} student={student} testID="dashboard-next-class" />;
  const alsoRunning = block.data.alsoRunning ?? [];
  if (alsoRunning.length === 0) return hero;

  // PAD-797 (dashboard.blocks rule 12c): two or more classes running at once, one card each.
  return (
    <View className="gap-3">
      {hero}
      {alsoRunning.map((d) => (
        <HeroCard key={d.classId} d={d} student={student} testID="dashboard-next-class-running" />
      ))}
    </View>
  );
}

function HeroCard({
  d,
  student,
  testID,
}: {
  d: DashboardNextClassBlock["data"];
  student: boolean;
  testID: string;
}) {
  const { t, i18n } = useTranslation();
  // PAD-570: only a student's hero carries attendance actions (the coach's payload has
  // neither `attendanceState` nor `pendingConfirmation`, and never gets a button).
  const heroAction = student ? studentRowAction(d) : "none";
  const heroDeclineTarget =
    typeof d.lessonInstanceId === "number" ? d.lessonInstanceId : d.declineTarget ?? null;

  return (
    // The hero keeps its navy surface in BOTH themes, so every colour here
    // comes from the `sidebar` family. Using card/foreground would invert in
    // dark mode and make the text unreadable.
    <View className="rounded-2xl bg-sidebar p-5" testID={testID}>
      <View className="flex-row items-center justify-between">
        <Text className="text-[11px] font-sans-semibold uppercase tracking-widest text-sidebar-foreground/70">
          {/* PAD-792 (dashboard.blocks rule 12b): a class that has started reads "A DECORRER · 19:30–21:00". */}
          {d.inProgress
            ? t("dashboard.hero.inProgress", { start: d.startTime, end: d.endTime })
            : d.isToday
              ? t("dashboard.hero.upNext", { time: d.startTime })
              : // PAD-963 (dashboard.blocks rule 12f): a student's hero names the date beside the weekday.
                t("dashboard.hero.nextClass", {
                  weekday: student ? heroDayLabel(d.date, i18n.language) : weekdayLong(d.date, i18n.language),
                })}
        </Text>
        {d.minutesUntil !== null && (
          <View className="rounded-full bg-sidebar-primary/20 px-2.5 py-1">
            <Text className="text-[11px] font-sans-semibold text-sidebar-primary">
              {t("dashboard.hero.startsIn", { minutes: d.minutesUntil })}
            </Text>
          </View>
        )}
      </View>

      <View className="mt-4 gap-1">
        <Text className="font-display text-2xl text-sidebar-foreground">{d.title}</Text>
        <Text className="text-[13px] text-sidebar-foreground/70">
          {d.startTime} – {d.endTime}
        </Text>
      </View>

      {/* PAD-570 (dashboard.blocks rule 3a): the server's flag and state word decide. */}
      {heroAction === "answer" && typeof d.lessonInstanceId === "number" && (
        <View className="mt-4 flex-col gap-2">
          <Text className="text-[13px] font-sans-semibold text-sidebar-foreground/90">
            {t("dashboard.schedule.toConfirm")}
          </Text>
          <AnswerButtons lessonInstanceId={d.lessonInstanceId} onNavy layout="hero" />
        </View>
      )}
      {heroAction === "decline" && heroDeclineTarget !== null && (
        <View className="mt-4 flex-row items-center">
          <DeclineButton target={heroDeclineTarget} onNavy classDate={d.date} startTime={d.startTime} />
        </View>
      )}
      {heroAction === "declined" && (
        <View className="mt-4">
          <ComeBackSlot item={d} onNavy />
        </View>
      )}

      <View className="mt-4 flex-row items-center gap-3">
        <AvatarStack people={d.players} total={d.filled} onNavy />
        <Text className="text-[13px] text-sidebar-foreground/70">
          {d.filled}/{d.capacity}
        </Text>
        <View className="flex-1" />
        <Button className="bg-sidebar-primary" onPress={() => go(d.href, { title: d.title, timeLabel: d.startTime })}>
          <Text className="font-sans-semibold text-sidebar-primary-foreground">
            {t("dashboard.hero.open")}
          </Text>
        </Button>
      </View>
    </View>
  );
}

export function NeedsYouQueue({ block }: { block: DashboardNeedsYouBlock }) {
  const { t } = useTranslation();
  const { items, count } = block.data;

  return (
    <View className="gap-2.5" testID="dashboard-needs-you">
      <Eyebrow>{t("dashboard.needsYou.eyebrow", { count })}</Eyebrow>
      {items.length === 0 ? (
        // One quiet sunken row, no illustration.
        <View className="rounded-2xl bg-muted px-4 py-5">
          <Text className="text-center text-sm text-muted-foreground">
            {t("dashboard.needsYou.empty")}
          </Text>
        </View>
      ) : (
        items.map((item) => <QueueItem key={item.id} item={item} />)
      )}
    </View>
  );
}

/**
 * "Later" (dashboard.blocks rule 3c): the server hides this occurrence for 24
 * hours on every device; the card goes when the invalidated dashboard query
 * refetches and the payload no longer carries it.
 */
function EmptySeatsCard({ item: it }: { item: DashboardNeedsYouEmptySeats }) {
  const { t, i18n } = useTranslation();
  const snooze = useSnoozeNeedsYouItem();
  const later = () =>
    snooze.mutate(it.id, {
      onError: () => toast.error(t("dashboard.needsYou.laterFailed")),
    });

  // dashboard.blocks NA5 (DASHBOARD-BLOCKS-60): on a new-engine class the line says how many
  // invitations the engine has pending (decision 18), and Convidar stays (PAD-932). An item without
  // `engineVersion` reads as old.
  const pending = it.engineVersion === "new" ? it.pendingInvites ?? 0 : 0;

  return (
    <ActionCard accent="attention" testID={`needs-you-empty-seats-${it.id}`}>
      <View className="gap-0.5">
        <Text className="text-[15px] font-sans-bold text-foreground">
          {t("dashboard.needsYou.emptySeats.title", {
            class: it.classTitle,
            count: it.seatsMissing,
          })}
        </Text>
        <Text className="text-[13px] text-muted-foreground">
          {t("dashboard.needsYou.emptySeats.detail", {
            date: shortDate(it.date, i18n.language),
            time: it.timeLabel,
            filled: it.filled,
            capacity: it.capacity,
          })}
          {pending > 0 ? (
            <>
              {" · "}
              <Text testID={`needs-you-pending-${it.id}`}>
                {t("dashboard.needsYou.emptySeats.pending", { count: pending })}
              </Text>
            </>
          ) : null}
        </Text>
      </View>
      <View className="mt-3.5 flex-row gap-2">
        <Button
          className="flex-1"
          testID={`needs-you-invite-${it.id}`}
          onPress={() => go(it.href, { title: it.classTitle, timeLabel: it.timeLabel })}
        >
          <Text className="font-sans-semibold text-primary-foreground">
            {t("dashboard.needsYou.emptySeats.invite", { count: it.seatsMissing })}
          </Text>
        </Button>
        <Button variant="outline" disabled={snooze.isPending} onPress={later} testID="needs-you-later">
          <Text className="font-sans-semibold text-foreground">
            {t("dashboard.needsYou.later")}
          </Text>
        </Button>
      </View>
    </ActionCard>
  );
}

/**
 * PAD-920 / PAD-960 (dashboard.blocks NA1, NA2): the coach alert — nobody left to invite for a
 * new-engine class, one card per class with every side's spots. Title, line, hint and test id come from the shared `engineAlertCopy`, the same
 * words the web card shows; the card opens the class, and "Later" snoozes it like its siblings
 * (rule 3c). The server puts it first and drops that class's `empty_seats` item; no client sort.
 */
function EngineAlertCard({ item: it }: { item: DashboardNeedsYouEngineAlert }) {
  const { t, i18n } = useTranslation();
  const snooze = useSnoozeNeedsYouItem();
  const copy = engineAlertCopy(it, i18n.language);
  const later = () =>
    snooze.mutate(it.id, {
      onError: () => toast.error(t("dashboard.needsYou.laterFailed")),
    });
  const send = useSendManualNotifications();
  const queryClient = useQueryClient();
  const [inviting, setInviting] = React.useState<number | null>(null);
  // dashboard.blocks NA6 (the owner, 10 Dec 2026): the row names the student, their side and the open side, so this
  // one tap is the coach's confirmation of notifications.manual NM5; no dialog. One toast, then the dashboard again.
  const inviteAnyway = async (row: HeldStudentRow) => {
    setInviting(row.playerId);
    const id = String(row.playerId);
    let answer;
    try {
      const res = await send.mutateAsync({
        model: "LessonInstance", originalId: String(it.lessonInstanceId), date: it.date, playerIds: [id], acrossSides: [id],
      });
      answer = inviteAnywayAnswer(res, row.displayName);
    } catch (err) {
      const code = (err as { response?: { data?: { code?: string } } }).response?.data?.code;
      answer = inviteAnywayAnswer({ errorCode: code }, row.displayName);
    }
    const text = resolveText((key, params) => String(t(key, params)), answer.text);
    if (answer.ok) toast.success(text);
    else toast.error(text);
    try {
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    } finally {
      setInviting(null);
    }
  };

  return (
    <ActionCard
      accent="attention"
      testID={copy.testId}
      onPress={() => go(it.href, { title: it.classTitle, timeLabel: it.timeLabel ?? it.startTime })}
    >
      <View className="gap-0.5">
        <Text className="text-[15px] font-sans-bold text-foreground">{t(copy.titleKey)}</Text>
        <Text className="text-[13px] text-muted-foreground">
          {resolveText((key, params) => String(t(key, params)), copy.line)}
        </Text>
        {copy.heldBySide ? (
          <Text className="text-[13px] text-muted-foreground" testID={copy.heldBySideTestId}>
            {resolveText((key, params) => String(t(key, params)), copy.heldBySide)}
          </Text>
        ) : null}
        {copy.heldStudents.map((row) => (
          <View key={row.playerId} className="mt-1.5 gap-1.5" testID={row.testId}>
            <Text className="text-[13px] text-foreground">
              {resolveText((key, params) => String(t(key, params)), row.text)}
            </Text>
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              disabled={inviting !== null}
              onPress={() => void inviteAnyway(row)}
              testID={row.buttonTestId}
            >
              <Text className="font-sans-semibold text-foreground">{t(row.buttonKey)}</Text>
            </Button>
          </View>
        ))}
        <Text className="mt-1 text-[13px] text-muted-foreground">{t(copy.hintKey)}</Text>
      </View>
      <View className="mt-3.5 flex-row justify-end">
        <Button variant="outline" disabled={snooze.isPending} onPress={later} testID="needs-you-later">
          <Text className="font-sans-semibold text-foreground">
            {t("dashboard.needsYou.later")}
          </Text>
        </Button>
      </View>
    </ActionCard>
  );
}

function QueueItem({ item }: { item: DashboardNeedsYouItem }) {
  const { t, i18n } = useTranslation();

  if (item.kind === "engine_alert") {
    return <EngineAlertCard item={item as DashboardNeedsYouEngineAlert} />;
  }

  if (item.kind === "empty_seats") {
    const it = item as DashboardNeedsYouEmptySeats;
    return <EmptySeatsCard item={it} />;
  }

  if (item.kind === "invite") {
    // PAD-202: the student's counterpart of the empty-seats card. Amber
    // because it is the student's to resolve; "Open" lands on the class with
    // confirm / decline in view.
    const it = item as DashboardNeedsYouInvite;
    return (
      <ActionCard
        accent="attention"
        testID="dashboard-queue-invite"
        foot={
          typeof it.lessonInstanceId === "number" ? (
            <AnswerButtons lessonInstanceId={it.lessonInstanceId} layout="strip" />
          ) : undefined
        }
      >
        <AskHead
          title={t("dashboard.needsYou.invite.title", { class: it.classTitle })}
          detail={t("dashboard.needsYou.invite.detail", {
            date: shortDate(it.date, i18n.language),
            time: it.timeLabel,
            filled: it.filled,
            capacity: it.capacity,
          })}
          openLabel={t("dashboard.needsYou.invite.open")}
          onOpen={() => go(it.href, { title: it.classTitle, timeLabel: it.timeLabel })}
        />
      </ActionCard>
    );
  }

  if (item.kind === "vacancy_invite") {
    return <VacancyInviteCard item={item as DashboardNeedsYouVacancyInvite} />;
  }

  if (item.kind === "waiting_list_offer") {
    return <WaitingListOfferCard item={item as DashboardNeedsYouWaitingListOffer} />;
  }

  if (item.kind === "reply") {
    const it = item as DashboardNeedsYouReply;
    return (
      // No buttons on mobile by design — the whole card opens the thread, which
      // makes the touch target the card itself.
      <ActionCard accent="accent" onPress={() => go(it.href)}>
        <View className="flex-row items-center gap-3">
          <View className="h-9 w-9 items-center justify-center rounded-full bg-secondary">
            <Text className="text-xs font-sans-bold text-secondary-foreground">{it.initials}</Text>
          </View>
          <View className="flex-1">
            <Text className="text-[15px] font-sans-bold text-foreground">
              {t("dashboard.needsYou.reply.title", { name: it.displayName ?? it.personName })}
            </Text>
            <Text numberOfLines={1} className="text-[13px] text-muted-foreground">
              {it.preview}
            </Text>
          </View>
        </View>
      </ActionCard>
    );
  }

  const it = item as DashboardNeedsYouValidation;
  // PAD-443 (dashboard.blocks rule 11): the card carries the Presences badge's tiered number — yellow
  // 1-5, red above 5 — from the shared `validationTier`, so the card, the tab badge and the web agree.
  const tier = validationTier(it.count);
  return (
    // No edge accent (those stay for classes needing players and replies); the tiered number instead.
    <ActionCard testID="dashboard-queue-validation">
      <View className="flex-row items-center gap-3.5">
        {tier !== "none" && (
          <View
            testID="dashboard-queue-validation-tier"
            accessibilityLabel={t("nav.presencesBadge", { count: it.count })}
            accessibilityValue={{ text: tier }}
            className={
              tier === "attention"
                ? "h-7 min-w-[28px] items-center justify-center rounded-full bg-yellow-400 px-2"
                : "h-7 min-w-[28px] items-center justify-center rounded-full bg-destructive px-2"
            }
          >
            <Text
              className={
                tier === "attention"
                  ? "text-[13px] font-sans-semibold text-yellow-950"
                  : "text-[13px] font-sans-semibold text-destructive-foreground"
              }
            >
              {it.count > 99 ? "99+" : it.count}
            </Text>
          </View>
        )}
        <View className="flex-1">
          <Text
            className="text-[15px] font-sans-bold text-foreground"
            testID="dashboard-queue-validation-count"
          >
            {t("dashboard.needsYou.validation.title", { count: it.count })}
          </Text>
          <Text className="text-[13px] text-muted-foreground">
            {/* PAD-539: the number is the whole backlog; this names the most recent week
                with work — the week the tab opens on. */}
            {it.weekOffset === 0
              ? t("dashboard.needsYou.validation.thisWeek")
              : it.weekOffset === -1
                ? t("dashboard.needsYou.validation.lastWeek")
                : t("dashboard.needsYou.validation.weeksAgo", { count: -it.weekOffset })}
          </Text>
        </View>
        <Button variant="secondary" onPress={() => go(it.href)}>
          <Text className="font-sans-semibold text-secondary-foreground">
            {t("dashboard.needsYou.validation.review")}
          </Text>
        </Button>
      </View>
    </ActionCard>
  );
}

/**
 * `role` (PAD-202): a student's week is the same rows, minus everything that is
 * the coach's job — no capacity badge, and a fill count that never goes amber.
 */
export function Schedule7Days({
  block,
  role = "coach",
}: {
  block: DashboardSchedule7dBlock;
  role?: "coach" | "student";
}) {
  const { t, i18n } = useTranslation();
  const { items, totalCount, calendarHref } = block.data;
  const student = role === "student";

  return (
    <View className="gap-2.5" testID="dashboard-schedule">
      <View className="flex-row items-center justify-between">
        <Eyebrow>
          {t(student ? "dashboard.schedule.eyebrowUpcoming" : "dashboard.schedule.eyebrow", {
            count: totalCount,
          })}
        </Eyebrow>
        <Pressable onPress={() => go(calendarHref)} accessibilityRole="button" className="px-1 py-2">
          <Text className="text-[13px] font-sans-semibold text-primary">
            {t("dashboard.schedule.calendar")}
          </Text>
        </Pressable>
      </View>

      {items.length === 0 ? (
        <View className="rounded-2xl bg-muted px-4 py-5">
          <Text className="text-center text-sm text-muted-foreground">
            {t(student ? "dashboard.schedule.noneUpcoming" : "dashboard.schedule.none")}
          </Text>
        </View>
      ) : (
        // 1px gaps: the group background shows through as the separators, so
        // rows never double up borders. NOTE: no coloured left bar — a uniform
        // accent on every row carries no information.
        <View className="gap-px overflow-hidden rounded-2xl border border-border bg-border">
          {items.map((row) => {
            const full = row.capacity > 0 && row.filled >= row.capacity;
            // PAD-570 (dashboard.blocks rule 3a): Yes / No only while the server says
            // asked; one "Avisar que não vou" before that or after a yes; a hint after a no.
            const action = student ? studentRowAction(row) : "none";
            const pending = action === "answer" && typeof row.lessonInstanceId === "number";
            const declineTarget =
              typeof row.lessonInstanceId === "number" ? row.lessonInstanceId : row.declineTarget ?? null;
            return (
              <Pressable
                key={row.id}
                onPress={() => go(row.href, { title: row.title, timeLabel: row.timeLabel })}
                accessibilityRole="button"
                testID="dashboard-schedule-row"
                className="flex-row items-center gap-3.5 bg-card px-4 py-3.5"
              >
                <View className="w-10 items-center">
                  <Text className="text-[11px] text-muted-foreground">
                    {weekdayShort(row.date, i18n.language)}
                  </Text>
                  <Text className="text-[15px] font-sans-bold text-foreground">{row.dayOfMonth}</Text>
                </View>
                <View className="flex-1 gap-1.5">
                  <Text numberOfLines={1} className="text-[15px] font-sans-bold text-foreground">
                    {row.title}
                  </Text>
                  <View className="flex-row items-center gap-2">
                    <Text className="text-xs text-muted-foreground">{row.timeLabel}</Text>
                    <FillBar filled={row.filled} capacity={row.capacity} neutral={student} />
                    <FillCount filled={row.filled} capacity={row.capacity} neutral={student} />
                  </View>
                  {/* The student's one job on this row: answer the reminder here. */}
                  {pending && (
                    <View className="mt-1">
                      <AnswerButtons lessonInstanceId={row.lessonInstanceId as number} />
                    </View>
                  )}
                  {action === "decline" && declineTarget !== null && (
                    <View className="mt-1 flex-row">
                      <DeclineButton target={declineTarget} classDate={row.date} startTime={row.timeLabel} />
                    </View>
                  )}
                  {action === "declined" && (
                    <View className="mt-1">
                      <ComeBackSlot item={row} />
                    </View>
                  )}
                </View>
                {/* PAD-792 (rule 12b): a class that has started has no seats left to fill. */}
                {!student &&
                  row.capacity > 0 &&
                  !row.inProgress &&
                  (full ? (
                    <StatusBadge tone="done" label={t("dashboard.schedule.full")} />
                  ) : row.filled === 0 ? (
                    <StatusBadge tone="attention" label={t("dashboard.schedule.empty")} />
                  ) : (
                    <StatusBadge
                      tone="attention"
                      label={t("dashboard.schedule.seats", { count: row.capacity - row.filled })}
                    />
                  ))}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

export function WeekPulse({ block }: { block: DashboardWeekPulseBlock }) {
  const { t } = useTranslation();
  const { seatsFilled, players } = block.data;

  return (
    <View className="gap-2.5" testID="dashboard-week-pulse">
      <Eyebrow>{t("dashboard.pulse.eyebrow")}</Eyebrow>
      {/* Two compact cards side by side. No charts on mobile — seven bars at
          this width read as decoration. */}
      <View className="flex-row gap-2.5">
        <Stat
          testID="dashboard-pulse-seats-filled"
          label={t("dashboard.pulse.seatsFilled")}
          value={`${seatsFilled.pct}%`}
          sub={t("dashboard.pulse.seatsFilledSub", {
            filled: seatsFilled.filled,
            total: seatsFilled.total,
          })}
        />
        <Stat
          testID="dashboard-pulse-active-players"
          label={t("dashboard.pulse.activePlayers")}
          value={String(players.active)}
          sub={t("dashboard.pulse.activePlayersSub", {
            total: players.total,
            idle: players.idle,
          })}
        />
      </View>
    </View>
  );
}

/**
 * dashboard.blocks rule 15 (UI idea 7): the number on a metric tile (the coach's `week_pulse`
 * cards, the student's `kpi_grid` tiles) is the largest text on it: 32px, display face, tabular.
 * The Text carries `numberOfLines={1}` and `adjustsFontSizeToFit` too, so a larger text size
 * shrinks the number to its tile instead of cutting it. `Stat` and `KpiTiles` both read this.
 */
export const METRIC_NUMBER_CLASS = "font-display text-[32px] tabular-nums text-foreground";

export function Stat({
  label,
  value,
  sub,
  testID,
}: {
  label: string;
  value: string;
  sub: string;
  testID?: string;
}) {
  return (
    // PAD-304: id + "label: value" accessibility label, the same shape the KPI
    // tiles use — the card's child Text nodes are not addressable on Android,
    // so a test (or a screen reader) reading the card alone needs both here.
    <View
      testID={testID}
      accessibilityLabel={testID ? `${label}: ${value}` : undefined}
      className="flex-1 gap-1.5 rounded-2xl border border-border bg-card p-4"
    >
      <Text className="text-[13px] font-sans-semibold text-muted-foreground">{label}</Text>
      <Text className={METRIC_NUMBER_CLASS} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
        {value}
      </Text>
      <Text className="text-[11px] text-muted-foreground">{sub}</Text>
    </View>
  );
}


/* ── student KPIs ────────────────────────────────────────────────────────── */

/** "Upcoming lessons" → "upcoming-lessons" — stable key for dashboard-kpi-<key>. */
export function kpiKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** PAD-77: backend labels are English literals; the slug maps to an i18n key. */
const KPI_LABEL_KEYS: Record<string, string> = {
  attended: "dashboard.kpi.attended",
  missed: "dashboard.kpi.missed",
  "upcoming-lessons": "dashboard.kpi.upcomingLessons",
  invites: "dashboard.kpi.invites",
};

/**
 * The student's four numbers as stat cards — label, number, and the context
 * that makes the number readable (PAD-202). Tile ids, the inert-without-href
 * rule (PAD-76) and the destinations are unchanged.
 */
export function KpiTiles({ block }: { block: DashboardKpiGridBlock }) {
  const { t } = useTranslation();
  const rows: Array<DashboardKpiGridBlock["data"]["items"]> = [];
  block.data.items.forEach((item, i) => {
    if (i % 2 === 0) rows.push([item]);
    else rows[rows.length - 1].push(item);
  });

  return (
    <View className="gap-2.5" testID="dashboard-kpis">
      <Eyebrow>{t("dashboard.kpi.eyebrow")}</Eyebrow>
      {rows.map((row, i) => (
        <View key={i} className="flex-row gap-2.5">
          {row.map((item) => {
            const slug = kpiKey(item.label);
            const labelKey = KPI_LABEL_KEYS[slug];
            const label = labelKey ? t(labelKey) : item.label;
            const sub =
              typeof item.total === "number"
                ? t("dashboard.kpi.ofLessons", { count: item.total })
                : slug === "upcoming-lessons"
                  ? t("dashboard.kpi.next30Days")
                  : slug === "invites"
                    ? t("dashboard.kpi.toConfirm")
                    : "";
            const value = `${item.prefix ?? ""}${item.value}`;
            // B-223 (PAD-438): `grow`, never `flex-1`. A `flex-1` card (flexBasis 0%) inside this
            // column cell collapsed to an empty 30 px box on iOS when rows appeared above the
            // record after the first layout; `grow` keeps equal heights in the row without it.
            const card = (
              <View className="grow gap-1.5 rounded-2xl border border-border bg-card p-4">
                <Text className="text-[13px] font-sans-semibold text-muted-foreground">{label}</Text>
                <Text className={METRIC_NUMBER_CLASS} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
                  {value}
                </Text>
                <Text className="text-[11px] text-muted-foreground">{sub}</Text>
              </View>
            );
            // Label carries the value too: the accessible container hides its
            // child Text nodes from VoiceOver/UI tests otherwise.
            const a11y = `${label}: ${value}`;
            const href = item.href;
            return canGo(href) ? (
              <Pressable
                key={item.label}
                testID={`dashboard-kpi-${slug}`}
                accessibilityLabel={a11y}
                accessibilityRole="button"
                onPress={() => go(href)}
                className="flex-1 active:opacity-80"
              >
                {card}
              </Pressable>
            ) : (
              <View key={item.label} testID={`dashboard-kpi-${slug}`} accessibilityLabel={a11y} className="flex-1">
                {card}
              </View>
            );
          })}
          {row.length === 1 && <View className="flex-1" />}
        </View>
      ))}
    </View>
  );
}
