import { calendarApi, classesApi, notificationEngineApi } from "@levelup/api";
import type {
  CalendarEvent,
  EngineExplain,
  InviteSimulationRequest,
  Player,
} from "@levelup/types";
import { useDebouncedText } from "@/lib/useDebouncedText";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { classDayParts, clubTodayISO } from "@levelup/config";
import { useCoachDisplayName } from "@levelup/hooks";
import { useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";
import { PlayerSearchFeedback } from "@/features/players/player-search-feedback";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { EngineLookupVerdict, NewEngineResults } from "./understand-invites-new-engine";

/**
 * PAD-196 — "Understand invites" on iOS (settings.tutorials rules 3–9).
 *
 * Same three steps and the same rendering order as web's
 * UnderstandInvitesTutorial, fed by the same `@levelup/api` calls and the same
 * `@levelup/config` formatter — the shells differ in presentation only.
 * Pickers are Pressable rows (an @rn-primitives Select's portal is invisible
 * to Maestro), each with a testID the flow can target.
 */

const WEEKS_AHEAD = 4;

function isoDate(date: Date): string {
  return clubTodayISO(date); // B-060: that instant's date on the club's clock
}

function isPickableClass(event: CalendarEvent): boolean {
  return (
    event.type === "class" &&
    event.status !== "canceled" &&
    (event.participantCount ?? 0) > 0
  );
}

/** PAD-683: the class's participants are a shared payload, so the coach's name for each is resolved here. */
function playerLabel(player: Player, displayName: (id: string | number, fallback: string) => string): string {
  return displayName(player.id, player.user?.name ?? `#${player.id}`);
}

export function UnderstandInvitesTutorial() {
  const { t, i18n } = useTranslation();
  const displayName = useCoachDisplayName(); // PAD-683 rule 9b: the coach's name for each participant
  const [selectedClass, setSelectedClass] = React.useState<CalendarEvent | null>(null);
  const [selectedPlayer, setSelectedPlayer] = React.useState<Player | null>(null);

  const from = React.useMemo(() => new Date(), []);
  const classesQuery = useQuery({
    queryKey: ["tutorial-classes", isoDate(from)],
    queryFn: () =>
      calendarApi.getCalendarEvents(
        isoDate(from),
        isoDate(new Date(from.getTime() + WEEKS_AHEAD * 7 * 86_400_000)),
      ),
    select: (events) =>
      events
        .filter(isPickableClass)
        .sort((a, b) => `${a.date}${a.startTime}`.localeCompare(`${b.date}${b.startTime}`)),
  });

  const playersQuery = useQuery({
    queryKey: [
      "tutorial-class-players",
      selectedClass?.model,
      selectedClass?.originalId,
      selectedClass?.date,
    ],
    queryFn: () => classesApi.getClassInstance(selectedClass!),
    enabled: selectedClass !== null,
    select: (instance) => instance.participants ?? [],
  });

  const request: InviteSimulationRequest | null =
    selectedClass && selectedPlayer
      ? {
          model: selectedClass.model,
          originalId: selectedClass.originalId,
          date: selectedClass.date,
          departingPlayerId: selectedPlayer.id,
        }
      : null;

  const simulationQuery = useQuery({
    queryKey: ["tutorial-simulation", request],
    queryFn: () => notificationEngineApi.simulateInvites(request!),
    enabled: request !== null,
    // "As of now": never serve a cached answer for a new visit (rule 8).
    staleTime: 0,
  });

  const pickClass = (event: CalendarEvent) => {
    setSelectedClass(event);
    setSelectedPlayer(null);
  };

  return (
    <View className="gap-3" testID="tutorial-understand-invites-screen">
      <Card>
        <CardHeader>
          <CardTitle>{t("tutorials.understandInvites.title")}</CardTitle>
          <CardDescription>{t("tutorials.understandInvites.intro")}</CardDescription>
        </CardHeader>
        <CardContent className="gap-5">
          {/* Step 1 — class */}
          <View className="gap-2">
            <Text className="text-sm font-semibold">
              {t("tutorials.understandInvites.stepClass")}
            </Text>
            {classesQuery.isPending && (
              <Text className="text-sm text-muted-foreground">
                {t("tutorials.understandInvites.loadingClasses")}
              </Text>
            )}
            {classesQuery.data && classesQuery.data.length === 0 && (
              <Text className="text-sm text-muted-foreground">
                {t("tutorials.understandInvites.noClasses")}
              </Text>
            )}
            {classesQuery.data?.map((event) => {
              const selected = selectedClass?.id === event.id;
              return (
                <Pressable
                  key={event.id}
                  testID={`tutorial-class-${event.id}`}
                  accessibilityLabel={event.title}
                  accessibilityState={{ selected }}
                  role="button"
                  onPress={() => pickClass(event)}
                  className={cn(
                    "rounded-lg border px-3 py-2 active:opacity-70",
                    selected ? "border-primary bg-primary/10" : "border-border",
                  )}
                >
                  <Text className="text-sm font-medium">{event.title}</Text>
                  <Text className="text-xs text-muted-foreground">
                    {/* PAD-517: the weekday too — "Qua, 14/10 às 18:00". */}
                        {t("tutorials.understandInvites.classWhen", { ...classDayParts(event.date, i18n.language), time: event.startTime })}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Step 2 — player */}
          {selectedClass && (
            <View className="gap-2">
              <Text className="text-sm font-semibold">
                {t("tutorials.understandInvites.stepPlayer")}
              </Text>
              {playersQuery.isPending && (
                <Text className="text-sm text-muted-foreground">
                  {t("tutorials.understandInvites.loadingPlayers")}
                </Text>
              )}
              {playersQuery.data && playersQuery.data.length === 0 && (
                <Text className="text-sm text-muted-foreground">
                  {t("tutorials.understandInvites.noPlayers")}
                </Text>
              )}
              <View className="flex-row flex-wrap gap-2">
                {playersQuery.data?.map((player) => {
                  const selected = selectedPlayer?.id === player.id;
                  return (
                    <Pressable
                      key={player.id}
                      testID={`tutorial-player-${player.id}`}
                      accessibilityLabel={playerLabel(player, displayName)}
                      accessibilityState={{ selected }}
                      role="button"
                      onPress={() => setSelectedPlayer(player)}
                      className={cn(
                        "rounded-full border px-3 py-1.5 active:opacity-70",
                        selected ? "border-primary bg-primary/10" : "border-border",
                      )}
                    >
                      <Text className="text-sm">{playerLabel(player, displayName)}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          {/* Step 3 — results */}
          {request && (
            <View className="gap-3">
              <Text className="text-sm font-semibold">
                {t("tutorials.understandInvites.stepResults")}
              </Text>
              {simulationQuery.isPending && (
                <View className="flex-row items-center gap-2">
                  <Spinner size="small" />
                  <Text className="text-sm text-muted-foreground">
                    {t("tutorials.understandInvites.loadingResults")}
                  </Text>
                </View>
              )}
              {simulationQuery.isError && (
                <Text className="text-sm text-destructive">
                  {t("tutorials.understandInvites.error")}
                </Text>
              )}
              {simulationQuery.data && (
                // PAD-920 (settings.tutorials NT1–NT4): the answer is per spot type.
                <NewEngineResults
                  simulation={simulationQuery.data}
                  displayName={displayName}
                  lookup={
                    request && (
                      <>
                        <Separator />
                        <Lookup request={request} />
                      </>
                    )
                  }
                />
              )}
            </View>
          )}
        </CardContent>
      </Card>
    </View>
  );
}


// ---------------------------------------------------------------------------
// "Why isn't … invited?" (rule 5; settings.tutorials NT5, SETTINGS-TUTORIALS-21): mounted under the
// engine's results, where the web puts it. The answer is the engine's, one entry per spot type.
// ---------------------------------------------------------------------------

function Lookup({ request }: { request: InviteSimulationRequest }) {
  const { t } = useTranslation();
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<{ id: string; name: string; displayName?: string }[] | null>(null);
  const [verdict, setVerdict] = React.useState<EngineExplain | null>(null);
  // The name of the result the coach picked: refilling the input with it must
  // not re-run the search and reopen the list over the verdict.
  const [selectedName, setSelectedName] = React.useState<string | null>(null);
  // players.search rule 10: ask after 200 ms of quiet; "searching" until the results for that text land.
  const activeQuery = query.trim() === selectedName ? "" : query;
  const { debounced, settling } = useDebouncedText(activeQuery);
  const [loadedFor, setLoadedFor] = React.useState("");
  const searching = settling || (debounced !== "" && loadedFor !== debounced);

  React.useEffect(() => {
    if (!debounced) {
      setResults(null);
      setLoadedFor("");
      return;
    }
    let cancelled = false;
    notificationEngineApi
      .searchPlayers(debounced)
      .then((res) => {
        if (cancelled) return;
        setResults(res.players);
        setLoadedFor(debounced);
      })
      .catch(() => {
        if (cancelled) return;
        setResults([]);
        setLoadedFor(debounced);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  React.useEffect(() => {
    setVerdict(null);
  }, [request.originalId, request.date, request.departingPlayerId]);

  const explain = (player: { id: string; name: string; displayName?: string }) => {
    const shown = player.displayName ?? player.name;
    setResults(null);
    setSelectedName(shown);
    setQuery(shown);
    notificationEngineApi
      .explainInviteCandidate({ ...request, playerId: player.id })
      .then(setVerdict)
      .catch(() => setVerdict(null));
  };

  return (
    <View className="gap-2" testID="tutorial-lookup">
      <Text className="text-sm font-semibold">{t("tutorials.understandInvites.lookupTitle")}</Text>
      <Input
        testID="tutorial-lookup-input"
        placeholder={t("tutorials.understandInvites.lookupPlaceholder")}
        accessibilityLabel={t("tutorials.understandInvites.lookupTitle")}
        value={query}
        onChangeText={(value) => {
          setQuery(value);
          setSelectedName(null);
          setVerdict(null);
        }}
        autoCorrect={false}
      />
      {activeQuery.trim() !== "" && (results !== null || searching) && (
        <View className="rounded-md border border-border">
          <PlayerSearchFeedback
            query={activeQuery}
            searching={searching}
            count={results?.length ?? 0}
            className="px-3 py-2 text-sm text-muted-foreground"
          />
          {(results ?? []).map((player) => (
            <Pressable
              key={player.id}
              testID={`tutorial-lookup-result-${player.id}`}
              accessibilityLabel={player.displayName ?? player.name}
              role="button"
              onPress={() => explain(player)}
              className="px-3 py-2 active:bg-accent"
            >
              <Text className="text-sm">{player.displayName ?? player.name}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {verdict && <EngineLookupVerdict verdict={verdict} name={selectedName ?? ""} />}
    </View>
  );
}
