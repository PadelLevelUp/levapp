import { Ionicons } from "@expo/vector-icons";
import { courtsApi, invitationsApi, seasonsApi } from "@levelup/api";
import * as classesApi from "@levelup/api/src/resources/classes";
import * as notificationEngineApi from "@levelup/api/src/resources/notificationEngine";
import {
  CLASS_COLOR_SWATCHES,
  clubTodayISO,
  countPassesSeasonEnd,
  findOverlappingEvent,
  lightTheme,
  recurrenceEndPayload,
  seasonOccurrenceContaining,
  type RecurrenceEndMode,
} from "@levelup/config";
import { useCalendarEvents, useCoachLevels } from "@levelup/hooks";
import { classFormSchema } from "@levelup/validation";
import { useQuery } from "@tanstack/react-query";
import { addMonths, format } from "date-fns";
import { router, useLocalSearchParams } from "expo-router";
import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { useAuth } from "@/auth/AuthContext";
import { Screen } from "@/components/screen";
import { Button } from "@/components/ui/button";
import { DatePickerInput } from "@/components/ui/date-picker-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  type Option,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { RecurrenceEndChoice } from "@/features/calendar/recurrence-end-choice";
import { TimePickerInput } from "@/components/ui/time-picker-input";
import { endFromUsualLength, usualClassMinutes, WEEKDAYS_FROM_WEEK_START } from "@levelup/config";
import { cn } from "@/lib/utils";
import { useAddClass } from "@/features/calendar/hooks";
import { OverlapConfirmDialog } from "@/features/calendar/overlap-confirm-dialog";
import { PlayerSelector } from "@/features/calendar/player-selector";
import { togglePlayerId } from "@/features/calendar/player-selector-logic";
import { createClassCreateFlow } from "@/features/calendar/class-save-flow";
import {
  UnavailableStudentDialog,
  type BlockedStudentLike,
} from "@/features/calendar/unavailable-student-dialog";
import { useCoachPlayers } from "@/features/players/hooks";
import { keyboardAvoidingBehavior } from "@/lib/keyboard-avoiding";
import { useFormContentBottomPadding } from "@/lib/bottom-inset";

// PAD-246: one shared palette for every picker — calendar.mobile-views rule 6.
const COLORS: readonly string[] = CLASS_COLOR_SWATCHES;

// Week-start-first (Sunday, calendar.view rule 5a / PAD-682), matching the web AddClassSheet. Initials and day names come
// from availability.dayInitials.<n> / availability.days.<n>, keyed by getDay().
const DAYS_OF_WEEK = WEEKDAYS_FROM_WEEK_START;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const TYPE_OPTIONS = [
  { value: "academy", labelKey: "calendar.addClass.typeAcademy" },
  { value: "private", labelKey: "calendar.addClass.typePrivate" },
] as const;

/**
 * PAD-170 C7: the one backend rejection this screen explains in place rather
 * than as a generic "creation failed". Same constant web's `AddClassSheet`
 * exports; `calendar.seasons` rule 8 is where the code comes from.
 */
const NO_SEASON_COVERS_DATE = "no_season_covers_date";

type FieldErrors = Partial<
  Record<"name" | "date" | "startTime" | "endTime" | "maxPlayers" | "days" | "endDate" | "count", string>
>;

/** `start` + `minutes`, clamped to 23:59 — a clone's end from its length (classes.clone rule 5). */
function addMinutesClamped(start: string, minutes: number): string {
  const [h, m] = start.split(":").map(Number);
  const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export default function NewClassScreen() {
  const { t } = useTranslation();
  // mobile.android-runtime rule 12 (PAD-730): the save button ends clear of Android's navigation bar.
  const formBottom = useFormContentBottomPadding();
  const params = useLocalSearchParams<{ date?: string; cloneModel?: string; cloneId?: string; cloneDate?: string }>();
  const { user } = useAuth();
  const { data: levels } = useCoachLevels();
  const addClass = useAddClass();

  const initialDate =
    typeof params.date === "string" && DATE_RE.test(params.date)
      ? params.date
      : clubTodayISO(); // B-060: the club's date

  const [name, setName] = React.useState("");
  // Stable value in state, translated label derived — otherwise the trigger
  // keeps showing the language that was active when it was picked.
  const [classTypeValue, setClassTypeValue] = React.useState<string>("academy");
  const typeOptions = React.useMemo(
    () => TYPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) })),
    [t]
  );
  const classType: Option =
    typeOptions.find((o) => o.value === classTypeValue) ?? typeOptions[0];
  const [date, setDate] = React.useState(initialDate);
  const [startTime, setStartTime] = React.useState("09:00");
  const [endTime, setEndTime] = React.useState("10:30");
  const [maxPlayers, setMaxPlayers] = React.useState("4");
  // classes.clone (PAD-524): opened as a clone of an existing class. The server derives the
  // prefill (rule 1); the start is left to the coach (rule 5) and Create waits for it.
  const cloneRef =
    typeof params.cloneModel === "string" && typeof params.cloneId === "string" && typeof params.cloneDate === "string"
      ? { model: params.cloneModel, originalId: params.cloneId, date: params.cloneDate }
      : null;
  const cloneQuery = useQuery({
    queryKey: ["class-clone-template", cloneRef?.model, cloneRef?.originalId, cloneRef?.date],
    queryFn: () => classesApi.getCloneTemplate(cloneRef!),
    enabled: cloneRef !== null,
    staleTime: Infinity,
  });
  const clone = cloneQuery.data ?? null;
  const [cloneDuration, setCloneDuration] = React.useState<number | null>(null);
  const [color, setColor] = React.useState(COLORS[0]);
  const [levelOption, setLevelOption] = React.useState<Option>(undefined);
  // clubs.courts rule 7 (PAD-194): the coach's current club's courts.
  const [courtOption, setCourtOption] = React.useState<Option>(undefined);
  const { data: clubCourts } = useQuery({
    queryKey: ["current-club-courts"],
    queryFn: async () => {
      const club = await invitationsApi.getCoachClub();
      return club ? courtsApi.listCourts(club.id) : [];
    },
  });
  const [isRecurring, setIsRecurring] = React.useState(false);
  // classes.create rule 6b (PAD-793, B-709; owner, 2026-10-29): off unless the coach turns it on,
  // and the switch is always shown so the coach chooses, as on web.
  const [notificationsEnabled, setNotificationsEnabled] = React.useState(false);
  const [selectedDays, setSelectedDays] = React.useState<number[]>([]);
  const [endDate, setEndDate] = React.useState("");
  // PAD-170 C7: "recurs until season end" replaces the manual end date with the
  // covering season's end date, snapshotted server-side (`calendar.seasons`
  // rule 8).
  // classes.create rule 9 (PAD-463): a series ends on a date, after N classes, or at the season end.
  const [endMode, setEndMode] = React.useState<RecurrenceEndMode>("date");
  const [endCountText, setEndCountText] = React.useState("");
  const recursUntilSeasonEnd = endMode === "season";
  const [errors, setErrors] = React.useState<FieldErrors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [overlapOpen, setOverlapOpen] = React.useState(false);
  // classes.create rule 10 (PAD-474): the students chosen for the class.
  const { data: coachPlayers, isPending: coachPlayersLoading } = useCoachPlayers();
  const [selectedPlayers, setSelectedPlayers] = React.useState<string[]>([]);
  // PAD-107 (calendar.student-blockers rule 9), as web's AddClassSheet: chosen
  // students who marked this slot unavailable, and whether the coach already
  // confirmed booking them anyway.
  const [unavailableStudents, setUnavailableStudents] = React.useState<BlockedStudentLike[]>([]);
  const [unavailableAcknowledged, setUnavailableAcknowledged] = React.useState(false);
  // A confirmation only covers the slot and roster it was given for.
  React.useEffect(() => {
    setUnavailableAcknowledged(false);
  }, [date, startTime, endTime, selectedPlayers]);
  // Set when the backend rejected the create for a reason the coach can fix
  // here. The screen stays put and explains it beside the toggle instead of
  // navigating back over a class that was never created.
  const [rejection, setRejection] = React.useState<string | null>(null);

  // PAD-159: the overlap warning needs the day's existing events. Fetching the
  // single day (not the week) keeps this to what the check actually reads —
  // findOverlappingEvent compares day keys and ignores anything else.
  const { data: dayEvents } = useCalendarEvents(
    `${date}T00:00:00`,
    `${date}T23:59:59`
  );
  // PAD-559: the coach's usual class length, from the day's classes (what this screen loads).
  const usualMinutes = React.useMemo(() => usualClassMinutes(dayEvents ?? []), [dayEvents]);

  // PAD-170 C7: the coach's seasons, so the screen can warn BEFORE submitting
  // that no season covers this date. Web only learns that from the backend's
  // rejection; asking here costs one cached request and turns a failed create
  // into a hint next to the toggle that caused it.
  const { data: season } = useQuery({
    queryKey: ["season"],
    queryFn: seasonsApi.getSeason,
  });

  // A hint, never a gate: the phone's copy of the definition can be stale and
  // the backend stays the authority (`calendar.seasons` rule 9 fails closed
  // either way). `season === null` is "no definition": warn too.
  const coveringOccurrence = seasonOccurrenceContaining(date, season);

  // classes.create rule 9: the chosen end as a payload (shared with web), the last class of a
  // count, and the note when that last class falls after the season's end (never a cap).
  const endChoice = recurrenceEndPayload({
    mode: endMode,
    startDate: date,
    calendarDays: selectedDays,
    endDate,
    count: endCountText.trim() === "" ? null : Number(endCountText),
  });
  const countLastDate = endMode === "count" && endChoice.ok ? endChoice.endDate : null;
  const countPastSeason = countLastDate ? countPassesSeasonEnd(date, countLastDate, season) : null;
  const showNoSeasonWarning =
    isRecurring &&
    recursUntilSeasonEnd &&
    (rejection === NO_SEASON_COVERS_DATE ||
      (season !== undefined && coveringOccurrence == null));

  // When recurring turns on, pre-select the weekday of the chosen date (web parity).
  React.useEffect(() => {
    if (!isRecurring || !DATE_RE.test(date)) return;
    const weekday = new Date(`${date}T00:00:00`).getDay();
    setSelectedDays((prev) => (prev.includes(weekday) ? prev : [weekday, ...prev]));
  }, [isRecurring, date]);

  const toggleDay = (day: number) => {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
    setErrors((prev) => ({ ...prev, days: undefined }));
  };

  const validate = (): boolean => {
    const next: FieldErrors = {};

    // PAD-390: a class needs a name — the server refuses an empty one (400 ["title"]).
    if (!name.trim()) next.name = t("classDetail.new.nameRequired");
    if (!DATE_RE.test(date)) next.date = t("ui.validation.useDateFormat");
    if (!TIME_RE.test(startTime))
      next.startTime = t("ui.validation.useTimeFormat");
    if (!TIME_RE.test(endTime)) next.endTime = t("ui.validation.useTimeFormat");
    if (!next.startTime && !next.endTime && endTime <= startTime) {
      next.endTime = t("classDetail.new.mustBeAfterStart");
    }
    const max = Number(maxPlayers);
    if (!Number.isInteger(max) || max < 1)
      next.maxPlayers = t("classDetail.new.minimumOnePlayer");
    if (isRecurring && endMode === "date" && endDate && !DATE_RE.test(endDate)) {
      next.endDate = t("ui.validation.useDateFormat");
    }
    if (isRecurring && endMode === "count" && !endChoice.ok) {
      next.count = t("calendar.addClass.endCountInvalid");
    }

    // Shared schema: date required; recurring needs days + end date.
    const result = classFormSchema.safeParse({
      date: DATE_RE.test(date) ? date : "",
      isRecurring,
      daysOfWeek: selectedDays,
      // The resolved end: a typed date, or the Nth class's date for a count.
      endDate: (endChoice.ok ? endChoice.endDate : null) ?? (endMode === "date" ? endDate || null : null),
    });
    if (!result.success) {
      for (const issue of result.error.errors) {
        const field = issue.path[0];
        if (field === "date" && !next.date)
          next.date = t("classDetail.new.dateRequired");
        if (field === "daysOfWeek") next.days = t("classDetail.new.pickAtLeastOneDay");
        // PAD-170 C7: "recurs until season end" IS the end date — the season's
        // own, resolved server-side — so the shared schema's end-date
        // requirement does not apply while the toggle is on. Web makes the same
        // exception (`isRecurring && !recursUntilSeasonEnd && !endDate`).
        if (field === "endDate" && !next.endDate && endMode === "date")
          next.endDate = t("classDetail.new.endDateRequired");
      }
    }

    setErrors(next);
    return Object.values(next).every((value) => !value);
  };

  // classes.create rule 10 (PAD-474): the save sequence lives in
  // classes.clone (PAD-524): fill the form once from the server's template — the start empty,
  // the end set from the original's length when the coach picks the start.
  const clonedRef = React.useRef(false);
  React.useEffect(() => {
    if (!clone || clonedRef.current) return;
    clonedRef.current = true;
    setName(clone.name);
    setClassTypeValue(clone.classType);
    setDate(clone.date);
    setStartTime("");
    setEndTime("");
    setCloneDuration(clone.durationMinutes);
    setMaxPlayers(String(clone.maxPlayers));
    if (clone.color) setColor(clone.color);
    setSelectedPlayers(clone.playerIds);
    setIsRecurring(clone.isRecurring);
    setSelectedDays(clone.recurrenceRule?.daysOfWeek ?? []);
    setNotificationsEnabled(clone.notificationsEnabled);
    setEndMode(clone.recursUntilSeasonEnd ? "season" : "date");
    setEndDate(clone.endDate ?? "");
  }, [clone]);
  React.useEffect(() => {
    if (!clone?.levelId || !levels) return;
    const level = levels.find((l) => String(l.id) === clone.levelId);
    if (level) setLevelOption({ value: String(level.id), label: level.label || level.code });
  }, [clone, levels]);
  React.useEffect(() => {
    if (clone?.courtId == null || !clubCourts) return;
    const court = clubCourts.find((c) => c.id === clone.courtId);
    if (court) setCourtOption({ value: String(court.id), label: court.name });
  }, [clone, clubCourts]);

  // createClassCreateFlow — the overlap warning (PAD-159), then the
  // unavailable-student warning (PAD-107), then save, as web's AddClassSheet.
  // This screen validates, answers the flow's questions, and saves only when
  // the flow calls `save`.
  const saveFlow = createClassCreateFlow({
    // For a recurring class only the first occurrence is checked, as on web.
    hasConflict: () =>
      Boolean(findOverlappingEvent({ date, startTime, endTime }, dayEvents ?? [])),
    slot: () => (date && startTime && endTime ? { date, startTime, endTime } : null),
    playerIds: () => selectedPlayers,
    acknowledged: () => unavailableAcknowledged,
    api: notificationEngineApi,
    ui: {
      askOverlap: () => setOverlapOpen(true),
      askUnavailable: (students) => setUnavailableStudents(students),
      acknowledgeUnavailable: () => setUnavailableAcknowledged(true),
    },
    save: async () => {
      setOverlapOpen(false);
      setUnavailableStudents([]);

      const computedEndDate = isRecurring
        ? (endChoice.ok ? endChoice.endDate : null) ??
          (endMode === "season" ? null : format(addMonths(new Date(`${date}T00:00:00`), 1), "yyyy-MM-dd"))
        : null;

      const data = {
        coachId: user?.coachId ?? "1",
        classType: (classType?.value ?? "academy") as string,
        isRecurring,
        name,
        date,
        startTime,
        endTime,
        maxPlayers: Number(maxPlayers),
        color,
        levelId: levelOption?.value || null,
        courtId: courtOption?.value ? Number(courtOption.value) : null,
        playerIds: selectedPlayers,
        notificationsEnabled,
        // classes.clone rule 4 (PAD-524): the original series' own engine overrides travel with it.
        ...(clone
          ? { eligibilityRules: clone.eligibilityRules, openSpotsVisible: clone.openSpotsVisible, autoInvites: clone.autoInvites }
          : {}),
        recurrenceRule: isRecurring
          ? { frequency: "weekly", daysOfWeek: selectedDays }
          : null,
        // PAD-170 C7, matching web's payload: the flag only travels for a
        // recurring class, and it replaces the end date rather than joining it —
        // sending both would let a manual date silently win over the season.
        recursUntilSeasonEnd: isRecurring ? recursUntilSeasonEnd : false,
        endDate: recursUntilSeasonEnd ? null : computedEndDate,
      };

      try {
        await addClass.mutateAsync(data);
        router.back();
      } catch (err) {
        // PAD-170 C7: a rejection the coach can fix on this screen keeps them on
        // it, with every field intact, and is explained beside the toggle that
        // caused it. Navigating back over a class that was never created is how
        // the failure went unnoticed.
        const code = (err as { response?: { data?: { code?: string } } })?.response
          ?.data?.code;
        if (code === NO_SEASON_COVERS_DATE) {
          setRejection(NO_SEASON_COVERS_DATE);
          return;
        }
        setFormError(t("classDetail.new.createFailed"));
      }
    },
  });

  const handleSave = async () => {
    setFormError(null);
    setRejection(null);
    if (!validate()) return;
    await saveFlow.start();
  };

  return (
    <Screen edges={["top"]} testID="class-new">
      {/* Header */}
      <View className="flex-row items-center gap-2 border-b border-border px-2 py-2">
        <Pressable
          testID="class-new-back"
          accessibilityLabel={t("common.back")}
          role="button"
          onPress={() => router.back()}
          className="h-10 w-10 items-center justify-center rounded-md active:bg-accent"
        >
          <Ionicons name="chevron-back" size={22} color={lightTheme.foreground} />
        </Pressable>
        <Text role="heading" aria-level={1} className="flex-1 text-lg font-bold">
          {t("classDetail.new.title")}
        </Text>
      </View>

      <KeyboardAvoidingView
        className="flex-1"
        behavior={keyboardAvoidingBehavior()}
      >
        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-4 p-4 pb-12"
          contentContainerStyle={{ paddingBottom: formBottom }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {/* Name */}
          <View className="gap-1.5">
            <Label>{t("calendar.addClass.name")}</Label>
            <Input
              testID="class-name"
              accessibilityLabel={t("classDetail.classNameAria")}
              placeholder={
                classTypeValue === "private"
                  ? t("calendar.addClass.namePlaceholderPrivate")
                  : t("calendar.addClass.namePlaceholderAcademy")
              }
              value={name}
              onChangeText={(value) => {
                setName(value);
                setErrors((prev) => ({ ...prev, name: undefined }));
              }}
            />
            {errors.name ? (
              <Text className="text-sm text-destructive" testID="class-name-error">
                {errors.name}
              </Text>
            ) : null}
          </View>

          {/* Type */}
          <View className="gap-1.5">
            <Label>{t("classDetail.new.typeLabel")}</Label>
            <Select
              value={classType}
              onValueChange={(opt) => opt?.value && setClassTypeValue(opt.value)}
            >
              <SelectTrigger
                testID="class-type-select"
                accessibilityLabel={t("classDetail.new.classTypeAria")}
              >
                <SelectValue placeholder={t("classDetail.new.selectTypePlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {typeOptions.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    label={option.label}
                  />
                ))}
              </SelectContent>
            </Select>
          </View>

          {/* Date */}
          <DatePickerInput
            testID="class-date"
            label={t("calendar.addClass.date")}
            value={date}
            error={errors.date}
            onChange={(value) => {
              setDate(value);
              setErrors((prev) => ({ ...prev, date: undefined }));
            }}
          />

          {/* Times */}
          <View className="flex-row gap-3">
            <View className="flex-1">
              <TimePickerInput
                testID="class-start-time"
                label={t("calendar.addEvent.startShort")}
                value={startTime}
                placeholder={clone ? t("calendar.addClass.chooseStart") : undefined}
                error={errors.startTime}
                onChange={(value) => {
                  setStartTime(value);
                  // classes.clone rule 5: the clone keeps the original's length.
                  if (cloneDuration != null && !endTime) setEndTime(addMinutesClamped(value, cloneDuration));
                  // PAD-559 (rule 8c): otherwise the end follows the start by the usual length
                  // when it would sit at or before it.
                  else if (cloneDuration == null && (!endTime || endTime <= value)) setEndTime(endFromUsualLength(value, usualMinutes));
                  setErrors((prev) => ({ ...prev, startTime: undefined }));
                }}
              />
            </View>
            <View className="flex-1">
              <TimePickerInput
                testID="class-end-time"
                label={t("calendar.addEvent.endShort")}
                value={endTime}
                error={errors.endTime}
                from={startTime}
                usualMinutes={usualMinutes}
                // PAD-559 (rule 8c): an end at or before the start is refused in the field.
                onRefused={() => setErrors((prev) => ({ ...prev, endTime: t("classDetail.new.mustBeAfterStart") }))}
                onChange={(value) => {
                  setEndTime(value);
                  setErrors((prev) => ({ ...prev, endTime: undefined }));
                }}
              />
            </View>
          </View>

          {/* Max players */}
          <View className="gap-1.5">
            <Label>{t("classDetail.new.maxPlayers")}</Label>
            <Input
              testID="class-max-players"
              accessibilityLabel={t("classDetail.new.maximumPlayersAria")}
              keyboardType="number-pad"
              value={maxPlayers}
              onChangeText={(value) => {
                setMaxPlayers(value.replace(/[^0-9]/g, ""));
                setErrors((prev) => ({ ...prev, maxPlayers: undefined }));
              }}
            />
            {errors.maxPlayers ? (
              <Text className="text-sm text-destructive">
                {errors.maxPlayers}
              </Text>
            ) : null}
          </View>

          {/* Level (optional) */}
          {levels && levels.length > 0 ? (
            <View className="gap-1.5">
              <Label>{t("players.levelOptional")}</Label>
              <Select value={levelOption} onValueChange={setLevelOption}>
                <SelectTrigger
                  testID="class-level-select"
                  accessibilityLabel={t("classDetail.classLevelAria")}
                >
                  <SelectValue placeholder={t("players.selectLevel")} />
                </SelectTrigger>
                <SelectContent>
                  {levels.map((level) => (
                    <SelectItem
                      key={level.id}
                      value={level.id}
                      label={level.label || level.code}
                    />
                  ))}
                </SelectContent>
              </Select>
            </View>
          ) : null}

          {/* Court (clubs.courts rule 7, PAD-194) */}
          {clubCourts && clubCourts.length > 0 ? (
            <View className="gap-1.5">
              <Label>{t("calendar.addClass.court")}</Label>
              <Select value={courtOption} onValueChange={setCourtOption}>
                <SelectTrigger testID="class-court-select" accessibilityLabel={t("calendar.addClass.court")}>
                  <SelectValue placeholder={t("calendar.addClass.noCourt")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="" label={t("calendar.addClass.noCourt")} />
                  {clubCourts.map((court) => (
                    <SelectItem key={court.id} value={String(court.id)} label={court.name} />
                  ))}
                </SelectContent>
              </Select>
            </View>
          ) : null}

          {/* Color */}
          <View className="gap-1.5">
            <Label>{t("calendar.addClass.color")}</Label>
            <View className="flex-row flex-wrap gap-2">
              {COLORS.map((value) => (
                <Pressable
                  key={value}
                  testID={`class-color-${value.slice(1)}`}
                  accessibilityLabel={t("classDetail.new.colorAria", { value })}
                  role="button"
                  onPress={() => setColor(value)}
                  className={cn(
                    "h-8 w-8 rounded-full",
                    color === value && "border-2 border-primary"
                  )}
                  style={{ backgroundColor: value }}
                />
              ))}
            </View>
          </View>

          {/* Recurring */}
          <View className="gap-3 rounded-lg border border-border bg-card p-3">
            <View className="flex-row items-center justify-between">
              <View className="flex-row items-center gap-1.5">
                <Ionicons
                  name="repeat-outline"
                  size={16}
                  color={lightTheme.mutedForeground}
                />
                <Text className="text-sm font-medium">
                  {t("classDetail.new.recurringWeekly")}
                </Text>
              </View>
              <Switch
                testID="class-recurring-switch"
                accessibilityLabel={t("classDetail.new.recurringClassAria")}
                checked={isRecurring}
                onCheckedChange={(checked) => {
                  setIsRecurring(checked);
                  setErrors((prev) => ({
                    ...prev,
                    days: undefined,
                    endDate: undefined,
                  }));
                }}
              />
            </View>

            {isRecurring ? (
              <>
                <View className="gap-1.5">
                  <Text className="text-xs text-muted-foreground">
                    {t("calendar.addClass.daysOfWeek")}
                  </Text>
                  <View className="flex-row gap-1.5">
                    {DAYS_OF_WEEK.map((value) => {
                      const selected = selectedDays.includes(value);
                      return (
                        <Pressable
                          key={value}
                          testID={`class-day-${value}`}
                          accessibilityLabel={t("classDetail.new.repeatOnDayAria", {
                            day: t(`availability.days.${value}`),
                          })}
                          role="button"
                          onPress={() => toggleDay(value)}
                          className={cn(
                            "h-9 w-9 items-center justify-center rounded-full",
                            selected ? "bg-primary" : "bg-muted"
                          )}
                        >
                          <Text
                            className={cn(
                              "text-xs font-medium",
                              selected
                                ? "text-primary-foreground"
                                : "text-foreground"
                            )}
                          >
                            {t(`availability.dayInitials.${value}`)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {errors.days ? (
                    <Text className="text-sm text-destructive">
                      {errors.days}
                    </Text>
                  ) : null}
                </View>

                {/* PAD-170 C7: recurrence ran to a hand-typed end date with
                    nothing on screen saying seasons existed. The toggle, its
                    hint and the no-season warning are web's `AddClassSheet`
                    copy verbatim (`calendar.addClass.*`). */}
                <RecurrenceEndChoice
                  mode={endMode}
                  onModeChange={(mode) => {
                    setEndMode(mode);
                    setRejection(null);
                    setErrors((prev) => ({ ...prev, endDate: undefined, count: undefined }));
                  }}
                  endDate={endDate}
                  onEndDateChange={(value) => {
                    setEndDate(value);
                    setErrors((prev) => ({ ...prev, endDate: undefined }));
                  }}
                  endDateError={errors.endDate}
                  countText={endCountText}
                  onCountTextChange={(value) => {
                    setEndCountText(value.replace(/[^0-9]/g, ""));
                    setErrors((prev) => ({ ...prev, count: undefined }));
                  }}
                  countError={errors.count}
                  lastDate={countLastDate}
                  pastSeasonEnd={countPastSeason}
                />

                {showNoSeasonWarning ? (
                  <Text
                    testID="class-no-season-warning"
                    role="alert"
                    className="rounded-md border border-destructive bg-destructive/10 p-2 text-xs text-destructive"
                  >
                    {t("calendar.addClass.noSeasonCoversDate")}
                  </Text>
                ) : null}
              </>
            ) : null}
          </View>

          <View className="rounded-lg border border-border bg-card p-3">
            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-1 flex-row items-center gap-2">
                <Ionicons
                  name="notifications-outline"
                  size={16}
                  color={lightTheme.mutedForeground}
                />
                <View className="flex-1">
                  <Text className="text-sm font-medium">
                    {t("calendar.addClass.autoNotifications")}
                  </Text>
                  <Text className="text-xs text-muted-foreground">
                    {t("calendar.addClass.autoNotificationsDescription")}
                  </Text>
                </View>
              </View>
              <Switch
                testID="class-new-auto-notify-switch"
                accessibilityLabel={t("calendar.addClass.autoNotifications")}
                checked={notificationsEnabled}
                onCheckedChange={setNotificationsEnabled}
              />
            </View>
          </View>

          {/* classes.create rule 10 (PAD-474): the class's students, as on web. */}
          <View className="gap-2">
            <Label>{t("calendar.addClass.participants")}</Label>
            <PlayerSelector
              players={coachPlayers ?? []}
              levels={levels ?? []}
              selectedPlayerIds={selectedPlayers}
              classLevelId={levelOption?.value ?? null}
              loading={coachPlayersLoading}
              onToggle={(playerId) =>
                setSelectedPlayers((prev) => togglePlayerId(prev, playerId))
              }
            />
          </View>

          {formError ? (
            <Text className="text-center text-sm text-destructive">
              {formError}
            </Text>
          ) : null}

          <Button
            testID="class-save"
            accessibilityLabel={t("calendar.addClass.createClass")}
            onPress={handleSave}
            disabled={addClass.isPending || (clone !== null && !TIME_RE.test(startTime)) || (cloneRef !== null && !clone)}
          >
            {addClass.isPending ? (
              <Spinner color={lightTheme.primaryForeground} />
            ) : null}
            <Text>
              {addClass.isPending
                ? t("calendar.addClass.creating")
                : t("calendar.addClass.createClass")}
            </Text>
          </Button>
        </ScrollView>
      </KeyboardAvoidingView>

      <OverlapConfirmDialog
        open={overlapOpen}
        onCancel={() => setOverlapOpen(false)}
        onConfirm={() => {
          setOverlapOpen(false);
          void saveFlow.afterOverlap();
        }}
      />
      <UnavailableStudentDialog
        open={unavailableStudents.length > 0}
        students={unavailableStudents}
        onCancel={() => setUnavailableStudents([])}
        onConfirm={() => void saveFlow.confirmUnavailable()}
      />
    </Screen>
  );
}
