/**
 * PAD-920 (dashboard.blocks NA1–NA2): the coach alert card on web. Its words come from the shared
 * copy helper; the card opens the class. Asserted by test id and i18n key (`t` returns the key).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DashboardNeedsYouBlock, DashboardNeedsYouEngineAlert } from "@levelup/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}:${JSON.stringify(p)}` : key),
    i18n: { language: "pt" },
  }),
}));
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<object>()), useNavigate: () => navigate }));
const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const sendManual = vi.fn();
vi.mock("@/api/notificationEngine", () => ({ sendManualNotifications: (...a: unknown[]) => sendManual(...a) }));
const snooze = vi.fn().mockResolvedValue(undefined);
vi.mock("@levelup/api/src/resources/dashboard", () => ({ snoozeNeedsYouItem: (...a: unknown[]) => snooze(...a) }));

import { NeedsYouQueue } from "./NeedsYouQueue";

const alert: DashboardNeedsYouEngineAlert = {
  kind: "engine_alert",
  id: "engine_alert:12:right",
  lessonInstanceId: 12,
  classTitle: "Iniciação",
  date: "2026-11-19",
  startTime: "19:00",
  reason: "no_candidate",
  side: "right",
  levelId: null,
  levelLabel: null,
  count: 1,
  href: "/calendar?classId=lessoninstance-12&date=2026-11-19",
};

const block = (items: DashboardNeedsYouBlock["data"]["items"]): DashboardNeedsYouBlock => ({
  id: "needs_you",
  type: "needs_you",
  data: { count: items.length, items },
});

afterEach(() => {
  cleanup();
  navigate.mockReset();
});

describe("PAD-920 the coach alert card on web", () => {
  it("[DASHBOARD-BLOCKS-49] shows the coach alert card and opens the class", () => {
    render(<NeedsYouQueue block={block([alert])} />);
    const card = screen.getByTestId("needs-you-engine-alert-12");
    expect(card).toHaveTextContent("dashboard.needsYou.engineAlert.title");
    expect(card).toHaveTextContent("dashboard.needsYou.engineAlert.lineSided");
    expect(card).toHaveTextContent('"class":"Iniciação"');
    expect(card).toHaveTextContent('"day":"19/11"');
    expect(card).toHaveTextContent('"time":"19:00"');
    expect(card).toHaveTextContent("dashboard.needsYou.engineAlert.hint");
    fireEvent.click(card);
    expect(navigate).toHaveBeenCalledWith("/calendar?classId=lessoninstance-12&date=2026-11-19");
  });

  it("snoozes with 'Mais tarde' without opening the class", async () => {
    render(<NeedsYouQueue block={block([alert])} />);
    fireEvent.click(screen.getByTestId("needs-you-later"));
    expect(snooze).toHaveBeenCalledWith("engine_alert:12:right");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("[DASHBOARD-BLOCKS-69] one card per class: both sides in one line, with its day and time; Mais tarde snoozes the class", async () => {
    const both: DashboardNeedsYouEngineAlert = {
      ...alert, id: "lessoninstance-12", side: null, count: 2, date: "2026-12-03", timeLabel: "09:00", startTime: "09:00",
      spots: [{ side: "left", count: 1, levelId: 3, levelLabel: "N3" }, { side: "right", count: 1, levelId: 3, levelLabel: "N3" }],
    };
    const oneSide: DashboardNeedsYouEngineAlert = { ...alert, id: "lessoninstance-14", lessonInstanceId: 14, timeLabel: "10:30" };
    const either: DashboardNeedsYouEngineAlert = {
      ...alert, id: "lessoninstance-13", lessonInstanceId: 13, side: null, count: 2,
      spots: [{ side: null, count: 2, levelId: null, levelLabel: null }],
    };
    render(<NeedsYouQueue block={block([both, oneSide, either])} />);
    expect(screen.getAllByTestId(/^needs-you-engine-alert-/)).toHaveLength(3);
    const card = screen.getByTestId("needs-you-engine-alert-12");
    expect(card).toHaveTextContent("dashboard.needsYou.engineAlert.lineParts2");
    expect(card).toHaveTextContent('"day":"03/12"');
    expect(card).toHaveTextContent('"time":"09:00"');
    expect(card).toHaveTextContent('"nLeft":1');
    expect(card).toHaveTextContent('"nRight":1');
    expect(screen.getByTestId("needs-you-engine-alert-14")).toHaveTextContent("dashboard.needsYou.engineAlert.lineSided");
    expect(screen.getByTestId("needs-you-engine-alert-14")).toHaveTextContent('"time":"10:30"');
    expect(screen.getByTestId("needs-you-engine-alert-13")).toHaveTextContent("dashboard.needsYou.engineAlert.line:");
    fireEvent.click(within(card).getByTestId("needs-you-later"));
    expect(snooze).toHaveBeenCalledWith("lessoninstance-12");
  });

  it("[DASHBOARD-BLOCKS-79] shows the held-by-side line only when the list holds someone kept out by side", () => {
    render(<NeedsYouQueue block={block([{ ...alert, heldBySide: 2 }, { ...alert, id: "lessoninstance-13", lessonInstanceId: 13 }])} />);
    expect(screen.getByTestId("needs-you-held-by-side-12")).toHaveTextContent("dashboard.needsYou.engineAlert.heldBySide");
    expect(screen.queryByTestId("needs-you-held-by-side-13")).toBeNull();
  });
});

describe("dashboard.blocks NA6: 'Convidar na mesma' in one tap (the owner, 10 Dec 2026)", () => {
  const held = { ...alert, heldBySide: 1,
    heldBySideStudents: [{ playerId: 7, name: "Ana Real", displayName: "Ana", side: "left" as const, openSide: "right" as const }] };

  it("[DASHBOARD-BLOCKS-81] one tap invites the held student across sides", async () => {
    sendManual.mockResolvedValue({ sent: 1, blocked: [] });
    const refetch = vi.fn().mockResolvedValue(undefined);
    render(<NeedsYouQueue block={block([held])} onAnswered={refetch} />);
    const row = screen.getByTestId("needs-you-held-student-12-7");
    expect(row).toHaveTextContent("dashboard.needsYou.engineAlert.heldStudent");
    expect(row).toHaveTextContent('"name":"Ana"');
    fireEvent.click(within(row).getByTestId("needs-you-invite-anyway-12-7"));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(sendManual).toHaveBeenCalledTimes(1);
    expect(sendManual).toHaveBeenCalledWith("LessonInstance", "12", "2026-11-19", ["7"], ["7"]);
    expect(navigate).not.toHaveBeenCalled();                     // the tap does not open the class
    expect(screen.queryByRole("dialog")).toBeNull();              // no second confirmation
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].description).toContain("dashboard.needsYou.engineAlert.inviteAnywaySent");
    expect(toast.mock.calls[0][0].variant).toBeUndefined();
  });

  it("[DASHBOARD-BLOCKS-81] a refused send reads the picker's line and still refreshes", async () => {
    sendManual.mockRejectedValue({ response: { data: { code: "NO_OPEN_SPOT" } } });
    toast.mockClear();
    const refetch = vi.fn().mockResolvedValue(undefined);
    render(<NeedsYouQueue block={block([held])} onAnswered={refetch} />);
    fireEvent.click(screen.getByTestId("needs-you-invite-anyway-12-7"));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].description).toMatch(/^calendar\.notify\.noOpenSpot/);
    expect(toast.mock.calls[0][0].variant).toBe("destructive");
  });
});
