/**
 * settings.tutorials NT5 (SETTINGS-TUTORIALS-21) on iOS: the "Understand invites" SCREEN carries the
 * "why isn't ... invited?" lookup under a new-engine answer too, as the web does. Before, the lookup was
 * mounted only inside the old-engine results, so a new-engine class showed no lookup at all and
 * `EngineLookupVerdict` was never reached from the screen. `t` reads the real pt locale files.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EngineExplain, InviteSimulation } from "@levelup/types";
import { renderNative } from "@/test/render-native";

const PT = Object.assign(
  {},
  ...["tutorials", "players", "calendar", "eligibility"].map((ns) => {
    try {
      return JSON.parse(readFileSync(resolve(__dirname, `../../../../../src/locales/pt/${ns}.json`), "utf8"));
    } catch {
      return {};
    }
  }),
) as Record<string, unknown>;

function ptT(key: string, params?: Record<string, unknown>): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), PT);
  if (typeof raw !== "string") return key;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ""));
}

const api = vi.hoisted(() => ({
  explain: null as unknown,
  explainCalls: [] as unknown[],
}));

const simulation: InviteSimulation = {
  evaluatedAt: "2026-12-10T10:00:00",
  approvalRequired: false,
  gates: [],
  waitingListPlacement: null,
  spot: { side: null, levelCode: null, levelSource: "none" } as unknown as InviteSimulation["spot"],
  rounds: [],
  engine: "new",
  spotTypes: [
    { side: "left", levelId: 3, levelLabel: "M3", count: 1, queue: [], verdicts: [] },
  ],
} as unknown as InviteSimulation;

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));
vi.mock("@levelup/hooks", () => ({ useCoachDisplayName: () => (_id: unknown, fallback: string) => fallback }));
vi.mock("@/lib/useDebouncedText", () => ({ useDebouncedText: (text: string) => ({ debounced: text, settling: false }) }));
vi.mock("@levelup/api", () => ({
  calendarApi: {
    getCalendarEvents: async () => [
      { id: "lesson-9-2026-12-13", type: "class", status: "scheduled", participantCount: 1, title: "Aula Nova",
        model: "LessonInstance", originalId: 9, date: "2026-12-13", startTime: "19:00", endTime: "20:00" },
    ],
  },
  classesApi: {
    getClassInstance: async () => ({ participants: [{ id: "p2", user: { name: "Aluno Dois" } }] }),
  },
  notificationEngineApi: {
    simulateInvites: async () => simulation,
    searchPlayers: async () => ({ players: [{ id: "s7", name: "Aluno Sete" }] }),
    explainInviteCandidate: async (body: unknown) => {
      api.explainCalls.push(body);
      return api.explain;
    },
  },
}));

import { UnderstandInvitesTutorial } from "./understand-invites-tutorial";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

async function openLookupAndPick() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const n = await renderNative(
    <QueryClientProvider client={client}>
      <UnderstandInvitesTutorial />
    </QueryClientProvider>,
  );
  await n.flush();
  await n.press("tutorial-class-lesson-9-2026-12-13");
  await n.flush();
  await n.press("tutorial-player-p2");
  await n.flush();
  await n.flush();
  // The new-engine results are on screen, and the lookup sits after them.
  n.byTestId("tutorial-type-left-3");
  await n.changeText("tutorial-lookup-input", "Sete");
  await n.flush();
  await n.press("tutorial-lookup-result-s7");
  await n.flush();
  return n;
}

const withTypes: EngineExplain = {
  engine: "new",
  playerId: "s7",
  name: "Aluno Sete",
  spotTypes: [{ side: "right", levelId: null, levelLabel: null, stage: "waiting", tier: 3, rank: 2 }],
};

describe("Understand invites screen, new engine: the lookup (NT5, iOS)", () => {
  beforeEach(() => {
    api.explainCalls = [];
  });

  it("[SETTINGS-TUTORIALS-21] the new-engine results carry the lookup, and it explains per spot type", async () => {
    api.explain = withTypes;
    const n = await openLookupAndPick();
    expect(api.explainCalls).toEqual([
      { model: "LessonInstance", originalId: 9, date: "2026-12-13", departingPlayerId: "p2", playerId: "s7" },
    ]);
    const verdict = textOf(n.byTestId("tutorial-verdict"));
    expect(verdict).toContain("Aluno Sete");
    const right = textOf(n.byTestId("tutorial-verdict-type-right-any"));
    expect(right).toContain(ptT("players.sideRight"));
    expect(right).toContain(ptT("tutorials.engine.stage.waiting"));
    expect(right).toContain("#2");
  });

  it("[SETTINGS-TUTORIALS-21] the screen's lookup reads \"Outro motivo\" for an answer with no spot type", async () => {
    api.explain = { ...withTypes, spotTypes: [] };
    const n = await openLookupAndPick();
    const verdict = textOf(n.byTestId("tutorial-verdict"));
    expect(verdict).toContain("Aluno Sete");
    expect(verdict).toContain("Outro motivo");
  });
});
