import { calendarApi, classesApi, notificationEngineApi } from "@levelup/api";
import type {
  CalendarEvent,
  InviteSimulationRequest,
  Player,
} from "@levelup/types";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { classDayParts, clubTodayISO } from "@levelup/config";
import { useCoachDisplayName } from "@levelup/hooks";
import { useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { NewEngineResults } from "./understand-invites-new-engine";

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
                <NewEngineResults simulation={simulationQuery.data} displayName={displayName} />
              )}
            </View>
          )}
        </CardContent>
      </Card>
    </View>
  );
}
