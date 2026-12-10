/**
 * settings.tutorials NT5 (SETTINGS-TUTORIALS-18): on a new-engine class the "why isn't ... invited?"
 * lookup reads the engine's answer, one entry per spot type, instead of the old engine's single stage.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const simulateInvites = vi.fn();
const explainInviteCandidate = vi.fn();
const searchPlayers = vi.fn();
// One stable resolver (the component's effects depend on it); the coach calls s6 "Sofi".
const names = vi.hoisted(() => ({
  displayName: (id: unknown, real: string | null | undefined) => (String(id) === "s6" ? "Sofi" : real ?? ""),
}));
vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<typeof import("@levelup/hooks")>()),
  useCoachDisplayName: () => names.displayName,
}));
vi.mock("@/api/calendar", () => ({
  getCalendarEvents: () =>
    Promise.resolve([
      { id: "c1", type: "class", status: "scheduled", participantCount: 2, date: "2026-11-20", startTime: "18:00",
        title: "Terça", model: "LessonInstance", originalId: 11 },
    ]),
}));
vi.mock("@/api/classes", () => ({
  getClassInstance: () =>
    Promise.resolve({ participants: [{ id: "p-a", user: { name: "Ana" } }, { id: "p-b", user: { name: "Bea" } }] }),
}));
vi.mock("@/api/notificationEngine", () => ({
  simulateInvites: (...a: unknown[]) => simulateInvites(...a),
  explainInviteCandidate: (...a: unknown[]) => explainInviteCandidate(...a),
  searchPlayers: (...a: unknown[]) => searchPlayers(...a),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "pt" },
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length ? `${key}:${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(",")}` : key,
  }),
}));

import { describeEligibilityFailure } from "@levelup/config";
import { UnderstandInvitesTutorial } from "./UnderstandInvitesTutorial";

const entry = (playerId: string, tier: number, rank: number) => ({ playerId, name: `N-${playerId}`, nickname: null, tier, rank });

const answer = (gates: unknown[]) => ({
  evaluatedAt: "2026-11-12T10:00:00",
  approvalRequired: false,
  gates,
  waitingListPlacement: null,
  spot: { side: null, levelId: null, levelCode: null, levelSource: "none", sideCounts: null },
  rounds: [],
  engine: "new",
  spotTypes: [
    {
      side: "left", levelId: 3, levelLabel: "M3", count: 1,
      queue: [entry("s1", 0, 1), entry("s2", 1, 2), entry("s3", 2, 3)],
      verdicts: [
        { playerId: "s1", stage: "invited", tier: 0 },
        { playerId: "s2", stage: "waiting", tier: 1 },
        { playerId: "s3", stage: "waiting", tier: 2 },
        { playerId: "s5", stage: "said_no", tier: null },
        { playerId: "s6", name: "Sofia", nickname: "Sofi", stage: "not_in_pool", tier: null, reasons: [{ code: "excluded_players" }, { code: "same_day_class" }] },
      ],
    },
    {
      side: null, levelId: null, levelLabel: null, count: 2,
      queue: [entry("s4", 2, 1)],
      verdicts: [
        { playerId: "s4", stage: "waiting", tier: 2 },
        { playerId: "s5", stage: "said_no", tier: null },
        { playerId: "s6", name: "Sofia", nickname: "Sofi", stage: "not_in_pool", tier: null, reasons: [{ code: "excluded_players" }, { code: "same_day_class" }] },
      ],
    },
  ],
});

const failure = { attribute: "level", operation: "same_as_class", actual: "I1", threshold: "B1", ladder_distance: 1, reason: "above" };

describe("UnderstandInvitesTutorial lookup on the new engine (NT5)", () => {
  it("[SETTINGS-TUTORIALS-18] explains a student on a new-engine class", async () => {
    simulateInvites.mockResolvedValue(answer([]));
    searchPlayers.mockResolvedValue({ players: [{ id: "s7", name: "Student Seven" }] });
    explainInviteCandidate.mockResolvedValue({
      engine: "new", playerId: "s7", name: "Student Seven", nickname: null,
      spotTypes: [{ side: "left", levelId: 3, levelLabel: "M3", stage: "not_in_pool", tier: null, rank: null,
                    reasons: [{ code: "eligibility", failures: [failure] }] }],
    });
    render(<UnderstandInvitesTutorial />);
    fireEvent.click(await screen.findByTestId("tutorial-class-c1"));
    fireEvent.click(await screen.findByTestId("tutorial-player-p-a"));
    await screen.findByTestId("tutorial-type-left-3");

    fireEvent.change(screen.getByTestId("tutorial-lookup-input"), { target: { value: "Stud" } });
    fireEvent.click(await screen.findByTestId("tutorial-lookup-result-s7", {}, { timeout: 3000 }));

    const verdict = await screen.findByTestId("tutorial-verdict");
    const type = within(verdict).getByTestId("tutorial-verdict-type-left-3");
    expect(type.textContent).toContain("players.sideLeft");
    expect(type.textContent).toContain("M3");
    expect(within(type).getByTestId("tutorial-verdict-stage-not_in_pool").textContent).toContain(
      describeEligibilityFailure(failure as never).key,
    );
    expect(verdict.textContent).toContain("Student Seven");
  });
});
