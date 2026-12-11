import { describe, expect, it } from "vitest";

import type { EngineInviteMeta } from "@levelup/types";
import { engineInviteState, engineInviteTestIds, isEngineInvite } from "./engine-invite-state";
import { localeT } from "./testkit/locale-t";

const NOW = new Date("2026-11-19T17:00:00Z");
const BEFORE = "2026-11-19T16:00:00Z";
const AFTER = "2026-11-19T19:00:00Z";

const meta = (over: Partial<EngineInviteMeta>): EngineInviteMeta => ({
  engine: "new",
  invitationId: 41,
  state: "open",
  startsAt: AFTER,
  ...over,
});

describe("PAD-920 the new engine's invitation bubble (notifications.invitations NB1–NB4)", () => {
  it("[NOTIFICATIONS-INVITATIONS-115] derives every new-engine bubble state for the student and the coach", () => {
    // NB2: the student answers an open invitation before the start, counting or not.
    for (const countsUntil of [AFTER, BEFORE, undefined]) {
      expect(engineInviteState(meta({ countsUntil }), "student", NOW)).toMatchObject({ state: "open", buttons: true, labelKey: null });
    }
    // NB3: the coach's copy never offers Yes/No; counting is derived from countsUntil.
    expect(engineInviteState(meta({ countsUntil: AFTER }), "coach", NOW)).toMatchObject({
      state: "open",
      buttons: false,
      labelKey: "messages.waitingForResponse",
    });
    expect(engineInviteState(meta({ countsUntil: BEFORE }), "coach", NOW)).toMatchObject({
      buttons: false,
      labelKey: "messages.engineInvite.notCounting",
    });

    // NB2 answered: today's labels, and "by the coach" (rule 9).
    const answered = (response: "yes" | "no", answeredBy: "student" | "coach") =>
      engineInviteState(meta({ state: "answered", response, answeredBy }), "student", NOW).labelKey;
    expect(answered("yes", "student")).toBe("messages.accepted");
    expect(answered("no", "student")).toBe("messages.declined");
    expect(answered("yes", "coach")).toBe("messages.acceptedByCoach");
    expect(answered("no", "coach")).toBe("messages.declinedByCoach");

    // The closed states: no buttons, the same label for both viewers.
    const closed: Array<[EngineInviteMeta["state"], string]> = [
      ["sorry", "messages.engineInvite.sorry"],
      ["reopened", "messages.engineInvite.reopened"],
      ["withdrawn", "messages.engineInvite.withdrawn"],
      ["closed_same_hour", "messages.engineInvite.closedSameHour"],
      ["class_cancelled", "messages.engineInvite.classCancelled"],
    ];
    for (const [state, key] of closed) {
      for (const viewer of ["student", "coach"] as const) {
        expect(engineInviteState(meta({ state, countsUntil: AFTER }), viewer, NOW)).toMatchObject({ state, buttons: false, labelKey: key });
      }
    }

    // Once the class has started (derived from startsAt): no buttons, whatever the stored state.
    for (const state of ["open", "answered", "sorry"] as const) {
      expect(engineInviteState(meta({ state, startsAt: BEFORE }), "student", NOW)).toMatchObject({
        state: "started",
        buttons: false,
        labelKey: "messages.engineInvite.classStarted",
        testId: "invite-state-41-started",
      });
    }

    for (const lng of ["pt", "en"] as const) {
      const t = localeT(lng);
      for (const key of [...closed.map(([, k]) => k), "messages.engineInvite.notCounting", "messages.engineInvite.classStarted"]) {
        expect(t(key)).not.toBe(key);
      }
    }
    expect(localeT("pt")("messages.engineInvite.closedSameHour")).toBe("Já inscrito noutra aula à mesma hora");
    expect(localeT("en")("messages.engineInvite.withdrawn")).toBe("The coach withdrew this invitation.");
  });

  it("[NOTIFICATIONS-INVITATIONS-115] gives one set of test ids for both shells (NB4)", () => {
    expect(engineInviteState(meta({ state: "sorry" }), "student", NOW).testId).toBe("invite-state-41-sorry");
    expect(engineInviteTestIds(41)).toEqual({ yes: "invite-respond-yes-41", no: "invite-respond-no-41" });
  });

  it("tells a new-engine message from an old one", () => {
    expect(isEngineInvite(meta({}))).toBe(true);
    expect(isEngineInvite({ notificationEventId: 7 })).toBe(false);
    expect(isEngineInvite(null)).toBe(false);
    expect(isEngineInvite({ engine: "new" })).toBe(false);
  });

  it("reads an unknown state from a newer server as closed, never answerable", () => {
    const s = engineInviteState(meta({ state: "something_new" as EngineInviteMeta["state"] }), "student", NOW);
    expect(s.buttons).toBe(false);
    expect(s.labelKey).toBeNull();
  });
});

describe("the old builds' keys on a new-engine bubble (notifications.invitations NB6)", () => {
  it("[NOTIFICATIONS-INVITATIONS-129] the current shells read the same state with or without them", () => {
    const now = new Date("2026-11-01T19:10:00Z");
    const base = { engine: "new", invitationId: 7, lessonInstanceId: 3, kind: "invite", startsAt: "2026-11-03T10:30:00" };
    for (const [state, response] of [["open", undefined], ["answered", "yes"], ["sorry", "spot_filled"],
                                     ["withdrawn", "withdrawn"], ["closed_same_hour", "booked_same_day"]] as const) {
      const plain = { ...base, state, ...(state === "answered" ? { response } : {}) } as unknown as EngineInviteMeta;
      const shimmed = { ...plain, notificationEventId: -7, responded: state !== "open", response } as unknown as EngineInviteMeta;
      expect(isEngineInvite(shimmed)).toBe(true);
      expect(engineInviteState(shimmed, "student", now)).toEqual(engineInviteState(plain, "student", now));
    }
  });

  it("[NOTIFICATIONS-WAITING-LIST-OWNER-RULES-3] a credits-spent bubble reads the credits line", () => {
    // PAD-669 (waiting-list-owner-rules rule 2): the standing list's last credit closed this offer.
    for (const viewer of ["student", "coach"] as const) {
      expect(
        engineInviteState(meta({ state: "credits_spent", countsUntil: AFTER }), viewer, NOW),
      ).toMatchObject({ state: "credits_spent", buttons: false, labelKey: "messages.waitingListCreditsSpent" });
    }
    expect(localeT("pt")("messages.waitingListCreditsSpent")).toBe("Já usaste os créditos da lista de espera");
    expect(localeT("en")("messages.waitingListCreditsSpent")).toBe("Your waiting-list credits are used up");
  });
});

describe("a started invitation says the answer that was given (the orchestrator's word, 11 Dec 2026)", () => {
  it("[NOTIFICATIONS-INVITATIONS-138] a started invitation says the answer that was given", () => {
    const started = (over: Partial<EngineInviteMeta>, viewer: "student" | "coach") =>
      engineInviteState(meta({ startsAt: BEFORE, ...over }), viewer, NOW);
    const read = (lng: string, over: Partial<EngineInviteMeta>, viewer: "student" | "coach") => {
      const view = started(over, viewer);
      expect(view).toMatchObject({ state: "started", buttons: false });
      return localeT(lng)(view.labelKey as string);
    };
    const yes = { state: "answered", response: "yes", answeredBy: "student" } as const;
    const no = { state: "answered", response: "no", answeredBy: "student" } as const;
    const coachYes = { ...yes, answeredBy: "coach" } as const;
    const coachNo = { ...no, answeredBy: "coach" } as const;

    expect(read("pt", yes, "student")).toBe("Respondeste Sim · A aula já começou.");
    expect(read("pt", no, "student")).toBe("Respondeste Não · A aula já começou.");
    expect(read("pt", yes, "coach")).toBe("Respondeu Sim · A aula já começou.");
    expect(read("pt", no, "coach")).toBe("Respondeu Não · A aula já começou.");
    for (const viewer of ["student", "coach"] as const) {
      expect(read("pt", coachYes, viewer)).toBe("Marcado como aceite pelo treinador · A aula já começou.");
      expect(read("pt", coachNo, viewer)).toBe("Marcado como recusado pelo treinador · A aula já começou.");
      expect(read("en", coachYes, viewer)).toBe("Marked as accepted by the coach · The class has started.");
      expect(read("en", coachNo, viewer)).toBe("Marked as declined by the coach · The class has started.");
    }
    expect(read("en", yes, "student")).toBe("You answered Yes · The class has started.");
    expect(read("en", no, "student")).toBe("You answered No · The class has started.");
    expect(read("en", yes, "coach")).toBe("Answered Yes · The class has started.");
    expect(read("en", no, "coach")).toBe("Answered No · The class has started.");

    // No answer, or any other state: today's line alone.
    for (const over of [{ state: "open" }, { state: "sorry" }, { state: "withdrawn" }, { state: "answered" }] as const) {
      for (const viewer of ["student", "coach"] as const) {
        expect(started(over as Partial<EngineInviteMeta>, viewer).labelKey).toBe("messages.engineInvite.classStarted");
      }
    }
    expect(read("pt", { state: "open" }, "student")).toBe("A aula já começou.");
  });
});
