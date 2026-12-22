import { describe, expect, it } from "vitest";
import { canConfirmAttendance, comeBackAction, comeBackFromAnswer, reminderAnswerOutcome, reminderArrivedFor, reminderBubbleComeBack, studentRowAction } from "./reminder-answer";

/**
 * PAD-315 (`attendance.confirm` rule 26) and B-074.
 *
 * Two things are pinned here. The gate for "actually, I can come" — offered on
 * the state, never on a guess about capacity. And the mapping from the SERVER's
 * answer to what the client should do, which is where B-074 lives: the shipped
 * clients branch on three values against a server that returns five, and their
 * defensive defaults turn an unknown answer into a confident wrong one. The
 * mobile bubble records "no" when the server said `spot_filled`; the mobile
 * dashboard toasts "declined" as a success.
 *
 * The rule these tests encode: when you cannot tell, say nothing rather than
 * guess the common case.
 */

describe("canConfirmAttendance — PAD-570, the server's flag and nothing else", () => {
  it("is offered only while the server says the student is asked and still planned", () => {
    expect(canConfirmAttendance({ state: "planned", pendingConfirmation: true, classStarted: false })).toBe(true);
  });
  it("never re-derives the ask: without the flag a planned row gets no 'Vou'", () => {
    expect(canConfirmAttendance({ state: "planned", pendingConfirmation: false, classStarted: false })).toBe(false);
    expect(canConfirmAttendance({ state: "planned", pendingConfirmation: undefined, classStarted: false })).toBe(false);
  });
  it("is closed on every other state, flag or no flag — 'Vou' is closed on a not_coming row; the way back is 'Afinal vou' (rule 28)", () => {
    for (const state of ["coming", "not_coming", "attended", "missed"] as const) {
      expect(canConfirmAttendance({ state, pendingConfirmation: true, classStarted: false })).toBe(false);
    }
  });
  it("is closed once the class started", () => {
    expect(canConfirmAttendance({ state: "planned", pendingConfirmation: true, classStarted: true })).toBe(false);
  });
});

describe("studentRowAction — what a dashboard row offers (dashboard.blocks rule 3a)", () => {
  it("Yes / No while the server says pending", () => {
    expect(studentRowAction({ pendingConfirmation: true, attendanceState: "planned" })).toBe("answer");
  });
  it("only 'Avisar que não vou' before the ask, and after a yes", () => {
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: "planned" })).toBe("decline");
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: "coming" })).toBe("decline");
  });
  it("the hint, and no button, after a no", () => {
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: "not_coming" })).toBe("declined");
  });
  it("nothing once the coach's record stands or the row is unknown", () => {
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: "attended" })).toBe("none");
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: "missed" })).toBe("none");
    expect(studentRowAction({ pendingConfirmation: undefined, attendanceState: undefined })).toBe("none");
    expect(studentRowAction({ pendingConfirmation: false, attendanceState: null })).toBe("none");
    expect(studentRowAction({ pendingConfirmation: true, attendanceState: undefined })).toBe("none");
    expect(studentRowAction({ pendingConfirmation: true, attendanceState: null })).toBe("none");
  });
  it("a stale pending flag never beats a settled state", () => {
    expect(studentRowAction({ pendingConfirmation: true, attendanceState: "not_coming" })).toBe("declined");
    expect(studentRowAction({ pendingConfirmation: true, attendanceState: "coming" })).toBe("decline");
  });
});

describe("the three PAD-570 refusals record nothing and explain themselves", () => {
  it.each([
    ["not_yet_asked", "calendar.detail.notYetAsked"],
    ["already_declined", "calendar.detail.declinedFinalHint"],
    ["already_marked", "calendar.detail.alreadyMarked"],
  ])("%s", (action, key) => {
    expect(reminderAnswerOutcome({ action })).toEqual({ record: null, messageKey: key, tone: "info" });
  });
});

describe("reminderAnswerOutcome — the server's answer decides, and unknown says nothing", () => {
  it("records a confirmation", () => {
    expect(reminderAnswerOutcome({ action: "confirmed" })).toEqual({
      record: "confirmed",
      messageKey: null,
      tone: null,
    });
  });

  it("[ATTENDANCE-CONFIRM-26] treats a repeat tap as the success it is", () => {
    // From the student's point of view nothing failed: the answer they wanted
    // recorded is recorded.
    expect(reminderAnswerOutcome({ action: "confirmed", duplicate: true })).toEqual({
      record: "confirmed",
      messageKey: null,
      tone: null,
    });
  });

  it("records a decline", () => {
    expect(reminderAnswerOutcome({ action: "declined" })).toEqual({
      record: "declined",
      messageKey: null,
      tone: null,
    });
  });

  it("B-074: a refused return writes NOTHING and says the spot was taken", () => {
    // The shipped shells write "no" here, or toast "declined" as a success.
    expect(reminderAnswerOutcome({ action: "spot_filled" })).toEqual({
      record: null,
      messageKey: "calendar.detail.spotFilled",
      tone: "info",
    });
  });

  it("leaves an expired answer unrecorded and says so", () => {
    expect(reminderAnswerOutcome({ action: "expired" })).toEqual({
      record: null,
      messageKey: "messages.reminderExpired",
      tone: "error",
    });
  });

  it("settles a no-longer-enrolled student without painting an absence", () => {
    expect(reminderAnswerOutcome({ action: "not_enrolled" })).toEqual({
      record: "not_enrolled",
      messageKey: null,
      tone: null,
    });
  });

  it("writes nothing at all for an answer it does not know", () => {
    // The whole point of B-074: a default that picks one of the known answers
    // turns a new server value into a confident lie. Say nothing instead.
    for (const action of ["something_new", "", null, undefined]) {
      expect(reminderAnswerOutcome({ action } as never)).toEqual({
        record: null,
        messageKey: "messages.somethingWentWrong",
        tone: "error",
      });
    }
    expect(reminderAnswerOutcome(null)).toEqual({
      record: null,
      messageKey: "messages.somethingWentWrong",
      tone: "error",
    });
  });

  it("never returns a record for an answer that carries a message", () => {
    // The invariant behind both halves: an outcome either settles the row or
    // explains itself, and the explaining ones must not also write state.
    for (const action of ["spot_filled", "expired", "whatever"]) {
      const outcome = reminderAnswerOutcome({ action } as never);
      if (outcome.messageKey !== null) expect(outcome.record).toBeNull();
    }
  });
});

describe("reminderArrivedFor — the live event that means 'you were just asked' (rule 27, B-542)", () => {
  const reminder = (lessonInstanceId: number | string, messageType = "notification_reminder") => ({
    type: "message_created",
    payload: { id: 9, messageType, metadata: { lessonInstanceId } },
  });

  it("[ATTENDANCE-CONFIRM-31] a notification_reminder message for the open occurrence", () => {
    expect(reminderArrivedFor(reminder(42), 42)).toBe(true);
    expect(reminderArrivedFor(reminder("42"), 42)).toBe(true);
    expect(reminderArrivedFor(reminder(42), "42")).toBe(true);
  });

  it("the older instanceId alias still names the occurrence", () => {
    expect(
      reminderArrivedFor({ type: "message_created", payload: { messageType: "notification_reminder", metadata: { instanceId: 42 } } }, 42)
    ).toBe(true);
  });

  it("[ATTENDANCE-CONFIRM-31] another occurrence, another message type, another event, no metadata: nothing", () => {
    expect(reminderArrivedFor(reminder(43), 42)).toBe(false);
    expect(reminderArrivedFor(reminder(42, "notification_invite"), 42)).toBe(false);
    expect(reminderArrivedFor(reminder(42, "text"), 42)).toBe(false);
    expect(reminderArrivedFor({ type: "message_edited", payload: reminder(42).payload }, 42)).toBe(false);
    expect(reminderArrivedFor({ type: "message_created", payload: { messageType: "notification_reminder" } }, 42)).toBe(false);
    expect(reminderArrivedFor(reminder(42), null)).toBe(false);
    expect(reminderArrivedFor(null, 42)).toBe(false);
  });
});

describe("comeBackAction - 'Afinal vou' (rule 28, PAD-684): the server's comeBack decides", () => {
  it("passes the three served values through", () => {
    for (const v of ["rejoin", "waiting_list", "on_waiting_list"] as const) {
      expect(comeBackAction(v, "not_coming")).toBe(v);
    }
  });
  it("null means not offered, even on not_coming", () => {
    expect(comeBackAction(null, "not_coming")).toBeNull();
    expect(comeBackAction(null, "coming")).toBeNull();
  });
  it("an older server (field absent) on not_coming keeps the PAD-570 hint", () => {
    expect(comeBackAction(undefined, "not_coming")).toBe("final_hint");
    expect(comeBackAction(undefined, "coming")).toBeNull();
    expect(comeBackAction(undefined, undefined)).toBeNull();
  });
  it("spot_filled shows the waiting-list branch; other answers invent nothing", () => {
    expect(comeBackFromAnswer({ action: "spot_filled" })).toBe("waiting_list");
    expect(comeBackFromAnswer({ action: "confirmed" })).toBeNull();
    expect(comeBackFromAnswer(null)).toBeNull();
    expect(reminderAnswerOutcome({ action: "spot_filled" }).messageKey).toBe("calendar.detail.spotFilled");
  });
});

describe("reminderBubbleComeBack - the reminder bubble's 'Afinal vou' (rule 32)", () => {
  const live = { recordedNo: true, classInFuture: true, noGivenHere: false };
  it("[ATTENDANCE-CONFIRM-46] the bubble offers 'Afinal vou' only for rejoin; the other values say what the server says", () => {
    expect(reminderBubbleComeBack("rejoin", live)).toBe("rejoin");
    expect(reminderBubbleComeBack("waiting_list", live)).toBe("waiting_list");
    expect(reminderBubbleComeBack("on_waiting_list", live)).toBe("on_waiting_list");
    expect(reminderBubbleComeBack(null, live)).toBeNull();
  });
  it("[ATTENDANCE-CONFIRM-46] an older server (no comeBack key) keeps today's button after a recorded no", () => {
    expect(reminderBubbleComeBack(undefined, live)).toBe("rejoin");
  });
  it("[ATTENDANCE-CONFIRM-46] a no given in this session outdates the value read before it: today's button, the tap judges", () => {
    expect(reminderBubbleComeBack(null, { ...live, noGivenHere: true })).toBe("rejoin");
    expect(reminderBubbleComeBack("waiting_list", { ...live, noGivenHere: true })).toBe("rejoin");
  });
  it("offers nothing without a recorded no or once the class has started", () => {
    expect(reminderBubbleComeBack("rejoin", { ...live, recordedNo: false })).toBeNull();
    expect(reminderBubbleComeBack(undefined, { ...live, classInFuture: false })).toBeNull();
    expect(reminderBubbleComeBack("waiting_list", { ...live, classInFuture: false })).toBeNull();
  });
});

describe("PAD-975: a return that waits for the reminder (attendance.confirm rule 28, engine-store rule 27)", () => {
  it("[ATTENDANCE-CONFIRM-56] a return that waits for the reminder is told so, not confirmed", async () => {
    expect(reminderAnswerOutcome({ action: "confirmed", awaitingReminder: true })).toEqual({
      record: null,
      messageKey: "calendar.detail.backAwaitingReminder",
      tone: "success",
    });
    // The answer without the flag (a return that confirms at once, an ordinary yes) is unchanged.
    expect(reminderAnswerOutcome({ action: "confirmed" })).toEqual({ record: "confirmed", messageKey: null, tone: null });
    expect(reminderAnswerOutcome({ action: "confirmed", awaitingReminder: false }).record).toBe("confirmed");
    // One shared source of copy for web and iOS (src/locales, imported statically by the iOS app).
    const pt = (await import("../../../src/locales/pt/calendar.json")).default as { calendar: { detail: Record<string, string> } };
    const en = (await import("../../../src/locales/en/calendar.json")).default as { calendar: { detail: Record<string, string> } };
    expect(pt.calendar.detail.backAwaitingReminder).toMatch(/lembrete/);
    expect(en.calendar.detail.backAwaitingReminder).toMatch(/reminder/);
  });
});
