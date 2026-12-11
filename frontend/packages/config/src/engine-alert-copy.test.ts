import { describe, expect, it } from "vitest";

import type { DashboardNeedsYouEngineAlert } from "@levelup/types";
import { engineAlertCopy } from "./engine-alert-copy";
import { resolveText } from "./invite-simulation";
import { localeT } from "./testkit/locale-t";

const item: DashboardNeedsYouEngineAlert = {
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

describe("PAD-920 / PAD-960 the coach alert card's words (dashboard.blocks NA2)", () => {
  it("names the class, the spot, its side, day and time in both locales, with the shared test id", () => {
    const c = engineAlertCopy(item, "pt");
    expect(c.testId).toBe("needs-you-engine-alert-12");
    expect(localeT("pt")(c.titleKey)).toBe("Ninguém para convidar");
    expect(resolveText(localeT("pt"), c.line)).toBe("1 vaga (lado direito) · Iniciação, Qui 19/11 · 19:00");
    expect(resolveText(localeT("en"), engineAlertCopy(item, "en").line)).toBe("1 open spot (right side) · Iniciação, Thu 19/11 · 19:00");
    expect(localeT("en")(c.hintKey)).toBe("Invite someone by hand or widen your invitation groups.");
  });

  it("says nothing about a side for an either-side spot", () => {
    const c = engineAlertCopy({ ...item, side: null, count: 2, spots: [{ side: null, count: 2, levelId: null, levelLabel: null }] }, "en");
    expect(c.testId).toBe("needs-you-engine-alert-12");
    expect(resolveText(localeT("en"), c.line)).toBe("2 open spots · Iniciação, Thu 19/11 · 19:00");
  });

  it("[DASHBOARD-BLOCKS-69] one line per class with every side, its day and time", () => {
    const both: DashboardNeedsYouEngineAlert = {
      ...item, side: null, count: 2, timeLabel: "09:00", startTime: "09:00", date: "2026-12-03",
      spots: [{ side: "left", count: 1, levelId: 3, levelLabel: "N3" }, { side: "right", count: 1, levelId: 3, levelLabel: "N3" }],
    };
    expect(resolveText(localeT("pt"), engineAlertCopy(both, "pt").line)).toBe("2 vagas (1 esquerda, 1 direita) · Iniciação, Qui 03/12 · 09:00");
    expect(resolveText(localeT("en"), engineAlertCopy(both, "en").line)).toBe("2 open spots (1 left, 1 right) · Iniciação, Thu 03/12 · 09:00");
    expect(engineAlertCopy(both, "pt").testId).toBe("needs-you-engine-alert-12");
    // Two levels on one side read as that side once.
    const oneSide = { ...both, spots: [{ side: "right" as const, count: 1, levelId: 3, levelLabel: "N3" }, { side: "right" as const, count: 1, levelId: 4, levelLabel: "N4" }] };
    expect(resolveText(localeT("pt"), engineAlertCopy(oneSide, "pt").line)).toBe("2 vagas (lado direito) · Iniciação, Qui 03/12 · 09:00");
    // A server before PAD-960 sent no spots and the time as startTime only.
    const old = { ...item, timeLabel: undefined, spots: undefined };
    expect(resolveText(localeT("pt"), engineAlertCopy(old, "pt").line)).toBe("1 vaga (lado direito) · Iniciação, Qui 19/11 · 19:00");
  });
});

describe("dashboard.blocks NA6: coach-list students held back by side", () => {
  it("[DASHBOARD-BLOCKS-79] the held-by-side line reads per count and locale", () => {
    const two = engineAlertCopy({ ...item, heldBySide: 2 }, "pt");
    expect(two.heldBySideTestId).toBe("needs-you-held-by-side-12");
    expect(resolveText(localeT("pt"), two.heldBySide!)).toBe("2 alunos da tua lista de espera estão noutro lado.");
    expect(resolveText(localeT("en"), engineAlertCopy({ ...item, heldBySide: 2 }, "en").heldBySide!))
      .toBe("2 students on your waiting list are set to the other side.");
    expect(resolveText(localeT("pt"), engineAlertCopy({ ...item, heldBySide: 1 }, "pt").heldBySide!))
      .toBe("1 aluno da tua lista de espera está noutro lado.");
    expect(resolveText(localeT("en"), engineAlertCopy({ ...item, heldBySide: 1 }, "en").heldBySide!))
      .toBe("1 student on your waiting list is set to the other side.");
    expect(engineAlertCopy(item, "pt").heldBySide).toBeNull();
    expect(engineAlertCopy({ ...item, heldBySide: 0 }, "pt").heldBySide).toBeNull();
  });
});
