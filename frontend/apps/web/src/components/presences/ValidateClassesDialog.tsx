import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useCoachDisplayName } from "@levelup/hooks";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Loader2,
  Pencil,
  UserPlus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { PendingValidationClass, PendingValidationPlayer } from "@/types";

import { PlayerSearchFeedback } from "@/components/players/PlayerSearchFeedback";
import { PresenceMarkToggle } from "./PresenceMarkToggle";
import { weekLabelDates } from "@/components/attendance/dateRanges";
import {
  attendanceStateLabelKey,
  attendanceStateOf,
  effectiveMark,
  fromMark,
  undecidedCount,
  walkInEmptyReason,
  walkInOptions,
  presentCount,
  validateBanner,
  validationGroup,
  type PresenceMark,
  classWhenLabel,
  sortClassesByStart,
} from "@levelup/config";

// PAD-567: `null` is a cleared mark (undecided again); absent = no edit.
type Edits = Record<number, Record<number, PresenceMark | null>>;
type Extras = Record<number, PendingValidationPlayer[]>;

export interface RosterOption {
  id: number;
  /** The real name: the walk-in row it becomes keeps it; the picker prints the display name. */
  name: string;
  /** PAD-683: the coach's nickname keys, so the picker searches both names. */
  nickname?: string | null;
  displayName?: string;
}

/**
 * PAD-787 (rule 8b): the class's own players as picker options, with the coach's nickname from
 * the roster, so "already in this class" is found by the same names the picker searches.
 */
function inClassOptions(klass: PendingValidationClass, roster: RosterOption[]): RosterOption[] {
  return klass.players.map((p) => ({
    id: p.playerId,
    name: p.name,
    nickname: roster.find((r) => r.id === p.playerId)?.nickname ?? null,
  }));
}

/** PAD-787 (rule 8b): bring a row into view and flash it, so the coach sees who is already there. */
function showRow(testId: string) {
  const row = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.dataset.highlight = "true";
  window.setTimeout(() => delete row.dataset.highlight, 2000);
}

/**
 * PAD-140 — the coach's attendance inbox.
 *
 * Classes that have already run but whose attendance is not finalized, browsed
 * a week at a time, bucketed into "ready to confirm" (everyone answered) and
 * "needs your input" (someone didn't). The coach can bulk-confirm the clean
 * ones, drill into any class to resolve stragglers, add a walk-in, and reopen
 * anything already validated.
 *
 * Nothing is persisted until Validate: the per-player marks live in local
 * `edits` state, layered over the stored values and the response-based prefill
 * (see `@levelup/config`). Validating POSTs the resolved marks, which both
 * records attendance and stamps `validated=true` in one call.
 */
export function ValidateClassesDialog({
  initialOpen,
  pending,
  validated,
  pendingCount,
  pendingTotal,
  weekOffset,
  onWeekChange,
  loading,
  roster,
  onValidate,
  onUnvalidate,
  busyClassIds = [],
}: {
  /** PAD-283: arrive with the dialog already open (`/presences?validate=1`). */
  initialOpen?: boolean;
  pending: PendingValidationClass[];
  validated: PendingValidationClass[];
  /**
   * The shown week's count, from `/pending_validation/count` (attendance.validation rule 18):
   * the list below the trigger is the same week's classes. `null` while loading.
   */
  pendingCount: number | null;
  /**
   * PAD-539 (B-342): the trigger's number — the coach's whole backlog, the same `pendingTotal`
   * the dashboard card and the Presences badge show (rule 23). Before, the trigger showed the
   * week's count, and classes left over from an earlier week read as nothing to validate.
   */
  pendingTotal: number | null;
  weekOffset: number;
  onWeekChange: (next: number) => void;
  loading?: boolean;
  roster: RosterOption[];
  onValidate: (
    classes: Array<{
      lessonInstanceId: number;
      presences: Array<{
        playerId: number;
        status: "present" | "absent";
        justification?: "justified" | "unjustified";
      }>;
    }>
  ) => Promise<void>;
  onUnvalidate: (lessonInstanceId: number) => Promise<void>;
  /**
   * PAD-191 (B-033): every class currently being written. A bulk run lists all
   * of them, so classes 2..N cannot be submitted again mid-run.
   */
  busyClassIds?: number[];
}) {
  const { t, i18n } = useTranslation();

  const [open, setOpen] = useState(initialOpen ?? false);
  const [selected, setSelected] = useState<number[]>([]);
  const [edits, setEdits] = useState<Edits>({});
  const [extras, setExtras] = useState<Extras>({});
  const [activeId, setActiveId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * Roster additions are merged in so a walk-in behaves like any other row.
   *
   * Deduped by `playerId`, not just at add time: once the class is validated
   * the refetch returns the walk-in as a real presence row, and a local `extras`
   * entry for the same person would render them twice (with a duplicate React
   * key). The server's row always wins.
   */
  const withExtras = (klass: PendingValidationClass): PendingValidationClass => {
    const added = (extras[klass.lessonInstanceId] ?? []).filter(
      (extra) => !klass.players.some((p) => p.playerId === extra.playerId)
    );
    if (!added.length) return klass;
    return { ...klass, players: [...klass.players, ...added] };
  };

  // Rule 29 (PAD-924): both lists run oldest start first, as on iOS; not left to the server's order.
  const pendingClasses = useMemo(
    () => sortClassesByStart(pending.map(withExtras)),
    [pending, extras]
  );
  const validatedClasses = useMemo(
    () => sortClassesByStart(validated.map(withExtras)),
    [validated, extras]
  );

  const active =
    activeId == null
      ? null
      : [...pendingClasses, ...validatedClasses].find(
          (c) => c.lessonInstanceId === activeId
        ) ?? null;
  const activeIsValidated =
    active != null &&
    validatedClasses.some((c) => c.lessonInstanceId === active.lessonInstanceId);

  const remainingFor = (klass: PendingValidationClass) =>
    undecidedCount(klass.players, edits[klass.lessonInstanceId] ?? {});

  const readyIds = pendingClasses
    .filter((c) => remainingFor(c) === 0)
    .map((c) => c.lessonInstanceId);

  function setMark(classId: number, playerId: number, mark: PresenceMark | null) {
    setEdits((prev) => ({
      ...prev,
      [classId]: { ...(prev[classId] ?? {}), [playerId]: mark },
    }));
  }

  function resolvePayload(klass: PendingValidationClass) {
    const classEdits = edits[klass.lessonInstanceId] ?? {};
    return klass.players.flatMap((player) => {
      const mark = effectiveMark(player, classEdits[player.playerId]);
      if (!mark) return [];
      return [{ playerId: player.playerId, ...fromMark(mark) }];
    });
  }

  async function validateClasses(classes: PendingValidationClass[]) {
    if (!classes.length) return;
    await onValidate(
      classes.map((klass) => ({
        lessonInstanceId: klass.lessonInstanceId,
        presences: resolvePayload(klass),
      }))
    );
    const done = new Set(classes.map((c) => c.lessonInstanceId));
    setSelected((prev) => prev.filter((id) => !done.has(id)));
  }

  async function bulkValidate() {
    const chosen = pendingClasses.filter((c) =>
      selected.includes(c.lessonInstanceId)
    );
    const ready = chosen.filter((c) => remainingFor(c) === 0);
    const needs = chosen.filter((c) => remainingFor(c) > 0);

    if (ready.length) await validateClasses(ready);

    // Never silently force-approve a class with an unanswered player: bounce
    // those back into the selection with an explanation instead.
    if (needs.length) {
      setNotice(t("presences.validate.skipped", { count: needs.length }));
      setSelected(needs.map((c) => c.lessonInstanceId));
    } else {
      setNotice(null);
    }
  }

  function addWalkIn(klass: PendingValidationClass, playerId: number) {
    const option = roster.find((r) => r.id === playerId);
    if (!option) return;
    if (klass.players.some((p) => p.playerId === playerId)) return;

    const walkIn: PendingValidationPlayer = {
      presenceId: -playerId,
      playerId,
      name: option.name,
      response: "none",
      status: null,
      justification: null,
      validated: false,
      lateCancellation: false,
      guest: true,
    };
    setExtras((prev) => ({
      ...prev,
      [klass.lessonInstanceId]: [...(prev[klass.lessonInstanceId] ?? []), walkIn],
    }));
    // A coach only adds someone who is standing in front of them.
    setMark(klass.lessonInstanceId, playerId, "present");
  }

  const weekLabel = useMemo(() => {
    // Derived from the same `weekBounds` the page queries (club's week, B-060) and
    // formatted in UTC, so the label always names the week actually queried.
    const { monday, sunday } = weekLabelDates(weekOffset);
    const fmt = new Intl.DateTimeFormat(i18n.language, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
    const name =
      weekOffset === 0
        ? t("presences.week.this")
        : weekOffset === -1
          ? t("presences.week.last")
          : weekOffset === 1
            ? t("presences.week.next")
            : t("presences.week.offset", {
                offset: weekOffset > 0 ? `+${weekOffset}` : weekOffset,
              });
    return `${name} · ${fmt.format(monday)} – ${fmt.format(sunday)}`;
  }, [weekOffset, i18n.language, t]);

  return (
    <>
      <button
        type="button"
        data-testid="presences-validate-trigger"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left shadow-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <ClipboardCheck className="h-5 w-5" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold" data-testid="presences-validate-count">
            {/* Not a plural form: pt's CLDR "one" category covers 0, so the
                counted string renders "0 aula por validar". An empty queue
                deserves its own sentence anyway. PAD-539: the whole backlog. */}
            {pendingTotal == null
              ? "…"
              : pendingTotal === 0
                ? t("presences.validate.triggerEmpty")
                : t("presences.validate.trigger", { count: pendingTotal })}
          </span>
          <span className="block text-xs text-muted-foreground">
            {/* PAD-539: how many of them fall in the week shown. */}
            <span data-testid="presences-validate-week">
              {pendingCount == null
                ? "…"
                : pendingCount === 0
                  ? t(weekOffset === 0 ? "presences.validate.triggerWeekEmpty" : "presences.validate.triggerWeekShownEmpty")
                  : t(weekOffset === 0 ? "presences.validate.triggerWeek" : "presences.validate.triggerWeekShown", { count: pendingCount })}
            </span>
            {" · "}
            {t("presences.validate.triggerHint")}
          </span>
        </span>
      </button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            // Reopening always lands on the list, never mid-edit.
            setActiveId(null);
            setNotice(null);
          }
        }}
      >
        <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
          {active ? (
            <ClassDetail
              klass={active}
              isValidated={activeIsValidated}
              remaining={remainingFor(active)}
              edits={edits[active.lessonInstanceId] ?? {}}
              roster={roster}
              busy={busyClassIds.includes(active.lessonInstanceId)}
              onMark={(playerId, mark) =>
                setMark(active.lessonInstanceId, playerId, mark)
              }
              onAddWalkIn={(playerId) => addWalkIn(active, playerId)}
              onBack={() => setActiveId(null)}
              onValidate={async () => {
                await validateClasses([active]);
                setActiveId(null);
              }}
              onUnvalidate={async () => {
                await onUnvalidate(active.lessonInstanceId);
                setActiveId(null);
              }}
            />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("presences.validate.title")}</DialogTitle>
                <DialogDescription>
                  {t("presences.validate.description")}
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-2 py-1.5">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("presences.week.previous")}
                  onClick={() => onWeekChange(weekOffset - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span
                  data-testid="presences-week-label"
                  className="text-sm font-medium"
                >
                  {weekLabel}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("presences.week.next")}
                  onClick={() => onWeekChange(weekOffset + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!readyIds.length}
                  onClick={() => setSelected(readyIds)}
                >
                  {t("presences.validate.selectReady")}
                </Button>
                <Button
                  size="sm"
                  disabled={!selected.length || busyClassIds.length > 0}
                  onClick={bulkValidate}
                  data-testid="presences-validate-selected"
                >
                  {busyClassIds.length > 0 && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  {t("presences.validate.validateSelected", {
                    count: selected.length,
                  })}
                </Button>
                {selected.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
                    {t("presences.validate.clear")}
                  </Button>
                )}
              </div>

              {notice && (
                <p
                  role="status"
                  className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-strong"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  {notice}
                </p>
              )}

              {loading ? (
                <div className="space-y-2">
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : (
                <ClassList
                  classes={pendingClasses}
                  selected={selected}
                  edits={edits}
                  roster={roster}
                  busyClassIds={busyClassIds}
                  remainingFor={remainingFor}
                  onToggleSelect={(id) =>
                    setSelected((prev) =>
                      prev.includes(id)
                        ? prev.filter((x) => x !== id)
                        : [...prev, id]
                    )
                  }
                  onMark={setMark}
                  onAddWalkIn={addWalkIn}
                  onOpen={setActiveId}
                  onValidate={(klass) => validateClasses([klass])}
                />
              )}

              {validatedClasses.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("presences.validate.validatedThisWeek")}
                  </h3>
                  {validatedClasses.map((klass) => (
                    <div
                      key={klass.lessonInstanceId}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-sm">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                        {/* PAD-924: wraps when narrow, so the day and time drop under the title instead of
                            squeezing it to "…"; one line, as before, whenever everything fits. */}
                        <span
                          data-testid="presences-validated-row-text"
                          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
                        >
                          <span className="min-w-0 max-w-full truncate">{klass.title}</span>
                          <ClassWhen klass={klass} />
                          <PresentCount players={klass.players} edits={edits[klass.lessonInstanceId] ?? {}} />
                        </span>
                      </span>
                      <span className="flex shrink-0 gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busyClassIds.includes(klass.lessonInstanceId)}
                          onClick={() => onUnvalidate(klass.lessonInstanceId)}
                        >
                          {t("presences.validate.undo")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setActiveId(klass.lessonInstanceId)}
                        >
                          <Pencil className="mr-1.5 h-3.5 w-3.5" />
                          {t("presences.validate.edit")}
                        </Button>
                      </span>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ------------------------------------------------------------------ */

function ClassList({
  classes,
  selected,
  edits,
  roster,
  busyClassIds,
  remainingFor,
  onToggleSelect,
  onMark,
  onAddWalkIn,
  onOpen,
  onValidate,
}: {
  classes: PendingValidationClass[];
  selected: number[];
  edits: Edits;
  roster: RosterOption[];
  busyClassIds: number[];
  remainingFor: (klass: PendingValidationClass) => number;
  onToggleSelect: (id: number) => void;
  onMark: (classId: number, playerId: number, mark: PresenceMark) => void;
  onAddWalkIn: (klass: PendingValidationClass, playerId: number) => void;
  onOpen: (id: number) => void;
  onValidate: (klass: PendingValidationClass) => void;
}) {
  const { t, i18n } = useTranslation();

  if (!classes.length) {
    return (
      <p
        data-testid="presences-validate-empty"
        className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground"
      >
        {t("presences.validate.empty")}
      </p>
    );
  }

  // "Needs your input" first — the whole point of the queue is what's blocked.
  const groups: Array<{ key: "needsInput" | "ready"; items: PendingValidationClass[] }> = [
    // Rule 25 (PAD-442): grouped by the server's state, so a class the coach completes stays put.
    { key: "needsInput", items: classes.filter((c) => validationGroup(c.players) === "needsInput") },
    { key: "ready", items: classes.filter((c) => validationGroup(c.players) === "ready") },
  ];

  const dayFmt = new Intl.DateTimeFormat(i18n.language, {
    weekday: "long",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

  return (
    <div className="space-y-5">
      {groups
        .filter((g) => g.items.length > 0)
        .map((group) => (
          <section key={group.key} data-testid={`presences-group-${group.key}`} className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t(`presences.validate.group.${group.key}`, {
                count: group.items.length,
              })}
            </h3>
            {Array.from(new Set(group.items.map((c) => c.date)))
              .sort()
              .map((day) => (
                <div key={day} className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {dayFmt.format(new Date(`${day}T00:00:00Z`))}
                  </p>
                  {group.items
                    .filter((c) => c.date === day)
                    .sort((a, b) =>
                      a.startDatetime.localeCompare(b.startDatetime)
                    )
                    .map((klass) => (
                      <ClassCard
                        key={klass.lessonInstanceId}
                        klass={klass}
                        selected={selected.includes(klass.lessonInstanceId)}
                        remaining={remainingFor(klass)}
                        edits={edits[klass.lessonInstanceId] ?? {}}
                        roster={roster}
                        busy={busyClassIds.includes(klass.lessonInstanceId)}
                        onToggleSelect={() =>
                          onToggleSelect(klass.lessonInstanceId)
                        }
                        onMark={(playerId, mark) =>
                          onMark(klass.lessonInstanceId, playerId, mark)
                        }
                        onAddWalkIn={(playerId) => onAddWalkIn(klass, playerId)}
                        onOpen={() => onOpen(klass.lessonInstanceId)}
                        onValidate={() => onValidate(klass)}
                      />
                    ))}
                </div>
              ))}
          </section>
        ))}
    </div>
  );
}

/** attendance.validation rule 29 (PAD-924): the class's day and time range, the stored digits as they are. */
function ClassWhen({ klass }: { klass: PendingValidationClass }) {
  const { i18n } = useTranslation();
  return (
    <span data-testid="presences-class-when" className="shrink-0 text-xs text-muted-foreground">
      {classWhenLabel(klass, i18n.language)}
    </span>
  );
}

/**
 * PAD-538 (attendance.validation rule 27): how many the class has as present right now — the
 * marks the rows show, local edits included. A single number, beside the class's time and title.
 * Its own string for 0: pt's CLDR "one" covers 0, so a counted string reads "0 presente" (rule 14).
 */
function PresentCount({ players, edits }: { players: PendingValidationClass["players"]; edits: Record<number, PresenceMark | null> }) {
  const { t } = useTranslation();
  const count = presentCount(players, edits);
  return (
    <span data-testid="presences-class-present-count" data-count={count} className="shrink-0 text-xs font-medium text-success-strong">
      {count === 0 ? t("presences.validate.presentCountNone") : t("presences.validate.presentCount", { count })}
    </span>
  );
}

/**
 * PAD-537 (attendance.validation rule 8a): the walk-in picker — a search over the players who
 * are not in the class yet, listed alphabetically and narrowed with the app's one name rule
 * (`walkInOptions`, PAD-516: every typed word, in any order). It replaces a plain dropdown that
 * listed the roster unsorted, with no way to type. iOS's WalkInPicker reads the same helper.
 */
function WalkInSearch({
  available,
  inClass,
  rowTestId,
  placeholder,
  onPick,
  onCancel,
}: {
  available: RosterOption[];
  /** PAD-787 (rule 8b): the class's own players, to say "already in this class". */
  inClass: RosterOption[];
  /** The test id of a player's row in this view, to scroll to it. */
  rowTestId: (playerId: number) => string;
  placeholder: string;
  onPick: (playerId: number) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  // PAD-660 rule 8: the attendance inbox is the coach's — their name for each student.
  const displayName = useCoachDisplayName();
  const [query, setQuery] = useState("");
  const options = walkInOptions(available, query);
  const reason = walkInEmptyReason(inClass, options.length, query);
  const already = reason.kind === "inClass" ? inClass.find((o) => o.id === reason.playerId) : undefined;
  return (
    <div className="space-y-1.5" data-testid="presences-walk-in">
      <div className="flex items-center gap-2">
        <Input
          autoFocus={Boolean(onCancel)}
          data-testid="presences-walk-in-search"
          className="h-8 flex-1 text-sm"
          placeholder={placeholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t("common.cancel", "Cancel")}
          </Button>
        )}
      </div>
      <ul className="max-h-44 overflow-y-auto overscroll-contain rounded-md border border-border" data-testid="presences-walk-in-list">
        {options.length === 0 ? (
          query.trim() ? (
            <>
              <PlayerSearchFeedback as="li" query={query} count={0} className="px-3 py-2 text-xs text-muted-foreground" />
              {/* PAD-787 (rule 8b): why nobody is offered. */}
              {already ? (
                <li className="flex items-center justify-between gap-2 px-3 pb-2 text-xs" data-testid="presences-walk-in-already">
                  <span>{t("presences.validate.alreadyInClass", { name: displayName(already.id, already.name) })}</span>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs"
                    data-testid="presences-walk-in-show"
                    onClick={() => {
                      setQuery("");
                      onCancel?.();
                      showRow(rowTestId(already.id));
                    }}
                  >
                    {t("presences.validate.showInClass")}
                  </Button>
                </li>
              ) : reason.kind === "notOnRoster" ? (
                <li className="flex items-center justify-between gap-2 px-3 pb-2 text-xs" data-testid="presences-walk-in-not-on-roster">
                  <span>{t("presences.validate.notOnRoster")}</span>
                  <Link to="/players" className="text-primary underline-offset-4 hover:underline" data-testid="presences-walk-in-open-players">
                    {t("presences.validate.openPlayers")}
                  </Link>
                </li>
              ) : null}
            </>
          ) : (
            <li className="px-3 py-2 text-xs text-muted-foreground">{t("presences.validate.noPlayerMatches")}</li>
          )
        ) : (
          options.map((option) => (
            <li key={option.id}>
              <button
                type="button"
                data-testid={`presences-walk-in-option-${option.id}`}
                className="w-full px-3 py-1.5 text-left text-sm hover:bg-muted"
                onClick={() => {
                  onPick(option.id);
                  setQuery("");
                }}
              >
                {displayName(option.id, option.name)}
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

function ClassCard({
  klass,
  selected,
  remaining,
  edits,
  roster,
  busy,
  onToggleSelect,
  onMark,
  onAddWalkIn,
  onOpen,
  onValidate,
}: {
  klass: PendingValidationClass;
  selected: boolean;
  remaining: number;
  edits: Record<number, PresenceMark | null>;
  roster: RosterOption[];
  busy?: boolean;
  onToggleSelect: () => void;
  onMark: (playerId: number, mark: PresenceMark) => void;
  onAddWalkIn: (playerId: number) => void;
  onOpen: () => void;
  onValidate: () => void;
}) {
  const { t } = useTranslation();
  // PAD-660 rule 8: the attendance inbox is the coach's — their name for each student.
  const displayName = useCoachDisplayName();
  const [adding, setAdding] = useState(false);

  const available = roster.filter(
    (r) => !klass.players.some((p) => p.playerId === r.id)
  );

  return (
    <div
      data-testid="presences-class-card"
      data-ready={remaining === 0}
      className="rounded-lg border border-border bg-card p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Checkbox
          checked={selected}
          onCheckedChange={onToggleSelect}
          aria-label={t("presences.validate.selectClass", { name: klass.title })}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="block truncate text-sm font-medium">
              {klass.title}
            </span>
            <ClassWhen klass={klass} />
            <PresentCount players={klass.players} edits={edits} />
          </span>
          <span className="block text-xs text-muted-foreground">
            {klass.type ? t(`presences.type.${klass.type}`) : null}
            {remaining > 0
              ? ` · ${t("presences.validate.awaiting", { count: remaining })}`
              : null}
          </span>
        </span>
        <Button
          size="sm"
          disabled={remaining > 0 || busy}
          onClick={onValidate}
          data-testid="presences-validate-class"
        >
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("presences.validate.validate")}
        </Button>
        <Button variant="outline" size="sm" onClick={onOpen} data-testid="presences-open-class">
          <Pencil className="mr-1.5 h-3.5 w-3.5" />
          {t("presences.validate.open")}
        </Button>
      </div>

      <ul className="mt-3 space-y-1.5">
        {sortPlayers(klass.players, edits, displayName).map((player) => {
          // PAD-443 (rule 24): the same "needs a decision" flag as the class detail, on the list's
          // inline rows (own ids, keyed by class AND player: a student in two queued classes appears twice).
          const undecided = effectiveMark(player, edits[player.playerId]) === null;
          return (
          <li
            key={player.playerId}
            data-testid={`validate-list-row-${klass.lessonInstanceId}-${player.playerId}`}
            data-undecided={undecided ? "true" : "false"}
            className={cn(
              "flex items-center justify-between gap-3 rounded-sm transition-colors data-[highlight=true]:bg-primary/10",
              undecided && "border-l-4 border-l-yellow-500 pl-2"
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate text-sm">
              {undecided && (
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-yellow-600 dark:text-yellow-400"
                  data-testid={`validate-list-undecided-icon-${klass.lessonInstanceId}-${player.playerId}`}
                  aria-label={t("presences.validate.needsDecision")}
                  role="img"
                />
              )}
              {displayName(player.playerId, player.name)}
              {player.guest && (
                <span className="ml-1.5 text-xs text-muted-foreground">
                  {t("presences.guest")}
                </span>
              )}
            </span>
            <PresenceMarkToggle
              playerName={displayName(player.playerId, player.name)}
              value={effectiveMark(player, edits[player.playerId])}
              onChange={(mark) => onMark(player.playerId, mark)}
            />
          </li>
          );
        })}
      </ul>

      {adding ? (
        <div className="mt-3">
          <WalkInSearch
            available={available}
            inClass={inClassOptions(klass, roster)}
            rowTestId={(id) => `validate-list-row-${klass.lessonInstanceId}-${id}`}
            placeholder={t("presences.validate.choosePlayer")}
            onPick={(id) => { onAddWalkIn(id); setAdding(false); }}
            onCancel={() => setAdding(false)}
          />
        </div>
      ) : (
        available.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-2"
            onClick={() => setAdding(true)}
          >
            <UserPlus className="mr-1.5 h-3.5 w-3.5" />
            {t("presences.validate.addPlayer")}
          </Button>
        )
      )}
    </div>
  );
}

function ClassDetail({
  klass,
  isValidated,
  remaining,
  edits,
  roster,
  busy,
  onMark,
  onAddWalkIn,
  onBack,
  onValidate,
  onUnvalidate,
}: {
  klass: PendingValidationClass;
  isValidated: boolean;
  remaining: number;
  edits: Record<number, PresenceMark | null>;
  roster: RosterOption[];
  busy?: boolean;
  onMark: (playerId: number, mark: PresenceMark) => void;
  onAddWalkIn: (playerId: number) => void;
  onBack: () => void;
  onValidate: () => void;
  onUnvalidate: () => void;
}) {
  const { t } = useTranslation();
  const banner = validateBanner(remaining, isValidated);
  // PAD-660 rule 8: the attendance inbox is the coach's — their name for each student.
  const displayName = useCoachDisplayName();
  const available = roster.filter(
    (r) => !klass.players.some((p) => p.playerId === r.id)
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("presences.validate.back")}
            onClick={onBack}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="truncate">
            {klass.title}
          </span>
          <ClassWhen klass={klass} />
          <PresentCount players={klass.players} edits={edits} />
        </DialogTitle>
        <DialogDescription>
          {klass.type ? t(`presences.type.${klass.type}`) : null}
        </DialogDescription>
      </DialogHeader>

      {/* Rule 24a (the orchestrator's word, 11 Dec 2026): the "all answered" banner only before validation;
          the shared validateBanner decides it, as on iOS. */}
      {banner && (
        <p
          className={cn(
            "flex items-center gap-2 rounded-lg px-3 py-2 text-sm",
            banner.tone === "undecided"
              ? "bg-yellow-50 text-yellow-900 dark:bg-yellow-950/40 dark:text-yellow-200"
              : "bg-success/10 text-success-strong"
          )}
          data-testid={banner.tone === "undecided" ? "validate-undecided-summary" : "validate-ready-banner"}
        >
          {/* PAD-443 (attendance.validation rule 24): "N jogadores por decidir", with the alert icon,
              in the yellow "needs a decision" hue — never the warning amber "Justificada" uses (PAD-441). */}
          {banner.tone === "undecided" && <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />}
          {t(banner.key, banner.params)}
        </p>
      )}

      <ul className="space-y-2">
        {sortPlayers(klass.players, edits, displayName).map((player) => {
          // PAD-443 (rule 24): a player with no mark yet (rule 5's undecided) stands out — an alert
          // icon, a yellow left edge and a spoken label — until a mark is set. The state buttons
          // keep their own colours; only the row's edge and icon carry the alert.
          const undecided = effectiveMark(player, edits[player.playerId]) === null;
          return (
          <li
            key={player.playerId}
            data-testid={`validate-player-row-${player.playerId}`}
            data-undecided={undecided ? "true" : "false"}
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 transition-colors data-[highlight=true]:bg-primary/10",
              undecided && "border-l-4 border-l-yellow-500"
            )}
          >
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                {undecided && (
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-yellow-600 dark:text-yellow-400"
                    data-testid={`validate-undecided-icon-${player.playerId}`}
                    aria-label={t("presences.validate.needsDecision")}
                    role="img"
                  />
                )}
                <span className="truncate">{displayName(player.playerId, player.name)}</span>
              </span>
              <span className="block text-xs text-muted-foreground">
                {/* PAD-313 rule 20: the same state word the class sheet shows.
                    `response` stays as the rule-6 prefill; rendering it here is
                    how a cancelled student read as "Confirmou presença" on this
                    tab and "not attending" on the class sheet. */}
                {t(attendanceStateLabelKey(attendanceStateOf(player), "coach"))}
                {player.guest ? ` · ${t("presences.guest")}` : ""}
              </span>
            </span>
            <PresenceMarkToggle
              size="md"
              playerName={displayName(player.playerId, player.name)}
              value={effectiveMark(player, edits[player.playerId])}
              onChange={(mark) => onMark(player.playerId, mark)}
            />
          </li>
          );
        })}
      </ul>

      {available.length > 0 && (
        <WalkInSearch
          available={available}
          inClass={inClassOptions(klass, roster)}
          rowTestId={(id) => `validate-player-row-${id}`}
          placeholder={t("presences.validate.lastMinute")}
          onPick={(id) => onAddWalkIn(id)}
        />
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {isValidated && (
          <Button variant="ghost" onClick={onUnvalidate} disabled={busy}>
            {t("presences.validate.undoValidation")}
          </Button>
        )}
        <Button variant="outline" onClick={onBack}>
          {t("presences.validate.back")}
        </Button>
        <Button onClick={onValidate} disabled={remaining > 0 || busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {isValidated
            ? t("presences.validate.saveChanges")
            : t("presences.validate.validateClass")}
        </Button>
      </div>
    </>
  );
}

/** Undecided players first — the coach should see what's blocking them. */
function sortPlayers(
  players: PendingValidationPlayer[],
  edits: Record<number, PresenceMark | null>,
  nameOf: (playerId: number, fallback: string) => string
) {
  return [...players].sort((a, b) => {
    const aDone = effectiveMark(a, edits[a.playerId]) !== null;
    const bDone = effectiveMark(b, edits[b.playerId]) !== null;
    if (aDone !== bDone) return aDone ? 1 : -1;
    // PAD-683: ordered by the name the coach reads (their nickname when it is the main name).
    return nameOf(a.playerId, a.name).localeCompare(nameOf(b.playerId, b.name));
  });
}
