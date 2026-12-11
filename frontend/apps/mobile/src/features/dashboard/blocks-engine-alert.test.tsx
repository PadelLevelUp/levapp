/**
 * PAD-920 (dashboard.blocks NA2, DASHBOARD-BLOCKS-50): the coach alert card on iOS. The same item the
 * web gets shows the shared copy (`engineAlertCopy`) under the shared test id, and pressing the card
 * opens the native class screen the way the empty-seats card does. `t` here reads the real pt locale
 * file, so the words checked are the ones the coach reads.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import type { DashboardNeedsYouBlock, DashboardNeedsYouEngineAlert } from "@levelup/types";
import { renderNative } from "@/test/render-native";

const PT = JSON.parse(
  readFileSync(resolve(__dirname, "../../../../../src/locales/pt/dashboard.json"), "utf8"),
) as Record<string, unknown>;

function ptT(key: string, params?: Record<string, unknown>): string {
  const at = (k: string) => k.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), PT);
  // i18next's plural lookup: `<key>_one` / `<key>_other` when a numeric count is given.
  const plural = typeof params?.count === "number" ? at(`${key}_${params.count === 1 ? "one" : "other"}`) : undefined;
  const raw = typeof plural === "string" ? plural : at(key);
  if (typeof raw !== "string") return key;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ""));
}

const { push, snooze, sendManual, invalidate, toastFns } = vi.hoisted(() => ({
  push: vi.fn(), snooze: vi.fn(), sendManual: vi.fn(), invalidate: vi.fn(),
  toastFns: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("expo-router", () => ({ router: { push } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }),
}));
vi.mock("@levelup/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSnoozeNeedsYouItem: () => ({ mutate: snooze, isPending: false }),
}));
// `./blocks` pulls in `@/components/ui/toast`, which reaches `@expo/vector-icons` at import time.
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/components/ui/toast", () => ({ toast: toastFns }));
vi.mock("@/features/calendar/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSendManualNotifications: () => ({ mutateAsync: sendManual, isPending: false }),
}));
vi.mock("@tanstack/react-query", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useQueryClient: () => ({ invalidateQueries: invalidate }),
}));

import { NeedsYouQueue } from "./blocks";

const text = (node: ReactTestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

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

const block = {
  id: "needs_you",
  type: "needs_you",
  data: { count: 1, items: [alert] },
} as DashboardNeedsYouBlock;

describe("PAD-920 the coach alert card on iOS (dashboard.blocks NA2)", () => {
  beforeEach(() => {
    push.mockClear();
    snooze.mockClear();
  });

  it("[DASHBOARD-BLOCKS-50] shows the coach alert card and opens the class", async () => {
    const n = await renderNative(createElement(NeedsYouQueue, { block }));
    const card = text(n.byTestId("needs-you-engine-alert-12"));
    expect(card).toContain(ptT("dashboard.needsYou.engineAlert.title"));
    expect(card).toContain("1 vaga (lado direito) · Iniciação, Qui 19/11 · 19:00");
    expect(card).toContain(ptT("dashboard.needsYou.engineAlert.hint"));

    await n.press("needs-you-engine-alert-12");
    expect(push).toHaveBeenCalledWith({
      pathname: "/class/[id]",
      params: expect.objectContaining({
        id: "lessoninstance-12",
        model: "LessonInstance",
        originalId: "12",
        date: "2026-11-19",
        startTime: "19:00",
        title: "Iniciação",
      }),
    });

    // "Later" snoozes it like the other needs-you items (rule 3c).
    await n.press("needs-you-later");
    expect(snooze).toHaveBeenCalledWith("engine_alert:12:right", expect.anything());
  });

  it("[DASHBOARD-BLOCKS-69] one card for a class with both sides, and the no-side line", async () => {
    const both: DashboardNeedsYouEngineAlert = {
      ...alert, id: "lessoninstance-12", side: null, count: 2, date: "2026-12-03", timeLabel: "09:00", startTime: "09:00",
      spots: [{ side: "left", count: 1, levelId: 3, levelLabel: "N3" }, { side: "right", count: 1, levelId: 3, levelLabel: "N3" }],
    };
    const either: DashboardNeedsYouEngineAlert = {
      ...alert, id: "lessoninstance-13", lessonInstanceId: 13, side: null, count: 2,
      spots: [{ side: null, count: 2, levelId: null, levelLabel: null }],
    };
    const n = await renderNative(createElement(NeedsYouQueue, {
      block: { ...block, data: { count: 2, items: [both, either] } } as DashboardNeedsYouBlock,
    }));
    expect(text(n.byTestId("needs-you-engine-alert-12"))).toContain("2 vagas (1 esquerda, 1 direita) · Iniciação, Qui 03/12 · 09:00");
    expect(text(n.byTestId("needs-you-engine-alert-13"))).toContain("2 vagas · Iniciação, Qui 19/11 · 19:00");
  });

  it("[DASHBOARD-BLOCKS-79] shows the held-by-side line only when the list holds someone kept out by side", async () => {
    const held: DashboardNeedsYouEngineAlert = { ...alert, heldBySide: 2 };
    const other: DashboardNeedsYouEngineAlert = { ...alert, id: "lessoninstance-13", lessonInstanceId: 13 };
    const n = await renderNative(createElement(NeedsYouQueue, {
      block: { ...block, data: { count: 2, items: [held, other] } } as DashboardNeedsYouBlock,
    }));
    expect(text(n.byTestId("needs-you-held-by-side-12"))).toBe("2 alunos da tua lista de espera estão noutro lado.");
    expect(n.queryByTestId("needs-you-held-by-side-13")).toBeNull();
  });
});

describe("dashboard.blocks NA6: 'Convidar na mesma' in one tap on iOS (the owner, 10 Dec 2026)", () => {
  const held: DashboardNeedsYouEngineAlert = {
    ...alert, heldBySide: 1,
    heldBySideStudents: [{ playerId: 7, name: "Ana Real", displayName: "Ana", side: "left", openSide: "right" }],
  };
  const one = { ...block, data: { count: 1, items: [held] } } as DashboardNeedsYouBlock;

  beforeEach(() => {
    push.mockClear();
    sendManual.mockReset();
    invalidate.mockReset().mockResolvedValue(undefined);
    toastFns.success.mockClear();
    toastFns.error.mockClear();
  });

  it("[DASHBOARD-BLOCKS-82] one tap invites the held student across sides", async () => {
    sendManual.mockResolvedValue({ sent: 1, blocked: [] });
    const n = await renderNative(createElement(NeedsYouQueue, { block: one }));
    expect(text(n.byTestId("needs-you-held-student-12-7"))).toContain("Ana joga do lado esquerdo; a vaga é do lado direito.");
    expect(text(n.byTestId("needs-you-invite-anyway-12-7"))).toBe("Convidar na mesma");

    await n.press("needs-you-invite-anyway-12-7");

    expect(sendManual).toHaveBeenCalledTimes(1);
    expect(sendManual).toHaveBeenCalledWith({
      model: "LessonInstance", originalId: "12", date: "2026-11-19", playerIds: ["7"], acrossSides: ["7"],
    });
    expect(push).not.toHaveBeenCalled();                                   // the tap does not open the class
    expect(toastFns.success).toHaveBeenCalledWith("Convite enviado a Ana.");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard"] });
  });

  it("[DASHBOARD-BLOCKS-82] a refused send shows one error toast and still refreshes the dashboard", async () => {
    sendManual.mockRejectedValue({ response: { data: { code: "NO_OPEN_SPOT" } } });
    const n = await renderNative(createElement(NeedsYouQueue, { block: one }));
    await n.press("needs-you-invite-anyway-12-7");
    expect(toastFns.error).toHaveBeenCalledTimes(1);
    expect(toastFns.error.mock.calls[0][0]).toBe("calendar.notify.noOpenSpot");   // the test's t reads dashboard.json only
    expect(toastFns.success).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard"] });
  });
});
