import { Ionicons } from "@expo/vector-icons";
import {
  blockedNames,
  acrossSidesLine,
  blockedReasons,
  coachDisplayName,
  lightTheme,
  notificationGroupLabel,
  runManualInviteFlow,
  REFUSAL_GROUPS,
  REFUSAL_NOTICE_KEYS,
  searchRoster,
  shouldReportSent,
  splitBlockedByCause,
} from "@levelup/config";
import { notificationEngineApi, playersApi } from "@levelup/api";
import type { EligibilityCheckEntry, SideAskEntry } from "@levelup/types";
import { PortalHost } from "@rn-primitives/portal";
import { EligibilityConfirmDialog } from "./eligibility-confirm-dialog";
import type { CalendarEvent, CoachPlayer, StudentGroup } from "@levelup/types";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Text } from "@/components/ui/text";
import { toast } from "@/components/ui/toast";
import { PlayerSearchFeedback } from "@/features/players/player-search-feedback";
import { cn } from "@/lib/utils";
import { useNotificationGroups, useSendManualNotifications } from "./hooks";

/** The PortalHost inside the notify modal the eligibility dialog draws into (PAD-562). */
const NOTIFY_PORTAL_HOST = "class-notify-portal";

interface NotifyModalProps {
  open: boolean;
  onClose: () => void;
  event: CalendarEvent;
  /** Player ids already on the class — excluded from the individual search. */
  existingPlayerIds: string[];
  /** Fires after a successful send, so the caller can e.g. open the Invited list. */
  onSent?: () => void;
}

/** Ports web's ManualNotificationModal.tsx: notification groups as
 * collapsible multi-select checkboxes, plus an individual player search,
 * both feeding one flat playerIds array into useSendManualNotifications —
 * matches exactly what web sends (group membership is just resolved to
 * playerIds client-side before the request). */
export function NotifyModal({
  open,
  onClose,
  event,
  existingPlayerIds,
  onSent,
}: NotifyModalProps) {
  const { t } = useTranslation();
  const [search, setSearch] = React.useState("");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(
    new Set()
  );

  const originalId = String(event.originalId);

  // Lazily enabled (only while the modal is open) via useNotificationGroups'
  // own `enabled: !!model && !!originalId && !!date` gate — passing
  // undefined args while closed disables both queries without needing to
  // touch features/calendar/hooks.ts.
  const { data: groups, isPending: loadingGroups } = useNotificationGroups(
    open ? event.model : undefined,
    open ? originalId : undefined,
    open ? event.date : undefined
  );
  const { data: allPlayers } = useQuery({
    queryKey: ["coach-players-all"],
    queryFn: playersApi.getCoachPlayers,
    enabled: open,
  });
  // PAD-683 (players.nickname rule 9): every row and toast here names a student by this coach's
  // display name, from the roster above; the group rows also carry it from the server (rule 9a).
  const displayName = (playerId: string | number | undefined, fallback: string | null | undefined) =>
    coachDisplayName(allPlayers, playerId, fallback);

  const sendNotifications = useSendManualNotifications();
  // eligibility.enforcement rule 6a (PAD-562): inviting a student who fails the bar asks first,
  // through the same check and dialog the class screen's add uses; one dialog for the selection.
  // The dialog portals into this modal's own host so it draws on top of the native sheet.
  const [pendingInvite, setPendingInvite] = React.useState<{
    failing: EligibilityCheckEntry[];
    proceed: () => Promise<void>;
  } | null>(null);

  // notifications.manual NM5 (the owner, 10 Dec 2026): a student whose side has no open place is invited
  // for the open side only once the coach says yes here; no sends nothing and keeps the choice.
  const [pendingAcross, setPendingAcross] = React.useState<{
    asked: SideAskEntry[];
    proceed: () => Promise<void>;
  } | null>(null);

  const existingSet = React.useMemo(
    () => new Set(existingPlayerIds),
    [existingPlayerIds]
  );

  // PAD-497: the class's decliners, from the groups (search rows come from the roster list).
  const declinedIds = React.useMemo(
    () =>
      new Set(
        (groups ?? []).flatMap((g) =>
          g.players.filter((p) => p.declinedThisClass).map((p) => p.id)
        )
      ),
    [groups]
  );

  const allEligible = React.useMemo(
    () => (allPlayers ?? []).filter((p) => !existingSet.has(p.playerId)),
    [allPlayers, existingSet]
  );

  const searchResults = React.useMemo(() => {
    if (!search) return [];
    // PAD-665: the shared name rule, best match first.
    return searchRoster(allEligible, search);
  }, [allEligible, search]);

  const togglePlayer = (playerId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(playerId)) next.delete(playerId);
      else next.add(playerId);
      return next;
    });
  };

  const isGroupAllSelected = (group: StudentGroup) =>
    group.players.length > 0 && group.players.every((p) => selected.has(p.id));

  const toggleGroup = (group: StudentGroup) => {
    const ids = group.players.map((p) => p.id);
    const allSel = isGroupAllSelected(group);
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (allSel ? next.delete(id) : next.add(id)));
      return next;
    });
  };

  const toggleExpanded = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const resetAndClose = () => {
    setSelected(new Set());
    setSearch("");
    onClose();
  };

  // The send button is held while the check runs too (web does the same with `sending`), so a
  // double tap cannot open the dialog twice or send twice through the fall-through.
  const [checking, setChecking] = React.useState(false);
  const handleSend = async () => {
    if (selected.size === 0 || checking) return;
    // MANUAL-21: the search's keyboard would cover the toast that answers the send.
    Keyboard.dismiss();
    setChecking(true);
    try {
      await runManualInviteFlow<EligibilityCheckEntry>({
        playerIds: [...selected],
        check: async (ids) =>
          notificationEngineApi.checkEligibility(event.model, String(event.originalId), event.date, ids),
        send: (ids, acrossSides) => sendTo(ids, acrossSides),
        ui: {
          askEligibility: (failing, proceed) => setPendingInvite({ failing, proceed }),
          askAcrossSides: (asked, proceed) => setPendingAcross({ asked, proceed }),
        },
      });
    } finally {
      setChecking(false);
    }
  };

  const sendTo = async (ids: string[], acrossSides?: string[]) => {
    try {
      const { sent, blocked } = await sendNotifications.mutateAsync({
        model: event.model,
        originalId,
        date: event.date,
        playerIds: ids,
        ...(acrossSides && acrossSides.length > 0 ? { acrossSides } : {}),
      });
      resetAndClose();
      onSent?.();

      // PAD-170 C6, porting web's ManualNotificationModal. iOS used to drop
      // `blocked` on the floor and report only "sent to N", so a coach whose
      // student had turned invitations off believed everyone was reached. The
      // two causes are told apart (`splitBlockedByCause`) because "they are
      // busy then" and "they turned invitations off" are different problems
      // with different fixes.
      const split = splitBlockedByCause(blocked);
      const { unavailable, optedOut, alreadyInvited } = split;

      // PAD-107: name whoever marked themselves unavailable for this slot.
      if (unavailable.length > 0) {
        toast.error(
          t("calendar.unavailable.blocked", {
            count: unavailable.length,
            names: blockedNames(unavailable, displayName),
          })
        );
      }
      // PAD-112: a student who blocked notifications is skipped; naming them
      // (and their own reason, when they gave one) makes the short count read
      // as their choice rather than as a failure. Same warning slot web uses
      // (PAD-239 added the variant; before that this sat in the error slot).
      if (optedOut.length > 0) {
        toast.warning(
          t("calendar.notify.blockedByPreference", {
            names: blockedNames(optedOut, displayName),
          }),
          blockedReasons(optedOut) || undefined
        );
      }
      // PAD-620: already holding an open invitation for this class — not invited twice.
      if (alreadyInvited.length > 0) {
        toast.warning(t("calendar.notify.alreadyInvited", { names: blockedNames(alreadyInvited, displayName) }));
      }
      // NM4 (PAD-966): the engine's refusals (no open place on their side, already in the class, another
      // class at that hour) and any cause the app does not know, each in its own words, never "indisponível".
      for (const group of REFUSAL_GROUPS) {
        if (split[group].length > 0) {
          toast.warning(t(REFUSAL_NOTICE_KEYS[group], { names: blockedNames(split[group], displayName) }));
        }
      }
      // PAD-107's ordering: no "invitations sent to 0" when everyone was
      // skipped — the toasts above already told the whole story.
      if (shouldReportSent(sent, blocked)) {
        toast.success(t("calendar.notify.invitationSent", { count: sent }));
      }
    } catch (err) {
      const code = (err as { response?: { data?: { code?: string } } }).response?.data?.code;
      // PAD-798 (notifications.manual rule 10): the class started while the picker was open.
      if (code === "CLASS_STARTED") {
        toast.error(t("calendar.notify.classStarted"));
        resetAndClose();
      } else if (code === "NO_OPEN_SPOT") {
        // MANUAL-20: a full new-engine class refuses the whole send; the picker stays open.
        toast.error(t("calendar.notify.noOpenSpot"));
      } else {
        toast.error(t("calendar.notify.failedSendInvitations"));
      }
    }
  };

  const GroupPlayerRow = ({
    player,
  }: {
    player: {
      id: string;
      name: string;
      displayName?: string;
      levelCode: string | null;
      declinedThisClass?: boolean;
    };
  }) => (
    <Pressable
      testID={`notify-player-${player.id}`}
      accessibilityLabel={displayName(player.id, player.displayName ?? player.name)}
      role="button"
      onPress={() => togglePlayer(player.id)}
      className={cn(
        "flex-row items-center gap-3 rounded-lg p-2",
        selected.has(player.id) ? "bg-primary/10" : "active:bg-accent"
      )}
    >
      <Checkbox
        checked={selected.has(player.id)}
        onCheckedChange={() => togglePlayer(player.id)}
      />
      <View className="min-w-0 flex-1 flex-row items-center gap-2">
        <Text className="flex-1 text-sm" numberOfLines={1}>
          {displayName(player.id, player.displayName ?? player.name)}
        </Text>
        {player.levelCode ? (
          <Text className="text-xs text-muted-foreground">
            {player.levelCode}
          </Text>
        ) : null}
        {player.declinedThisClass ? (
          <Text
            testID={`notify-declined-${player.id}`}
            className="text-xs text-destructive"
          >
            {t("calendar.notify.declinedThisClass")}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? resetAndClose() : null)}>
      <DialogContent testID="class-notify-dialog">
        <DialogHeader>
          <DialogTitle>{t("calendar.notify.title")}</DialogTitle>
        </DialogHeader>

        {/* PAD-838 (notifications.manual rule 11): the search sits above the list, and while a
            query is set its matches come first, so with the keyboard up the field and the first
            match stay in view; the list gives way to the keyboard (mobile.android-runtime
            rule 15), not the field or the buttons. */}
        <Input
          testID="class-notify-search"
          accessibilityLabel={t("calendar.notify.searchStudents")}
          placeholder={t("calendar.notify.searchPlaceholder")}
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          autoCapitalize="none"
        />

        <ScrollView className="max-h-96" keyboardShouldPersistTaps="handled">
          <View className="gap-3 p-1">
            {search ? (
              <View className="gap-0.5">
                {searchResults.length === 0 ? (
                  <PlayerSearchFeedback query={search} count={0} className="py-3 text-center text-sm text-muted-foreground" />
                ) : (
                  searchResults.map((p) => (
                    <GroupPlayerRow
                      key={p.playerId}
                      player={{
                        id: p.playerId,
                        name: displayName(p.playerId, p.displayName ?? p.name),
                        levelCode: p.level?.code ?? null,
                        declinedThisClass: declinedIds.has(p.playerId),
                      }}
                    />
                  ))
                )}
              </View>
            ) : null}
            {loadingGroups ? (
              <Text className="py-2 text-center text-xs text-muted-foreground">
                {t("calendar.notify.loadingGroups")}
              </Text>
            ) : (
              (groups ?? []).map((group) => {
                const isExpanded = expandedGroups.has(group.id);
                const allSel = isGroupAllSelected(group);
                // PAD-838 (notifications.groups rule 7): a default label in the coach's language.
                const label = notificationGroupLabel(group, t);
                return (
                  <View
                    key={group.id}
                    className="overflow-hidden rounded-lg border border-border"
                  >
                    <View className="flex-row items-center gap-2 bg-muted/40 px-3 py-2.5">
                      <Checkbox
                        testID={`notify-group-select-${group.id}`}
                        accessibilityLabel={t("calendar.notify.selectAllIn", {
                          group: label,
                        })}
                        checked={allSel}
                        onCheckedChange={() => toggleGroup(group)}
                      />
                      <Pressable
                        accessibilityLabel={label}
                        role="button"
                        onPress={() => toggleExpanded(group.id)}
                        className="min-w-0 flex-1 flex-row items-center gap-1.5"
                      >
                        <Text
                          className="flex-1 text-sm font-medium"
                          numberOfLines={1}
                        >
                          {label}
                        </Text>
                        <Text className="text-xs text-muted-foreground">
                          ({group.players.length})
                        </Text>
                        <Ionicons
                          name={isExpanded ? "chevron-down" : "chevron-forward"}
                          size={14}
                          color={lightTheme.mutedForeground}
                        />
                      </Pressable>
                    </View>
                    {isExpanded ? (
                      <View className="gap-0.5 px-2 py-1">
                        {group.players.map((p) => (
                          <GroupPlayerRow key={p.id} player={p} />
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            {!loadingGroups && (groups ?? []).length === 0 && !search ? (
              <Text className="py-4 text-center text-sm text-muted-foreground">
                {t("calendar.notify.noEligibleStudents")}
              </Text>
            ) : null}
          </View>
        </ScrollView>

        <DialogFooter className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1"
            testID="class-notify-cancel"
            accessibilityLabel={t("calendar.notify.cancel")}
            onPress={resetAndClose}
            disabled={sendNotifications.isPending}
          >
            <Text>{t("common.cancel")}</Text>
          </Button>
          <Button
            testID="class-notify-send"
            accessibilityLabel={t("calendar.notify.send")}
            className="flex-1"
            disabled={selected.size === 0 || sendNotifications.isPending || checking}
            onPress={() => void handleSend()}
          >
            {sendNotifications.isPending || checking ? (
              <Spinner size="small" color={lightTheme.primaryForeground} />
            ) : (
              <Ionicons
                name="send-outline"
                size={16}
                color={lightTheme.primaryForeground}
              />
            )}
            <Text>
              {selected.size > 0
                ? t("calendar.notify.sendToCount", { count: selected.size })
                : t("calendar.notify.send")}
            </Text>
          </Button>
        </DialogFooter>

        {/* PAD-562: the eligibility dialog portals into this modal's own host, last child as
            BlockerSheet does, so it draws on top of the native sheet. */}
        <EligibilityConfirmDialog
          open={pendingInvite !== null}
          ineligible={pendingInvite?.failing ?? []}
          action="invite"
          portalHost={NOTIFY_PORTAL_HOST}
          onCancel={() => setPendingInvite(null)}
          onConfirm={() => {
            const proceed = pendingInvite?.proceed;
            setPendingInvite(null);
            if (proceed) void proceed();
          }}
        />
        <AlertDialog open={pendingAcross !== null} onOpenChange={(next) => (!next ? setPendingAcross(null) : null)}>
          <AlertDialogContent testID="notify-across-sides-dialog" portalHost={NOTIFY_PORTAL_HOST}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("calendar.notify.acrossSides.title")}</AlertDialogTitle>
              <AlertDialogDescription>{t("calendar.notify.acrossSides.body")}</AlertDialogDescription>
            </AlertDialogHeader>
            <View className="gap-1">
              {(pendingAcross?.asked ?? []).map((entry) => {
                const line = acrossSidesLine(entry, displayName(entry.playerId, null));
                return (
                  <Text key={entry.playerId} testID={`notify-across-sides-${entry.playerId}`} className="text-sm">
                    {t(line.key, { name: line.name, side: t(line.sideKey), open: t(line.openSideKey) })}
                  </Text>
                );
              })}
            </View>
            <AlertDialogFooter>
              <AlertDialogCancel testID="notify-across-sides-cancel" onPress={() => setPendingAcross(null)}>
                <Text>{t("calendar.notify.acrossSides.cancel")}</Text>
              </AlertDialogCancel>
              <AlertDialogAction
                testID="notify-across-sides-confirm"
                onPress={() => {
                  const proceed = pendingAcross?.proceed;
                  setPendingAcross(null);
                  if (proceed) void proceed();
                }}
              >
                <Text>{t("calendar.notify.acrossSides.confirm")}</Text>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <PortalHost name={NOTIFY_PORTAL_HOST} />
      </DialogContent>
    </Dialog>
  );
}
