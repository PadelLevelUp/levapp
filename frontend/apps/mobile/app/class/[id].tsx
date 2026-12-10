import { joinClassWaitingList } from "@levelup/api/src/resources/academyClasses";
import { Ionicons } from "@expo/vector-icons";
import {
  CLASS_COLOR_SWATCHES,
  attendanceStateLabelKey,
  attendanceStateOf,
  attendanceStateTone,
  canConfirmAttendance,
  comeBackAction,
  comeBackFromAnswer,
  classHasEnded,
  displayStateOf,
  presenceChangedFor,
  reminderArrivedFor,
  clearsFor,
  reminderAnswerOutcome,
  classEvaluationsAction,
  effectiveFilledSpots,
  viewFilledSpots,
  showsNoParticipantsLine,
  participantsHeader,
  inviteeActionsFor,
  outcomeAfterCoachAction,
  invitationLiveAction,
  outcomeAfterResponse,
  statusForOutcome,
  errorStatusOf,
  lisbonNowMs,
  wallClockISOMs,
  type StateTone,
  findOverlappingEvent,
  lightTheme,
  firstAndLastName,
  sideWordKey,
  assignedSideOf,
  joinRequestAcceptedAtOnce,
  joinRequestStatusKey,
  sideLongKeyOf,
  hasRecordedAttendance,
  mergeSuggestionBundles,
  suggestionBundles,
  JOIN_REFUSAL_CODES,
  joinRefusalKey,
  joinRefusalOf,
  isEngineApproval,
  classTypeChipKey,
  needsPrivateLessonWarning,
  farCancel,
} from "@levelup/config";
import {
  queryKeys,
  useCalendarEvents,
  useClassEvaluations,
  useClassInstance,
  useCoachDisplayName,
  useCoachLevels,
} from "@levelup/hooks";
import type {
  Court,
  ApprovalBundle,
  ClassInstance,
  ClassInvitation,
  PresenceStatus,
} from "@levelup/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Locale } from "date-fns";
import { format, parseISO } from "date-fns";
import { CommonActions, usePreventRemove, useNavigation } from "@react-navigation/native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { openConversation } from "@/features/messages/open-conversation";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, View } from "react-native";
import { useAuth } from "@/auth/AuthContext";
import { DatePickerInput } from "@/components/ui/date-picker-input";
import { ErrorState } from "@/components/error-state";
import { Screen } from "@/components/screen";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  type Option,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { useDateLocale } from "@/lib/date-locale";
import { TimePickerInput } from "@/components/ui/time-picker-input";
import { toast } from "@/components/ui/toast";
import { busySameHourToast, showBusySameHourToast } from "@/features/calendar/busy-same-hour-toast";
import { reportReminders } from "@/features/calendar/send-reminders-report";
import { ClassEvaluationsAction } from "@/features/evaluations/class-evaluations-action";
import {
  canCancelAttendance,
  hasClassStarted,
  hasDeclined,
} from "@/features/calendar/attendance-decline";
import { ClassWhenHeader } from "@/features/calendar/ClassWhenHeader";
import { ClassCapacityBar } from "@/features/calendar/ClassCapacityBar";
import { ClassScopeDialog } from "@/features/calendar/class-scope-dialog";
import { classCourtsQuery } from "@/features/calendar/class-courts";
import { InviteeOutcome, OpenSpotsLine } from "@/features/calendar/invitee-outcome";
import { ClassNotifyAction, notifyState, shouldAutoOpenNotify } from "@/features/calendar/notify-new-engine";
import { OverlapConfirmDialog } from "@/features/calendar/overlap-confirm-dialog";
import { EligibilityConfirmDialog } from "@/features/calendar/eligibility-confirm-dialog";
import * as notificationEngineApi from "@levelup/api/src/resources/notificationEngine";
import { messagesApi, presencesApi } from "@levelup/api";
import type { CancelReason } from "@levelup/api/src/resources/classes";
import * as classJoinRequestsApi from "@levelup/api/src/resources/classJoinRequests";
import type { ClassJoinRequest, EligibilityCheckEntry, PlayerSide } from "@levelup/types";
import { ClassCancellationsSection } from "@/features/calendar/class-cancellations-section";
import { ClassDeleteDialog } from "@/features/calendar/class-delete-dialog";
import { ClassEligibilityBlock } from "@/features/calendar/class-eligibility-block";
import { classEditRefusal, commitClassEdit, finalizeClassEdit, hasClassEditChanges } from "@/features/calendar/class-save-flow";
import {
  presencesOfParticipants,
  toggleDraftParticipant as toggledParticipants,
} from "@/features/calendar/edit-class-diff";
import { PlayerSelector } from "@/features/calendar/player-selector";
import { useCoachPlayers } from "@/features/players/hooks";
import { ClassWaitingListSection } from "@/features/calendar/class-waiting-list-section";
import { ClassSideSheet } from "@/features/calendar/ClassSideSheet";
import { WaitingListLeave } from "@/features/calendar/waiting-list-leave";
import { JoinRequestSide } from "@/features/calendar/join-request-side";
import {
  useCancelAttendance,
  useConfirmClassTraining,
  useConfirmPresences,
  useEditClass,
  useRemoveClass,
  useSendClassReminders,
  type AttendancePayloadItem,
} from "@/features/calendar/hooks";
import { NotifyModal } from "@/features/calendar/notify-modal";
import {
  ENGINE_APPROVAL_CLASS_START,
  engineApprovalClassState,
} from "@/features/notifications/engine-approval-class-state";
import { ReplacementApprovalCard } from "@/features/notifications/replacement-approval-card";
import { type ClassRouteParams } from "@/features/calendar/params";
import { invalidateClassInstance, useClassRouteEvent } from "@/features/calendar/useClassRouteEvent";
import { ParticipantGroups, type ParticipantGroupRow } from "@/features/calendar/ParticipantGroups";
import { ParticipantSheet } from "@/features/calendar/ParticipantSheet";
import type { SideInOccurrence } from "@/features/calendar/SideInOccurrenceControl";
import {
  ParticipantRow,
  playerName,
  type AttendanceState,
} from "@/features/calendar/ParticipantRow";
import { PlanningSection } from "@/features/calendar/planning-section";
import { useAppEvents } from "@/lib/sse";
import { cn } from "@/lib/utils";

// PAD-246: one shared palette for every picker — calendar.mobile-views rule 6.
const COLORS: readonly string[] = CLASS_COLOR_SWATCHES;

function formatDay(dateStr: string | undefined, locale: Locale): string {
  if (!dateStr) return "";
  try {
    return format(parseISO(dateStr), "EEE, d MMM", { locale });
  } catch {
    return dateStr;
  }
}

/** PAD-313: the shared tone → this shell's Badge variant (web maps to CSS). */
const STATE_VARIANT: Record<StateTone, "secondary" | "success" | "warning" | "destructive"> = {
  neutral: "secondary",
  positive: "success",
  warning: "warning",
  negative: "destructive",
};

export default function ClassDetailScreen() {
  const { t, i18n } = useTranslation();
  const locale = useDateLocale();
  const params = useLocalSearchParams<ClassRouteParams>();
  const { user } = useAuth();
  const isCoach = user?.roles?.includes("coach") ?? false;
  const queryClient = useQueryClient();
  // PAD-551: the participant whose side is being saved (declared with the other hooks, PAD-326).
  const [sideBusy, setSideBusy] = React.useState<string | null>(null);

  // PAD-326 (`calendar.event-detail` rule 15): a route carrying only an id — a
  // push, a universal link from an email, the `lessonInstanceId` a message
  // already has — used to render "could not find this class" WITHOUT asking
  // anything. Now it asks. Full params stay the fast path: this query is
  // disabled whenever they are present.
  const { event, fallbackId, byId, classEvent } = useClassRouteEvent(params);

  const {
    data: instance,
    dataUpdatedAt: instanceReadAt,
    isPending,
    isError,
    refetch,
  } = useClassInstance(classEvent);

  // PAD-376 (evaluations.class-panel): whether "Avaliações" is offered is the SERVER's
  // answer — its read never materialises the occurrence and its `canRate` is false for
  // a past class that was never opened — so nothing here compares a date with the
  // device's clock. A student never fires the read and never sees the action.
  const isClassEvent = event?.type === "class";
  const evaluationsRef = React.useMemo(
    () => (event && isClassEvent ? { model: event.model, id: Number(event.originalId), date: event.date } : null),
    [event, isClassEvent]
  );
  const classEvaluations = useClassEvaluations(evaluationsRef, isCoach);
  const evaluationsAction = classEvaluationsAction({
    isCoach,
    isClass: isClassEvent,
    data: classEvaluations.data,
    isError: classEvaluations.isError,
    errorStatus: errorStatusOf(classEvaluations.error),
  });

  const { data: levels } = useCoachLevels();

  // Attendance draft, initialised from server presences whenever they load.
  const [attendance, setAttendance] = React.useState<
    Record<string, AttendanceState>
  >({});
  const resetAttendanceDraft = React.useCallback(() => {
    if (!instance?.participants) return;
    const initial: Record<string, AttendanceState> = {};
    for (const participant of instance.participants) {
      const existing = instance.presences?.find(
        (presence) => String(presence.playerId) === String(participant.id)
      );
      initial[String(participant.id)] = {
        status: (existing?.status ?? null) as PresenceStatus | null,
        justification: existing?.justification,
      };
    }
    setAttendance(initial);
  }, [instance?.participants, instance?.presences]);
  React.useEffect(() => {
    resetAttendanceDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance?.id, instance?.participants, instance?.presences]);
  // PAD-659 (`calendar.event-detail` rules 22–23): the coach reads the class grouped; "Editar
  // presenças" / "Marcar presenças" switches to the marking rows. The pop-up row is the player
  // whose profile is open over the class.
  const [isMarking, setIsMarking] = React.useState(false);
  const [popupRow, setPopupRow] = React.useState<ParticipantGroupRow | null>(null);

  const confirmPresences = useConfirmPresences();
  const removeClass = useRemoveClass();
  const cancelAttendance = useCancelAttendance();
  const editClass = useEditClass();
  // clubs.courts rule 7 (PAD-194; B-266): the editor offers the CLASS's club's courts — what
  // edit_class validates against — not the coach's current club's.
  const { data: clubCourts } = useQuery({
    ...classCourtsQuery(instance?.clubId),
    // PAD-592: not before the instance says which club — it used to fire once with no club
    // and again after the load.
    enabled: isCoach && !!instance?.clubId,
  });
  const courtOptions = React.useMemo<Option[]>(
    () => [
      { value: "", label: t("calendar.detail.noCourt") },
      ...(clubCourts ?? []).map((c: Court) => ({ value: String(c.id), label: c.name })),
    ],
    [clubCourts, t]
  );
  const sendReminders = useSendClassReminders();
  const confirmTraining = useConfirmClassTraining();

  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  // PAD-567: the over-capacity warning before a cleared absence is saved.
  const [clearOverCapacity, setClearOverCapacity] = React.useState<{ filled: number; capacity: number } | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  // PAD-684: the server's own answer, shown until the refetch lands (never invented).
  const [comeBackShown, setComeBackShown] = React.useState<ReturnType<typeof comeBackAction>>(null);
  const [openingChat, setOpeningChat] = React.useState(false);
  // PAD-170 C5: distinct from `cancelOpen` — a proactive decline gets its own
  // confirmation, with no deadline warning, because by definition it happens
  // before the student was even reminded.
  const [feedback, setFeedbackText] = React.useState<string | null>(null);
  // PAD-320: what the feedback line says, as an id a flow can assert without
  // reading the rendered (translated) sentence. null for the generic cases.
  const [feedbackKind, setFeedbackKind] = React.useState<string | null>(null);
  const setFeedback = (text: string | null, kind: string | null = null) => {
    setFeedbackText(text);
    setFeedbackKind(text ? kind : null);
  };
  // PAD-168: semi-automatic mode returns the vacancies awaiting approval from
  // the presence-confirm call; it is only ever set by that response.
  // PAD-765 (semi-auto-approval rule 12): every pending bundle of the class, oldest spot first.
  const [approvalBundles, setApprovalBundles] = React.useState<ApprovalBundle[]>([]);
  // PAD-770: the bundles the coach answered here; their card stays through a re-read until closed.
  const answeredBundleIdsRef = React.useRef<Set<string>>(new Set());
  // PAD-545 / PAD-542 (semi-auto-approval rule 12): the class's suggestion state, read on open so
  // a pending list survives leaving the screen, and an ignored one offers a fresh computation.
  const [suggestionsIgnored, setSuggestionsIgnored] = React.useState(false);
  const [semiAutomatic, setSemiAutomatic] = React.useState(false);
  const [recomputing, setRecomputing] = React.useState(false);
  // PAD-920 (semi-auto-approval N1): a new-engine session's cards, one per group about to start.
  const [engineApproval, dispatchEngineApproval] = React.useReducer(engineApprovalClassState, ENGINE_APPROVAL_CLASS_START);
  const suggestionsInstanceId = React.useMemo(() => {
    const fromPresence = instance?.presences?.[0]?.lessonInstanceId;
    if (fromPresence != null) return Number(fromPresence);
    if (event?.model === "LessonInstance") return Number(event.originalId);
    return null;
  }, [instance, event]);
  React.useEffect(() => {
    setSuggestionsIgnored(false);
    if (!isCoach || suggestionsInstanceId == null) return;
    let cancelled = false;
    notificationEngineApi
      .getApprovalState(suggestionsInstanceId)
      .then((s) => {
        if (cancelled) return;
        setSemiAutomatic(!!s.semiAutomatic);
        if (isEngineApproval(s)) {
          // N1: one card per pending request; an approved group's card stays until the class is
          // closed (PAD-770); a dismissed group offers the recompute.
          dispatchEngineApproval({ type: "read", state: s });
          // No old-engine card beside a new-engine one.
          setApprovalBundles([]);
          setSuggestionsIgnored(s.dismissedGroups.length > 0);
          return;
        }
        // PAD-770 (rule 12b): a spot that filled or a student who joined since drops out here.
        dispatchEngineApproval({ type: "reset" });
        setApprovalBundles((prev) => mergeSuggestionBundles(prev, suggestionBundles(s), answeredBundleIdsRef.current));
        setSuggestionsIgnored(s.state === "dismissed");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // PAD-770: read again every time the class is read again (a presence moved, a join was
    // accepted), so the cards follow the class without reopening it.
  }, [isCoach, suggestionsInstanceId, instanceReadAt]);
  const recomputeSuggestions = async () => {
    if (suggestionsInstanceId == null || recomputing) return;
    setRecomputing(true);
    try {
      const s = await notificationEngineApi.recomputeApprovalState(suggestionsInstanceId);
      // N3: the dismissed groups reopen; the fresh requests replace their cards.
      if (isEngineApproval(s)) {
        dispatchEngineApproval({ type: "recomputed", state: s });
        setApprovalBundles([]);
      } else if (s.state === "pending" && s.bundle) {
        dispatchEngineApproval({ type: "reset" });
        setApprovalBundles(suggestionBundles(s));
      }
      setSuggestionsIgnored(false);
    } catch {
      toast.error(t("notificationsUi.replacementApproval.genericError"));
    } finally {
      setRecomputing(false);
    }
  };

  // ── Edit mode (coach only) ──
  const [isEditing, setIsEditing] = React.useState(false);
  const [draft, setDraft] = React.useState<ClassInstance | null>(null);
  // classes.edit rule 7c: the end field's refusal line, as on the new-class screen.
  const [endTimeError, setEndTimeError] = React.useState<string | undefined>(undefined);
  // classes.edit rule 9 (PAD-474): the picker's students, fetched only while a coach edits.
  const { data: coachPlayers, isLoading: coachPlayersLoading } = useCoachPlayers({ enabled: isCoach });
  // PAD-660: the coach reads join requests and invitees under the nickname they gave the student.
  const displayName = useCoachDisplayName({ enabled: isCoach });
  const [editScopeOpen, setEditScopeOpen] = React.useState(false);
  const [overlapOpen, setOverlapOpen] = React.useState(false);
  // classes.edit rule 10: leaving with an unsaved draft — different from the loaded class by
  // value, the save's own comparison — asks "Descartar alterações?" first. While a draft is
  // unsaved, swipe-back is off and the screen's own back button asks (settings.unsaved-edits
  // rule 3's mechanism: a native back usePreventRemove has stopped once never reaches JS
  // again); any other removal is held by usePreventRemove and runs once Discard is chosen.
  // There is no Save in the question: a save has its own sequence (scope, overlap, eligibility).
  const [discardAskOpen, setDiscardAskOpen] = React.useState(false);
  // classes.edit rule 10 (PAD-525, B-341): an edit belongs to ONE class on ONE opening of this
  // screen. Arriving at another class on it (new params) ends edit mode and drops the draft.
  React.useEffect(() => {
    setIsEditing(false);
    setDraft(null);
    setDiscardAskOpen(false);
  }, [event?.id]);
  const navigation = useNavigation();
  const [pendingLeave, setPendingLeave] = React.useState<Parameters<typeof navigation.dispatch>[0] | null>(null);
  const hasUnsavedEdit = isEditing && draft !== null && instance != null && hasClassEditChanges(instance, draft);
  usePreventRemove(hasUnsavedEdit, ({ data }) => {
    setPendingLeave(data.action);
    setDiscardAskOpen(true);
  });
  const [leaveAfterDiscard, setLeaveAfterDiscard] = React.useState<typeof pendingLeave>(null);
  React.useEffect(() => {
    if (leaveAfterDiscard && !hasUnsavedEdit) {
      setLeaveAfterDiscard(null);
      navigation.dispatch(leaveAfterDiscard);
    }
  }, [leaveAfterDiscard, hasUnsavedEdit, navigation]);
  const requestBack = () => {
    if (hasUnsavedEdit) {
      setPendingLeave(CommonActions.goBack());
      setDiscardAskOpen(true);
      return;
    }
    router.back();
  };

  // PAD-159: the day's other events, for the overlap check on a timing edit.
  // Keyed off the DRAFT's date so moving the class to another day checks the
  // day it is moving TO, not the one it came from.
  const overlapDate = draft?.date ?? instance?.date ?? "";
  const { data: dayEvents } = useCalendarEvents(
    overlapDate ? `${overlapDate}T00:00:00` : "",
    overlapDate ? `${overlapDate}T23:59:59` : ""
  );
  const active = draft ?? instance ?? null;

  // ── Notify / invited ──
  const [showNotify, setShowNotify] = React.useState(false);
  // PAD-798 (notifications.manual rule 10): once the class has started nobody can be invited, so
  // Notificar gives way to the warning and `notify=1` opens nothing (club clock, PAD-295).
  // PAD-933 (NM2): a new-engine class offers no Notificar at all (owner decision 17).
  const notify = notifyState(
    active?.engineVersion ?? event?.engineVersion,
    hasClassStarted(active?.date ?? event?.date, active?.startTime ?? event?.startTime)
  );
  // PAD-285 (dashboard.blocks rule 10): the dashboard's "Convidar" arrives with
  // `notify=1` — open Notificar as soon as the class is on screen, once.
  const notifyParam = Array.isArray(params.notify) ? params.notify[0] : params.notify;
  const autoNotifiedRef = React.useRef(false);
  React.useEffect(() => {
    if (shouldAutoOpenNotify(notifyParam, isCoach && !isPending, notify, autoNotifiedRef.current)) {
      autoNotifiedRef.current = true;
      setShowNotify(true);
    }
  }, [notifyParam, isCoach, isPending, notify]);
  const [invitationsOpen, setInvitationsOpen] = React.useState(false);

  // ── Training planning ──
  const [plannedExerciseIds, setPlannedExerciseIds] = React.useState<
    string[]
  >([]);
  const [isPlanningMode, setIsPlanningMode] = React.useState(false);
  const savedPlannedIdsRef = React.useRef<string[]>([]);
  React.useEffect(() => {
    setPlannedExerciseIds(instance?.plannedExerciseIds ?? []);
    setIsPlanningMode(false);
  }, [instance?.id, instance?.plannedExerciseIds]);

  // Real-time invitation updates (mirrors web's ClassDetailSheet SSE handling).
  // notify_sent and an answer act only for the open class (invitationLiveAction); a refetch reads the
  // CURRENTLY open instance's own query key, never the event's raw lessonInstanceId.
  useAppEvents(
    React.useCallback(
      (evt) => {
        if (!event) return;
        // B-542 (attendance.confirm rule 27): the coach's reminder for THIS occurrence just
        // landed — the student's "Vou" lives in the fresh payload, so refetch the detail and
        // the dashboard rows that read `pendingConfirmation` too, instead of waiting out the
        // query's stale window.
        if (reminderArrivedFor(evt, suggestionsInstanceId)) {
          void invalidateClassInstance(queryClient, event);
          void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
          return;
        }
        if (!isCoach) return;
        // PAD-659 (rule 24): a presence in THIS class moved (the student answered, cancelled,
        // or the coach marked) — refetch so the player changes group without a reload.
        // B-548: an occurrence opened before it was materialised has no instance id yet; the
        // event's lesson and date still name it.
        if (
          presenceChangedFor(
            evt,
            suggestionsInstanceId,
            event?.model === "Lesson" ? { lessonId: event.originalId, date: event.date } : null
          )
        ) {
          void invalidateClassInstance(queryClient, event);
          return;
        }
        // PAD-131: a student asked to join, or the class filled and the
        // requests closed → refetch so the requests block is current.
        if (evt.type === "join_request_created" || evt.type === "join_requests_superseded" || evt.type === "waiting_list_changed") {
          void invalidateClassInstance(queryClient, event);
          return;
        }
        // calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55): a send or an answer acts only for THIS class, as on
        // web (PAD-773); an answer whose row is not on screen yet re-reads the class.
        const rowIds = (queryClient.getQueryData<ClassInstance>(queryKeys.classInstance(event))?.invitations ?? []).map(
          (inv) => inv.id
        );
        const live = invitationLiveAction(evt, suggestionsInstanceId, rowIds);
        if (live === "refetch") {
          void invalidateClassInstance(queryClient, event);
          return;
        }
        if (live === "patch") {
          const payload = evt.payload as {
            notificationEventId: number;
            response: string;
          };
          queryClient.setQueryData<ClassInstance>(
            queryKeys.classInstance(event),
            (old) =>
              old
                ? {
                    ...old,
                    // PAD-548 (calendar.event-detail rule 16): the row renders `outcome`;
                    // `status` is kept in step. An unknown response leaves the row alone.
                    invitations: (old.invitations ?? []).map((inv) => {
                      if (inv.id !== payload.notificationEventId) return inv;
                      const outcome = outcomeAfterResponse(payload.response);
                      return outcome ? { ...inv, outcome, status: statusForOutcome(outcome) } : inv;
                    }),
                  }
                : old
          );
          return;
        }
        if (live === "refetch_and_open") {
          void invalidateClassInstance(queryClient, event);
          setInvitationsOpen(true);
        }
      },
      [isCoach, event, queryClient, suggestionsInstanceId]
    )
  );

  // PAD-326: these four were declared further down, below the early return.
  // That was harmless while the event was a pure function of the route params —
  // present for the screen's whole life or never — but an id-only route now
  // fetches the event, so it starts empty and appears on a later render. Any
  // hook below `if (!event)` would then be called for the first time on that
  // render and React throws "Rendered more hooks than during the previous
  // render". Every hook in this component must sit above the early return;
  // `class-screen-hooks.test.ts` holds that line.
  // PAD-150 (eligibility.enforcement rules 6, 7, 7d): a manual add that fails
  // the bar asks first, naming why. The edit is parked until answered.
  const [ineligible, setIneligible] = React.useState<EligibilityCheckEntry[]>([]);
  // PAD-131 (classes.join-requests): a student's ask / the coach's decision.
  const [joinBusy, setJoinBusy] = React.useState(false);
  // PAD-664: the student joined this full class's waiting list from this screen.
  const [waitingJoined, setWaitingJoined] = React.useState(false);
  // PAD-672 (join-requests rule 20): the side sheet, and the side of the place just joined.
  const [sideSheet, setSideSheet] = React.useState<"request" | "waiting" | null>(null);
  const [joinedWaitingSide, setJoinedWaitingSide] = React.useState<PlayerSide | null>(null);
  // PAD-934: the student left this class's waiting list from the screen.
  const [leftWaiting, setLeftWaiting] = React.useState(false);
  const [pendingAccept, setPendingAccept] = React.useState<{
    id: number;
    ineligible: EligibilityCheckEntry[];
    /** PAD-808 (rule 7a): the side asked for and the student, when no spot of it is open any more. */
    sideGone: { side: "left" | "right"; name: string } | null;
  } | null>(null);
  const [pendingEdit, setPendingEdit] = React.useState<{
    changes: Record<string, unknown>;
    scope: "single" | "future";
  } | null>(null);

  // PAD-548 — above `if (!event)`: hooks must run on every render (class-screen-hooks guard).
  // PAD-548 (calendar.event-detail rules 17–18): the row whose actions are open, and the
  // invitation awaiting the delete warning. In-app controls with ids, not native alerts, so the
  // Maestro flow asserts by id (PAD-320).
  const [inviteeMenuFor, setInviteeMenuFor] = React.useState<number | null>(null);
  const [inviteeToDelete, setInviteeToDelete] = React.useState<ClassInvitation | null>(null);

  if (!event) {
    // PAD-325: none of these states had a way out but the swipe gesture (the
    // stack hides its header), so each gets the same back control as the
    // full screen. Falls back to home when the class was the first screen
    // (a cold start from a link).
    const backBar = (
      <View className="flex-row items-center px-2 py-2">
        <Pressable
          testID="class-detail-back"
          accessibilityLabel={t("common.back")}
          role="button"
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          className="h-10 w-10 items-center justify-center rounded-md active:bg-accent"
        >
          <Ionicons name="chevron-back" size={22} color={lightTheme.foreground} />
        </Pressable>
      </View>
    );
    // Three states, never one (rule 15). Collapsing them is what made the
    // founder's screenshot unreadable: it said "could not find" for a route it
    // had never asked about, which reads identically to a class that is gone.
    if (fallbackId && byId.isPending) {
      return (
        <Screen title={t("classDetail.classFallbackTitle")} testID="class-detail">
          {backBar}
          <View className="gap-3 p-4">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-14 w-full" />
          </View>
        </Screen>
      );
    }
    if (fallbackId && byId.isError) {
      const status = (byId.error as { response?: { status?: number } })?.response?.status;
      // 404 and 403 share one terminal state (H, PAD-325's owner): a Retry that
      // cannot succeed is the app implying the failure is ours and temporary
      // when it is neither, and a distinct "not allowed" would leak that the
      // class exists. "No longer exists" is true enough and tells them nothing
      // they should not know.
      const gone = status === 404 || status === 403;
      return (
        <Screen title={t("classDetail.classFallbackTitle")} testID="class-detail">
          {backBar}
          {gone ? (
            // PAD-325: a deleted class is not a failure, so it does not wear
            // the generic "something went wrong" title.
            <ErrorState
              icon="calendar-clear-outline"
              title={t("classDetail.classGoneTitle")}
              message={t("classDetail.classGone")}
              testID="class-gone"
            />
          ) : (
            <ErrorState message={t("classDetail.couldNotLoad")} onRetry={() => byId.refetch()} />
          )}
        </Screen>
      );
    }
    return (
      <Screen title={t("classDetail.classFallbackTitle")} testID="class-detail">
        {backBar}
        <ErrorState message={t("classDetail.notFound")} />
      </Screen>
    );
  }

  const title =
    active?.name || event.title || t("classDetail.classFallbackTitle");
  const isCanceled = (active?.status ?? event.status) === "canceled";
  const chipKey = classTypeChipKey(active?.classType ?? event.classType);
  // B-422: a deep-linked open has no calendar event; the payload's flag (or its series end) says it.
  const isRecurring = event.isRecurring || instance?.isRecurring === true || instance?.recurrenceEnd != null;
  // PAD-335 (`classes.delete` rule 7): the delete dialog says when the coach's
  // register goes with the class. Same helper as the web sheet.
  const attendanceRecorded = isCoach && hasRecordedAttendance(instance?.presences);
  const canApplyScope = event.isRecurring === true;

  const participants = instance?.participants ?? [];
  // PAD-663 (rule 25): until the class ends, a coach's validated mark is worded as intent.
  const classEnded = classHasEnded(active?.date ?? event.date, active?.endTime ?? event.endTime);
  // classes.edit rule 9 (PAD-474): while editing, the count follows the draft's
  // participants, as web's sheet reads `active`.
  const countedParticipants =
    isEditing && draft ? draft.participants ?? [] : participants;
  // PAD-71: same rule as the calendar event card's X/Y badge. Students only ever
  // receive their OWN presence row, so subtracting declines would under-count
  // their view — the guard keeps that behaviour unchanged.
  // PO M-7512 (rule 5): a student takes the class's count from the payload, the card's number.
  const filled = viewFilledSpots(
    instance?.participantCount,
    isCoach,
    effectiveFilledSpots(
      countedParticipants.length,
      isCoach ? presencesOfParticipants(instance?.presences, countedParticipants) : []
    )
  );
  const maxPlayers = active?.maxPlayers ?? event.maxPlayers ?? 0;
  // PAD-771 (calendar.event-detail rule 5): the coach's participants header.
  const header = participantsHeader(filled, maxPlayers);

  const dateLabel =
    formatDay(active?.date || event.date, locale) || (params.displayDate ?? "");
  const startTime = active?.startTime || event.startTime;
  const endTime = active?.endTime || event.endTime;
  const timeLabel =
    startTime && endTime
      ? `${startTime} – ${endTime}`
      : (params.displayTime ?? "");

  const levelOptions: Option[] = (levels ?? []).map((level) => ({
    value: level.id,
    label: level.label || level.code,
  }));
  const levelLabel =
    levels?.find((level) => level.id === active?.levelId)?.code ?? "—";

  const invitations = instance?.invitations ?? [];

  // PAD-548 (calendar.event-detail rules 17–18): the coach's actions on an invitee row. The row
  // shows the outcome the server answered; an accepted or withdrawn one re-reads the class (the
  // roster changed, the next candidate was asked).
  const applyInviteeAnswer = (inv: ClassInvitation, action: string, byCoach: boolean) => {
    const outcome = outcomeAfterCoachAction(action);
    if (outcome) {
      queryClient.setQueryData<ClassInstance>(queryKeys.classInstance(event), (old) =>
        old
          ? {
              ...old,
              invitations: (old.invitations ?? []).map((row) =>
                row.id !== inv.id
                  ? row
                  : {
                      ...row,
                      outcome,
                      status: statusForOutcome(outcome),
                      answeredBy:
                        byCoach && (outcome === "accepted" || outcome === "declined") ? "coach" : row.answeredBy,
                    }
              ),
            }
          : old
      );
    }
    if (action === "spot_filled") toast.warning(t("calendar.detail.inviteeClassFull"));
    else if (action === "expired") toast.warning(t("calendar.detail.inviteeClassOver"));
    if (outcome === "accepted" || outcome === "withdrawn") {
      void invalidateClassInstance(queryClient, event);
    }
  };

  // PAD-551 (classes.instance-enrollment rule 13): the coach sets a player's side for this
  // occurrence (a virtual one is materialised on the server). The change may re-side open spots
  // and withdraw invitations for balance, so the whole class is re-read, not just the row.
  const changeSide = async (playerId: string, side: "left" | "right" | null) => {
    if (!instance) return;
    setSideBusy(playerId);
    try {
      await presencesApi.setPresenceSide(instance, playerId, side);
      await invalidateClassInstance(queryClient, event);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      toast.error(t(status === 409 ? "calendar.side.ended" : "calendar.side.saveFailed"));
    } finally {
      setSideBusy(null);
    }
  };
  // The one shape the attendance rows and the participant sheet read. A virtual occurrence has no
  // presence rows yet: the player starts on "Habitual".
  const sideFor = (playerId: string): SideInOccurrence | undefined => {
    if (!isCoach || instance?.sideEditable === undefined) return undefined;
    const presence = instance.presences?.find((x) => String(x.playerId) === playerId);
    return {
      current: presence?.side ?? null,
      override: !!presence?.sideOverride,
      editable: !!instance.sideEditable && !isCanceled && !isEditing,
      busy: sideBusy === playerId,
      onChange: (next) => void changeSide(playerId, next),
    };
  };

  const respondForInvitee = async (inv: ClassInvitation, action: "yes" | "no") => {
    try {
      const result = await notificationEngineApi.coachRespondToNotification(inv.id, action);
      applyInviteeAnswer(inv, result.action, true);
    } catch {
      toast.error(t("calendar.detail.inviteeActionFailed"));
    }
  };

  const withdrawForInvitee = async (inv: ClassInvitation) => {
    try {
      const result = await notificationEngineApi.withdrawInvitation(inv.id);
      if (result.action === "confirmed") toast.warning(t("calendar.detail.inviteeAlreadyAccepted"));
      applyInviteeAnswer(inv, result.action, false);
    } catch {
      toast.error(t("calendar.detail.inviteeActionFailed"));
    }
  };



  // PAD-659 (rule 22): the coach's read view is the grouped list; marking is a mode the coach
  // enters with "Editar presenças" and leaves by saving or cancelling.
  const coachReadView = isCoach && !isEditing && !isMarking && participants.length > 0;
  const attendanceAlreadyMarked = (instance?.presences?.length ?? 0) > 0;
  const hasMarkedAttendance =
    Object.values(attendance).some((state) => state.status !== null) ||
    // PAD-567: a cleared row is a change to save too.
    clearsFor(instance?.presences ?? [], attendance).length > 0;

  // ── Edit mode ──
  const startEdit = () => {
    if (!isCoach || !instance) return;
    setDraft(structuredClone(instance));
    setIsEditing(true);
  };

  // classes.edit rule 9 (PAD-474): ticking adds the student to the draft,
  // unticking removes them; the save sends the difference.
  const toggleDraftParticipant = (playerId: string) => {
    setDraft((d) =>
      d
        ? {
            ...d,
            participants: toggledParticipants(d.participants ?? [], playerId, coachPlayers ?? []),
          }
        : d
    );
  };

  const cancelEdit = () => {
    setIsEditing(false);
    setDraft(null);
    setEndTimeError(undefined);
  };

  const saveEdit = () => {
    if (!draft || !instance) return;
    // eligibility.rules rule 13: a bar rule with no value, in a bar this edit sends, refuses the Save
    // before any overlap or scope dialog (the flow module decides).
    const refusal = classEditRefusal(instance, draft);
    if (refusal) {
      toast.error(t(refusal));
      return;
    }
    // classes.edit rule 9 (PAD-474): a participants-only edit is an edit; the
    // decision is the flow module's, never this screen's.
    if (!hasClassEditChanges(instance, draft)) {
      setIsEditing(false);
      setDraft(null);
      return;
    }

    // PAD-159, mirroring web's ClassDetailSheet: only worth checking when the
    // timing actually moved, and the class must not clash with itself — hence
    // excluding this event's own id.
    const timingChanged =
      draft.date !== instance.date ||
      draft.startTime !== instance.startTime ||
      draft.endTime !== instance.endTime;

    if (timingChanged) {
      const conflict = findOverlappingEvent(
        {
          date: draft.date,
          startTime: draft.startTime,
          endTime: draft.endTime,
        },
        dayEvents ?? [],
        event ? String(event.id) : undefined
      );
      if (conflict) {
        setOverlapOpen(true);
        return;
      }
    }

    proceedEdit();
  };

  /** The half of saveEdit that runs once any overlap has been acknowledged. */
  const proceedEdit = () => {
    setOverlapOpen(false);
    if (canApplyScope) {
      setEditScopeOpen(true);
    } else {
      void commitEdit("single");
    }
  };

  const finalizeEdit = async (changes: Record<string, unknown>, scope: "single" | "future") => {
    if (!event) return;
    setEditScopeOpen(false);
    setIsEditing(false);
    // classes.edit rule 11 (PAD-941): success only when the server said so; any failure is an error.
    const outcome = await finalizeClassEdit({
      save: () => editClass.mutateAsync({ event, updates: changes, scope }),
      // PAD-920 (classes.instance-enrollment rule 15): an add at an hour the student is already
      // going elsewhere is refused whole. Say who and where, one line per clash, and give the
      // coach the form back with their other changes, never the generic failure toast. One toast
      // for every clash (busy-same-hour-toast.ts): the store shows only 3 at a time.
      busy: (err) => busySameHourToast(err, i18n.language),
      ui: {
        saved: () => toast.success(t("calendar.page.classUpdated")),
        busy: (clash) => {
          showBusySameHourToast(clash, t, toast.error);
          setIsEditing(true);
        },
        failed: () => toast.error(t("calendar.page.updateFailed"), t("calendar.page.updateFailedDescription")),
      },
    });
    if (outcome !== "busy") setDraft(null);
  };

  const commitEdit = async (scope: "single" | "future") => {
    if (!draft || !instance || !event) return;
    // classes.edit rule 9 (PAD-474): what to save, whether to save, and the
    // eligibility warning on added students (eligibility.enforcement 7d) are
    // decided by commitClassEdit; this screen only answers it.
    await commitClassEdit({
      original: instance,
      draft,
      eligibility: (added) =>
        notificationEngineApi.checkEligibility(event.model, String(event.originalId), event.date, added),
      finalize: (changes) => finalizeEdit(changes, scope),
      ui: {
        nothingToSave: () => {
          setEditScopeOpen(false);
          setIsEditing(false);
          setDraft(null);
        },
        askEligibility: (failing, changes) => {
          setEditScopeOpen(false);
          setIneligible(failing);
          setPendingEdit({ changes, scope });
        },
      },
    });
  };

  // ── Remind ──
  const handleRemind = async () => {
    if (!event) return;
    try {
      const { sent, blocked } = await sendReminders.mutateAsync({
        model: event.model,
        originalId: String(event.originalId),
        date: event.date,
      });

      // PAD-170 C6 + engine #16 (class-reminders-manual rule 7): the same reporting web's
      // ClassDetailSheet does — every student not reached, under their cause.
      reportReminders({ sent, blocked }, t, toast, displayName);
    } catch {
      toast.error(t("calendar.detail.failedSendReminders"));
    }
  };

  // ── Training planning ──
  const startPlanning = () => {
    savedPlannedIdsRef.current = [...plannedExerciseIds];
    setIsPlanningMode(true);
  };

  const cancelPlanning = () => {
    setPlannedExerciseIds(savedPlannedIdsRef.current);
    setIsPlanningMode(false);
  };

  const handleSaveTraining = async () => {
    if (!instance) return;
    try {
      const { plannedExerciseIds: saved } = await confirmTraining.mutateAsync(
        { classInstance: instance, exerciseIds: plannedExerciseIds }
      );
      setPlannedExerciseIds(saved);
      setIsPlanningMode(false);
      toast.success(t("calendar.detail.trainingSaved"));
    } catch {
      toast.error(t("calendar.detail.failedSaveTraining"));
    }
  };

  const handleConfirmAttendance = async (force = false) => {
    if (!instance) return;
    const payload = participants
      .map((participant) => {
        const state = attendance[String(participant.id)];
        return {
          playerId: String(participant.id),
          status: state?.status,
          justification: state?.justification,
        };
      })
      .filter((item) => item.status != null) as AttendancePayloadItem[];
    // PAD-567 (attendance.validation rule 26): rows the coach cleared back to "no answer".
    const serverRows = instance.presences ?? [];
    const clears = clearsFor(serverRows, attendance);
    for (const playerId of clears) payload.push({ playerId, clear: true });
    if (payload.length === 0) return;
    // A cleared absence takes its seat back; when the class is already full the
    // coach is warned and may go ahead (owner decision, 2026-10-09).
    const absentClears = clearsFor(serverRows, attendance, { absencesOnly: true });
    if (!force && absentClears.length > 0 && maxPlayers > 0 && filled >= maxPlayers) {
      setClearOverCapacity({ filled: filled + absentClears.length, capacity: maxPlayers });
      return;
    }

    setFeedback(null);
    try {
      const { approvalBundle: bundle } = await confirmPresences.mutateAsync({
        classInstance: instance,
        presences: payload,
      });
      // PAD-168: in semi-automatic mode the absences opened vacancies that
      // wait on the coach's approval. Web surfaces the bundle here (see
      // ClassDetailSheet's handleSaveAttendance); iOS dropped it, so the
      // invitations sat unapproved with nothing on screen saying so.
      if (bundle) {
        setApprovalBundles((prev) => [...prev.filter((b) => b.bundleId !== bundle.bundleId), bundle]);
      }
      setIsMarking(false);
      setFeedback(
        bundle
          ? t("calendar.detail.approvalNeededDescription")
          : t("calendar.detail.attendanceSavedTitle"),
        bundle ? "attendance-approval-needed" : "attendance-saved"
      );
    } catch {
      setFeedback(t("calendar.detail.failedSaveAttendance"), "attendance-failed");
    }
  };

  const handleDelete = async (scope: "single" | "future", cancel?: CancelReason) => {
    setDeleteOpen(false);
    try {
      await removeClass.mutateAsync({ event, scope, cancel });
      router.back();
    } catch {
      setFeedback(t("classDetail.deleteFailed"));
    }
  };

  // Student-only: their own presence row (the API only ever returns theirs).
  const myPresence = !isCoach ? (instance?.presences ?? [])[0] : undefined;
  // PAD-288 / PAD-282 (`attendance.confirm` rule 20): a student is a
  // participant iff they appear in `participants` — the serializer only ever
  // lists the viewer. A class the app has not opened yet has no presence row,
  // and the student must still be able to cancel it.
  const isParticipant = !isCoach && (instance?.participants?.length ?? 0) > 0;
  const cancelTarget: number | { model: string; originalId: string | number; date: string } | null =
    myPresence?.lessonInstanceId != null
      ? Number(myPresence.lessonInstanceId)
      : event
        ? { model: event.model, originalId: event.originalId, date: active?.date ?? event.date }
        : null;

  // PAD-131 (classes.join-requests rules 1, 4, 5, 7, 9) — mirrors web's
  // ClassDetailSheet: the student asks or withdraws; the coach accepts (a
  // manual add, so a student who slipped below the bar needs the same
  // named-reason confirmation) or rejects.
  const refreshInstance = async () => {
    if (!event) return;
    await invalidateClassInstance(queryClient, event);
  };
  // PAD-672: "Pedir para entrar" and the waiting-list join both ask for the side first
  // (ClassSideSheet); the sheet sends and reports back through these callbacks.
  const handleSideRequestSent = async (request?: ClassJoinRequest) => {
    // PAD-672 slice 2 (join-requests rule 21): the coach's automatic acceptance took it at once, so
    // the student is enrolled already — say that, not "the coach was told", and re-read the class.
    if (joinRequestAcceptedAtOnce(request)) {
      toast.success(t("calendar.joinRequest.acceptedNow"));
      void queryClient.invalidateQueries({ queryKey: ["calendar-events"] });
    } else {
      toast.success(t("calendar.joinRequest.sentTitle"));
    }
    await refreshInstance();
  };
  const handleSideWaitingJoined = (side: PlayerSide) => {
    setWaitingJoined(true);
    setJoinedWaitingSide(side);
    toast.success(t("calendar.waitingList.joined"));
    void queryClient.invalidateQueries({ queryKey: ["calendar-events"] });
  };
  // PAD-934: the lesson instance a waiting-list place is on (an occurrence the student waits for is materialised).
  const waitingLeaveId =
    event.model === "LessonInstance" ? Number(event.originalId) : instance?.id != null ? Number(instance.id) : null;
  const handleWaitingLeft = () => {
    setLeftWaiting(true);
    setWaitingJoined(false);
    setJoinedWaitingSide(null);
    void queryClient.invalidateQueries({ queryKey: ["calendar-events"] });
    void refreshInstance();
  };
  const handleSideFailed = async (err: unknown, mode: "request" | "waiting") => {
    // PAD-920 (classes.join-requests NJ1–NJ2): a refusal of either join reads its code's own
    // line (a code this build does not know reads the generic one, never a raw key).
    const refusal = joinRefusalOf(err);
    if (mode === "waiting") {
      // A code this build does not know reads the waiting list's own generic line.
      const known = refusal && (JOIN_REFUSAL_CODES as readonly string[]).includes(refusal.code);
      toast.error(known ? t(joinRefusalKey(refusal.code)) : t("calendar.waitingList.failed"));
      return;
    }
    toast.error(t(joinRefusalKey(refusal?.code)));
    await refreshInstance();
  };
  const handleWithdrawJoinRequest = async (id: number) => {
    setJoinBusy(true);
    try {
      await classJoinRequestsApi.withdrawClassJoinRequest(id);
      toast.success(t("calendar.joinRequest.withdrawn"));
    } catch {
      toast.error(t("calendar.joinRequest.failed"));
    } finally {
      await refreshInstance();
      setJoinBusy(false);
    }
  };
  const handleDecideJoinRequest = async (id: number, accept: boolean, confirm = false) => {
    const req = instance?.joinRequests?.find((r) => r.id === id);
    setJoinBusy(true);
    try {
      if (accept) await classJoinRequestsApi.acceptClassJoinRequest(id, confirm);
      else await classJoinRequestsApi.rejectClassJoinRequest(id);
      toast.success(
        t(accept ? "calendar.joinRequest.acceptedToast" : "calendar.joinRequest.rejectedToast", {
          name: req ? displayName(req.playerId, req.playerName) : "",
        })
      );
    } catch (err) {
      // PAD-920 (classes.instance-enrollment rule 15): accepting is an add, refused at an hour
      // the student is already going elsewhere; say who and where, never the generic line.
      const busy = accept ? busySameHourToast(err, i18n.language) : null;
      if (busy) {
        showBusySameHourToast(busy, t, toast.error);
        return;
      }
      const refusal = classJoinRequestsApi.joinRequestRefusal(err);
      if (refusal?.code === "ineligible") {
        setJoinBusy(false);
        const side = classJoinRequestsApi.sideGoneOf(refusal);
        setPendingAccept({
          id,
          ineligible: refusal.ineligible ?? [],
          sideGone: side ? { side, name: req ? displayName(req.playerId, req.playerName) : "" } : null,
        });
        return;
      }
      toast.error(
        refusal?.code === "spot_filled"
          ? t("calendar.joinRequest.spotFilledToast")
          : refusal?.code === "class_closed"
            ? t("calendar.joinRequest.classClosedToast")
            : t("calendar.joinRequest.decideFailed")
      );
    } finally {
      await refreshInstance();
      setJoinBusy(false);
    }
  };

  // PAD-170 C5: the gates live in `attendance-decline.ts` so the unit runner can
  // exercise them. The proactive WINDOW is the server's answer
  // (`canDeclineProactively`), never re-derived here.
  const declineGate = {
    isCoach,
    isCanceled,
    isParticipant,
    ownPresence: myPresence,
    date: active?.date ?? event.date,
    startTime: active?.startTime ?? event.startTime,
  };
  // PAD-313 rule 25: the deadline no longer picks a button — it picks the words
  // in the one confirmation dialog.
  const deadlineMs = instance?.cancellationDeadline
    ? wallClockISOMs(instance.cancellationDeadline)
    : Number.NaN;
  const isLateCancellation =
    !Number.isNaN(deadlineMs) && lisbonNowMs() >= deadlineMs;
  // PAD-963 (attendance.confirm rule 33): a class a week or more away asks first, naming it.
  const farCancelWords = farCancel(active?.date ?? event.date, active?.startTime ?? event.startTime, i18n.language);

  const canCancel = canCancelAttendance(declineGate);
  const declined = hasDeclined(myPresence);
  // PAD-313 rule 25: one action. `canDeclineProactively` chose between two
  // buttons that called the same endpoint with the same payload, so it is no
  // longer a render condition; the server still classifies the decline.
  const myState = attendanceStateOf(myPresence);

  // PAD-570 (attendance.confirm rule 27): "Vou" is offered on the SERVER's
  // `pendingConfirmation` — asked (the reminder instant, or a reminder sent by
  // hand), still `planned`, not started — never on a date derived here.
  // Rule 28: `not_coming` is final; the PAD-315 come-back that lived here is gone.
  const canConfirm =
    isParticipant &&
    !isCoach &&
    canConfirmAttendance({
      state: myState,
      pendingConfirmation: instance?.pendingConfirmation,
      classStarted: hasClassStarted(declineGate.date, declineGate.startTime),
    });
  const ownInstanceId = Number(myPresence?.lessonInstanceId);
  // PAD-684 (attendance.confirm rule 28): "Afinal vou" - the SERVER's `comeBack` decides.
  const comeBackKind = comeBackShown ?? comeBackAction(instance?.comeBack, myState);

  const handleConfirmMyAttendance = async () => {
    if (!Number.isFinite(ownInstanceId) || confirming) return;
    setConfirming(true);
    setFeedback(null);
    try {
      const answer = await notificationEngineApi.respondToReminder(ownInstanceId, "yes");
      const outcome = reminderAnswerOutcome(answer);
      const shown = comeBackFromAnswer(answer);
      if (shown) setComeBackShown(shown);
      if (outcome.record === "confirmed") {
        toast.success(t("calendar.detail.confirmAttendanceDone"));
      } else if (outcome.messageKey) {
        // A refusal is an OUTCOME the server explains, not an error; this
        // shell's toast has no neutral variant, so it takes the plain one.
        if (outcome.tone === "error") toast.error(t(outcome.messageKey));
        else toast.success(t(outcome.messageKey));
      }
      await refetch();
      setComeBackShown(null);
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setConfirming(false);
    }
  };

  // PAD-684 rule 28: no spot left - the PAD-547 / PAD-577 join for THIS occurrence.
  const handleComeBackWaitingList = async () => {
    if (!event || joinBusy) return;
    setJoinBusy(true);
    try {
      const place = await joinClassWaitingList(event);
      if (place?.onWaitingList) setComeBackShown("on_waiting_list");
      toast.success(t("calendar.waitingList.joined"));
      void queryClient.invalidateQueries({ queryKey: ["calendar-events"] });
      await refetch();
      setComeBackShown(null);
    } catch {
      toast.error(t("calendar.waitingList.failed"));
    } finally {
      setJoinBusy(false);
    }
  };

  // PAD-570 rule 28: the way forward after "Não vou" is the coach's chat.
  const openCoachChat = async () => {
    const coachUserId = instance?.coachUserId;
    if (!coachUserId || openingChat) return;
    setOpeningChat(true);
    try {
      const conversation = await messagesApi.createConversation({
        otherParticipants: [String(coachUserId)],
      });
      openConversation(router, `/conversation/${conversation.id}`); // PAD-768: back goes to Mensagens
    } catch {
      toast.error(t("messages.somethingWentWrong"));
    } finally {
      setOpeningChat(false);
    }
  };

  const handleCancelAttendance = async () => {
    setCancelOpen(false);
    if (cancelTarget == null) return;
    setFeedback(null);
    try {
      // PAD-313 rule 25: the SERVER says which kind of decline this was, and
      // that is the only thing the distinction drives now — the copy.
      const result = await cancelAttendance.mutateAsync(cancelTarget);
      if (result?.proactive) {
        toast.success(t("calendar.detail.proactiveDeclineDone"));
      } else {
        setFeedback(t("classDetail.spotReleased"));
      }
    } catch {
      setFeedback(t("classDetail.couldNotCancelAttendance"));
    }
  };

  // PAD-313 rule 25: `handleProactiveDecline` is gone. It called the same
  // endpoint with the same payload as the handler above — two buttons, one
  // outcome, which is what the founder saw.

  return (
    <Screen edges={["top"]} testID="class-detail">
      <Stack.Screen options={{ gestureEnabled: !hasUnsavedEdit }} />
      {/* Header */}
      <View className="flex-row items-center gap-2 border-b border-border py-2 pl-2 pr-4">
        <Pressable
          testID="class-detail-back"
          accessibilityLabel={t("common.back")}
          role="button"
          onPress={requestBack}
          className="h-10 w-10 items-center justify-center rounded-md active:bg-accent"
        >
          <Ionicons name="chevron-back" size={22} color={lightTheme.foreground} />
        </Pressable>
        {isEditing && draft ? (
          <Input
            testID="class-edit-name"
            accessibilityLabel={t("classDetail.classNameAria")}
            className="h-10 flex-1"
            value={draft.name ?? ""}
            onChangeText={(value) =>
              setDraft((d) => (d ? { ...d, name: value } : d))
            }
          />
        ) : (
          <Text
            role="heading"
            aria-level={1}
            className="shrink text-lg font-bold"
            numberOfLines={1}
          >
            {title}
          </Text>
        )}
        {chipKey && !isEditing ? (
          <Badge variant="secondary" testID="class-type-chip" className="self-center">
            <Text>{t(chipKey)}</Text>
          </Badge>
        ) : null}
        {isCanceled ? (
          <Badge variant="destructive">
            <Text>{t("classDetail.canceled")}</Text>
          </Badge>
        ) : null}
      </View>

      {isError ? (
        <ErrorState
          message={t("classDetail.couldNotLoad")}
          onRetry={() => refetch()}
        />
      ) : isPending ? (
        <View className="gap-3 p-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </View>
      ) : (
        <ScrollView className="flex-1" contentContainerClassName="gap-4 p-4 pb-10">
          {/* Info cards: Date, Time, Capacity, Level (2×2, mirrors web's grid) while editing; while reading
              (calendar.event-detail rule 28, UI idea 6) one header block, then the capacity line. */}
          <ClassWhenHeader
            editing={isEditing}
            date={active?.date || event.date}
            startTime={startTime}
            endTime={endTime}
            levelCode={levels?.find((level) => level.id === active?.levelId)?.code}
            clubName={active?.clubName}
            courtName={active?.courtName}
          >
            {isEditing ? (
            <View className="flex-row gap-3">
              <View className="flex-1 gap-2 rounded-lg border border-border bg-card p-3">
                <View className="flex-row items-center gap-1.5">
                  <Ionicons
                    name="calendar-outline"
                    size={14}
                    color={lightTheme.mutedForeground}
                  />
                  <Text className="text-xs text-muted-foreground">
                    {t("calendar.detail.date")}
                  </Text>
                </View>
                {isEditing && draft ? (
                  <View className="gap-2">
                    <DatePickerInput
                      testID="class-edit-date"
                      value={draft.date}
                      onChange={(value) =>
                        setDraft((d) => (d ? { ...d, date: value } : d))
                      }
                    />
                    {draft.recurrenceEnd && !draft.parentClassId ? (
                      <View className="gap-1">
                        <Text className="text-xs text-muted-foreground">
                          {t("calendar.detail.until")}
                        </Text>
                        <DatePickerInput
                          testID="class-edit-recurrence-end"
                          value={draft.recurrenceEnd}
                          onChange={(value) =>
                            setDraft((d) =>
                              d ? { ...d, recurrenceEnd: value } : d
                            )
                          }
                        />
                      </View>
                    ) : null}
                  </View>
                ) : (
                  <View>
                    <Text className="text-sm font-medium">
                      {dateLabel || "—"}
                    </Text>
                    {active?.recurrenceEnd && !active?.parentClassId ? (
                      <Text className="mt-0.5 text-xs text-muted-foreground">
                        {t("calendar.detail.untilDate", {
                          date: formatDay(active.recurrenceEnd, locale),
                        })}
                      </Text>
                    ) : null}
                  </View>
                )}
              </View>
              <View className="flex-1 gap-2 rounded-lg border border-border bg-card p-3">
                <View className="flex-row items-center gap-1.5">
                  <Ionicons
                    name="time-outline"
                    size={14}
                    color={lightTheme.mutedForeground}
                  />
                  <Text className="text-xs text-muted-foreground">
                    {t("calendar.detail.time")}
                  </Text>
                </View>
                {isEditing && draft ? (
                  <View className="gap-1.5">
                    <TimePickerInput
                      testID="class-edit-start-time"
                      value={draft.startTime}
                      onChange={(value) => {
                        setEndTimeError(undefined);
                        setDraft((d) => (d ? { ...d, startTime: value } : d));
                      }}
                    />
                    {/* classes.edit rule 7c: the new-class screen's guard (rule 8c) and its line. */}
                    <TimePickerInput
                      testID="class-edit-end-time"
                      value={draft.endTime}
                      from={draft.startTime}
                      onRefused={() => setEndTimeError(t("classDetail.new.mustBeAfterStart"))}
                      error={endTimeError}
                      onChange={(value) =>
                        setDraft((d) => (d ? { ...d, endTime: value } : d))
                      }
                    />
                  </View>
                ) : (
                  <Text className="text-sm font-medium">
                    {timeLabel || "—"}
                  </Text>
                )}
              </View>
            </View>
            ) : null}
            <View className={isEditing ? "flex-row gap-3" : undefined}>
              <View
                testID="class-detail-capacity"
                className={isEditing ? "flex-1 gap-2 rounded-lg border border-border bg-card p-3" : "gap-1"}
              >
                {isEditing ? (
                <View className="flex-row items-center gap-1.5">
                  <Ionicons
                    name="people-outline"
                    size={14}
                    color={lightTheme.mutedForeground}
                  />
                  <Text className="text-xs text-muted-foreground">
                    {t("calendar.detail.capacity")}
                  </Text>
                </View>
                ) : null}
                {isEditing && draft ? (
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      testID="class-edit-max-players-decrement"
                      accessibilityLabel={t("classDetail.decreaseCapacityAria")}
                      role="button"
                      onPress={() =>
                        setDraft((d) =>
                          d
                            ? { ...d, maxPlayers: Math.max(1, d.maxPlayers - 1) }
                            : d
                        )
                      }
                      className="h-7 w-7 items-center justify-center rounded-md border border-input active:bg-accent"
                    >
                      <Ionicons name="remove" size={14} color={lightTheme.foreground} />
                    </Pressable>
                    <Text className="w-6 text-center text-sm font-semibold">
                      {draft.maxPlayers}
                    </Text>
                    <Pressable
                      testID="class-edit-max-players-increment"
                      accessibilityLabel={t("classDetail.increaseCapacityAria")}
                      role="button"
                      onPress={() =>
                        setDraft((d) =>
                          d ? { ...d, maxPlayers: d.maxPlayers + 1 } : d
                        )
                      }
                      className="h-7 w-7 items-center justify-center rounded-md border border-input active:bg-accent"
                    >
                      <Ionicons name="add" size={14} color={lightTheme.foreground} />
                    </Pressable>
                  </View>
                ) : (
                  <>
                    <Text
                      className="text-sm font-medium"
                      accessibilityLabel={t("calendar.detail.capacity")}
                      accessibilityValue={{ text: maxPlayers ? `${filled}/${maxPlayers}` : "—" }}
                    >
                      {maxPlayers ? `${filled}/${maxPlayers}` : "—"}
                    </Text>
                    {/* PAD-920 (ND2): the open spots and "N pendentes", as on web. */}
                    {isCoach ? (
                      <OpenSpotsLine openSpots={maxPlayers - filled} invitations={invitations} />
                    ) : null}
                    {/* calendar.event-detail rule 27 (UI idea 3): the calendar card's fill bar,
                        fed by this box's own count. */}
                    <ClassCapacityBar
                      participants={countedParticipants}
                      presences={instance?.presences}
                      capacity={maxPlayers}
                      filled={filled}
                      status={active?.status ?? event.status}
                      ended={classEnded}
                      canManage={isCoach}
                      editing={isEditing}
                    />
                  </>
                )}
              </View>
              {isEditing ? (
              <View className="flex-1 gap-2 rounded-lg border border-border bg-card p-3">
                <Text className="text-xs text-muted-foreground">
                  {t("calendar.detail.level")}
                </Text>
                {isEditing && draft ? (
                  <Select
                    value={levelOptions.find((o) => o!.value === draft.levelId)}
                    onValueChange={(opt) =>
                      setDraft((d) =>
                        d
                          ? {
                              ...d,
                              levelId: (opt?.value as string) || undefined,
                            }
                          : d
                      )
                    }
                  >
                    <SelectTrigger
                      testID="class-edit-level-select"
                      accessibilityLabel={t("classDetail.classLevelAria")}
                      className="h-9"
                    >
                      <SelectValue
                        placeholder={t("calendar.detail.selectPlaceholder")}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {levelOptions.map((opt) => (
                        <SelectItem
                          key={opt!.value}
                          value={opt!.value}
                          label={opt!.label}
                        />
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Text className="text-sm font-medium">{levelLabel}</Text>
                )}
              </View>
              ) : null}
            </View>

            {/* Club · Court (clubs.courts rule 7, PAD-194) */}
            {isEditing ? (
            <View className="gap-2 rounded-lg border border-border bg-card p-3" testID="class-detail-place">
              <Text className="text-xs text-muted-foreground">{t("calendar.detail.club")}</Text>
              {isEditing && draft && clubCourts && clubCourts.length > 0 ? (
                <Select
                  value={courtOptions.find((o) => o!.value === String(draft.courtId ?? ""))}
                  onValueChange={(opt) =>
                    setDraft((d) => (d ? { ...d, courtId: opt?.value ? Number(opt.value) : null } : d))
                  }
                >
                  <SelectTrigger testID="class-edit-court-select" accessibilityLabel={t("calendar.detail.court")} className="h-9">
                    <SelectValue placeholder={t("calendar.detail.noCourt")} />
                  </SelectTrigger>
                  <SelectContent>
                    {courtOptions.map((opt) => (
                      <SelectItem key={opt!.value} value={opt!.value} label={opt!.label} />
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Text className="text-sm font-medium">
                  {(active?.clubName ?? "—") + (active?.courtName ? ` · ${active.courtName}` : "")}
                </Text>
              )}
            </View>
            ) : null}
          </ClassWhenHeader>

          {isRecurring && !isEditing ? (
            <View className="flex-row items-center gap-1.5">
              <Ionicons
                name="repeat-outline"
                size={14}
                color={lightTheme.mutedForeground}
              />
              <Text className="text-xs text-muted-foreground">
                {/* Two whole sentences rather than a translated "until"
                    glued onto an English stem — the separator and word
                    order are the translator's to choose. */}
                {instance?.recurrenceEnd
                  ? t("calendar.detail.recurringClassUntil", {
                      date: formatDay(instance.recurrenceEnd, locale),
                    })
                  : t("calendar.detail.recurringClass")}
              </Text>
            </View>
          ) : null}

          {/* Auto-notifications toggle (coach only, gated by the coach's
              global auto-invite setting like web's ClassDetailSheet). */}
          {/* PAD-793 (classes.create rule 6b): shown whatever the coach's engine state. */}
          {isCoach && event.type === "class" ? (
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
                      {t("calendar.detail.autoNotifications")}
                    </Text>
                    <Text className="text-xs text-muted-foreground">
                      {t("calendar.detail.autoNotificationsDescription")}
                    </Text>
                  </View>
                </View>
                <Switch
                  testID="class-auto-notify-toggle"
                  accessibilityLabel={t("calendar.detail.autoNotifications")}
                  checked={active?.notificationsEnabled ?? false}
                  onCheckedChange={(checked) =>
                    setDraft((d) =>
                      d ? { ...d, notificationsEnabled: checked } : d
                    )
                  }
                  disabled={!isEditing}
                />
              </View>
            </View>
          ) : null}

          {/* PAD-129: which eligibility tier applies, and the override editor in edit mode */}
          {isCoach && event?.type === "class" && active ? (
            <ClassEligibilityBlock
              current={active.eligibilityRules ?? null}
              effective={active.effectiveEligibilityRules ?? null}
              source={active.eligibilitySource ?? "coach"}
              editing={isEditing}
              onChange={(eligibilityRules) =>
                setDraft((d) => (d ? { ...d, eligibilityRules } : d))
              }
              openSpots={active.openSpotsVisible ?? null}
              effectiveOpenSpots={active.effectiveOpenSpotsVisible ?? false}
              openSpotsSource={active.openSpotsSource ?? "coach"}
              onOpenSpotsChange={(openSpotsVisible) =>
                setDraft((d) => (d ? { ...d, openSpotsVisible } : d))
              }
              autoInvites={active.autoInvites ?? null}
              effectiveAutoInvites={active.effectiveAutoInvites ?? false}
              autoInvitesSource={active.autoInvitesSource ?? "type"}
              onAutoInvitesChange={(autoInvites) =>
                setDraft((d) => (d ? { ...d, autoInvites } : d))
              }
            />
          ) : null}

          {/* Color — only in edit mode (mirrors web) */}
          {isEditing && draft ? (
            <View className="gap-2 rounded-lg border border-border bg-card p-3">
              <Text className="text-xs font-medium text-muted-foreground">
                {t("calendar.detail.color")}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {COLORS.map((color) => (
                  <Pressable
                    key={color}
                    testID={`class-edit-color-${color.slice(1)}`}
                    accessibilityLabel={t("calendar.detail.colorOption", { color })}
                    role="button"
                    onPress={() =>
                      setDraft((d) => (d ? { ...d, color } : d))
                    }
                    className={cn(
                      "h-8 w-8 rounded-full",
                      draft.color === color && "border-2 border-primary"
                    )}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <Separator />

          {/* Participants + attendance */}
          <View className="gap-2">
            {coachReadView ? (
              // PAD-771 (rule 5's named exception): the filled spots over the capacity and how
              // many are open; a not-coming student frees their spot here too.
              <View className="flex-row items-center justify-between gap-2">
                <View className="flex-1 gap-0.5">
                  <Text className="text-sm font-semibold">{t("calendar.participants.title")}</Text>
                  <Text testID="participants-enrolled" className="text-[13px] text-muted-foreground">
                    {t(header.key, header.values)}
                  </Text>
                </View>
                {!isCanceled ? (
                  <Button
                    testID="attendance-edit"
                    variant="ghost"
                    size="sm"
                    onPress={() => setIsMarking(true)}
                  >
                    <Text>
                      {attendanceAlreadyMarked
                        ? t("calendar.detail.editAttendance")
                        : t("calendar.detail.markAttendance")}
                    </Text>
                  </Button>
                ) : null}
              </View>
            ) : (
              <Text className="text-sm font-semibold">
                {/* PAD-313 (`calendar.event-detail` rule 5): the same count as the
                    capacity card above — a not-coming student is listed, visibly
                    not coming, and out of every count. */}
                {t("calendar.detail.participantsCount", {
                  label: t("calendar.detail.participants"),
                  current: filled,
                  max: maxPlayers || "—",
                })}
              </Text>
            )}
            {isEditing && draft ? (
              // classes.edit rule 9 (PAD-474): the same picker as web's sheet.
              <PlayerSelector
                players={coachPlayers ?? []}
                levels={levels ?? []}
                selectedPlayerIds={(draft.participants ?? []).map((p) => String(p.id))}
                classLevelId={draft.levelId ?? null}
                loading={coachPlayersLoading}
                onToggle={toggleDraftParticipant}
              />
            ) : participants.length === 0 ? (
              // calendar.event-detail rule 30: a student outside the class has an empty list but the
              // class's count in the header; "no participants" only when both agree.
              showsNoParticipantsLine(participants.length, filled) ? (
                <Text className="text-sm text-muted-foreground" testID="participants-empty">
                  {t("calendar.detail.noParticipants")}
                </Text>
              ) : null
            ) : coachReadView ? (
              <>
                <ParticipantGroups
                  participants={participants}
                  presences={instance?.presences}
                  roster={coachPlayers}
                  onOpen={setPopupRow}
                />
                <ParticipantSheet
                  row={popupRow}
                  onClose={() => setPopupRow(null)}
                  side={popupRow ? sideFor(popupRow.playerId) : undefined}
                />
              </>
            ) : (
              participants.map((participant) => (
                <ParticipantRow
                  key={String(participant.id)}
                  player={participant}
                  presence={instance?.presences?.find(
                    (presence) =>
                      String(presence.playerId) === String(participant.id)
                  )}
                  side={sideFor(String(participant.id))}
                  attendance={
                    attendance[String(participant.id)] ?? { status: null }
                  }
                  // PAD-313 rule 25: a student is only ever served their own
                  // presence, so `!isCoach` identifies their own row.
                  audience={isCoach ? "coach" : "student"}
                  onChange={(state) =>
                    setAttendance((prev) => ({
                      ...prev,
                      [String(participant.id)]: state,
                    }))
                  }
                  canMark={isCoach && !isCanceled && !isEditing}
                  classEnded={classEnded}
                />
              ))
            )}

            {isCoach && participants.length > 0 && !isCanceled && !isEditing && isMarking ? (
              <View className="gap-2">
                <Button
                  testID="attendance-confirm"
                  accessibilityLabel={t("classDetail.confirmAttendance")}
                  onPress={() => handleConfirmAttendance()}
                  disabled={!hasMarkedAttendance || confirmPresences.isPending}
                  className="mt-1"
                >
                  {confirmPresences.isPending ? (
                    <Spinner color={lightTheme.primaryForeground} />
                  ) : null}
                  <Text>{t("classDetail.confirmAttendance")}</Text>
                </Button>
                {/* PAD-659 (rule 22): cancelling returns to the grouped list and drops the draft. */}
                <Button
                  testID="attendance-edit-cancel"
                  variant="outline"
                  disabled={confirmPresences.isPending}
                  onPress={() => {
                    resetAttendanceDraft();
                    setIsMarking(false);
                  }}
                >
                  <Text>{t("common.cancel")}</Text>
                </Button>
              </View>
            ) : null}
          </View>

          {/* Replacement approval (semi-automatic mode, PAD-168) — mirrors
              web's ClassDetailSheet, which renders the same card between the
              attendance block and the Invited list. */}
          {isCoach && !isEditing && confirmPresences.isPending && semiAutomatic ? (
            // PAD-542: the confirm computes the suggestions; say so while it runs.
            <>
              <Separator />
              <View testID="suggestions-preparing" className="flex-row items-center gap-2">
                <Spinner />
                <Text className="text-sm text-muted-foreground">
                  {t("notificationsUi.replacementApproval.preparing")}
                </Text>
              </View>
            </>
          ) : null}

          {isCoach && !isEditing && approvalBundles.length > 0 ? (
            <>
              <Separator />
              {/* PAD-765 (rule 12): one card per pending bundle, oldest spot first. */}
              {approvalBundles.map((approvalBundle) => (
                <ReplacementApprovalCard
                  key={approvalBundle.bundleId}
                  bundle={approvalBundle}
                  allowDismiss
                  onResult={(action) => {
                    // PAD-545: an ignored list leaves the class; a fresh one can be asked for.
                    if (action === "dismiss") {
                      setApprovalBundles((prev) => prev.filter((b) => b.bundleId !== approvalBundle.bundleId));
                      setSuggestionsIgnored(true);
                    } else {
                      answeredBundleIdsRef.current.add(approvalBundle.bundleId);
                    }
                  }}
                />
              ))}
            </>
          ) : null}

          {/* PAD-920 (semi-auto-approval N1, N5): one card per group about to start, "Sim" and "Ignorar". */}
          {isCoach && !isEditing && engineApproval.cards.length > 0 ? (
            <>
              <Separator />
              {engineApproval.cards.map((card) => (
                <ReplacementApprovalCard
                  key={card.meta.requestId}
                  bundle={card.meta}
                  allowDismiss
                  onResult={(action) => {
                    // An approved card stays; an ignored one reads "Ignorado", the recompute beside it.
                    const result = action === "dismiss" ? "dismissed" : "approved";
                    dispatchEngineApproval({ type: "answered", requestId: card.meta.requestId, result });
                    if (action === "dismiss") setSuggestionsIgnored(true);
                  }}
                />
              ))}
            </>
          ) : null}

          {isCoach && !isEditing && approvalBundles.length === 0 && (suggestionsIgnored || engineApproval.dismissed) ? (
            <>
              <Separator />
              <Button
                testID="recompute-suggestions"
                variant="outline"
                disabled={recomputing}
                onPress={() => void recomputeSuggestions()}
              >
                {recomputing ? <Spinner /> : null}
                <Text>
                  {recomputing
                    ? t("notificationsUi.replacementApproval.preparing")
                    : t("notificationsUi.replacementApproval.recompute")}
                </Text>
              </Button>
            </>
          ) : null}

          {/* PAD-131 (rules 5, 7, 9): the coach decides each pending request. */}
          {isCoach && !isEditing && (instance?.joinRequests?.length ?? 0) > 0 ? (
            <>
              <Separator />
              <View className="gap-1" testID="class-join-requests">
                <Text className="py-1 text-sm font-semibold">
                  {t("calendar.joinRequest.coachTitle", { count: instance!.joinRequests!.length })}
                </Text>
                {instance!.joinRequests!.map((req) => (
                  <View
                    key={req.id}
                    className="flex-row items-center justify-between gap-2 py-1"
                    testID="class-join-request-row"
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-sm" numberOfLines={1}>
                        {displayName(req.playerId, req.playerName)}
                      </Text>
                      {/* PAD-358 (classes.academy-class-booking rule 5): the student's note. */}
                      {req.note ? (
                        <Text className="text-xs text-muted-foreground" testID="class-join-request-note">
                          {req.note}
                        </Text>
                      ) : null}
                      {/* PAD-672 (rule 20): the side asked for + "Usar … no perfil". */}
                      <JoinRequestSide request={req} />
                    </View>
                    <View className="flex-row gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={joinBusy}
                        onPress={() => void handleDecideJoinRequest(req.id, false)}
                        testID="class-join-reject"
                      >
                        <Text>{t("calendar.joinRequest.reject")}</Text>
                      </Button>
                      <Button
                        size="sm"
                        disabled={joinBusy}
                        onPress={() => void handleDecideJoinRequest(req.id, true)}
                        testID="class-join-accept"
                      >
                        <Text>{t("calendar.joinRequest.accept")}</Text>
                      </Button>
                    </View>
                  </View>
                ))}
              </View>
            </>
          ) : null}

          {/* Invited (N) — coach only, collapsible, live via SSE above. */}
          {isCoach && !isEditing && invitations.length > 0 ? (
            <>
              <Separator />
              <View className="gap-2">
                <Pressable
                  testID="class-invited-toggle"
                  accessibilityLabel={t("calendar.detail.invitedCount", {
                      count: invitations.length,
                    })}
                  role="button"
                  onPress={() => setInvitationsOpen((open) => !open)}
                  className="flex-row items-center justify-between py-1"
                >
                  <Text className="text-sm font-semibold">
                    {t("calendar.detail.invited", {
                      count: invitations.length,
                    })}
                  </Text>
                  <Ionicons
                    name={invitationsOpen ? "chevron-down" : "chevron-forward"}
                    size={16}
                    color={lightTheme.mutedForeground}
                  />
                </Pressable>
                {invitationsOpen ? (
                  <View className="gap-1.5">
                    {invitations.map((inv) => (
                      <View key={inv.id}>
                      <View
                        testID={`invitee-row-${inv.playerId}`}
                        className="flex-row items-center justify-between py-1"
                      >
                        <Text className="flex-1 text-sm" numberOfLines={1}>
                          {displayName(inv.playerId, inv.playerName)}
                        </Text>
                        {/* PAD-548 (calendar.event-detail rules 16–17): one outcome word, decided
                            by the server; actions only where `inviteeActionsFor` offers them.
                            PAD-920 (ND1, ND3): a new-engine row adds its tier text. */}
                        <InviteeOutcome inv={inv} />
                        {inviteeActionsFor(inv.outcome).length > 0 ? (
                          <Pressable
                            testID={`invitee-actions-${inv.playerId}`}
                            accessibilityLabel={t("calendar.detail.inviteeActions")}
                            role="button"
                            hitSlop={8}
                            onPress={() => setInviteeMenuFor((open) => (open === inv.id ? null : inv.id))}
                            className="ml-2 h-7 w-7 items-center justify-center rounded-full"
                          >
                            <Ionicons name="ellipsis-horizontal" size={18} color={lightTheme.mutedForeground} />
                          </Pressable>
                        ) : null}
                      </View>
                      {inviteeMenuFor === inv.id && inviteeActionsFor(inv.outcome).length > 0 ? (
                        <View className="flex-row flex-wrap justify-end gap-2 pb-1">
                          {inviteeActionsFor(inv.outcome).includes("accept") ? (
                            <Button
                              size="sm"
                              variant="outline"
                              testID={`invitee-mark-accepted-${inv.playerId}`}
                              onPress={() => {
                                setInviteeMenuFor(null);
                                void respondForInvitee(inv, "yes");
                              }}
                            >
                              <Text>{t("calendar.detail.markAccepted")}</Text>
                            </Button>
                          ) : null}
                          {inviteeActionsFor(inv.outcome).includes("decline") ? (
                            <Button
                              size="sm"
                              variant="outline"
                              testID={`invitee-mark-declined-${inv.playerId}`}
                              onPress={() => {
                                setInviteeMenuFor(null);
                                void respondForInvitee(inv, "no");
                              }}
                            >
                              <Text>{t("calendar.detail.markDeclined")}</Text>
                            </Button>
                          ) : null}
                          {inviteeActionsFor(inv.outcome).includes("delete") ? (
                            <Button
                              size="sm"
                              variant="destructive"
                              testID={`invitee-delete-${inv.playerId}`}
                              onPress={() => {
                                setInviteeMenuFor(null);
                                setInviteeToDelete(inv);
                              }}
                            >
                              <Text>{t("calendar.detail.deleteInvitation")}</Text>
                            </Button>
                          ) : null}
                        </View>
                      ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            </>
          ) : null}

          {/* PAD-547 (calendar.event-detail rules 19–20): the class's waiting list, coach only. */}
          {isCoach && !isEditing && instance ? (
            <>
              <Separator />
              <ClassWaitingListSection
                event={event}
                isRecurring={isRecurring}
                recurrenceEnd={instance.recurrenceEnd ?? null}
                rows={instance.waitingList ?? []}
                enrolledIds={(instance.participants ?? []).map((p) => p.id)}
                onChanged={() => void invalidateClassInstance(queryClient, event)}
              />
            </>
          ) : null}

          {/* PAD-664: a full class — join its waiting list, or see that the student is on it. */}
          {!isCoach &&
          !isEditing &&
          !isCanceled &&
          !myPresence &&
          !isParticipant &&
          (event.studentRelation === "full" || event.studentRelation === "waiting" || waitingJoined) ? (
            <>
              <Separator />
              {(event.studentRelation === "waiting" && !leftWaiting) || waitingJoined ? (
                <View
                  className="gap-1 rounded-md border border-border bg-muted/30 px-3 py-2"
                  testID="class-waiting-list-student"
                >
                  {joinedWaitingSide ? (
                    <>
                      <View className="flex-row items-center justify-between gap-2">
                        <Text testID="class-waiting-list-on" className="text-sm font-medium">
                          {t("calendar.sidePick.waitingTitle")}
                        </Text>
                        <Badge variant="warning">
                          <Text>{t("calendar.sidePick.waitingBadge")}</Text>
                        </Badge>
                      </View>
                      <Text testID="class-waiting-list-side-line" className="text-xs text-muted-foreground">
                        {t("calendar.sidePick.waitingLine", { side: t(sideWordKey(joinedWaitingSide)) })}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text testID="class-waiting-list-on" className="text-sm font-medium">
                        {t("calendar.waitingList.on")}
                      </Text>
                      <Text className="text-xs text-muted-foreground">{t("calendar.waitingList.onHint")}</Text>
                    </>
                  )}
                  {waitingLeaveId != null ? <WaitingListLeave lessonInstanceId={waitingLeaveId} onLeft={handleWaitingLeft} /> : null}
                </View>
              ) : (
                <View
                  className="gap-2 rounded-md border border-border bg-muted/30 px-3 py-2"
                  testID="class-waiting-list-student"
                >
                  <Text className="text-xs text-muted-foreground">{t("calendar.waitingList.fullHint")}</Text>
                  <Button
                    className="w-full"
                    disabled={joinBusy}
                    onPress={() => setSideSheet("waiting")}
                    testID="class-waiting-list-join"
                  >
                    <Text>{t("calendar.waitingList.join")}</Text>
                  </Button>
                </View>
              )}
            </>
          ) : null}

          {/* PAD-131: a student outside the class asks for the open spot
              (rule 1) or withdraws their pending ask (rule 4). */}
          {!isCoach &&
          !isEditing &&
          !isCanceled &&
          !myPresence &&
          !isParticipant &&
          event.studentRelation !== "full" &&
          event.studentRelation !== "waiting" &&
          !waitingJoined &&
          (event.openSpot || instance?.myJoinRequest) ? (
            <>
              <Separator />
              <View
                className="gap-2 rounded-md border border-border bg-muted/30 px-3 py-2"
                testID="class-join-request"
              >
                {instance?.myJoinRequest?.status === "pending" ? (
                  <>
                    {instance.myJoinRequest.side ? (
                      <View className="gap-1" testID="class-join-request-sent">
                        <View className="flex-row items-center justify-between gap-2">
                          <Text className="text-sm font-medium">{t("calendar.sidePick.sentTitle")}</Text>
                          <Badge variant="warning" testID="class-join-request-sent-badge">
                            <Text>{t("calendar.sidePick.sentBadge")}</Text>
                          </Badge>
                        </View>
                        <Text testID="class-join-request-sent-line" className="text-xs text-muted-foreground">
                          {event.coachName
                            ? t("calendar.sidePick.sentLine", {
                                side: t(sideWordKey(instance.myJoinRequest.side)),
                                coach: firstAndLastName(event.coachName),
                              })
                            : t("calendar.sidePick.sentLineNoCoach", {
                                side: t(sideWordKey(instance.myJoinRequest.side)),
                              })}
                        </Text>
                      </View>
                    ) : (
                      <Text className="text-sm font-medium">{t("calendar.joinRequest.pending")}</Text>
                    )}
                    <Button
                      variant="ghost"
                      disabled={joinBusy}
                      onPress={() => void handleWithdrawJoinRequest(instance!.myJoinRequest!.id)}
                      testID="class-join-withdraw"
                    >
                      <Text>{t("calendar.sidePick.cancelRequest")}</Text>
                    </Button>
                  </>
                ) : (
                  <>
                    {/* PAD-842 (event-detail rule 26): no "Está marcado!" here; this block shows only
                        while the student holds no place, which an accepted request outlives. */}
                    {joinRequestStatusKey(instance?.myJoinRequest) ? (
                      <Text className="text-xs text-muted-foreground" testID="class-join-request-status">
                        {t(joinRequestStatusKey(instance?.myJoinRequest)!)}
                      </Text>
                    ) : null}
                    {event.openSpot ? (
                      <>
                        <Button
                          disabled={joinBusy}
                          onPress={() => setSideSheet("request")}
                          testID="class-join-request-button"
                        >
                          <Text>{t("calendar.joinRequest.request")}</Text>
                        </Button>
                        <Text className="text-xs text-muted-foreground">
                          {event.coachName
                            ? t("calendar.joinRequest.requestHint", { coach: event.coachName })
                            : t("calendar.joinRequest.requestHintNoCoach")}
                        </Text>
                      </>
                    ) : null}
                  </>
                )}
              </View>
            </>
          ) : null}

          {/* Student: own status + cancel attendance. PAD-288/PAD-282: shown
              for a participant even before the occurrence has a presence row. */}
          {!isCoach && (myPresence || isParticipant) ? (
            <>
              <Separator />
              <View className="gap-2">
                <Text className="text-sm font-semibold">
                  {t("classDetail.yourAttendance")}
                </Text>
                <View className="flex-row items-center gap-2">
                  {/* PAD-313 rule 25: ONE state word, the same helper and the
                      same field the participant rows and the coach's Presences
                      tab use. This badge used to read `status`, then
                      `confirmed`, then `invited` — three columns, and the
                      `confirmed` branch called a cancellation a confirmation. */}
                  <Badge
                    variant={STATE_VARIANT[attendanceStateTone(displayStateOf(myState, classEnded))]}
                    testID="attendance-state"
                  >
                    <Text testID={`attendance-state-${myState}`}>{t(attendanceStateLabelKey(displayStateOf(myState, classEnded), "student"))}</Text>
                  </Badge>
                </View>

                {/* PAD-672 slice 3 (rule 13a): the student's own row — "Ambos → esquerda" once the
                    class is full and they play both sides. */}
                {myPresence?.side === "both" && assignedSideOf("both", myPresence.assignedSide) ? (
                  <Text className="text-sm" testID="class-own-assigned-side">
                    {t("calendar.side.yours")}: {t(sideLongKeyOf("both", myPresence.assignedSide))}
                  </Text>
                ) : null}

                {/* PAD-313 rule 25: the "not attending / justified absence"
                    panel and the separate early-decline button that used to sit
                    here are gone — the badge above is the state, and the one
                    action below is the only way to say it. */}
                {/* PAD-570 rule 27: "Vou" only once asked (the server's flag). */}
                {canConfirm ? (
                  <Button
                    testID="class-confirm-attendance"
                    accessibilityLabel={t("calendar.detail.confirmAttendance")}
                    onPress={handleConfirmMyAttendance}
                    disabled={confirming}
                  >
                    <Text>{t("calendar.detail.confirmAttendance")}</Text>
                  </Button>
                ) : null}

                {/* PAD-570 rule 28: "Não vou" is final — the hint and the chat
                    shortcut live where the come-back used to. */}
                {comeBackKind === "rejoin" ? (
                  <Button
                    testID="attendance-come-back"
                    accessibilityLabel={t("calendar.detail.comeBack")}
                    onPress={handleConfirmMyAttendance}
                    disabled={confirming}
                  >
                    <Text>{t("calendar.detail.comeBack")}</Text>
                  </Button>
                ) : null}
                {comeBackKind === "waiting_list" ? (
                  <View className="gap-2">
                    <Text className="text-xs text-muted-foreground" testID="attendance-come-back-spot-taken">
                      {t("calendar.detail.spotTaken")}
                    </Text>
                    <Button
                      testID="attendance-come-back-waiting-list"
                      accessibilityLabel={t("calendar.waitingList.join")}
                      variant="outline"
                      onPress={handleComeBackWaitingList}
                      disabled={joinBusy}
                    >
                      <Text>{t("calendar.waitingList.join")}</Text>
                    </Button>
                  </View>
                ) : null}
                {comeBackKind === "on_waiting_list" ? (
                  <Text className="text-xs text-muted-foreground" testID="attendance-come-back-on-waiting-list">
                    {t("calendar.detail.onWaitingList")}
                  </Text>
                ) : null}
                {(declined || comeBackKind === "final_hint") &&
                (comeBackKind === null || comeBackKind === "final_hint") ? (
                  <View className="gap-2" testID="class-declined-hint">
                    <Text className="text-xs text-muted-foreground">
                      {t("calendar.detail.declinedFinalHint")}
                    </Text>
                    {instance?.coachUserId ? (
                      <Button
                        testID="class-chat-coach"
                        accessibilityLabel={t("calendar.detail.declinedFinalChat")}
                        variant="outline"
                        onPress={openCoachChat}
                        disabled={openingChat}
                      >
                        <Text>{t("calendar.detail.declinedFinalChat")}</Text>
                      </Button>
                    ) : null}
                  </View>
                ) : null}

                {canCancel ? (
                  <Button
                    testID="class-cancel-attendance"
                    accessibilityLabel={t("calendar.detail.cancelAttendance")}
                    variant="outline"
                    onPress={() => setCancelOpen(true)}
                    disabled={cancelAttendance.isPending}
                  >
                    <Text className="text-destructive">
                      {t("calendar.detail.proactiveDecline")}
                    </Text>
                  </Button>
                ) : null}
              </View>
            </>
          ) : null}

          {feedback ? (
            <Text
              className="text-center text-sm text-muted-foreground"
              testID={`class-feedback-${feedbackKind ?? "message"}`}
            >
              {feedback}
            </Text>
          ) : null}

          <ClassCancellationsSection
            lessonId={instance?.lessonId}
            enabled={isCoach && isRecurring && !isEditing}
            formatDate={(iso) => formatDay(iso, locale)}
          />

          {/* Training planning. training.lesson-planning rule 10: every viewer sees the plan; only the
              coach edits it and loads the exercise library. */}
          <Separator />
          <PlanningSection
            exerciseIds={plannedExerciseIds}
            plannedExercises={instance?.plannedExercises}
            canManage={isCoach}
            onChange={setPlannedExerciseIds}
            disabled={!isCoach || isEditing}
            isEditing={isPlanningMode}
            onEditStart={startPlanning}
          />
          {isCoach ? (
            <>
              {isPlanningMode ? (
                <View className="flex-row gap-2">
                  <Button
                    variant="outline"
                    className="flex-1"
                    onPress={cancelPlanning}
                    disabled={confirmTraining.isPending}
                  >
                    <Text>{t("common.cancel")}</Text>
                  </Button>
                  <Button
                    testID="class-planning-save"
                    accessibilityLabel={t("classDetail.saveTrainingPlanAria")}
                    className="flex-1"
                    onPress={() => void handleSaveTraining()}
                    disabled={confirmTraining.isPending}
                  >
                    {confirmTraining.isPending ? (
                      <Spinner color={lightTheme.primaryForeground} />
                    ) : null}
                    <Text>
                      {confirmTraining.isPending
                        ? t("calendar.detail.saving")
                        : t("calendar.detail.confirm")}
                    </Text>
                  </Button>
                </View>
              ) : null}
            </>
          ) : null}

          {/* Coach actions: edit / notify / remind / delete */}
          {isCoach && !isEditing ? (
            <>
              <Separator />
              <ClassEvaluationsAction
                state={evaluationsAction}
                onRetry={() => void classEvaluations.refetch()}
                onOpen={() => {
                  if (!evaluationsRef) return;
                  router.push({
                    pathname: "/class-evaluations",
                    params: { model: evaluationsRef.model, id: String(evaluationsRef.id), date: evaluationsRef.date ?? "", name: title },
                  });
                }}
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="flex-1"
                  testID="class-edit"
                  accessibilityLabel={t("classDetail.editClassAria")}
                  onPress={startEdit}
                >
                  <Ionicons
                    name="pencil-outline"
                    size={16}
                    color={lightTheme.foreground}
                  />
                  <Text>{t("calendar.detail.edit")}</Text>
                </Button>
                {event.type === "class" ? (
                  <>
                    {/* classes.clone (PAD-524): the new-class screen, prefilled from the server's template. */}
                    <Button
                      variant="outline"
                      className="flex-1"
                      testID="class-clone"
                      accessibilityLabel={t("calendar.detail.clone")}
                      onPress={() =>
                        router.push({
                          pathname: "/class/new",
                          params: { cloneModel: String(event.model), cloneId: String(event.originalId), cloneDate: event.date },
                        })
                      }
                    >
                      <Ionicons name="copy-outline" size={16} color={lightTheme.foreground} />
                      <Text>{t("calendar.detail.clone")}</Text>
                    </Button>
                    <ClassNotifyAction state={notify} onOpen={() => setShowNotify(true)} />
                    <Button
                      variant="outline"
                      className="flex-1"
                      testID="class-remind"
                      accessibilityLabel={t("classDetail.sendRemindersAria")}
                      disabled={sendReminders.isPending}
                      onPress={() => void handleRemind()}
                    >
                      {sendReminders.isPending ? (
                        <Spinner size="small" color={lightTheme.foreground} />
                      ) : (
                        <Ionicons
                          name="notifications-outline"
                          size={16}
                          color={lightTheme.foreground}
                        />
                      )}
                      <Text>
                        {sendReminders.isPending
                          ? t("calendar.detail.sending")
                          : t("calendar.detail.remind")}
                      </Text>
                    </Button>
                  </>
                ) : null}
                <Button
                  variant="outline"
                  className="flex-1"
                  testID="class-delete"
                  accessibilityLabel={t("calendar.detail.deleteClass")}
                  onPress={() => setDeleteOpen(true)}
                  disabled={removeClass.isPending}
                >
                  {removeClass.isPending ? (
                    <Spinner color={lightTheme.destructive} />
                  ) : (
                    <Ionicons
                      name="trash-outline"
                      size={16}
                      color={lightTheme.destructive}
                    />
                  )}
                  <Text className="text-destructive">
                    {t("calendar.detail.delete")}
                  </Text>
                </Button>
              </View>
            </>
          ) : null}

          {isEditing ? (
            <View className="flex-row gap-2">
              <Button
                variant="outline"
                className="flex-1"
                testID="class-edit-cancel"
                accessibilityLabel={t("classDetail.cancelEditingAria")}
                onPress={cancelEdit}
                disabled={editClass.isPending}
              >
                <Text>{t("common.cancel")}</Text>
              </Button>
              <Button
                className="flex-1"
                testID="class-edit-save"
                accessibilityLabel={t("classDetail.saveChangesAria")}
                onPress={saveEdit}
                disabled={editClass.isPending}
              >
                {editClass.isPending ? (
                  <Spinner color={lightTheme.primaryForeground} />
                ) : null}
                <Text>
                  {editClass.isPending
                    ? t("calendar.detail.saving")
                    : t("common.save")}
                </Text>
              </Button>
            </View>
          ) : null}
        </ScrollView>
      )}

      {/* Edit scope choice for recurring classes */}
      {/* PAD-567 (attendance.validation rule 26): a cleared absence takes its seat back. */}
      <AlertDialog open={clearOverCapacity !== null} onOpenChange={(o) => !o && setClearOverCapacity(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("calendar.detail.clearOverCapacityTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("calendar.detail.clearOverCapacityBody", {
                filled: clearOverCapacity?.filled ?? 0,
                capacity: clearOverCapacity?.capacity ?? 0,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              testID="attendance-clear-over-capacity-confirm"
              accessibilityLabel={t("calendar.detail.clearOverCapacityConfirm")}
              onPress={() => {
                setClearOverCapacity(null);
                void handleConfirmAttendance(true);
              }}
            >
              <Text>{t("calendar.detail.clearOverCapacityConfirm")}</Text>
            </Button>
            <AlertDialogCancel>
              <Text>{t("calendar.detail.clearOverCapacityKeep")}</Text>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ClassScopeDialog
        open={editScopeOpen}
        mode="edit"
        onClose={() => setEditScopeOpen(false)}
        onConfirm={(scope) => void commitEdit(scope)}
      />

      <EligibilityConfirmDialog
        open={pendingEdit !== null}
        ineligible={ineligible}
        onCancel={() => {
          setPendingEdit(null);
          setIneligible([]);
        }}
        onConfirm={() => {
          const parked = pendingEdit;
          setPendingEdit(null);
          setIneligible([]);
          if (parked) void finalizeEdit(parked.changes, parked.scope);
        }}
      />
      {/* PAD-131 rule 7: accepting a request is a manual add — same warning. */}
      <EligibilityConfirmDialog
        open={pendingAccept !== null}
        ineligible={pendingAccept?.ineligible ?? []}
        sideGone={pendingAccept?.sideGone ?? null}
        onCancel={() => setPendingAccept(null)}
        onConfirm={() => {
          const parked = pendingAccept;
          setPendingAccept(null);
          if (parked) void handleDecideJoinRequest(parked.id, true, true);
        }}
      />
      <OverlapConfirmDialog
        open={overlapOpen}
        onCancel={() => setOverlapOpen(false)}
        onConfirm={proceedEdit}
      />

      {/* PAD-672 (join-requests rule 20): which side the student wants, before the ask is sent. */}
      {!isCoach ? (
        <ClassSideSheet
          open={sideSheet !== null}
          onClose={() => setSideSheet(null)}
          mode={sideSheet ?? "request"}
          event={event}
          profileSide={instance?.profileSide ?? event.profileSide ?? null}
          onRequestSent={(request) => void handleSideRequestSent(request)}
          onWaitingListJoined={handleSideWaitingJoined}
          onFailed={(err, mode) => void handleSideFailed(err, mode)}
          // PAD-929 (rule 22): a private lesson asks before the side; a stale answer re-reads it.
          privateWarning={needsPrivateLessonWarning(
            { classType: active?.classType ?? event.classType, studentRelation: event.studentRelation },
            sideSheet === "waiting" ? "waitlist" : "request",
          )}
          onPrivateUnconfirmed={() => void refreshInstance()}
        />
      ) : null}

      {/* Manual notification picker */}
      {event.type === "class" ? (
        <NotifyModal
          open={showNotify}
          onClose={() => setShowNotify(false)}
          event={event}
          existingPlayerIds={participants.map((p) => String(p.id))}
          onSent={() => setInvitationsOpen(true)}
        />
      ) : null}

      {/* PAD-548 (calendar.event-detail rule 18): the warning before a withdrawal. */}
      <AlertDialog open={inviteeToDelete !== null} onOpenChange={(open) => { if (!open) setInviteeToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("calendar.detail.deleteInvitation")}</AlertDialogTitle>
            <AlertDialogDescription>{t("calendar.detail.deleteInvitationWarning")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              testID="invitee-delete-confirm"
              variant="destructive"
              onPress={() => {
                const inv = inviteeToDelete;
                setInviteeToDelete(null);
                if (inv) void withdrawForInvitee(inv);
              }}
            >
              <Text>{t("calendar.detail.deleteInvitationConfirm")}</Text>
            </Button>
            <AlertDialogCancel testID="invitee-delete-cancel">
              <Text>{t("common.cancel")}</Text>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* classes.edit rule 10 (PAD-525, B-341): "Descartar alterações?" — Discard (leave; the draft is
          dropped, nothing is sent) or Keep editing (stay, every edit where it was). */}
      <AlertDialog
        open={discardAskOpen}
        onOpenChange={(open) => {
          setDiscardAskOpen(open);
          if (!open) setPendingLeave(null);
        }}
      >
        <AlertDialogContent testID="class-unsaved-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("classDetail.unsavedChanges.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("classDetail.unsavedChanges.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel testID="class-unsaved-keep" accessibilityLabel={t("classDetail.unsavedChanges.keepEditing")}>
              <Text>{t("classDetail.unsavedChanges.keepEditing")}</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              testID="class-unsaved-discard"
              accessibilityLabel={t("classDetail.unsavedChanges.discard")}
              className="bg-destructive"
              onPress={() => {
                setDiscardAskOpen(false);
                setIsEditing(false);
                setDraft(null);
                // The stack action runs once the draft is gone — before that, usePreventRemove
                // would stop it again.
                setLeaveAfterDiscard(pendingLeave);
                setPendingLeave(null);
              }}
            >
              <Text>{t("classDetail.unsavedChanges.discard")}</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ClassDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        event={event}
        title={title}
        isRecurring={isRecurring}
        attendanceRecorded={attendanceRecorded}
        onConfirm={handleDelete}
      />

      {/* Student cancel-attendance confirmation */}
      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {/* PAD-313 rule 25: the dialog's own question. This read
                  `calendar.detail.cancelAttendance` — the reminder bubble's
                  button label — so the title was a command, in the vocabulary
                  the founders objected to. */}
              {farCancelWords
                ? t("dashboard.farCancel.title", { ...farCancelWords })
                : t("calendar.detail.cancelAttendanceConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription testID={farCancelWords ? "far-cancel-body" : undefined}>
              {/* PAD-313 rule 25: the consequence lives here, not in a choice
                  between two buttons. Past the deadline it says so plainly. */}
              {farCancelWords
                ? t("dashboard.farCancel.body", { ...farCancelWords })
                : isLateCancellation
                  ? t("calendar.detail.cancelAttendanceLateBody")
                  : t("classDetail.cancelAttendanceDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              testID="class-cancel-attendance-confirm"
              accessibilityLabel={t("classDetail.confirmCancelAttendanceAria")}
              variant="destructive"
              onPress={handleCancelAttendance}
            >
              <Text>{farCancelWords ? t("dashboard.farCancel.confirm") : t("classDetail.cancelMySpot")}</Text>
            </Button>
            <AlertDialogCancel testID="class-cancel-attendance-keep">
              <Text>{farCancelWords ? t("dashboard.farCancel.keep") : t("calendar.detail.keepAttendance")}</Text>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* PAD-313 rule 25: the second confirmation dialog is gone with its
          button; the one above carries the deadline instead. */}
    </Screen>
  );
}
