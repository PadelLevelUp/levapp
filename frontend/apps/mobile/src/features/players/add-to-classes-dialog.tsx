import { Ionicons } from "@expo/vector-icons";
import {
  busySameHourClashes,
  busySameHourLines,
  canStepBackPickerWeek,
  lightTheme,
  upcomingPickerClasses,
  WEEK_STARTS_ON,
  type I18nText,
} from "@levelup/config";
import type { CalendarEvent } from "@levelup/types";
import { useQueryClient } from "@tanstack/react-query";
import {
  addDays,
  addWeeks,
  endOfWeek,
  format,
  startOfWeek,
  subWeeks,
} from "date-fns";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, View } from "react-native";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { notificationEngineApi } from "@levelup/api";
import { useEditClass } from "@/features/calendar/hooks";
import { EligibilityConfirmDialog } from "@/features/calendar/eligibility-confirm-dialog";
import type { EligibilityCheckEntry, SideAskEntry } from "@levelup/types";
import {
  UnavailableStudentDialog,
  type BlockedStudentLike,
} from "@/features/calendar/unavailable-student-dialog";
import { useDateLocale } from "@/lib/date-locale";
import { cn } from "@/lib/utils";
import { useClassInstancesForWeek } from "./hooks";

interface AddToClassesDialogProps {
  open: boolean;
  onClose: () => void;
  playerId: string;
  playerName: string | null;
}

/**
 * Mobile port of web's AddToClassesDialog.tsx — with the save wired for
 * real (see the web fix in the same PR: web's onSave only used to fire a
 * toast, never called the API). Adding a participant from outside
 * class-detail context works the same way ClassDetailSheet's participant
 * edits do: POST /app/edit_class with `updates.addPlayers` and
 * `scope: "single"` (padel_app/services/lesson_service.py
 * edit_lesson_instance_helper / create_lesson_instance_helper both apply
 * `add_player_ids` unconditionally — no existing participant list needs to
 * be round-tripped first).
 */
export function AddToClassesDialog({
  open,
  onClose,
  playerId,
  playerName,
}: AddToClassesDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = useDateLocale();
  const queryClient = useQueryClient();
  const editClass = useEditClass();
  const [blockedStudents, setBlockedStudents] = React.useState<
    BlockedStudentLike[]
  >([]);
  const [unavailableAcknowledged, setUnavailableAcknowledged] =
    React.useState(false);
  // PAD-150 (eligibility.enforcement rule 7d): the other manual-add path asks
  // the same question. One student, many classes — each entry is a CLASS the
  // student fails the bar for (title · date as the "name"), one line per rule.
  const [ineligibleClasses, setIneligibleClasses] = React.useState<EligibilityCheckEntry[]>([]);
  // PAD-965 (rule 16): one entry per class whose side for this student has no open place; the
  // entry id is the class index, as for ineligibleClasses.
  const [sideAskClasses, setSideAskClasses] = React.useState<Array<SideAskEntry & { name: string }>>([]);
  const [pendingTargets, setPendingTargets] = React.useState<typeof classes | null>(null);

  const [weekStart, setWeekStart] = React.useState(() =>
    startOfWeek(new Date(), { weekStartsOn: WEEK_STARTS_ON })
  );
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(
    new Set()
  );
  const [saving, setSaving] = React.useState(false);
  // PAD-920 (classes.instance-enrollment rule 15): the classes the last save could not add the
  // student to because they are already going elsewhere at that hour, each with its clash lines.
  const [refused, setRefused] = React.useState<{ id: string; title: string; lines: I18nText[] }[]>([]);

  const weekEnd = React.useMemo(
    () => endOfWeek(weekStart, { weekStartsOn: WEEK_STARTS_ON }),
    [weekStart]
  );
  const from = format(weekStart, "yyyy-MM-dd");
  const to = format(weekEnd, "yyyy-MM-dd");

  const { data, isPending } = useClassInstancesForWeek(from, to, open);
  // players.profile rule 5a (PAD-439): a class that has started is never offered.
  const classes = React.useMemo(() => upcomingPickerClasses(data ?? []), [data]);
  const canStepBack = canStepBackPickerWeek(weekStart);

  React.useEffect(() => {
    if (!open) return;
    setWeekStart(startOfWeek(new Date(), { weekStartsOn: WEEK_STARTS_ON }));
    setSelectedIds(new Set());
    // PAD-159: a fresh dialog session re-checks availability, so a previous
    // "proceed anyway" never silently carries over to a different selection.
    setBlockedStudents([]);
    setUnavailableAcknowledged(false);
    setRefused([]);
  }, [open]);

  const weekDays = React.useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart]
  );

  const classesByDate = React.useMemo(() => {
    const grouped = new Map<string, CalendarEvent[]>();
    const sorted = [...classes]
      .filter((c) => c.status !== "canceled")
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime)
      );
    for (const cls of sorted) {
      const existing = grouped.get(cls.date) ?? [];
      existing.push(cls);
      grouped.set(cls.date, existing);
    }
    return grouped;
  }, [classes]);

  const toggleClass = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleClose = () => {
    if (saving) return;
    onClose();
  };

  const handleSave = async () => {
    const targets = classes.filter((c) => selectedIds.has(c.id));
    if (targets.length === 0) return;

    // PAD-159 / PAD-107: warn before putting this player into a slot they
    // marked unavailable. Web raises this while picking students during class
    // CREATION; iOS has no player picker there, so the equivalent moment is
    // here — the one place iOS attaches a player to a slot.
    //
    // Non-blocking, like web: enrolment is the coach's call, they are just
    // told no notification will reach the player for that slot. A failed
    // lookup must never stop a coach booking — the backend send-time block is
    // the real guarantee.
    if (!unavailableAcknowledged) {
      try {
        const results = await Promise.all(
          targets.map((cls) =>
            notificationEngineApi.checkAvailabilityConflicts(
              cls.date,
              cls.startTime,
              cls.endTime,
              [playerId]
            )
          )
        );
        // One player, up to N slots: dedupe so the dialog names them once.
        const blocked = results.flat();
        if (blocked.length > 0) {
          setBlockedStudents([blocked[0]]);
          return;
        }
      } catch {
        // Ignored on purpose — see above.
      }
    }

    // PAD-150: warn (never block) when the bar says no for any target class.
    try {
      const failing: EligibilityCheckEntry[] = [];
      const asks: Array<SideAskEntry & { name: string }> = [];
      for (const [index, cls] of targets.entries()) {
        const { ineligible, sideAsk } = await notificationEngineApi.checkEligibility(
          cls.model,
          String(cls.originalId),
          cls.date,
          [playerId]
        );
        const hit = ineligible.find((e) => String(e.playerId) === String(playerId));
        const ask = (sideAsk ?? []).find((e) => String(e.playerId) === String(playerId));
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

  const proceedSave = async (targets: typeof classes, sides: Record<string, "left" | "right"> = {}) => {
    setBlockedStudents([]);
    setRefused([]);
    setSaving(true);

    let successCount = 0;
    let failureCount = 0;
    const refusedNow: { id: string; title: string; lines: I18nText[] }[] = [];
    for (const [index, cls] of targets.entries()) {
      try {
        const side = sides[String(index)];
        await editClass.mutateAsync({
          event: cls,
          updates: side
            ? { addPlayers: [playerId], addPlayerSides: { [String(playerId)]: side } }
            : { addPlayers: [playerId] },
          scope: "single",
        });
        successCount++;
      } catch (err) {
        // PAD-920 (classes.instance-enrollment rule 15): one class refusing at the same hour never
        // stops the others; it is listed with its clash lines, not counted as a generic failure.
        const clashes = busySameHourClashes(err);
        if (clashes) {
          refusedNow.push({
            id: cls.id,
            title: cls.title || t("players.unnamedClass"),
            lines: busySameHourLines(clashes, i18n.language),
          });
        } else {
          failureCount++;
        }
      }
    }
    // The saved classes leave the selection; the refused ones stay, with their lines shown.
    if (refusedNow.length > 0) {
      setRefused(refusedNow);
      setSelectedIds(new Set(refusedNow.map((r) => r.id)));
    }

    // useEditClass's own invalidation doesn't cover this dialog's week query.
    void queryClient.invalidateQueries({ queryKey: ["class-instances-week"] });

    setSaving(false);

    if (successCount > 0) {
      toast.success(
        t("players.addedToClasses", {
          name: playerName ?? t("players.defaultPlayerName"),
          count: successCount,
        })
      );
    }
    if (failureCount > 0) {
      toast.error(t("common.somethingWentWrong"));
    }
    // A refused class keeps the dialog open: its lines are listed above the footer.
    if (successCount > 0 && refusedNow.length === 0) {
      onClose();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent testID="add-to-classes-dialog">
        <DialogHeader>
          <DialogTitle>
            {t("players.addToClassesTitle", {
              name: playerName ?? t("players.defaultPlayerName"),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("players.addToClassesDescription")}
          </DialogDescription>
        </DialogHeader>

        <View className="flex-row items-center justify-between py-1">
          <Pressable
            testID="add-to-classes-week-prev"
            accessibilityLabel={t("calendar.toolbar.previousWeek")}
            role="button"
            // Rule 5b (PAD-439): the picker never goes back past the current week.
            disabled={!canStepBack}
            accessibilityState={{ disabled: !canStepBack }}
            onPress={() => setWeekStart((w) => subWeeks(w, 1))}
            style={{ opacity: canStepBack ? 1 : 0.35 }}
            className="h-9 w-9 items-center justify-center rounded-md active:bg-accent"
          >
            <Ionicons
              name="chevron-back"
              size={18}
              color={lightTheme.foreground}
            />
          </Pressable>
          <Text className="text-sm font-medium">
            {format(weekStart, "d MMM", { locale })} –{" "}
            {format(weekEnd, "d MMM yyyy", { locale })}
          </Text>
          <Pressable
            testID="add-to-classes-week-next"
            accessibilityLabel={t("calendar.toolbar.nextWeek")}
            role="button"
            onPress={() => setWeekStart((w) => addWeeks(w, 1))}
            className="h-9 w-9 items-center justify-center rounded-md active:bg-accent"
          >
            <Ionicons
              name="chevron-forward"
              size={18}
              color={lightTheme.foreground}
            />
          </Pressable>
        </View>

        {/* PAD-496: no fixed height. The dialog is bound to the window (ui/dialog.tsx); the list
            takes what its rows need and shrinks, never the header or the footer. flexGrow 0:
            a ScrollView grows by default, which would stretch a short list to full height. */}
        <ScrollView testID="add-to-classes-list"
          style={{ flexGrow: 0, flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
        >
          {isPending ? (
            <View className="gap-3 py-2">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
            </View>
          ) : classes.length === 0 ? (
            <Text className="py-8 text-center text-sm text-muted-foreground">
              {t("players.noClassesThisWeek")}
            </Text>
          ) : (
            <View className="gap-4 py-2">
              {weekDays.map((day) => {
                const dateStr = format(day, "yyyy-MM-dd");
                const dayClasses = classesByDate.get(dateStr);
                if (!dayClasses || dayClasses.length === 0) return null;

                return (
                  <View key={dateStr} className="gap-2">
                    <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {format(day, "EEEE, d MMM", { locale })}
                    </Text>
                    <View className="gap-2">
                      {dayClasses.map((cls) => {
                        const isSelected = selectedIds.has(cls.id);
                        const isFull =
                          cls.maxPlayers != null &&
                          (cls.participantCount ?? 0) >= cls.maxPlayers;

                        return (
                          <Pressable
                            key={cls.id}
                            testID={`add-to-classes-class-${cls.id}`}
                            accessibilityLabel={cls.title || t("players.unnamedClass")}
                            role="button"
                            disabled={isFull}
                            onPress={() => toggleClass(cls.id)}
                            className={cn(
                              "flex-row items-center gap-3 rounded-lg border p-3",
                              isSelected && !isFull
                                ? "border-primary bg-primary/5"
                                : "border-border active:bg-accent",
                              isFull && "opacity-50"
                            )}
                          >
                            <View
                              className="h-10 w-1 rounded-full"
                              style={{
                                backgroundColor: cls.color ?? lightTheme.primary,
                              }}
                            />
                            <View className="min-w-0 flex-1">
                              <Text
                                className="text-sm font-medium"
                                numberOfLines={1}
                              >
                                {cls.title || t("players.unnamedClass")}
                              </Text>
                              <Text className="text-xs text-muted-foreground">
                                {cls.startTime} – {cls.endTime}
                                {cls.maxPlayers != null
                                  ? `  ${t("players.classParticipants", {
                                      n: cls.participantCount ?? 0,
                                      max: cls.maxPlayers,
                                    })}`
                                  : ""}
                              </Text>
                            </View>
                            {isFull ? (
                              <Badge variant="outline">
                                <Text className="text-xs">
                                  {t("players.classFull")}
                                </Text>
                              </Badge>
                            ) : (
                              <Ionicons
                                name={
                                  isSelected
                                    ? "checkmark-circle"
                                    : "ellipse-outline"
                                }
                                size={22}
                                color={
                                  isSelected
                                    ? lightTheme.primary
                                    : lightTheme.mutedForeground
                                }
                              />
                            )}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>

        {refused.length > 0 ? (
          <View testID="add-to-classes-busy-same-hour" className="gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
            {refused.map((r) => (
              <View key={r.id} testID={`add-to-classes-busy-same-hour-${r.id}`} className="gap-1">
                <Text className="text-sm font-medium">{r.title}</Text>
                {r.lines.map((line, i) => (
                  <Text key={i} testID={`add-to-classes-busy-same-hour-line-${r.id}-${i}`} className="text-xs text-destructive">
                    {t(line.key, line.params)}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ) : null}

        <DialogFooter className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1"
            accessibilityLabel={t("players.cancelAddToClassesAria")}
            onPress={handleClose}
            disabled={saving}
          >
            <Text>{t("common.cancel")}</Text>
          </Button>
          <Button
            testID="add-to-classes-save"
            accessibilityLabel={t("players.addToSelectedClassesAria")}
            className="flex-1"
            disabled={selectedIds.size === 0 || saving}
            onPress={() => void handleSave()}
          >
            {saving ? (
              <Spinner size="small" color={lightTheme.primaryForeground} />
            ) : null}
            <Text>
              {t("players.addToSelectedClasses", { count: selectedIds.size })}
            </Text>
          </Button>
        </DialogFooter>
      </DialogContent>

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
      <UnavailableStudentDialog
        open={blockedStudents.length > 0}
        students={blockedStudents}
        onCancel={() => setBlockedStudents([])}
        onConfirm={() => {
          // Acknowledged once per dialog session, so re-saving does not
          // re-prompt for the same slots — mirrors web's
          // `unavailableAcknowledged` flag.
          setUnavailableAcknowledged(true);
          setBlockedStudents([]);
          void proceedSave(classes.filter((c) => selectedIds.has(c.id)));
        }}
      />
    </Dialog>
  );
}
