import { useEffect, useRef, useState } from "react";
import { useCoachDisplayName } from "@levelup/hooks";
import { useTranslation } from "react-i18next";
import { addDays, format } from "date-fns";
import { AlertTriangle, CheckCircle2, Loader2, Search } from "lucide-react";
import { useDebouncedText } from "@/hooks/useDebouncedText";
import { PlayerSearchFeedback } from "@/components/players/PlayerSearchFeedback";
import { classDayParts, describeEngineExplain, describeGate, engineLeftOut, engineSideKey, engineSideSlug, engineTierGroups, engineTierLabel, engineVerdictLines, formatClubTime, lisbonNow, resolveText, sortGates } from "@levelup/config";
import type { EngineExplain, EngineSpotType, EngineVerdict } from "@levelup/types";

import type {
  CalendarEvent,
  InviteSimulation,
  InviteSimulationRequest,
  Player,
} from "@/types";
import { getCalendarEvents } from "@/api/calendar";
import { getClassInstance } from "@/api/classes";
import {
  explainInviteCandidate,
  searchPlayers,
  simulateInvites,
} from "@/api/notificationEngine";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

/**
 * PAD-196 — "Understand invites" (settings.tutorials rules 3–9).
 *
 * Three steps on one screen: pick a class → pick who cancels → read what the
 * engine would do RIGHT NOW, then look up any single student who is missing.
 * Everything rendered here is a structured code from the backend turned into
 * a sentence by `@levelup/config`'s formatter, so iOS says the same thing.
 * The tutorial explains; it never acts (rule 9).
 */

const WEEKS_AHEAD = 4;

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

type Step = "class" | "player" | "results";

export function UnderstandInvitesTutorial() {
  const { t, i18n } = useTranslation();
  const displayName = useCoachDisplayName(); // PAD-683 rule 9b: the coach's name for each participant

  const [classes, setClasses] = useState<CalendarEvent[] | null>(null);
  const [selectedClass, setSelectedClass] = useState<CalendarEvent | null>(null);
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [selectedPlayer, setSelectedPlayer] = useState<Player | null>(null);
  const [simulation, setSimulation] = useState<InviteSimulation | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A stale response must never overwrite a newer selection (rule 8).
  const requestSeq = useRef(0);

  useEffect(() => {
    let active = true;
    const today = lisbonNow(); // B-060: the club's date, as the iOS twin
    getCalendarEvents(
      format(today, "yyyy-MM-dd"),
      format(addDays(today, WEEKS_AHEAD * 7), "yyyy-MM-dd"),
    )
      .then((events) => {
        if (!active) return;
        const pickable = events
          .filter(isPickableClass)
          .sort((a, b) => `${a.date}${a.startTime}`.localeCompare(`${b.date}${b.startTime}`));
        setClasses(pickable);
      })
      .catch(() => {
        if (active) setClasses([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const pickClass = (event: CalendarEvent) => {
    const seq = ++requestSeq.current;
    setSelectedClass(event);
    setSelectedPlayer(null);
    setSimulation(null);
    setError(null);
    setPlayers(null);
    getClassInstance(event)
      .then((instance) => {
        if (seq !== requestSeq.current) return;
        setPlayers(instance.participants ?? []);
      })
      .catch(() => {
        if (seq === requestSeq.current) setPlayers([]);
      });
  };

  const pickPlayer = (player: Player) => {
    if (!selectedClass) return;
    const seq = ++requestSeq.current;
    setSelectedPlayer(player);
    setSimulation(null);
    setError(null);
    setSimulating(true);
    const request: InviteSimulationRequest = {
      model: selectedClass.model,
      originalId: selectedClass.originalId,
      date: selectedClass.date,
      departingPlayerId: player.id,
    };
    simulateInvites(request)
      .then((result) => {
        if (seq !== requestSeq.current) return;
        setSimulation(result);
      })
      .catch(() => {
        if (seq === requestSeq.current) setError(t("tutorials.understandInvites.error"));
      })
      .finally(() => {
        if (seq === requestSeq.current) setSimulating(false);
      });
  };

  const step: Step = !selectedClass ? "class" : !selectedPlayer ? "player" : "results";

  const request: InviteSimulationRequest | null =
    selectedClass && selectedPlayer
      ? {
          model: selectedClass.model,
          originalId: selectedClass.originalId,
          date: selectedClass.date,
          departingPlayerId: selectedPlayer.id,
        }
      : null;

  return (
    <div className="space-y-4" data-testid="tutorial-understand-invites-screen">
      <Card>
        <CardHeader>
          <CardTitle>{t("tutorials.understandInvites.title")}</CardTitle>
          <CardDescription>{t("tutorials.understandInvites.intro")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Step 1 — class */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{t("tutorials.understandInvites.stepClass")}</h3>
            {classes === null && (
              <p className="text-sm text-muted-foreground">
                {t("tutorials.understandInvites.loadingClasses")}
              </p>
            )}
            {classes !== null && classes.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {t("tutorials.understandInvites.noClasses")}
              </p>
            )}
            {classes && classes.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="group">
                {classes.map((event) => {
                  const selected = selectedClass?.id === event.id;
                  return (
                    <button
                      key={event.id}
                      type="button"
                      data-testid={`tutorial-class-${event.id}`}
                      aria-pressed={selected}
                      onClick={() => pickClass(event)}
                      className={cn(
                        "rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                        selected
                          ? "border-primary bg-primary/10"
                          : "border-border hover:bg-muted",
                      )}
                    >
                      <span className="block font-medium">{event.title}</span>
                      <span className="block text-xs text-muted-foreground">
                        {/* PAD-517: the weekday too — "Qua, 14/10 às 18:00". */}
                        {t("tutorials.understandInvites.classWhen", { ...classDayParts(event.date, i18n.language), time: event.startTime })}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Step 2 — player */}
          {step !== "class" && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">
                {t("tutorials.understandInvites.stepPlayer")}
              </h3>
              {players === null && (
                <p className="text-sm text-muted-foreground">
                  {t("tutorials.understandInvites.loadingPlayers")}
                </p>
              )}
              {players !== null && players.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t("tutorials.understandInvites.noPlayers")}
                </p>
              )}
              {players && players.length > 0 && (
                <div className="flex flex-wrap gap-2" role="group">
                  {players.map((player) => {
                    const selected = selectedPlayer?.id === player.id;
                    return (
                      <button
                        key={player.id}
                        type="button"
                        data-testid={`tutorial-player-${player.id}`}
                        aria-pressed={selected}
                        onClick={() => pickPlayer(player)}
                        className={cn(
                          "rounded-full border px-3 py-1.5 text-sm transition-colors",
                          selected
                            ? "border-primary bg-primary/10"
                            : "border-border hover:bg-muted",
                        )}
                      >
                        {playerLabel(player, displayName)}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Step 3 — results */}
          {step === "results" && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold">
                {t("tutorials.understandInvites.stepResults")}
              </h3>
              {simulating && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("tutorials.understandInvites.loadingResults")}
                </p>
              )}
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              {simulation && request && (
                <NewEngineResults simulation={simulation} request={request} players={players ?? []} />
              )}
            </section>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// New engine (PAD-920, settings.tutorials NT1–NT4)
// ---------------------------------------------------------------------------

function NewEngineResults({
  simulation,
  request,
  players,
}: {
  simulation: InviteSimulation;
  request: InviteSimulationRequest;
  players: Player[];
}) {
  const { t } = useTranslation();
  const displayName = useCoachDisplayName();
  const spotTypes = simulation.spotTypes ?? [];
  // NT3: the gates are the dry run's may_plan; any blocked gate means the run may not plan.
  const blocked = sortGates(simulation.gates).filter((g) => g.blocked);
  const leftOut = engineLeftOut(spotTypes);

  // The verdict's own name first; then a queue entry of any type, the class's roster, else the id.
  const nameOf = (verdict: EngineVerdict) => {
    // PAD-683 rule 9b: the coach's own name for the student, through the one resolver.
    if (verdict.name) return displayName(verdict.playerId, verdict.name);
    const queued = spotTypes.flatMap((type) => type.queue).find((e) => e.playerId === verdict.playerId);
    if (queued) return displayName(queued.playerId, queued.name);
    const participant = players.find((p) => String(p.id) === verdict.playerId);
    if (participant) return playerLabel(participant, displayName);
    return `#${verdict.playerId}`;
  };

  return (
    <div className="space-y-4" data-testid="tutorial-results">
      <p className="text-xs text-muted-foreground" data-testid="tutorial-evaluated-at">
        {t("tutorials.understandInvites.evaluatedAt", {
          time: formatClubTime(simulation.evaluatedAt),
        })}
      </p>

      {blocked.length > 0 ? (
        <Alert variant="destructive" data-testid="tutorial-cannot-plan">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t("tutorials.understandInvites.blockedTitle")}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4 space-y-0.5">
              {blocked.map((gate) => (
                <li key={gate.code} data-testid={`tutorial-gate-${gate.code}`}>
                  {resolveText(t, describeGate(gate))}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="tutorial-gates-clear">
          <CheckCircle2 className="w-4 h-4 text-primary" />
          {t("tutorials.understandInvites.clearTitle")}
        </p>
      )}

      {simulation.approvalRequired && (
        <Alert data-testid="tutorial-approval">
          <AlertDescription>{t("tutorials.understandInvites.approvalRequired")}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-3">
        {spotTypes.map((type, index) => (
          <SpotTypeBlock key={`${engineSideSlug(type.side)}-${type.levelId ?? "any"}-${index}`} type={type} />
        ))}
      </div>

      {leftOut.length > 0 && (
        <details className="rounded-lg border border-border p-3 text-sm" data-testid="tutorial-left-out">
          <summary className="cursor-pointer font-medium">{t("tutorials.engine.leftOutTitle")}</summary>
          <ul className="mt-2 space-y-1.5">
            {leftOut.map((verdict) => (
              <li key={verdict.playerId} data-testid={`tutorial-left-out-${verdict.playerId}`}>
                <span className="font-medium">{nameOf(verdict)}</span>
                <ul className="list-disc pl-5 text-muted-foreground">
                  {engineVerdictLines(verdict).map((line, i) => (
                    <li key={`${line.key}-${i}`} data-testid={`tutorial-left-out-${verdict.playerId}-line`}>
                      {resolveText(t, line)}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Separator />

      <Lookup request={request} />
    </div>
  );
}

function SpotTypeBlock({ type }: { type: EngineSpotType }) {
  const { t } = useTranslation();
  const displayName = useCoachDisplayName();
  // NT4: the spot type's id carries its side and its level, so two types of one side stay apart.
  const slug = `${engineSideSlug(type.side)}-${type.levelId ?? "any"}`;
  const verdictOf = (playerId: string) => type.verdicts.find((v) => v.playerId === playerId);
  return (
    <Card data-testid={`tutorial-type-${slug}`}>
      <CardHeader className="py-3">
        <CardTitle className="text-sm" data-testid="tutorial-type-header">
          {t(engineSideKey(type.side))}
          {type.levelLabel ? ` · ${type.levelLabel}` : ""}
          {" · "}
          <span data-testid={`tutorial-type-${slug}-count`}>{t("tutorials.engine.openSpots", { count: type.count })}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="py-2 space-y-3">
        {type.queue.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("tutorials.rounds.empty")}</p>
        ) : (
          engineTierGroups(type.queue).map((group, gi) => (
            <div key={`${group.tier}-${gi}`} className="space-y-1" data-testid={`tutorial-tier-${slug}-${group.tier}`}>
              <h5 className="text-xs font-medium text-muted-foreground">{resolveText(t, engineTierLabel(group.tier))}</h5>
              <ol className="space-y-1.5">
                {group.entries.map((entry) => {
                  const verdict = verdictOf(entry.playerId);
                  return (
                    <li
                      key={entry.playerId}
                      className="flex flex-wrap items-center gap-2 text-sm"
                      data-testid={`tutorial-row-${entry.playerId}-${slug}`}
                    >
                      <span className="w-7 text-muted-foreground tabular-nums">
                        {t("tutorials.understandInvites.rank", { rank: entry.rank })}
                      </span>
                      <span className="font-medium">{displayName(entry.playerId, entry.name)}</span>
                      {verdict && (
                        <span className="ml-auto text-xs text-muted-foreground" data-testid={`tutorial-row-${entry.playerId}-${slug}-stage`}>
                          {engineVerdictLines(verdict).map((line) => resolveText(t, line)).join(" · ")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// "Why isn't … invited?" (rule 5)
// ---------------------------------------------------------------------------

function Lookup({ request }: { request: InviteSimulationRequest }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; displayName?: string }[] | null>(null);
  const [verdict, setVerdict] = useState<EngineExplain | null>(null);
  // The name of the result the coach picked: refilling the input with it must
  // not re-run the search and reopen the dropdown over the verdict.
  const [selectedName, setSelectedName] = useState<string | null>(null);
  // players.search rule 10: ask after 200 ms of quiet; "searching" until the results for that text land.
  const activeQuery = query.trim() === selectedName ? "" : query;
  const { debounced, settling } = useDebouncedText(activeQuery);
  const [loadedFor, setLoadedFor] = useState("");
  const searching = settling || (debounced !== "" && loadedFor !== debounced);

  useEffect(() => {
    if (!debounced) {
      setResults(null);
      setLoadedFor("");
      return;
    }
    let cancelled = false;
    searchPlayers(debounced)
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

  // A new class/player invalidates the previous verdict.
  useEffect(() => {
    setVerdict(null);
  }, [request.originalId, request.date, request.departingPlayerId]);

  const explain = (player: { id: string; name: string; displayName?: string }) => {
    const shown = player.displayName ?? player.name;
    setResults(null);
    setSelectedName(shown);
    setQuery(shown);
    explainInviteCandidate({ ...request, playerId: player.id })
      .then(setVerdict)
      .catch(() => setVerdict(null));
  };

  // settings.tutorials NT5: the answer is one entry per spot type.
  const engineLines = verdict ? describeEngineExplain(verdict) : null;

  return (
    <div className="space-y-2" data-testid="tutorial-lookup">
      <h4 className="text-sm font-semibold">{t("tutorials.understandInvites.lookupTitle")}</h4>
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          data-testid="tutorial-lookup-input"
          className="pl-8"
          placeholder={t("tutorials.understandInvites.lookupPlaceholder")}
          aria-label={t("tutorials.understandInvites.lookupTitle")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedName(null);
            setVerdict(null);
          }}
        />
        {activeQuery.trim() !== "" && (results !== null || searching) && (
          <ul className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover shadow-md">
            <PlayerSearchFeedback
              as="li"
              query={activeQuery}
              searching={searching}
              count={results?.length ?? 0}
              className="px-3 py-2 text-sm text-muted-foreground"
            />
            {(results ?? []).map((player) => (
              <li key={player.id}>
                <button
                  type="button"
                  data-testid={`tutorial-lookup-result-${player.id}`}
                  onClick={() => explain(player)}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-muted"
                >
                  {player.displayName ?? player.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {verdict && engineLines && (
        <div className="rounded-lg border border-border p-3 text-sm" data-testid="tutorial-verdict">
          <p className="font-medium">
            {t("tutorials.understandInvites.notInvited", { name: selectedName ?? "" })}
          </p>
          {engineLines.length === 0 && (
            <p className="text-muted-foreground">{t("tutorials.engine.other")}</p>
          )}
          {engineLines.map((entry, index) => {
            const slug = verdict.spotTypes[index] ?? null;
            return (
              <div
                key={index}
                className="mt-1"
                data-testid={`tutorial-verdict-type-${slug?.side ?? "either"}-${slug?.levelId ?? "any"}`}
              >
                <span className="font-medium">
                  {t(entry.sideKey)}
                  {entry.levelLabel ? ` · ${entry.levelLabel}` : ""}
                </span>
                {entry.rank && (
                  <span className="ml-2 text-muted-foreground" data-testid="tutorial-verdict-rank">
                    {resolveText(t, entry.rank)}
                    {entry.tier ? ` · ${resolveText(t, entry.tier)}` : ""}
                  </span>
                )}
                <ul className="mt-0.5 list-disc pl-5 text-muted-foreground">
                  {entry.lines.map((line, i) => (
                    <li key={`${line.key}-${i}`} data-testid={`tutorial-verdict-stage-${slug?.stage ?? "unknown"}`}>
                      {resolveText(t, line)}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
