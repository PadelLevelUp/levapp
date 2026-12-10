import { useState, useMemo, useEffect, useId } from "react";
import { ChevronDown, ChevronRight, Search, Send } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CoachPlayer, StudentGroup } from "@/types";
import { checkEligibility, sendManualNotifications, getNotificationGroups } from "@/api/notificationEngine";
import { PlayerSearchFeedback } from "@/components/players/PlayerSearchFeedback";
import { REFUSAL_GROUPS, REFUSAL_NOTICE_KEYS, coachDisplayName, notificationGroupLabel, runManualInviteFlow, searchRoster, splitBlockedByCause } from "@levelup/config";
import type { EligibilityCheckEntry } from "@/types";
import { EligibilityConfirmDialog } from "./EligibilityConfirmDialog";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";

const getInitials = (name: string) =>
  name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

type ApiError = { response?: { status?: number; data?: { code?: string } } };

interface PlayerToggleRowProps {
  playerId: string;
  name: string;
  levelCode?: string | null;
  /** PAD-497: said "no" to an invitation for this class — still selectable by the coach. */
  declined?: boolean;
  selected: boolean;
  onToggle: (playerId: string) => void;
  /** Group rows sit inside a bordered card, so they get slightly tighter spacing. */
  compact?: boolean;
}

/**
 * PAD-74: a single click target for the whole row.
 *
 * The row is a <label> bound to its checkbox via htmlFor, so clicking the
 * checkbox, the avatar or the name all produce exactly one toggle. The previous
 * markup had an onClick on the row AND an onCheckedChange on the checkbox, so
 * clicking the checkbox fired both handlers and the selection toggled twice —
 * which looked like the checkbox being completely unresponsive.
 */
function PlayerToggleRow({
  playerId,
  name,
  levelCode,
  declined = false,
  selected,
  onToggle,
  compact = false,
}: PlayerToggleRowProps) {
  const { t } = useTranslation();
  // useId (not the player id): the same player can legitimately appear in more
  // than one group and in the search results, and duplicate DOM ids would break
  // the label↔checkbox association.
  const checkboxId = useId();
  return (
    <label
      htmlFor={checkboxId}
      data-testid={`notify-player-${playerId}`}
      className={cn(
        "flex items-center gap-3 rounded-lg cursor-pointer transition-colors",
        compact ? "p-2" : "p-2.5",
        selected ? "bg-primary/10" : "hover:bg-muted"
      )}
    >
      <Checkbox id={checkboxId} checked={selected} onCheckedChange={() => onToggle(playerId)} />
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <div
          className={cn(
            "rounded-full bg-muted flex items-center justify-center text-xs font-medium shrink-0",
            compact ? "w-6 h-6" : "w-7 h-7"
          )}
        >
          {getInitials(name)}
        </div>
        <span className="text-sm truncate">{name}</span>
        {levelCode && <span className="text-xs text-muted-foreground shrink-0">{levelCode}</span>}
        {declined && (
          <span
            data-testid={`notify-declined-${playerId}`}
            className="text-xs text-destructive shrink-0"
          >
            {t("calendar.notify.declinedThisClass")}
          </span>
        )}
      </div>
    </label>
  );
}

interface ManualNotificationModalProps {
  open: boolean;
  onClose: () => void;
  eventModel: string;
  eventOriginalId: string;
  eventDate: string;
  coachPlayers: CoachPlayer[];
  existingPlayerIds: string[];
  className?: string;
}

export function ManualNotificationModal({
  open,
  onClose,
  eventModel,
  eventOriginalId,
  eventDate,
  coachPlayers,
  existingPlayerIds,
}: ManualNotificationModalProps) {
  const { t } = useTranslation();
  // PAD-683 (players.nickname rule 9): the picker, its search and its toasts name a student by
  // this coach's display name, read from the roster this modal is given; the group rows also
  // carry it from the server (rule 9a).
  const displayName = (playerId: string | number, fallback: string | null | undefined) =>
    coachDisplayName(coachPlayers, playerId, fallback);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [groups, setGroups] = useState<StudentGroup[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [loadingGroups, setLoadingGroups] = useState(false);

  const existingSet = useMemo(() => new Set(existingPlayerIds), [existingPlayerIds]);

  useEffect(() => {
    if (!open) return;
    setLoadingGroups(true);
    getNotificationGroups(eventModel, eventOriginalId, eventDate)
      .then(setGroups)
      .catch(() => setGroups([]))
      .finally(() => setLoadingGroups(false));
  }, [open, eventModel, eventOriginalId, eventDate]);

  // PAD-497: the class's decliners, from the groups (search rows come from the roster list).
  const declinedIds = useMemo(
    () => new Set(groups.flatMap((g) => g.players.filter((p) => p.declinedThisClass).map((p) => p.id))),
    [groups]
  );

  const allEligible = useMemo(
    () => coachPlayers.filter((p) => !existingSet.has(p.playerId)),
    [coachPlayers, existingSet]
  );

  const searchResults = useMemo(() => {
    if (!search) return [];
    // PAD-665: the shared name rule, best match first.
    return searchRoster(allEligible, search);
  }, [allEligible, search]);

  const togglePlayer = (playerId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(playerId) ? next.delete(playerId) : next.add(playerId);
      return next;
    });
  };

  const toggleGroup = (group: StudentGroup) => {
    const ids = group.players.map((p) => p.id);
    const allSel = ids.every((id) => selected.has(id));
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSel) {
        ids.forEach((id) => next.delete(id));
      } else {
        ids.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const toggleExpanded = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      next.has(groupId) ? next.delete(groupId) : next.add(groupId);
      return next;
    });
  };

  const isGroupAllSelected = (group: StudentGroup) =>
    group.players.length > 0 && group.players.every((p) => selected.has(p.id));

  const isGroupPartiallySelected = (group: StudentGroup) =>
    group.players.some((p) => selected.has(p.id)) && !isGroupAllSelected(group);

  // eligibility.enforcement rule 6a (PAD-562): inviting a student who fails the bar asks first,
  // through the same check and dialog the manual add uses; one dialog for the whole selection.
  const [pendingInvite, setPendingInvite] = useState<{
    failing: EligibilityCheckEntry[];
    proceed: () => Promise<void>;
  } | null>(null);

  const handleSend = async () => {
    if (selected.size === 0) return;
    setSending(true);
    try {
      await runManualInviteFlow<EligibilityCheckEntry>({
        playerIds: [...selected],
        check: async (ids) => (await checkEligibility(eventModel, eventOriginalId, eventDate, ids)).ineligible,
        send: (ids) => sendTo(ids),
        ui: { askEligibility: (failing, proceed) => setPendingInvite({ failing, proceed }) },
      });
    } finally {
      setSending(false);
    }
  };

  const sendTo = async (ids: string[]) => {
    setSending(true);
    try {
      const { sent, blocked } = await sendManualNotifications(
        eventModel,
        eventOriginalId,
        eventDate,
        ids
      );
      // A student can be skipped for two unrelated reasons, and the coach needs
      // to be told a different thing for each, so `blocked` is split by cause
      // rather than shown as one undifferentiated list.
      const split = splitBlockedByCause(blocked);
      const { unavailable, optedOut, alreadyInvited } = split;

      // PAD-107: students who marked themselves unavailable for this slot are
      // never notified — say so by name instead of silently under-reporting.
      if (unavailable.length > 0) {
        toast.error(
          t("calendar.unavailable.blocked", {
            count: unavailable.length,
            names: unavailable.map((b) => displayName(b.playerId, b.name)).filter(Boolean).join(", "),
          })
        );
      }
      // PAD-112: same idea for a student who turned invitations off. A silently
      // short count reads as a bug; naming them (and their own reason) makes it
      // legible as their choice.
      if (optedOut.length > 0) {
        toast.warning(
          t("calendar.notify.blockedByPreference", {
            names: optedOut.map((b) => displayName(b.playerId, b.name)).filter(Boolean).join(", "),
          }),
          { description: optedOut.map((b) => b.reason).filter(Boolean).join(" · ") || undefined },
        );
      }
      // PAD-620: a student who already holds an open invitation for this class is not
      // invited twice; say so by name, as a note rather than a failure.
      if (alreadyInvited.length > 0) {
        toast.warning(
          t("calendar.notify.alreadyInvited", {
            names: alreadyInvited.map((b) => displayName(b.playerId, b.name)).filter(Boolean).join(", "),
          }),
        );
      }
      // NM4 (PAD-966): the engine's refusals (no open place on their side, already in the class, another
      // class at that hour) and any cause the app does not know, each in its own words, never "indisponível".
      for (const group of REFUSAL_GROUPS) {
        if (split[group].length > 0) {
          toast.warning(
            t(REFUSAL_NOTICE_KEYS[group], {
              names: split[group].map((b) => displayName(b.playerId, b.name)).filter(Boolean).join(", "),
            }),
          );
        }
      }
      // PAD-107's ordering: don't crow "sent to 0 students" when everyone was
      // skipped — the error/warning above already told the whole story.
      if (sent > 0 || blocked.length === 0) {
        toast.success(t("calendar.notify.invitationSent", { count: sent }));
      }
      setSelected(new Set());
      setSearch("");
      onClose();
    } catch (err) {
      // PAD-798 (notifications.manual rule 10): the class started while the picker was open.
      const code = (err as ApiError).response?.data?.code;
      if (code === "CLASS_STARTED") {
        toast.error(t("calendar.notify.classStarted"));
        onClose();
      } else if (code === "NO_OPEN_SPOT") {
        // MANUAL-20: a full new-engine class refuses the whole send; the picker stays open.
        toast.error(t("calendar.notify.noOpenSpot"));
      } else {
        toast.error(t("calendar.notify.failedSendInvitations"));
      }
    } finally {
      setSending(false);
    }
  };

  const handleClose = () => {
    setSelected(new Set());
    setSearch("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-sm" data-testid="notify-students-dialog">
        <DialogHeader>
          <DialogTitle>{t("calendar.notify.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 max-h-[60vh] overflow-y-auto p-1">
          {/* Groups */}
          {loadingGroups ? (
            <p className="text-xs text-muted-foreground text-center py-2">{t("calendar.notify.loadingGroups")}</p>
          ) : (
            groups.map((group) => {
              const isExpanded = expandedGroups.has(group.id);
              const allSel = isGroupAllSelected(group);
              const partial = isGroupPartiallySelected(group);
              return (
                <div key={group.id} className="rounded-lg border overflow-hidden">
                  <div className="flex items-center gap-2 px-3 py-2.5 bg-muted/40">
                    <Checkbox
                      checked={allSel ? true : partial ? "indeterminate" : false}
                      onCheckedChange={() => toggleGroup(group)}
                      className="shrink-0"
                      aria-label={t("calendar.notify.selectAllIn", { group: notificationGroupLabel(group, t) })}
                    />
                    <button
                      type="button"
                      className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                      onClick={() => toggleExpanded(group.id)}
                      data-testid={`notify-group-${group.id}`}
                    >
                      <span className="text-sm font-medium truncate">{notificationGroupLabel(group, t)}</span>
                      <span className="text-xs text-muted-foreground shrink-0">
                        ({group.players.length})
                      </span>
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-muted-foreground ml-auto shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-muted-foreground ml-auto shrink-0" />
                      )}
                    </button>
                  </div>
                  {isExpanded && (
                    <div className="px-2 py-1 space-y-0.5">
                      {group.players.map((p) => (
                        <PlayerToggleRow
                          key={p.id}
                          playerId={p.id}
                          name={displayName(p.id, p.displayName ?? p.name)}
                          levelCode={p.levelCode}
                          declined={!!p.declinedThisClass}
                          selected={selected.has(p.id)}
                          onToggle={togglePlayer}
                          compact
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Individual search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder={t("calendar.notify.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>

          {search && (
            <div className="space-y-0.5">
              {searchResults.length === 0 ? (
                <PlayerSearchFeedback query={search} count={0} className="text-sm text-muted-foreground text-center py-3" />
              ) : (
                searchResults.map((p) => (
                  <PlayerToggleRow
                    key={p.playerId}
                    playerId={p.playerId}
                    name={displayName(p.playerId, p.displayName ?? p.name)}
                    levelCode={p.level?.code}
                    declined={declinedIds.has(p.playerId)}
                    selected={selected.has(p.playerId)}
                    onToggle={togglePlayer}
                  />
                ))
              )}
            </div>
          )}

          {!loadingGroups && groups.length === 0 && !search && (
            <p className="text-sm text-muted-foreground text-center py-4">
              {t("calendar.notify.noEligibleStudents")}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={handleClose} disabled={sending}>
            {t("common.cancel")}
          </Button>
          <Button data-testid="notify-students-send" disabled={selected.size === 0 || sending} onClick={handleSend}>
            <Send className="w-4 h-4 mr-2" />
            {selected.size > 0
              ? t("calendar.notify.sendToCount", { count: selected.size })
              : t("calendar.notify.send")}
          </Button>
        </DialogFooter>
      </DialogContent>
      <EligibilityConfirmDialog
        open={pendingInvite !== null}
        ineligible={pendingInvite?.failing ?? []}
        action="invite"
        onCancel={() => setPendingInvite(null)}
        onConfirm={() => {
          const proceed = pendingInvite?.proceed;
          setPendingInvite(null);
          if (proceed) void proceed();
        }}
      />
    </Dialog>
  );
}
