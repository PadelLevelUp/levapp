import { describe, expect, it } from "vitest";

import type { DashboardNeedsYouEngineAlert } from "@levelup/types";
import { engineAlertCopy, inviteAnywayAnswer } from "./engine-alert-copy";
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

describe("dashboard.blocks NA6: the held students named, with 'Convidar na mesma' (the owner, 10 Dec 2026)", () => {
  const held = (playerId: number, displayName: string) =>
    ({ playerId, name: `Real ${playerId}`, displayName, side: "left", openSide: "right" }) as const;

  it("[DASHBOARD-BLOCKS-80] a row per held student names their side and the open side", () => {
    const with4 = { ...item, heldBySide: 4, heldBySideStudents: [held(7, "Ana"), held(8, "Rui"), held(9, "Eva"), held(10, "Zé")] };
    const pt = engineAlertCopy(with4, "pt");
    expect(pt.heldStudents.map((r) => r.playerId)).toEqual([7, 8, 9]);
    expect(resolveText(localeT("pt"), pt.heldStudents[0].text)).toBe("Ana joga do lado esquerdo; a vaga é do lado direito.");
    expect(resolveText(localeT("en"), engineAlertCopy(with4, "en").heldStudents[0].text))
      .toBe("Ana plays on the left; the open place is on the right.");
    expect(pt.heldStudents[0].testId).toBe("needs-you-held-student-12-7");
    expect(pt.heldStudents[0].buttonTestId).toBe("needs-you-invite-anyway-12-7");
    expect(localeT("pt")(pt.heldStudents[0].buttonKey)).toBe("Convidar na mesma");
    expect(localeT("en")(pt.heldStudents[0].buttonKey)).toBe("Invite anyway");
    expect(resolveText(localeT("pt"), pt.heldBySide!)).toBe("4 alunos da tua lista de espera estão noutro lado.");
    // The display name is the coach's; the real name only when the server sent none.
    expect(engineAlertCopy({ ...item, heldBySideStudents: [{ ...held(7, ""), name: "Ana Real" }] }, "pt").heldStudents[0].displayName)
      .toBe("Ana Real");
    // An older server: no rows.
    expect(engineAlertCopy({ ...item, heldBySide: 1 }, "pt").heldStudents).toEqual([]);
  });

  it("[DASHBOARD-BLOCKS-83] the invite-anyway answer reads as one line per outcome", () => {
    const read = (lng: string, o: Parameters<typeof inviteAnywayAnswer>[0]) => {
      const a = inviteAnywayAnswer(o, "Ana");
      return [a.ok, resolveText(localeT(lng), a.text)];
    };
    expect(read("pt", { sent: 1, blocked: [] })).toEqual([true, "Convite enviado a Ana."]);
    expect(read("en", { sent: 1, blocked: [] })).toEqual([true, "Invitation sent to Ana."]);
    const one = (cause: string) => ({ sent: 0, blocked: [{ playerId: 7, name: "Ana", cause }] });
    const pt = localeT("pt");
    expect(read("pt", one("no_open_spot"))).toEqual([false, pt("calendar.notify.refusedNoOpenSpot", { names: "Ana" })]);
    expect(read("pt", one("same_hour"))).toEqual([false, pt("calendar.notify.refusedSameHour", { names: "Ana" })]);
    expect(read("pt", one("unavailable"))).toEqual([false, pt("calendar.unavailable.blocked", { count: 1, names: "Ana" })]);
    expect(read("pt", one("something_new"))).toEqual([false, pt("calendar.notify.refusedOther", { names: "Ana" })]);
    expect(read("pt", { errorCode: "NO_OPEN_SPOT" })).toEqual([false, pt("calendar.notify.noOpenSpot")]);
    expect(read("pt", { errorCode: "CLASS_STARTED" })).toEqual([false, pt("calendar.notify.classStarted")]);
    expect(read("pt", { errorCode: undefined })).toEqual([false, pt("calendar.notify.failedSendInvitations")]);
    // Every line is a real string in both locales, never a raw key.
    for (const lng of ["pt", "en"]) {
      for (const o of [one("no_open_spot"), one("same_hour"), one("unavailable"), { errorCode: "NO_OPEN_SPOT" }]) {
        expect(String(read(lng, o)[1])).not.toMatch(/^calendar\./);
      }
    }
  });
});
