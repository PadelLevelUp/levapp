/**
 * PAD-547 (calendar.event-detail rules 19–20, notifications.waiting-list rules 18–22): the class's
 * waiting list on its detail sheet — who is on it, where each came from and (PAD-560) for how long,
 * a remove control per row, an edit control that moves a row between the scopes (rule 22), and
 * "Add to waiting list" for this class only, the whole series or a period (rules 18, 19, 19a).
 * Coach only. The picker is one search above a list of rows (B-421: no native select).
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, Pencil, Plus, Search, X } from "lucide-react";
import { useCoachDisplayName } from "@levelup/hooks";
import type { CoachClassWaitingListRow, CoachPlayer, EligibilityCheckEntry, PlayerSide } from "@levelup/types";
import {
  SIDE_CHOICE_ORDER,
  WAITING_LIST_MAX_PERIOD_CLASSES,
  WAITING_LIST_SCOPE_KEYS,
  clubTodayISO,
  describeIneligible,
  formatShortDate,
  coachListPreselectedSide,
  preselectedSide,
  requestedSideChipKey,
  resolveText,
  sideLabelKey,
  standingEndBounds,
  waitingListCandidates,
  waitingListDraftFor,
  waitingListOriginKey,
  waitingListPeriodValid,
  waitingListPickerOptions,
  waitingListRowIsManagedInSettings,
  waitingListScopeLabel,
  waitingListScopeOptions,
  waitingListScopeRequest,
  wholeSeriesEndPreview,
  type WaitingListDialogScope,
  type WaitingListPeriodMode,
} from "@levelup/config";
import { addToClassWaitingList, changeClassWaitingListScope, checkEligibility, removeFromClassWaitingList } from "@/api/notificationEngine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlayerSearchFeedback } from "@/components/players/PlayerSearchFeedback";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

interface Props {
  event: { model: string; originalId: string | number; date?: string | null; isRecurring?: boolean };
  /** The class recurs (the series scopes are offered); falls back to `event.isRecurring`. */
  isRecurring?: boolean;
  /** The series' end date (`YYYY-MM-DD`), for the whole-series "on the list until" line (rule 19). */
  recurrenceEnd?: string | null;
  rows: CoachClassWaitingListRow[];
  roster: CoachPlayer[];
  enrolledIds: Array<string | number>;
  /** Re-read the class after a change (the server's list is the truth). */
  onChanged: () => void;
}

export function ClassWaitingListSection({ event, isRecurring, recurrenceEnd, rows, roster, enrolledIds, onChanged }: Props) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  // PAD-660 rule 8: coach only — the rows print the coach's nickname for the student.
  const displayName = useCoachDisplayName();
  const [open, setOpen] = useState(rows.length > 0);
  const [dialog, setDialog] = useState<null | { editing: CoachClassWaitingListRow | null }>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const recurring = isRecurring ?? event.isRecurring === true;

  const remove = async (row: CoachClassWaitingListRow) => {
    setRemovingId(row.id);
    try {
      await removeFromClassWaitingList(row.id);
      onChanged();
    } catch {
      toast({ variant: "destructive", title: t("common.somethingWentWrong") });
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div data-testid="class-waiting-list">
      <button
        type="button"
        data-testid="class-waiting-list-toggle"
        aria-expanded={open}
        className="flex items-center justify-between w-full text-sm font-medium py-1"
        onClick={() => setOpen((o) => !o)}
      >
        <span>{t("calendar.detail.waitingList", { count: rows.length })}</span>
        {open ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 space-y-1">
          {rows.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("calendar.detail.waitingListEmpty")}</p>
          ) : (
            rows.map((row) => {
              const scope = waitingListScopeLabel(row, (iso) => formatShortDate(iso, i18n.language));
              const managed = waitingListRowIsManagedInSettings(row);
              return (
                <div
                  key={row.id}
                  data-testid={`class-waiting-list-row-${row.playerId}`}
                  data-origin={row.origin}
                  data-scope={row.scope}
                  className="flex items-center justify-between gap-2 py-1"
                >
                  <div className="flex flex-col min-w-0">
                    <span className="text-sm flex items-center gap-1.5">
                      {displayName(row.playerId, row.playerName)}
                      {/* PAD-803 (rule 18a): the side the row waits for; none on a row stored before it. */}
                      {requestedSideChipKey(row.side) ? (
                        <Badge variant="secondary" data-testid={`class-waiting-list-side-${row.playerId}`} data-side={row.side ?? undefined}>
                          {t(requestedSideChipKey(row.side) as string)}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {t(waitingListOriginKey(row))} · {t(scope.key, scope.params)}
                    </span>
                    {managed ? (
                      <span data-testid={`class-waiting-list-managed-${row.playerId}`} className="text-[11px] text-muted-foreground italic">
                        {t("calendar.detail.waitingListManagedInSettings")}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-0.5">
                    {/* Rule 22: a coach-wide standing row is changed in Settings, not here. */}
                    {!managed ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        data-testid={`class-waiting-list-edit-${row.playerId}`}
                        aria-label={t("calendar.detail.waitingListEditRow")}
                        onClick={() => setDialog({ editing: row })}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled={removingId === row.id}
                      data-testid={`class-waiting-list-remove-${row.playerId}`}
                      aria-label={t("calendar.detail.waitingListRemove")}
                      onClick={() => remove(row)}
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
          <Button
            variant="outline"
            size="sm"
            className="mt-1 gap-1"
            data-testid="class-waiting-list-add"
            onClick={() => setDialog({ editing: null })}
          >
            <Plus className="w-3.5 h-3.5" />
            {t("calendar.detail.waitingListAdd")}
          </Button>
        </div>
      )}
      <ClassWaitingListDialog
        open={dialog !== null}
        editing={dialog?.editing ?? null}
        onClose={() => setDialog(null)}
        event={event}
        isRecurring={recurring}
        recurrenceEnd={recurrenceEnd ?? null}
        candidates={waitingListCandidates(roster, enrolledIds, rows)}
        onSaved={() => {
          setDialog(null);
          setOpen(true);
          onChanged();
        }}
      />
    </div>
  );
}

function ClassWaitingListDialog({
  open,
  editing,
  onClose,
  event,
  isRecurring,
  recurrenceEnd,
  candidates,
  onSaved,
}: {
  open: boolean;
  /** Rule 22: the row being moved between scopes; null when adding. */
  editing: CoachClassWaitingListRow | null;
  onClose: () => void;
  event: Props["event"];
  isRecurring: boolean;
  recurrenceEnd: string | null;
  candidates: CoachPlayer[];
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const displayName = useCoachDisplayName();
  const [playerId, setPlayerId] = useState<string>("");
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<WaitingListDialogScope>("occurrence");
  const [periodMode, setPeriodMode] = useState<WaitingListPeriodMode>("classes");
  const [today, setToday] = useState(() => new Date());
  const [{ classes, expiresOn }, setPeriod] = useState(() => {
    const { classes: c, expiresOn: e } = waitingListDraftFor(null, new Date());
    return { classes: c, expiresOn: e };
  });
  const setClasses = (next: number) => setPeriod((p) => ({ ...p, classes: next }));
  const setExpiresOn = (next: string) => setPeriod((p) => ({ ...p, expiresOn: next }));
  const [ineligible, setIneligible] = useState<EligibilityCheckEntry[]>([]);
  const [saving, setSaving] = useState(false);
  // PAD-803 (rule 18a): the side the student waits for. The dialog starts on Ambos for every student
  // (`coachListPreselectedSide`, held for the owner); the profile side keeps its "Habitual" tag.
  // Adding only: a change of scope keeps the row's side.
  const [side, setSide] = useState<PlayerSide | null>(null);
  const habitual = useMemo(
    () => preselectedSide(candidates.find((c) => String(c.playerId) === playerId)?.side),
    [candidates, playerId],
  );
  // A new student, or the dialog reopening, starts again on the default: a pick does not carry over.
  useEffect(() => setSide(coachListPreselectedSide(habitual)), [habitual, playerId, open]);
  // PAD-724 (PAD-669 R5, waiting-list rule 18): adding a student who fails the bar asks first — the
  // warning shows in the dialog and the button turns into "Adicionar mesmo assim" (no nested modal).
  const [warned, setWarned] = useState(false);

  useEffect(() => {
    if (!open) return;
    const now = new Date();
    setToday(now);
    setSearch("");
    setIneligible([]);
    // Rule 22: an edit opens on the row's scope and end (the shared draft); an add on this class only.
    const draft = waitingListDraftFor(editing, now);
    setScope(draft.scope);
    setPeriodMode(draft.periodMode);
    setPeriod({ classes: draft.classes, expiresOn: draft.expiresOn });
    setPlayerId(editing ? String(editing.playerId) : "");
    if (editing) return;
    // Rule 20: mark who would fail the class's bar today, as the class editor's picker does.
    if (candidates.length === 0) return;
    checkEligibility(event.model, String(event.originalId), event.date, candidates.map((c) => c.playerId))
      .then(({ ineligible: failing }) => setIneligible(failing))
      .catch(() => setIneligible([]));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const reasonsById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of describeIneligible(ineligible)) map.set(String(s.playerId), s.reasons.map((r) => resolveText(t, r)));
    return map;
  }, [ineligible, t]);

  const { min, max } = standingEndBounds(today);
  const periodValid = waitingListPeriodValid(scope, periodMode, classes, expiresOn, today);
  const scopes = waitingListScopeOptions(isRecurring);
  const seriesUntil = formatShortDate(wholeSeriesEndPreview(recurrenceEnd, clubTodayISO(today)), i18n.language);
  // PAD-558 (rule 20): the search narrows what is offered; the chosen student stays listed.
  const offered = useMemo(() => waitingListPickerOptions(candidates, search, playerId || null), [candidates, search, playerId]);
  const matchCount = useMemo(() => waitingListPickerOptions(candidates, search, null).length, [candidates, search]);

  const chosenIneligible = !editing && !!playerId && reasonsById.has(String(playerId));
  useEffect(() => setWarned(false), [playerId, open]);

  const confirm = async () => {
    if (!playerId || !periodValid || (!editing && !side)) return;
    if (chosenIneligible && !warned) {
      setWarned(true);
      return;
    }
    setSaving(true);
    const req = waitingListScopeRequest(scope, periodMode, classes, expiresOn);
    try {
      if (editing) {
        await changeClassWaitingListScope(editing.id, req);
      } else {
        const result = await addToClassWaitingList({
          model: event.model,
          originalId: event.originalId,
          date: event.date,
          playerId: Number(playerId),
          side,
          ...req,
        });
        if (result.action === "already_on_list") toast({ title: t("calendar.detail.waitingListAlready") });
      }
      onSaved();
    } catch {
      toast({ variant: "destructive", title: t(editing ? "calendar.detail.waitingListChangeFailed" : "calendar.detail.waitingListAddFailed") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="class-waiting-list-dialog">
        <DialogHeader>
          <DialogTitle>{t(editing ? "calendar.detail.waitingListEdit" : "calendar.detail.waitingListAdd")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-1">
          {editing ? (
            <p data-testid="class-waiting-list-editing-name" className="text-sm font-medium">{displayName(editing.playerId, editing.playerName)}</p>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  data-testid="class-waiting-list-search"
                  aria-label={t("calendar.detail.waitingListSearch")}
                  placeholder={t("calendar.detail.waitingListSearch")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 pl-8 text-sm"
                />
              </div>
              {/* B-421 (rule 20): the offered students are visible rows the search narrows — no select. */}
              <div data-testid="class-waiting-list-candidates" className="max-h-52 overflow-y-auto overscroll-contain space-y-1">
                {offered.length === 0 && !search.trim() ? (
                  <p className="text-xs text-muted-foreground px-1">{t("calendar.detail.waitingListNoMatch")}</p>
                ) : (
                  <>
                  {/* players.search rule 10: counts the matches, not the chosen student the picker keeps listed. */}
                  <PlayerSearchFeedback query={search} count={matchCount} className="text-xs text-muted-foreground px-1" />
                  {offered.map((c) => {
                    const id = String(c.playerId);
                    const reasons = reasonsById.get(id);
                    const chosen = playerId === id;
                    return (
                      <button
                        type="button"
                        key={id}
                        data-testid={`class-waiting-list-candidate-${id}`}
                        data-ineligible={reasons ? true : undefined}
                        aria-pressed={chosen}
                        onClick={() => setPlayerId(id)}
                        className={`w-full text-left rounded-md border px-3 py-2 transition-colors ${
                          chosen ? "border-primary bg-primary/10" : "border-border hover:bg-muted/50"
                        }`}
                      >
                        <span className="text-sm">{displayName(c.playerId, c.name)}</span>
                        {reasons ? (
                          <div data-testid={`class-waiting-list-ineligible-${id}`} className="mt-1 text-[11px] text-warning">
                            <p className="flex items-center gap-1 font-medium">
                              <AlertTriangle className="w-3 h-3" />
                              {t("calendar.detail.waitingListIneligibleHint")}
                            </p>
                            <ul className="ml-4 list-disc text-muted-foreground">
                              {reasons.map((r, i) => <li key={i}>{r}</li>)}
                            </ul>
                          </div>
                        ) : null}
                      </button>
                    );
                  })}
                  </>
                )}
              </div>
            </>
          )}
          {!editing && playerId ? (
            // PAD-803 (rule 18a): the same cards as the standing list (AddToStandingWaitingListDialog).
            <div className="space-y-1" data-testid="class-waiting-list-side">
              <span className="text-sm font-medium">{t("calendar.sidePick.standing.label")}</span>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("calendar.sidePick.standing.label")}>
                {SIDE_CHOICE_ORDER.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    role="radio"
                    aria-checked={side === opt}
                    data-testid={`class-waiting-list-side-${opt}`}
                    onClick={() => setSide(opt)}
                    className={`px-3 py-1.5 rounded-md text-sm border transition-colors flex items-center gap-1.5 ${
                      side === opt ? "bg-primary text-primary-foreground border-primary" : "border-border hover:bg-muted"
                    }`}
                  >
                    {t(sideLabelKey(opt))}
                    {habitual === opt ? (
                      <Badge variant="secondary" data-testid={`class-waiting-list-side-usual-${opt}`}>
                        {t("calendar.sidePick.usual")}
                      </Badge>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="space-y-1">
            <span className="text-sm font-medium">{t("calendar.detail.waitingListScope")}</span>
            <div className="flex flex-wrap gap-2">
              {scopes.map((s) => (
                <Button
                  key={s}
                  type="button"
                  size="sm"
                  variant={scope === s ? "default" : "outline"}
                  data-testid={`class-waiting-list-scope-${s}`}
                  aria-pressed={scope === s}
                  onClick={() => setScope(s)}
                >
                  {t(WAITING_LIST_SCOPE_KEYS[s])}
                </Button>
              ))}
            </div>
          </div>
          {scope === "series" ? (
            // Rule 19: the whole series asks nothing more; it says the date the entry will run to.
            <p data-testid="class-waiting-list-series-until" className="text-xs text-muted-foreground">
              {t("calendar.detail.waitingListSeriesRunsTo", { date: seriesUntil })}
            </p>
          ) : null}
          {scope === "period" ? (
            // Rule 19a: exactly one of a number of classes or an end date.
            <div className="space-y-3">
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={periodMode === "classes" ? "default" : "outline"}
                  data-testid="class-waiting-list-period-classes"
                  aria-pressed={periodMode === "classes"}
                  onClick={() => setPeriodMode("classes")}
                >
                  {t("calendar.detail.waitingListPeriodClasses")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={periodMode === "date" ? "default" : "outline"}
                  data-testid="class-waiting-list-period-date"
                  aria-pressed={periodMode === "date"}
                  onClick={() => setPeriodMode("date")}
                >
                  {t("calendar.detail.waitingListPeriodUntil")}
                </Button>
              </div>
              {periodMode === "classes" ? (
                <label className="block space-y-1">
                  <span className="text-sm font-medium">{t("calendar.detail.waitingListClasses")}</span>
                  <Input
                    type="number"
                    min={1}
                    max={WAITING_LIST_MAX_PERIOD_CLASSES}
                    data-testid="class-waiting-list-classes"
                    value={classes}
                    onChange={(e) => setClasses(Math.max(1, Math.min(WAITING_LIST_MAX_PERIOD_CLASSES, Number(e.target.value) || 1)))}
                    className="h-9 w-24 text-sm"
                  />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-sm font-medium">{t("players.endDate")}</span>
                  <Input
                    type="date"
                    data-testid="class-waiting-list-end-date"
                    min={min}
                    max={max}
                    value={expiresOn}
                    onChange={(e) => setExpiresOn(e.target.value)}
                    className="h-9 text-sm"
                  />
                </label>
              )}
            </div>
          ) : null}
        </div>
        {warned && chosenIneligible ? (
          <div data-testid="class-waiting-list-eligibility-warning" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            <p className="font-medium">{t("calendar.eligibilityConfirm.waitingListTitle")}</p>
            <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
              {(reasonsById.get(String(playerId)) ?? []).map((r) => <li key={r}>{r}</li>)}
            </ul>
            <p className="mt-1 text-xs text-muted-foreground">{t("calendar.eligibilityConfirm.waitingListBody")}</p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={confirm} disabled={saving || !playerId || !periodValid || (!editing && !side)} data-testid="class-waiting-list-confirm">
            {saving && <Loader2 className="mr-2 w-4 h-4 animate-spin" />}
            {t(editing ? "common.save" : warned && chosenIneligible ? "calendar.eligibilityConfirm.confirm" : "calendar.detail.waitingListAdd")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
