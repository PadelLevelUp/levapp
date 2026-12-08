/**
 * The class about to start — the only gradient on the screen.
 *
 * It keeps the navy surface in BOTH themes, which is why every colour here
 * comes from the `sidebar` token family (navy in light AND dark) rather than
 * `card`/`foreground`, which invert. Using the inverse tokens would make the
 * text unreadable the moment a coach switches to dark.
 *
 * There is no empty state: the server omits the block when nothing is
 * scheduled, and the parent renders nothing.
 */
import type { DashboardNextClassBlock } from "@levelup/types";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { AvatarStack } from "./primitives";
import { AnswerButtons, DeclineButton } from "./AnswerButtons";
import { ComeBackSlot } from "./ComeBackSlot";
import { useAnswerReminder } from "./useAnswerReminder";
import { useDeclineFromDashboard } from "./useDeclineFromDashboard";
import { heroDayLabel, studentRowAction, weekdayLong } from "@levelup/config";

type HeroData = DashboardNextClassBlock["data"];

export function NextClassHero({
  block,
  onAnswered,
  student = false,
}: {
  block: DashboardNextClassBlock;
  /** PAD-202 (student): refetch after answering the reminder from the hero. */
  onAnswered?: () => void | Promise<void>;
  /** PAD-570: only a student's hero carries attendance actions; the coach's never does. */
  student?: boolean;
}) {
  const hero = <HeroCard d={block.data} onAnswered={onAnswered} student={student} testId="dashboard-next-class" />;
  const alsoRunning = block.data.alsoRunning ?? [];
  if (alsoRunning.length === 0) return hero;

  // PAD-797 (dashboard.blocks rule 12c): two or more classes running at once, one card each.
  return (
    <div className="flex flex-col gap-3">
      {hero}
      {alsoRunning.map((d) => (
        <HeroCard key={d.classId} d={d} onAnswered={onAnswered} student={student} testId="dashboard-next-class-running" />
      ))}
    </div>
  );
}

function HeroCard({
  d,
  onAnswered,
  student,
  testId,
}: {
  d: HeroData;
  onAnswered?: () => void | Promise<void>;
  student: boolean;
  testId: string;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { answer, busyId } = useAnswerReminder(onAnswered);
  const { decline, busyKey } = useDeclineFromDashboard(onAnswered);
  // PAD-570 (dashboard.blocks rule 3a): the server's flag and state word decide —
  // Yes / No only while asked; one "Avisar que não vou" before that; a hint after a no.
  const action = student ? studentRowAction(d) : "none";
  const pending = action === "answer" && typeof d.lessonInstanceId === "number";
  const declineTarget = typeof d.lessonInstanceId === "number" ? d.lessonInstanceId : d.declineTarget ?? null;

  // PAD-792 (dashboard.blocks rule 12b): a class that has started reads "A DECORRER · 19:30–21:00".
  const eyebrow = d.inProgress
    ? t("dashboard.hero.inProgress", { start: d.startTime, end: d.endTime })
    : d.isToday
      ? t("dashboard.hero.upNext", { time: d.startTime })
      : // PAD-963 (rule 12f): a student's hero names the date beside the weekday; the coach's is unchanged.
      t("dashboard.hero.nextClass", {
          weekday: student ? heroDayLabel(d.date, i18n.language) : weekdayLong(d.date, i18n.language),
        });

  return (
    // `sidebar-accent` is the lighter navy and `sidebar` the deeper one — the
    // two stops of the brand gradient, both of which stay navy in dark mode.
    <section
      data-testid={testId}
      className="rounded-2xl bg-sidebar bg-gradient-to-br from-sidebar-accent to-sidebar p-5 text-sidebar-foreground"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-sidebar-foreground/70 tabular-nums">
          {eyebrow}
        </span>
        {d.minutesUntil !== null && (
          <span className="rounded-full bg-sidebar-primary/20 px-2.5 py-1 text-[11px] font-semibold text-sidebar-primary tabular-nums">
            {t("dashboard.hero.startsIn", { minutes: d.minutesUntil })}
          </span>
        )}
      </div>

      <div className="mt-4 flex flex-col gap-1">
        <h2 className="font-display text-2xl font-bold tracking-tight">{d.title}</h2>
        <span className="text-[13px] text-sidebar-foreground/70 tabular-nums">
          {d.startTime} – {d.endTime}
        </span>
      </div>

      {/* A student asked to confirm answers right here (dashboard.blocks rule 3a). */}
      {pending && (
        <div className="mt-4 flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-sidebar-foreground/90">
            {t("dashboard.schedule.toConfirm")}
          </span>
          <AnswerButtons
            layout="hero"
            onNavy
            busy={busyId === d.lessonInstanceId}
            onAnswer={(action) => answer(d.lessonInstanceId as number, action)}
          />
        </div>
      )}
      {action === "decline" && declineTarget !== null && (
        <div className="mt-4">
          <DeclineButton
            className="flex items-center"
            onNavy
            busy={busyKey === "hero"}
            onDecline={() => decline(declineTarget, "hero")}
            classDate={d.date}
            startTime={d.startTime}
          />
        </div>
      )}
      {action === "declined" && (
        <div className="mt-4">
          <ComeBackSlot item={d} onAnswered={onAnswered} onNavy />
        </div>
      )}

      <div className="mt-4 flex items-center gap-3">
        <AvatarStack people={d.players} total={d.filled} onNavy />
        <span className="text-[13px] text-sidebar-foreground/70 tabular-nums">
          {d.filled}/{d.capacity}
        </span>
        <span className="flex-1" />
        {/* h-11 = 44px touch target on mobile; sm density is desktop-only. */}
        <Button
          className="h-11 bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary/90 lg:h-10"
          onClick={() => navigate(d.href)}
        >
          {t("dashboard.hero.open")}
        </Button>
      </div>
    </section>
  );
}
