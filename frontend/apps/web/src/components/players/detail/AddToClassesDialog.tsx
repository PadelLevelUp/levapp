import { useEffect, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { format, startOfWeek, endOfWeek, addWeeks, subWeeks, isSameDay, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight, CalendarIcon, Loader2 } from "lucide-react";
import { toast } from "sonner";

import type { CalendarEvent, CoachPlayer } from "@/types";
import { editClass, getClassInstances } from "@/api/classes";
import { checkEligibility } from "@/api/notificationEngine";
import { EligibilityConfirmDialog } from "@/components/calendar/EligibilityConfirmDialog";
import type { EligibilityCheckEntry, SideAskEntry } from "@levelup/types";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { busySameHourClashes, busySameHourLines, canStepBackPickerWeek, resolveText, upcomingPickerClasses, WEEK_STARTS_ON } from "@levelup/config";
import { cn } from "@/lib/utils";
import { dateFnsLocale } from "@/lib/dateLocale";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";

interface AddToClassesDialogProps {
  open: boolean;
  onClose: () => void;
  onSave?: (classInstanceIds: string[]) => void;
  player: CoachPlayer;
}

export function AddToClassesDialog({ open, onClose, onSave, player }: AddToClassesDialogProps) {
  const { t, i18n } = useTranslation();
  const dateLocale = dateFnsLocale(i18n.language);
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), { weekStartsOn: WEEK_STARTS_ON }));
  const [classes, setClasses] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // PAD-150 (eligibility.enforcement rule 7d): this is the other manual-add
  // path, so it asks the same question. One student, many classes — each
  // entry here is a CLASS the student fails the bar for (its title and date
  // stand in for the "name"), one line per failed rule.
  const [ineligibleClasses, setIneligibleClasses] = useState<EligibilityCheckEntry[]>([]);
  // PAD-965 (rule 16): one entry per class whose side for this student has no open place; the
  // entry id is the class index, as for ineligibleClasses.
  const [sideAskClasses, setSideAskClasses] = useState<Array<SideAskEntry & { name: string }>>([]);
  const [pendingTargets, setPendingTargets] = useState<CalendarEvent[] | null>(null);
  // PAD-920 (classes.instance-enrollment rule 15): the classes that refused the add because the
  // student is already in another class at the same hour, each with its lines.
  const [refused, setRefused] = useState<{ id: string; lines: string[] }[]>([]);

  const weekEnd = useMemo(() => endOfWeek(weekStart, { weekStartsOn: WEEK_STARTS_ON }), [weekStart]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      try {
        const from = format(weekStart, "yyyy-MM-dd");
        const to = format(weekEnd, "yyyy-MM-dd");
        const data = await getClassInstances(from, to);
        // players.profile rule 5a (PAD-439): a class that has started is never offered.
        if (!cancelled) setClasses(upcomingPickerClasses(data));
      } catch {
        // PAD-80: a failed fetch used to fall through silently and render the
        // "no classes this week" empty state, which reads as "you have no
        // classes" rather than "we couldn't load them".
        if (!cancelled) {
          setClasses([]);
          toast.error(t("common.somethingWentWrong"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [open, weekStart, weekEnd, t]);

  // Reset selection when dialog opens
  useEffect(() => {
    if (open) setSelectedIds(new Set());
  }, [open]);

  const toggleClass = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    const targets = classes.filter((c) => selectedIds.has(c.id));
    if (targets.length === 0) return;

    // PAD-150: warn (never block) when the bar says no for any target class.
    try {
      const failing: EligibilityCheckEntry[] = [];
      const asks: Array<SideAskEntry & { name: string }> = [];
      for (const [index, cls] of targets.entries()) {
        const { ineligible, sideAsk } = await checkEligibility(
          cls.model,
          String(cls.originalId),
          cls.date,
          [String(player.playerId)]
        );
        const hit = ineligible.find((e) => String(e.playerId) === String(player.playerId));
        const ask = (sideAsk ?? []).find((e) => String(e.playerId) === String(player.playerId));
        if (ask) asks.push({ ...ask, playerId: index, name: `${cls.title} · ${cls.date}` });
        if (hit) failing.push({ playerId: index, name: `${cls.title} · ${cls.date}`, failures: hit.failures });
      }
      if (failing.length > 0 || asks.length > 0) {
        setIneligibleClasses(failing);
        setSideAskClasses(asks);
        setPendingTargets(targets);
        return;
      }
    } catch {
      // Rule 6: the warning is a courtesy, the enrolment is the coach's.
    }
    await proceedSave(targets);
  };

  const proceedSave = async (targets: CalendarEvent[], sides: Record<string, "left" | "right"> = {}) => {
    setSaving(true);

    let successCount = 0;
    let failureCount = 0;
    const refusals: { id: string; lines: string[] }[] = [];
    for (const [index, cls] of targets.entries()) {
      try {
        const side = sides[String(index)];
        await editClass(
          cls,
          side
            ? { addPlayers: [String(player.playerId)], addPlayerSides: { [String(player.playerId)]: side } }
            : { addPlayers: [String(player.playerId)] },
          "single"
        );
        successCount++;
      } catch (err) {
        // A same-hour refusal names the other class; every other failure stays the generic toast.
        const clashes = busySameHourClashes(err);
        if (clashes) refusals.push({ id: cls.id, lines: busySameHourLines(clashes, i18n.language).map((l) => resolveText(t, l)) });
        else failureCount++;
      }
    }

    setSaving(false);
    setRefused(refusals);

    if (successCount > 0) {
      toast.success(t("players.addedToClasses", { name: player.displayName || player.name, count: successCount }));
    }
    if (failureCount > 0) {
      toast.error(t("common.somethingWentWrong"));
    }
    if (successCount > 0) {
      onSave?.(Array.from(selectedIds));
      // The dialog stays open on a refusal so the coach reads which class refused and why.
      if (refusals.length === 0) onClose();
    }
  };

  // Group classes by date
  const classesByDate = useMemo(() => {
    const grouped = new Map<string, CalendarEvent[]>();
    const sorted = [...classes]
      .filter((c) => c.status !== "canceled")
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

    for (const cls of sorted) {
      const existing = grouped.get(cls.date) ?? [];
      existing.push(cls);
      grouped.set(cls.date, existing);
    }
    return grouped;
  }, [classes]);

  const weekDays = useMemo(() => {
    const days: Date[] = [];
    for (let i = 0; i < 7; i++) {
      const day = new Date(weekStart);
      day.setDate(day.getDate() + i);
      days.push(day);
    }
    return days;
  }, [weekStart]);

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      {/* PAD-496: on a phone the picker takes the screen's height (all but a small margin), so
          the list is more than a two-row slit under the title, the week row and the buttons.
          dvh, where the browser has it: `vh` is measured as if a phone browser's toolbars were
          hidden, so a height in vh can reach behind them when they are showing. */}
      <DialogContent
        className="sm:max-w-lg max-h-[85vh] supports-[height:100dvh]:max-h-[calc(100dvh-1rem)] sm:supports-[height:100dvh]:max-h-[85dvh] flex flex-col"
        data-testid="add-to-classes-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-primary" />
            {t("players.addToClassesTitle", { name: player.displayName || player.name })}
          </DialogTitle>
          {/* PAD-496: at phone width the line gives its row to the list. Still read by a screen reader. */}
          <DialogDescription className="sr-only sm:not-sr-only">
            {t("players.addToClassesDescription")}
          </DialogDescription>
        </DialogHeader>

        {/* Week navigation */}
        <div className="flex items-center justify-between py-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t("calendar.toolbar.previousWeek")}
            data-testid="add-to-classes-prev-week"
            // Rule 5b (PAD-439): the picker never goes back past the current week.
            disabled={!canStepBackPickerWeek(weekStart)}
            onClick={() => setWeekStart((w) => subWeeks(w, 1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm font-medium">
            {format(weekStart, "d MMM", { locale: dateLocale })} – {format(weekEnd, "d MMM yyyy", { locale: dateLocale })}
          </span>
          <Button
            variant="outline"
            size="icon"
            aria-label={t("calendar.toolbar.nextWeek")}
            data-testid="add-to-classes-next-week"
            onClick={() => setWeekStart((w) => addWeeks(w, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        {/* Class list */}
        {/* PAD-439: a native scroller, not Radix ScrollArea. Inside the Dialog's scroll lock the
            wheel/trackpad did not reach ScrollArea's viewport, so a long week could not be scrolled
            (programmatic scrolling still worked, which is how it passed unnoticed).
            overscroll-contain: reaching the end of the list does not chain the scroll to the
            page behind the dialog. */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-6 px-6" data-testid="add-to-classes-list">
          {loading ? (
            <div className="space-y-3 py-2">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : classes.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8" data-testid="add-to-classes-empty">
              {t("players.noClassesThisWeek")}
            </p>
          ) : (
            <div className="space-y-4 py-2">
              {weekDays.map((day) => {
                const dateStr = format(day, "yyyy-MM-dd");
                const dayClasses = classesByDate.get(dateStr);
                if (!dayClasses || dayClasses.length === 0) return null;

                return (
                  <div key={dateStr}>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                      {format(day, "EEEE, d MMM", { locale: dateLocale })}
                    </p>
                    <div className="space-y-2">
                      {dayClasses.map((cls) => {
                        const isSelected = selectedIds.has(cls.id);
                        const isFull =
                          cls.maxPlayers != null &&
                          (cls.participantCount ?? 0) >= cls.maxPlayers;

                        return (
                          <button
                            key={cls.id}
                            type="button"
                            data-testid={`add-to-classes-class-${cls.id}`}
                            disabled={isFull}
                            onClick={() => toggleClass(cls.id)}
                            className={cn(
                              "w-full flex items-center gap-3 rounded-lg border p-3 text-left transition-colors",
                              isSelected && !isFull
                                ? "border-primary bg-primary/5"
                                : "border-border hover:bg-accent/50",
                              isFull && "opacity-50 cursor-not-allowed"
                            )}
                          >
                            <div
                              className="w-1 self-stretch rounded-full shrink-0"
                              style={{ backgroundColor: cls.color ?? "hsl(var(--primary))" }}
                            />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium truncate">
                                {cls.title || t("players.unnamedClass")}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {cls.startTime} – {cls.endTime}
                                {cls.maxPlayers != null && (
                                  <span className="ml-2">
                                    {t("players.classParticipants", { n: cls.participantCount ?? 0, max: cls.maxPlayers })}
                                  </span>
                                )}
                              </p>
                            </div>
                            {isFull ? (
                              <Badge variant="secondary" className="text-xs shrink-0">
                                {t("players.classFull")}
                              </Badge>
                            ) : (
                              <Checkbox
                                checked={isSelected}
                                disabled={isFull}
                                className="shrink-0 pointer-events-none"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {refused.length > 0 && (
          <div data-testid="add-to-classes-busy-same-hour" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 space-y-1">
            {refused.map((r) => (
              <div key={r.id} data-testid={`add-to-classes-busy-same-hour-${r.id}`}>
                {r.lines.map((line, i) => (
                  <p key={i} data-testid={`add-to-classes-busy-same-hour-line-${r.id}-${i}`} className="text-xs text-destructive">
                    {line}
                  </p>
                ))}
              </div>
            ))}
          </div>
        )}

        <DialogFooter className="pt-2" data-testid="add-to-classes-footer">
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={handleSave} disabled={selectedIds.size === 0 || saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t("players.addToSelectedClasses", { count: selectedIds.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
      <EligibilityConfirmDialog
        open={pendingTargets !== null}
        ineligible={ineligibleClasses}
        sideAsk={sideAskClasses}
        onCancel={() => {
          setPendingTargets(null);
          setIneligibleClasses([]);
          setSideAskClasses([]);
        }}
        onConfirm={(sides) => {
          const parked = pendingTargets;
          setPendingTargets(null);
          setIneligibleClasses([]);
          setSideAskClasses([]);
          if (parked) void proceedSave(parked, sides);
        }}
      />
    </>
  
  );
}
