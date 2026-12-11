import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
  type ViewInstance,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { lightTheme } from "@levelup/config";
import { attendanceStateLabelKey, attendanceStateOf, classWhenLabel, effectiveMark, presentCount, sortClassesByStart, validateBanner, validationGroup, walkInEmptyReason, type PresenceMark } from "@levelup/config";
import { useCoachDisplayName } from "@levelup/hooks";
import type { PendingValidationClass } from "@levelup/types";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { PlayerSearchFeedback } from "@/features/players/player-search-feedback";
import { PresenceMarkToggle } from "./PresenceMarkToggle";
import type { ValidatePayload } from "./hooks";
import { weekLabelDates } from "@/features/attendance/date-ranges";
import { useDragDismissKeyboard } from "./drag-dismiss";
import {
  availableRoster,
  clearValidated,
  filterRoster,
  inClassOptions,
  makeWalkIn,
  partitionSelection,
  readyClassIds,
  remainingFor as remainingIn,
  resolvePresences,
  sortPlayers,
  toggleSelection,
  withExtras,
  type Edits,
  type Extras,
  type RosterOption,
} from "./validate-state";

/**
 * PAD-787 (attendance.validation rule 8b): "Ver" on "<name> já está nesta aula" scrolls the open
 * scroll area (the class list, or a class's detail) to that player's row and tints it for 2 s.
 * Rows register their views under a key; each scroll area provides its own.
 */
type RowFocus = {
  register: (key: string, node: ViewInstance | null) => void;
  show: (key: string) => void;
  highlighted: string | null;
};
const RowFocusContext = React.createContext<RowFocus | null>(null);
const ROW_HIGHLIGHT = { backgroundColor: "rgba(37, 99, 235, 0.10)" };

/** The scroll area passes `scrollRef` as its `ref` and `contentRef` as its `innerViewRef`. */
function useRowFocus(
  scrollRef: React.RefObject<ScrollViewInstance | null>,
  contentRef: React.RefObject<ViewInstance | null>
): RowFocus {
  const rows = React.useRef(new Map<string, ViewInstance>());
  const [highlighted, setHighlighted] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!highlighted) return;
    const id = setTimeout(() => setHighlighted(null), 2000);
    return () => clearTimeout(id);
  }, [highlighted]);
  return React.useMemo(
    () => ({
      register: (key, node) => {
        if (node) rows.current.set(key, node);
        else rows.current.delete(key);
      },
      show: (key) => {
        setHighlighted(key);
        const row = rows.current.get(key);
        const scroll = scrollRef.current;
        const content = contentRef.current;
        if (!row || !scroll || !content) return;
        row.measureLayout(
          content,
          (_x, y) => scroll.scrollTo({ y: Math.max(0, y - 16), animated: true }),
          () => {}
        );
      },
      highlighted,
    }),
    [highlighted, scrollRef, contentRef]
  );
}

/**
 * PAD-140 — the coach's attendance inbox on iOS. PAD-185 gave it the depth.
 *
 * Same model as the web dialog: classes that have already run, browsed a week
 * at a time, split into "ready to confirm" (everyone answered) and "needs your
 * input". Marks live in local `edits` state layered over the stored value and
 * the response-based prefill (`@levelup/config`), and nothing persists until
 * Validate.
 *
 * Two levels, matching web:
 *   * the list, where a class expands inline for a quick pass; one class at a
 *     time, so a roster of six does not push the next class off-screen;
 *   * a full-screen detail (PAD-185), reached with "Open" or, on an
 *     already-validated class, "Edit" — it shows each player's own answer, a
 *     ready/awaiting banner, and can reopen a validated class.
 *
 * The arithmetic (what is ready, what a class resolves to) lives in
 * `validate-state.ts` so it is unit-testable; this file is presentation.
 */
export function ValidateClassesSheet({
  open,
  onOpenChange,
  pending,
  validated,
  weekOffset,
  onWeekChange,
  loading,
  refreshing = false,
  onRefresh,
  roster,
  onValidate,
  onUnvalidate,
  onOpenPlayers,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: PendingValidationClass[];
  validated: PendingValidationClass[];
  weekOffset: number;
  onWeekChange: (next: number) => void;
  loading?: boolean;
  /**
   * PAD-786 (client.pull-to-refresh rule 1): the pull on the sheet's list. Owned by the screen,
   * which owns the queries. Before it, a pull here only bounced (B-704).
   */
  refreshing?: boolean;
  onRefresh?: () => void;
  /** The coach's players, for the walk-in picker. Empty simply hides it. */
  roster: RosterOption[];
  onValidate: (classes: ValidatePayload[]) => Promise<void>;
  onUnvalidate: (lessonInstanceId: number) => Promise<void>;
  /** PAD-787 (rule 8b): "Abrir Jogadores" when the typed name is not on the roster. */
  onOpenPlayers?: () => void;
  busy?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { height } = useWindowDimensions();
  const [edits, setEdits] = React.useState<Edits>({});
  const [extras, setExtras] = React.useState<Extras>({});
  const [expandedId, setExpandedId] = React.useState<number | null>(null);
  const [detailId, setDetailId] = React.useState<number | null>(null);
  const [selected, setSelected] = React.useState<number[]>([]);
  const [notice, setNotice] = React.useState<string | null>(null);
  const listScroll = React.useRef<ScrollViewInstance | null>(null);
  // PAD-818 (rule 5a): on Android a drag on the list puts the keyboard away even when it does not scroll.
  const listDragDismiss = useDragDismissKeyboard();
  const listContent = React.useRef<ViewInstance | null>(null);
  const listFocus = useRowFocus(listScroll, listContent);

  // Walk-ins are merged in once, here, so one behaves as an ordinary roster row
  // everywhere below — list, detail, readiness count and validate payload alike.
  const pendingClasses = React.useMemo(
    () => sortClassesByStart(pending.map((klass) => withExtras(klass, extras))),
    [pending, extras]
  );
  const validatedClasses = React.useMemo(
    () => sortClassesByStart(validated.map((klass) => withExtras(klass, extras))),
    [validated, extras]
  );

  const remainingFor = (klass: PendingValidationClass) =>
    remainingIn(klass, edits);

  function setMark(classId: number, playerId: number, mark: PresenceMark | null) {
    setEdits((prev) => ({
      ...prev,
      [classId]: { ...(prev[classId] ?? {}), [playerId]: mark },
    }));
  }

  /**
   * PAD-185 — add someone who attended but was never enrolled.
   *
   * Marked present on the spot: a coach only adds a person who was standing in
   * front of them, and leaving the row undecided would block the very class they
   * opened the picker to finish.
   *
   * Nothing is written yet. The row becomes a real `Presence` (and the instance
   * association `effective_filled_spots` counts) only when the class is
   * validated — `attendance.validation` rule 8.
   */
  function addWalkIn(klass: PendingValidationClass, option: RosterOption) {
    if (klass.players.some((p) => p.playerId === option.id)) return;
    setExtras((prev) => ({
      ...prev,
      [klass.lessonInstanceId]: [
        ...(prev[klass.lessonInstanceId] ?? []),
        makeWalkIn(option),
      ],
    }));
    setMark(klass.lessonInstanceId, option.id, "present");
  }

  const detail =
    detailId == null
      ? null
      : ([...pendingClasses, ...validatedClasses].find(
          (c) => c.lessonInstanceId === detailId
        ) ?? null);
  const detailIsValidated =
    detail != null &&
    validatedClasses.some(
      (c) => c.lessonInstanceId === detail.lessonInstanceId
    );

  async function validateClasses(classes: PendingValidationClass[]) {
    if (!classes.length) return;
    try {
      await onValidate(
        classes.map((klass) => ({
          lessonInstanceId: klass.lessonInstanceId,
          presences: resolvePresences(klass, edits[klass.lessonInstanceId] ?? {}),
        }))
      );
    } catch {
      // The screen already toasted. Keep the selection, the expanded card
      // and any roster edits exactly as they were so the coach can retry.
      return false;
    }
    setExpandedId(null);
    setSelected((prev) =>
      clearValidated(
        prev,
        classes.map((klass) => klass.lessonInstanceId)
      )
    );
    return true;
  }

  /**
   * PAD-185 — validate the selection in one go.
   *
   * Rule 7: never force-approve. Classes with an unanswered player are written
   * back into the selection with a count of what was skipped, so the coach ends
   * up holding exactly the ones that still need them.
   */
  async function validateSelected() {
    const { ready: canValidate, needs } = partitionSelection(
      pendingClasses,
      selected,
      edits
    );
    if (canValidate.length) await validateClasses(canValidate);
    if (needs.length) {
      setNotice(t("presences.validate.skipped", { count: needs.length }));
      setSelected(needs.map((klass) => klass.lessonInstanceId));
    } else {
      setNotice(null);
    }
  }

  const weekLabel = React.useMemo(() => {
    // Derived from the same `weekBounds` the screen queries (club's week, B-060)
    // and formatted in UTC, so the label always names the week actually queried.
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

  // Rule 25 (PAD-442): grouped by the server's state, so a class the coach completes stays put
  // with its Validate button available in place; it regroups on the next load.
  const needsInput = pendingClasses.filter((c) => validationGroup(c.players) === "needsInput");
  const ready = pendingClasses.filter((c) => validationGroup(c.players) === "ready");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        // Reopening always lands on the list, never mid-edit, and never
        // holding a stale "N classes skipped" from the previous visit.
        if (!next) {
          setDetailId(null);
          setNotice(null);
        }
      }}
    >
      <DialogContent style={{ maxHeight: height * 0.85 }}>
        {detail ? (
          <ClassDetail
            klass={detail}
            isValidated={detailIsValidated}
            remaining={remainingFor(detail)}
            edits={edits[detail.lessonInstanceId] ?? {}}
            roster={availableRoster(roster, detail)}
            inClass={inClassOptions(detail, roster)}
            onOpenPlayers={onOpenPlayers}
            busy={busy}
            maxHeight={height * 0.5}
            onMark={(playerId, mark) =>
              setMark(detail.lessonInstanceId, playerId, mark)
            }
            onAddWalkIn={(option) => addWalkIn(detail, option)}
            onBack={() => setDetailId(null)}
            onValidate={async () => {
              if (await validateClasses([detail])) setDetailId(null);
            }}
            onUnvalidate={async () => {
              try {
                await onUnvalidate(detail.lessonInstanceId);
              } catch {
                return; // screen toasted; stay on the detail
              }
              setDetailId(null);
            }}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("presences.validate.title")}</DialogTitle>
            </DialogHeader>

            <View className="mb-3 flex-row items-center justify-between rounded-lg border border-border bg-muted/40 px-2 py-1.5">
              <Pressable
                onPress={() => onWeekChange(weekOffset - 1)}
                testID="presences-week-prev"
                accessibilityRole="button"
                accessibilityLabel={t("presences.week.previous")}
                className="p-2"
              >
                <Ionicons
                  name="chevron-back"
                  size={18}
                  color={lightTheme.foreground}
                />
              </Pressable>
              <Text
                className="text-sm font-sans-bold"
                testID="presences-week-label"
              >
                {weekLabel}
              </Text>
              <Pressable
                onPress={() => onWeekChange(weekOffset + 1)}
                testID="presences-week-next"
                accessibilityRole="button"
                accessibilityLabel={t("presences.week.next")}
                className="p-2"
              >
                <Ionicons
                  name="chevron-forward"
                  size={18}
                  color={lightTheme.foreground}
                />
              </Pressable>
            </View>

            {/* PAD-185 — the speed half. Validating a week one class at a time
                is a lot of taps on a phone; this is the same select/confirm
                pair web has, laid out as two full-width rows because three
                buttons across 390pt truncate their own labels. */}
            {pendingClasses.length > 0 && (
              <View className="mb-3 gap-2">
                <View className="flex-row gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    disabled={!readyClassIds(pendingClasses, edits).length}
                    onPress={() => {
                      setSelected(readyClassIds(pendingClasses, edits));
                      setNotice(null);
                    }}
                    testID="presences-select-ready"
                  >
                    <Text numberOfLines={1}>
                      {t("presences.validate.selectReady")}
                    </Text>
                  </Button>
                  {selected.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => {
                        setSelected([]);
                        setNotice(null);
                      }}
                      testID="presences-clear-selection"
                    >
                      <Text>{t("presences.validate.clear")}</Text>
                    </Button>
                  )}
                </View>
                {selected.length > 0 && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onPress={validateSelected}
                    testID="presences-validate-selected"
                  >
                    <Text numberOfLines={1}>
                      {t("presences.validate.validateSelected", {
                        count: selected.length,
                      })}
                    </Text>
                  </Button>
                )}
                {notice && (
                  <View className="flex-row items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2">
                    <Ionicons
                      name="warning-outline"
                      size={16}
                      color={lightTheme.foreground}
                    />
                    <Text
                      accessibilityRole="alert"
                      testID="presences-skipped-notice"
                      className="flex-1 text-sm text-warning-strong"
                    >
                      {notice}
                    </Text>
                  </View>
                )}
              </View>
            )}

            <RowFocusContext.Provider value={listFocus}>
            <ScrollView
              ref={listScroll}
              innerViewRef={listContent}
              style={{ maxHeight: height * 0.55 }}
              showsVerticalScrollIndicator
              // A short week (one class, or none) still takes the pull.
              alwaysBounceVertical
              // client.pull-to-refresh rule 5b: Android's pull starts only on a list already at its
              // top. The walk-in search leaves this list scrolled a little, and the coach's next pull
              // only scrolled it back. Nested scrolling hands the rest of that drag to the
              // RefreshControl, so one drag scrolls to the top and pulls, as on iOS (which ignores it).
              nestedScrollEnabled
              refreshControl={
                onRefresh ? (
                  <RefreshControl
                    testID="presences-validate-refresh"
                    refreshing={refreshing}
                    onRefresh={onRefresh}
                  />
                ) : undefined
              }
              // The walk-in picker's search field lives in here. Without this,
              // the first tap on a name only dismisses the keyboard.
              keyboardShouldPersistTaps="handled"
              // B-704: the sheet never moves above the keyboard, so with the search focused the
              // keyboard covered the matches, Cancel and Validate, and a drag did nothing. A drag
              // now puts the keyboard away.
              keyboardDismissMode="on-drag"
              {...listDragDismiss}
            >
              {loading ? (
                <View className="gap-2">
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </View>
              ) : pendingClasses.length === 0 ? (
                <Text
                  testID="presences-validate-empty"
                  className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground"
                >
                  {t("presences.validate.empty")}
                </Text>
              ) : (
                <View className="gap-4">
                  {[
                    { key: "needsInput" as const, items: needsInput },
                    { key: "ready" as const, items: ready },
                  ]
                    .filter((g) => g.items.length > 0)
                    .map((group) => (
                      <View key={group.key} className="gap-2">
                        <Text
                          testID={`presences-group-${group.key}`}
                          className="text-xs uppercase text-muted-foreground"
                        >
                          {t(`presences.validate.group.${group.key}`, {
                            count: group.items.length,
                          })}
                        </Text>
                        {group.items.map((klass) => (
                          <ClassCard
                            key={klass.lessonInstanceId}
                            klass={klass}
                            remaining={remainingFor(klass)}
                            edits={edits[klass.lessonInstanceId] ?? {}}
                            roster={availableRoster(roster, klass)}
                            inClass={inClassOptions(klass, roster)}
                            onOpenPlayers={onOpenPlayers}
                            expanded={expandedId === klass.lessonInstanceId}
                            selected={selected.includes(klass.lessonInstanceId)}
                            busy={busy}
                            onToggleExpand={() =>
                              setExpandedId((cur) =>
                                cur === klass.lessonInstanceId
                                  ? null
                                  : klass.lessonInstanceId
                              )
                            }
                            onToggleSelect={() =>
                              setSelected((prev) =>
                                toggleSelection(prev, klass.lessonInstanceId)
                              )
                            }
                            onMark={(playerId, mark) =>
                              setMark(klass.lessonInstanceId, playerId, mark)
                            }
                            onAddWalkIn={(option) => addWalkIn(klass, option)}
                            onOpen={() => setDetailId(klass.lessonInstanceId)}
                            onValidate={() => validateClasses([klass])}
                          />
                        ))}
                      </View>
                    ))}
                </View>
              )}

              {validatedClasses.length > 0 && (
                <View className="mt-4 gap-2">
                  <Text className="text-xs uppercase text-muted-foreground">
                    {t("presences.validate.validatedThisWeek")}
                  </Text>
                  {validatedClasses.map((klass) => (
                    <View
                      key={klass.lessonInstanceId}
                      className="flex-row items-center justify-between rounded-lg border border-border bg-card px-3 py-2"
                    >
                      <View className="flex-1 flex-row items-center gap-2 pr-2">
                        <Ionicons
                          name="checkmark-circle"
                          size={16}
                          color={lightTheme.success ?? lightTheme.primary}
                        />
                        {/* PAD-924: two lines, so the title keeps the row's width at 402 pt and is not
                            squeezed to one letter by the day, time and count beside it. */}
                        <View testID="presences-validated-row-text" className="flex-1">
                          <Text className="text-sm" numberOfLines={1}>
                            {klass.title}
                          </Text>
                          <View className="flex-row flex-wrap items-center gap-x-2">
                            <ClassWhen klass={klass} />
                            <PresentCount players={klass.players} edits={edits[klass.lessonInstanceId] ?? {}} />
                          </View>
                        </View>
                      </View>
                      <View className="flex-row items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onPress={() =>
                            onUnvalidate(klass.lessonInstanceId).catch(() => {
                              /* screen toasted */
                            })
                          }
                          testID={`presences-undo-${klass.lessonInstanceId}`}
                        >
                          <Text>{t("presences.validate.undo")}</Text>
                        </Button>
                        {/* PAD-185: a validated class was a dead end on iOS —
                            undo was the only action, so correcting one meant
                            reopening it and starting over, or the web app. */}
                        <Button
                          variant="outline"
                          size="sm"
                          onPress={() => setDetailId(klass.lessonInstanceId)}
                          testID={`presences-edit-${klass.lessonInstanceId}`}
                        >
                          <Text>{t("presences.validate.edit")}</Text>
                        </Button>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>
            </RowFocusContext.Provider>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * PAD-185 — the walk-in picker.
 *
 * A search field over an inline list, not a Select: a coach's roster runs to
 * dozens of names, and a popover of 40 items on a 390pt screen is a scroll
 * hunt. It also keeps the whole flow inside the sheet — @rn-primitives Select
 * portals out to the root host, where iOS accessibility cannot see it
 * (.maestro/README.md), which would put the one new action of this half beyond
 * the reach of the E2E suite.
 *
 * `label` distinguishes the two entry points web has: "Add player" from the
 * card, "Player joined last minute?" from the detail.
 */
function WalkInPicker({
  roster,
  inClass,
  rowKey,
  label,
  testIDPrefix,
  onPick,
  onOpenPlayers,
}: {
  roster: RosterOption[];
  /** PAD-787 (rule 8b): the class's own players, to say "already in this class". */
  inClass: RosterOption[];
  /** The key the player's row registered under in this scroll area. */
  rowKey: (playerId: number) => string;
  label: string;
  testIDPrefix: string;
  onPick: (option: RosterOption) => void;
  onOpenPlayers?: () => void;
}) {
  const focus = React.useContext(RowFocusContext);
  const { t } = useTranslation();
  // PAD-683 rule 8: the attendance inbox is the coach's — their name for each student.
  const displayName = useCoachDisplayName();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  if (!roster.length) return null;

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="mt-2 self-start"
        onPress={() => setOpen(true)}
        testID={`${testIDPrefix}-add-player`}
      >
        <Ionicons
          name="person-add-outline"
          size={14}
          color={lightTheme.foreground}
        />
        <Text>{label}</Text>
      </Button>
    );
  }

  const matches = filterRoster(roster, query);
  const reason = walkInEmptyReason(inClass, matches.length, query);
  const already = reason.kind === "inClass" ? inClass.find((o) => o.id === reason.playerId) : undefined;

  return (
    <View className="mt-2 gap-2 rounded-lg border border-border bg-muted/30 p-2">
      <Input
        autoFocus
        value={query}
        onChangeText={setQuery}
        placeholder={t("presences.validate.choosePlayer")}
        testID={`${testIDPrefix}-player-search`}
      />
      {/* A plain View, not a ScrollView: this always renders inside one of the
          sheet's scroll areas, and a nested vertical ScrollView on iOS fights
          its parent for the gesture. The search field is how a coach reaches a
          name past the fold. */}
      <View>
        <PlayerSearchFeedback query={query} count={matches.length} className="px-2 py-2.5 text-sm text-muted-foreground" />
        {/* PAD-787 (rule 8b): why nobody is offered. */}
        {already ? (
          <View className="flex-row items-center gap-2 px-2 pb-2" testID={`${testIDPrefix}-already-in-class`}>
            <Text className="flex-1 text-sm">
              {t("presences.validate.alreadyInClass", { name: displayName(already.id, already.name) })}
            </Text>
            <Button
              variant="outline"
              size="sm"
              testID={`${testIDPrefix}-show-in-class`}
              onPress={() => {
                setQuery("");
                setOpen(false);
                focus?.show(rowKey(already.id));
              }}
            >
              <Text>{t("presences.validate.showInClass")}</Text>
            </Button>
          </View>
        ) : reason.kind === "notOnRoster" ? (
          <View className="flex-row items-center gap-2 px-2 pb-2" testID={`${testIDPrefix}-not-on-roster`}>
            <Text className="flex-1 text-sm text-muted-foreground">{t("presences.validate.notOnRoster")}</Text>
            {onOpenPlayers ? (
              <Button variant="outline" size="sm" testID={`${testIDPrefix}-open-players`} onPress={onOpenPlayers}>
                <Text>{t("presences.validate.openPlayers")}</Text>
              </Button>
            ) : null}
          </View>
        ) : null}
        {matches.map((option) => (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityLabel={displayName(option.id, option.name)}
            testID={`${testIDPrefix}-player-option-${option.id}`}
            onPress={() => {
              onPick(option);
              setQuery("");
              setOpen(false);
            }}
            className="border-b border-border/50 px-2 py-2.5"
          >
            <Text className="text-sm">{displayName(option.id, option.name)}</Text>
          </Pressable>
        ))}
      </View>
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onPress={() => {
          setQuery("");
          setOpen(false);
        }}
        testID={`${testIDPrefix}-add-player-cancel`}
      >
        <Text>{t("common.cancel")}</Text>
      </Button>
    </View>
  );
}

/** attendance.validation rule 29 (PAD-924): the class's day and time range, the stored digits as they are. */
function ClassWhen({ klass }: { klass: PendingValidationClass }) {
  const { i18n } = useTranslation();
  return (
    <Text testID="presences-class-when" className="shrink-0 text-xs text-muted-foreground">
      {classWhenLabel(klass, i18n.language)}
    </Text>
  );
}

/**
 * PAD-538 (attendance.validation rule 27): how many the class has as present right now — the marks
 * the rows show, local edits included — beside the class's time and title. Its own string for 0
 * (pt's CLDR "one" covers 0, rule 14). Web's PresentCount twin, from the same shared helper.
 */
function PresentCount({ players, edits }: { players: PendingValidationClass["players"]; edits: Record<number, PresenceMark | null> }) {
  const { t } = useTranslation();
  const count = presentCount(players, edits);
  return (
    <Text testID="presences-class-present-count" className="text-xs font-sans-semibold text-success">
      {count === 0 ? t("presences.validate.presentCountNone") : t("presences.validate.presentCount", { count })}
    </Text>
  );
}

/**
 * PAD-443 (attendance.validation rule 24): the alert before an undecided player's name — a player
 * with no mark yet (`effectiveMark` null, rule 5). Yellow, never the warning amber "Justificada"
 * uses (PAD-441), and it names itself for VoiceOver so the colour is never the only signal.
 */
function UndecidedFlag({
  playerId,
  testIDPrefix = "validate-undecided-icon",
}: {
  playerId: number;
  /** The class list and the class detail each use their own ids, so the two never collide. */
  testIDPrefix?: string;
}) {
  const { t } = useTranslation();
  return (
    <Ionicons
      name="warning"
      size={14}
      color="#CA8A04" // yellow-600
      testID={`${testIDPrefix}-${playerId}`}
      accessibilityRole="image"
      accessibilityLabel={t("presences.validate.needsDecision")}
    />
  );
}

function ClassCard({
  klass,
  remaining,
  edits,
  roster,
  inClass,
  onOpenPlayers,
  expanded,
  selected,
  busy,
  onToggleExpand,
  onToggleSelect,
  onMark,
  onAddWalkIn,
  onOpen,
  onValidate,
}: {
  klass: PendingValidationClass;
  remaining: number;
  edits: Record<number, PresenceMark | null>;
  roster: RosterOption[];
  inClass: RosterOption[];
  onOpenPlayers?: () => void;
  expanded: boolean;
  selected: boolean;
  busy?: boolean;
  onToggleExpand: () => void;
  onToggleSelect: () => void;
  onMark: (playerId: number, mark: PresenceMark | null) => void;
  onAddWalkIn: (option: RosterOption) => void;
  onOpen: () => void;
  onValidate: () => void;
}) {
  const { t } = useTranslation();
  // PAD-660: the marking rows name students as the coach does (nickname); coach-only sheet.
  const displayName = useCoachDisplayName();
  const focus = React.useContext(RowFocusContext);
  const rowKey = (playerId: number) => `list-${klass.lessonInstanceId}-${playerId}`;

  return (
    <View
      testID="presences-class-card"
      accessibilityLabel={klass.title}
      accessibilityValue={{ text: remaining === 0 ? "ready" : "needs-input" }}
      className="rounded-lg border border-border bg-card p-3"
    >
      {/* The checkbox and the Validate button both sit OUTSIDE the expand
          Pressable — nesting a Pressable inside a Pressable breaks touch
          handling on iOS, and the selection checkbox is a Pressable. */}
      <View className="flex-row items-center gap-2">
        <Checkbox
          checked={selected}
          onCheckedChange={onToggleSelect}
          accessibilityLabel={t("presences.validate.selectClass", {
            name: klass.title,
          })}
          testID={`presences-select-${klass.lessonInstanceId}`}
        />
        <Pressable
          onPress={onToggleExpand}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="flex-1 flex-row items-center justify-between"
        >
          <View className="flex-1 pr-2">
            <Text className="text-sm font-sans-bold" numberOfLines={1}>
              {klass.title}
            </Text>
            <ClassWhen klass={klass} />
            <Text className="text-xs text-muted-foreground">
              {klass.type ? t(`presences.type.${klass.type}`) : null}
              {remaining > 0
                ? ` · ${t("presences.validate.awaiting", { count: remaining })}`
                : null}
            </Text>
            <PresentCount players={klass.players} edits={edits} />
          </View>
          <Ionicons
            name={expanded ? "chevron-up" : "chevron-down"}
            size={18}
            color={lightTheme.mutedForeground}
          />
        </Pressable>
      </View>

      {expanded && (
        <View className="mt-3 gap-2">
          {sortPlayers(klass.players, edits, displayName).map((player) => (
            // Name ABOVE the toggles, not beside them. Side by side, three
            // buttons leave ~90pt for the name on a 390pt screen, which
            // truncated real names to "Bernar…" — unusable with two players
            // who share a first name.
            <View
              key={player.playerId}
              ref={(node) => focus?.register(rowKey(player.playerId), node)}
              style={focus?.highlighted === rowKey(player.playerId) ? ROW_HIGHLIGHT : undefined}
              testID={`validate-list-row-${klass.lessonInstanceId}-${player.playerId}`}
              className={cn(
                "gap-1.5",
                effectiveMark(player, edits[player.playerId]) === null && "border-l-4 border-l-yellow-500 pl-2"
              )}
            >
              <View className="flex-row items-center gap-1.5">
                {effectiveMark(player, edits[player.playerId]) === null && (
                  <UndecidedFlag playerId={player.playerId} testIDPrefix={`validate-list-undecided-icon-${klass.lessonInstanceId}`} />
                )}
                <Text
                  className="flex-1 text-sm"
                  numberOfLines={1}
                  testID={`validate-list-name-${klass.lessonInstanceId}-${player.playerId}`}
                >
                  {displayName(player.playerId, player.name)}
                </Text>
                {player.guest && (
                  <Text className="text-[10px] text-muted-foreground">
                    {t("presences.guest")}
                  </Text>
                )}
              </View>
              <PresenceMarkToggle
                playerName={displayName(player.playerId, player.name)}
                value={effectiveMark(player, edits[player.playerId])}
                onChange={(mark) => onMark(player.playerId, mark)}
              />
            </View>
          ))}

          <WalkInPicker
            roster={roster}
            inClass={inClass}
            rowKey={rowKey}
            label={t("presences.validate.addPlayer")}
            testIDPrefix="presences-card"
            onPick={onAddWalkIn}
            onOpenPlayers={onOpenPlayers}
          />

          <View className="mt-2 flex-row gap-2">
            <Button
              variant="outline"
              className="flex-1"
              onPress={onOpen}
              testID="presences-open-class"
            >
              <Text>{t("presences.validate.open")}</Text>
            </Button>
            <Button
              className="flex-1"
              disabled={remaining > 0 || busy}
              onPress={onValidate}
              testID="presences-validate-class"
            >
              <Text>{t("presences.validate.validate")}</Text>
            </Button>
          </View>
        </View>
      )}
    </View>
  );
}

/**
 * PAD-185 — one class, full sheet.
 *
 * What the inline card cannot show: each player's own answer (so the coach can
 * tell "said they were coming" from "never replied" before overruling it), a
 * banner naming what is still outstanding, and reopening an already-validated
 * class for correction without first undoing it.
 */
function ClassDetail({
  klass,
  isValidated,
  remaining,
  edits,
  roster,
  inClass,
  onOpenPlayers,
  busy,
  maxHeight,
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
  inClass: RosterOption[];
  onOpenPlayers?: () => void;
  busy?: boolean;
  maxHeight: number;
  onMark: (playerId: number, mark: PresenceMark | null) => void;
  onAddWalkIn: (option: RosterOption) => void;
  onBack: () => void;
  onValidate: () => void;
  onUnvalidate: () => void;
}) {
  const { t } = useTranslation();
  const banner = validateBanner(remaining, isValidated);
  // PAD-660: the marking rows name students as the coach does (nickname); coach-only sheet.
  const displayName = useCoachDisplayName();
  const detailScroll = React.useRef<ScrollViewInstance | null>(null);
  // PAD-818 (rule 5a): as on the list.
  const detailDragDismiss = useDragDismissKeyboard();
  const detailContent = React.useRef<ViewInstance | null>(null);
  const focus = useRowFocus(detailScroll, detailContent);
  const rowKey = (playerId: number) => `detail-${playerId}`;

  return (
    // PAD-838: shrinks with the dialog when the keyboard is up, so the detail's list gives way
    // and its buttons stay above the keyboard (mobile.android-runtime rule 15).
    <View testID="presences-class-detail" className="shrink">
      <DialogHeader>
        <View className="flex-row items-center gap-1">
          <Pressable
            onPress={onBack}
            testID="presences-detail-back"
            accessibilityRole="button"
            accessibilityLabel={t("presences.validate.back")}
            className="p-2"
          >
            <Ionicons
              name="chevron-back"
              size={20}
              color={lightTheme.foreground}
            />
          </Pressable>
          {/* PAD-924: the title on its own line, the day, time and count under it, as on the rows. */}
          <View testID="presences-detail-heading" className="flex-1">
            <DialogTitle numberOfLines={1}>{klass.title}</DialogTitle>
            <View className="flex-row flex-wrap items-center gap-x-2">
              <ClassWhen klass={klass} />
              <PresentCount players={klass.players} edits={edits} />
            </View>
          </View>
        </View>
      </DialogHeader>

      {/* Rule 24a (the orchestrator's word, 11 Dec 2026): the "all answered" banner only before validation;
          the shared validateBanner decides it, as on web. */}
      {banner && (
        <View
          testID="presences-detail-banner"
          className={cn(
            "mb-3 flex-row items-center gap-2 rounded-lg px-3 py-2",
            banner.tone === "undecided" ? "bg-yellow-50" : "bg-success/10"
          )}
        >
          {/* PAD-443 (rule 24): "N jogadores por decidir", with the alert icon, in the yellow
              "needs a decision" hue — never the warning amber "Justificada" uses (PAD-441). */}
          {banner.tone === "undecided" && <Ionicons name="warning" size={16} color="#854D0E" accessibilityElementsHidden />}
          <Text
            testID={banner.tone === "undecided" ? "validate-undecided-summary" : undefined}
            className={cn("flex-1 text-sm", banner.tone === "undecided" ? "text-yellow-900" : "text-success-strong")}
          >
            {t(banner.key, banner.params)}
          </Text>
        </View>
      )}

      <RowFocusContext.Provider value={focus}>
      <ScrollView
        ref={detailScroll}
        innerViewRef={detailContent}
        style={{ maxHeight }}
        showsVerticalScrollIndicator
        // As in the list: the last-minute picker's search field is inside.
        keyboardShouldPersistTaps="handled"
        // B-704: as on the list, a drag puts the walk-in search's keyboard away.
        keyboardDismissMode="on-drag"
        {...detailDragDismiss}
      >
        <View className="gap-2">
          {sortPlayers(klass.players, edits, displayName).map((player) => {
            const undecided = effectiveMark(player, edits[player.playerId]) === null;
            return (
            <View
              key={player.playerId}
              ref={(node) => focus.register(rowKey(player.playerId), node)}
              style={focus.highlighted === rowKey(player.playerId) ? ROW_HIGHLIGHT : undefined}
              testID={`validate-player-row-${player.playerId}`}
              className={cn(
                "gap-1.5 rounded-lg border border-border px-3 py-2",
                undecided && "border-l-4 border-l-yellow-500"
              )}
            >
              <View className="flex-row items-center gap-1.5">
                {undecided && <UndecidedFlag playerId={player.playerId} />}
                <Text className="flex-1 text-sm font-sans-bold" numberOfLines={1}>
                  {displayName(player.playerId, player.name)}
                </Text>
              </View>
              <Text className="text-xs text-muted-foreground">
                {/* attendance.validation rule 20 (PAD-313, PAD-962): the one state word the class sheet and
                    web's dialog show. The raw `response` read "Sem resposta" on every validated row, since the
                    server reports it as "none" there (B-073), whatever the student had answered. */}
                {t(attendanceStateLabelKey(attendanceStateOf(player), "coach"))}
                {player.guest ? ` · ${t("presences.guest")}` : ""}
              </Text>
              <PresenceMarkToggle
                playerName={displayName(player.playerId, player.name)}
                value={effectiveMark(player, edits[player.playerId])}
                onChange={(mark) => onMark(player.playerId, mark)}
              />
            </View>
            );
          })}

          <WalkInPicker
            roster={roster}
            inClass={inClass}
            rowKey={rowKey}
            label={t("presences.validate.lastMinute")}
            testIDPrefix="presences-detail"
            onPick={onAddWalkIn}
            onOpenPlayers={onOpenPlayers}
          />
        </View>
      </ScrollView>
      </RowFocusContext.Provider>

      <View className="mt-3 gap-2">
        <Button
          disabled={remaining > 0 || busy}
          onPress={onValidate}
          testID="presences-detail-validate"
        >
          <Text>
            {isValidated
              ? t("presences.validate.saveChanges")
              : t("presences.validate.validateClass")}
          </Text>
        </Button>
        <View className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1"
            onPress={onBack}
            testID="presences-detail-back-button"
          >
            <Text>{t("presences.validate.back")}</Text>
          </Button>
          {isValidated && (
            <Button
              variant="ghost"
              className="flex-1"
              disabled={busy}
              onPress={onUnvalidate}
              testID="presences-detail-unvalidate"
            >
              <Text>{t("presences.validate.undoValidation")}</Text>
            </Button>
          )}
        </View>
      </View>
    </View>
  );
}
