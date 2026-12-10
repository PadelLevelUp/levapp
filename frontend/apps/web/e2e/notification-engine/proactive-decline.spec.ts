/**
 * E2E for PAD-73 — Students proactively decline a future class.
 *
 * Spec: attendance.confirm rules 10–16
 *   10. The proactive-decline window closes at the instant the attendance
 *       reminder for that instance would fire — derived from the coach's
 *       `reminder_timing.firstReminder` with the SAME helper the scheduler uses
 *       to arm the reminder job. Never a hardcoded interval.
 *   11. Same endpoint (`POST /api/app/notify/cancel_attendance`); the SERVER
 *       classifies and answers `{action, proactive}`.
 *   12. A proactive decline is never a late cancellation.
 *   13. Auto-justified absence + vacancy opened immediately + invitation timing
 *       unchanged + coach notified.
 *   14. Authorized on ENROLMENT — a non-enrolled student gets 403.
 *   16. The affordance lives on the student's own row in the participants
 *       section, gated on `canDeclineProactively` from the class payload.
 *
 * Timing determinism: the seeded "E2E Academy Class" is "next Monday", i.e.
 * 1–7 days out depending on the day the suite runs, so the DEFAULT 48h reminder
 * would make these assertions flip with the calendar. Every test therefore pins
 * the coach's `reminderTiming.firstReminder` explicitly and restores the
 * original config afterwards — the seed DB is shared with every other spec.
 */

import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import { loginAsStudent } from "../helpers/auth";
import { openCalendar } from "../helpers/navigation";
import { findClassOnCalendar } from "../helpers/calendar-navigation";
import { API_APP, API_AUTH } from "../helpers/api";
import { dayEvents, removeClassesOnDay } from "../helpers/cleanup";
import { engineTick, restoreOldEngine, switchCoachToNewEngine } from "../helpers/engine";

// PAD-944: this file runs on the new engine whatever the seed's coach is on: the real switch first and
// back after, as new-engine-bubble does (switching an already-switched coach adopts only what is due).
test.beforeAll(() => {
  switchCoachToNewEngine("e2e-coach");
});
test.afterAll(() => {
  restoreOldEngine("e2e-coach");
});

const CLASS_TITLE = "E2E Academy Class";
const API_BASE = API_APP;
const AUTH_BASE = API_AUTH;
const INSTANCE_ID = 1;
/** The seeded "E2E Declined Count Class" — filler players only, never e2e-student. */
const FOREIGN_INSTANCE_ID = 2;

/**
 * A window wide enough to always contain the seeded class ("next Monday",
 * 1–7 days out), computed rather than hardcoded so it never goes stale.
 */
const CAL_FROM = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10) + "T00:00:00";
const CAL_TO = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) + "T23:59:59";

async function token(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<string> {
  const res = await request.post(`${AUTH_BASE}/login`, { data: { username, password } });
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

const studentToken = (request: APIRequestContext) =>
  token(request, "e2e-student", "E2eStudent123!");
const student2Token = (request: APIRequestContext) =>
  token(request, "e2e-student-2", "E2eStudent2123!");
const coachToken = (request: APIRequestContext) =>
  token(request, "e2e-coach", "E2eCoach123!");

async function getConfig(request: APIRequestContext, coachT: string) {
  const res = await request.get(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachT}` },
  });
  expect(res.ok(), "config GET should succeed").toBe(true);
  return res.json();
}

/**
 * Pin the coach's first-reminder timing so the proactive window is
 * deterministically OPEN or CLOSED regardless of when the suite runs.
 *
 * `hoursBefore: 1`     → reminder instant is 1h before start, still in the
 *                        future for the seeded class → window OPEN.
 * `hoursBefore: 10000` → reminder instant is ~14 months in the past → CLOSED.
 *
 * Returns the previous `reminderTiming` so the caller can restore it.
 */
async function setReminderHoursBefore(
  request: APIRequestContext,
  coachT: string,
  hoursBefore: number,
): Promise<unknown> {
  const cfg = await getConfig(request, coachT);
  const previous = cfg.reminderTiming ?? null;
  const next = {
    ...(previous && typeof previous === "object" ? previous : {}),
    firstReminder: { type: "hours_before", value: hoursBefore },
  };
  const res = await request.post(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachT}` },
    data: { reminderTiming: next },
  });
  expect(res.ok(), "config POST should succeed").toBe(true);
  return previous;
}

async function restoreReminderTiming(
  request: APIRequestContext,
  coachT: string,
  previous: unknown,
) {
  await request.post(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachT}` },
    data: { reminderTiming: previous },
  });
}

/** Re-enrol e2e-student on the seeded class and reset their presence to pending. */
async function resetStudentPresence(request: APIRequestContext, coachT: string) {
  const res = await request.post(`${API_BASE}/notify/debug/reset_presence`, {
    headers: { Authorization: `Bearer ${coachT}` },
    data: { lessonInstanceId: INSTANCE_ID, username: "e2e-student" },
  });
  expect(res.ok(), "debug reset_presence should succeed").toBe(true);
}

async function presenceForStudent(request: APIRequestContext, coachT: string, instanceId: number = INSTANCE_ID) {
  const playersRes = await request.get(`${API_BASE}/players`, {
    headers: { Authorization: `Bearer ${coachT}` },
  });
  const players = await playersRes.json();
  const student = players.find(
    (p: any) => p.email === "e2e-student@test.com" || p.name === "E2E Student",
  );
  expect(student, "seeded student should exist").toBeDefined();

  const presRes = await request.get(`${API_BASE}/lesson_instance/${instanceId}/presences`, {
    headers: { Authorization: `Bearer ${coachT}` },
  });
  expect(presRes.ok()).toBe(true);
  const presences = await presRes.json();
  return presences.find((p: any) => p.playerId === student.id);
}

/** PAD-944: a one-off class of e2e-student's own, five days out, never asked about. The seeded academy class
 *  carries a voided reminder attempt (seed.py, PAD-570: "asked" counts any attempt), and the new engine
 *  records a No as proactive only before the student was asked (attendance.confirm rules 10-11;
 *  engine_store's Absence), so the two proactive tests decline a class with no attempt. Five days out is
 *  also outside the 24 h invitation window, so US-73-04's "nobody invited yet" holds. */
const OWN_CLASS_TITLE = "E2E Proactive Own Class";

function inDays(n: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

type OwnClass = { model: string; originalId: string; date: string; day: string };

/** Creates the own class with e2e-student and one filler; returns its calendar ref (a one-off class is a
 *  Lesson until its occurrence exists; the decline route resolves the ref and materialises it, as
 *  pad672-join-side declines one). */
async function createOwnClass(request: APIRequestContext, coachT: string, withStudentTwo = false): Promise<OwnClass> {
  const auth = { Authorization: `Bearer ${coachT}` };
  const rosterRes = await request.get(`${API_BASE}/coach_players`, { headers: auth });
  const roster = (await rosterRes.json()) as Array<{ playerId: number; name: string; levelId: number | null }>;
  const student = roster.find((p) => p.name === "E2E Student");
  const filler = roster.find((p) => p.name.startsWith("Filler Player"));
  const studentTwo = roster.find((p) => p.name === "E2E Student Two");
  expect(student && filler && studentTwo, "the seeded students and a filler are on the roster").toBeTruthy();
  const day = inDays(5);
  const added = await request.post(`${API_BASE}/add_class`, {
    headers: auth,
    data: {
      name: OWN_CLASS_TITLE, classType: "academy", date: day, startTime: "18:00", endTime: "19:00",
      isRecurring: false, notificationsEnabled: true, maxPlayers: 4, levelId: student!.levelId,
      playerIds: [student!.playerId, filler!.playerId, ...(withStudentTwo ? [studentTwo!.playerId] : [])],
    },
  });
  expect(added.ok(), `add_class: ${added.status()} ${await added.text()}`).toBeTruthy();
  const event = (await dayEvents(request, auth, day)).find((e) => e.title === OWN_CLASS_TITLE);
  expect(event, "the own class is on the coach's day").toBeTruthy();
  return { model: event!.model, originalId: String(event!.originalId), date: event!.date, day };
}

/** The own class's occurrence id, once the decline has materialised it. */
async function ownInstanceId(request: APIRequestContext, coachT: string, own: OwnClass): Promise<number> {
  const event = (await dayEvents(request, { Authorization: `Bearer ${coachT}` }, own.day)).find(
    (e) => e.title === OWN_CLASS_TITLE,
  );
  expect(event?.model, "the decline materialised the occurrence").toBe("LessonInstance");
  return Number(event!.originalId);
}

/** The own class's decline: by its calendar ref, the way pad672-join-side declines a one-off class. */
const ownDecline = (own: OwnClass) => ({ model: own.model, originalId: own.originalId, date: own.date });

async function removeOwnClass(request: APIRequestContext, coachT: string, day: string) {
  await removeClassesOnDay(request, { Authorization: `Bearer ${coachT}` }, day, (e) => e.title === OWN_CLASS_TITLE);
}

/** The student's own view of the class-instance payload. */
async function studentClassPayload(request: APIRequestContext, studentT: string, instanceId: number = INSTANCE_ID) {
  const res = await request.post(
    `${API_BASE}/class_instance?model=LessonInstance&id=${instanceId}`,
    { headers: { Authorization: `Bearer ${studentT}` }, data: {} },
  );
  expect(res.ok(), "class_instance should load for the student").toBe(true);
  return res.json();
}

// ---------------------------------------------------------------------------
// US-73-01: Proactive decline before the reminder instant
// ---------------------------------------------------------------------------

test("US-73-01: declining before the reminder instant is classified proactive and auto-justified", async ({
  request,
}) => {
  const coachT = await coachToken(request);
  const studentT = await studentToken(request);
  const previous = await setReminderHoursBefore(request, coachT, 1);

  let own: OwnClass | null = null;
  try {
    own = await createOwnClass(request, coachT);
    const res = await request.post(`${API_BASE}/notify/cancel_attendance`, {
      headers: { Authorization: `Bearer ${studentT}` },
      data: ownDecline(own),
    });
    expect(res.ok(), "proactive decline should succeed").toBe(true);
    const json = await res.json();

    // Rule 11 — the server classifies, and says so.
    expect(json.action).toBe("declined");
    expect(json.proactive).toBe(true);

    // Rule 13 — auto-justified absence, the exact state a reminder decline writes.
    // Rule 12 — proactive is never late.
    const presence = await presenceForStudent(request, coachT, await ownInstanceId(request, coachT, own));
    expect(presence).toBeDefined();
    expect(presence.status).toBe("absent");
    // PAD-944: this file runs the coach on the new engine (beforeAll), which never writes a justification
    // (owner ruling D4, attendance.confirm's rules for a new-engine session): the coach judges the absence.
    expect(presence.justification).toBeNull();
    expect(presence.lateCancellation).toBe(false);
  } finally {
    await restoreReminderTiming(request, coachT, previous);
    if (own) await removeOwnClass(request, coachT, own.day);
  }
});

// ---------------------------------------------------------------------------
// US-73-02: A student already asked declines non-proactively (new engine: asked, not the instant alone)
// ---------------------------------------------------------------------------

test("US-73-02: a student already asked declines non-proactively, even with the reminder instant still ahead", async ({
  request,
}) => {
  const coachT = await coachToken(request);
  const studentT = await studentToken(request);
  // PAD-944: on the new engine a No is proactive only before the student was asked (attendance.confirm rules
  // 10-11; engine_store's Absence reads the student's reminder attempts), not by the reminder instant alone.
  // The seeded academy class's student has been asked (the seed's reminder attempt, PAD-570), so this test
  // declines it with the reminder instant still 1 h before the start, the same timing as US-73-01: being
  // asked is the only difference, and it alone makes the No non-proactive. The old engine's "the window
  // closes at the reminder instant" has no counterpart here (a class past its instant but never asked
  // still declines proactively on the new engine).
  const previous = await setReminderHoursBefore(request, coachT, 1);

  try {
    await resetStudentPresence(request, coachT);

    const res = await request.post(`${API_BASE}/notify/cancel_attendance`, {
      headers: { Authorization: `Bearer ${studentT}` },
      data: { lessonInstanceId: INSTANCE_ID },
    });
    // Still allowed — it is just not a PROACTIVE decline.
    expect(res.ok(), "declining after being asked should still succeed").toBe(true);
    const json = await res.json();
    expect(json.action).toBe("declined");
    expect(json.proactive).toBe(false);
  } finally {
    await restoreReminderTiming(request, coachT, previous);
    await resetStudentPresence(request, coachT);
  }
});

// ---------------------------------------------------------------------------
// US-73-03: The class payload exposes the derived window
// ---------------------------------------------------------------------------

test("US-73-03: class payload exposes proactiveDeclineDeadline, and canDeclineProactively is the engine's own test", async ({
  request,
}) => {
  const coachT = await coachToken(request);
  const studentT = await studentToken(request);
  const previous = await setReminderHoursBefore(request, coachT, 1);
  let own: OwnClass | null = null;

  try {
    await resetStudentPresence(request, coachT);

    const open = await studentClassPayload(request, studentT);
    expect(open.proactiveDeclineDeadline, "deadline should be an ISO instant").toBeTruthy();
    // PAD-944: on a new-engine class the flag is the engine's own test (attendance.confirm new-engine
    // readings, ATTENDANCE-CONFIRM-54): before the cancellation cutoff and no attendance request sent to the
    // student yet, a voided one included. The seeded student was asked (seed.py's PAD-570 attempt), so the
    // flag is false with the reminder instant still ahead, as US-73-02's decline is recorded non-proactive.
    // The never-asked side is read on a class of the student's own, below.
    expect(open.canDeclineProactively, "an already-asked student cannot decline proactively").toBe(false);

    // The deadline must track the coach's reminder config, not a constant: at
    // 1h before start it is later than at 5h before start.
    const deadlineAt1h = new Date(open.proactiveDeclineDeadline as string).getTime();
    await setReminderHoursBefore(request, coachT, 5);
    const shifted = await studentClassPayload(request, studentT);
    const deadlineAt5h = new Date(shifted.proactiveDeclineDeadline as string).getTime();
    expect(deadlineAt5h).toBeLessThan(deadlineAt1h);
    expect(deadlineAt1h - deadlineAt5h).toBe(4 * 60 * 60 * 1000);

    // A class of the student's own, five days out, never asked about: the flag is true, and stays true with
    // the reminder instant pushed into the past (the instant alone no longer decides; the cutoff and a sent
    // request do). Student Two's decline materialises the occurrence, so it is a new-engine session.
    await setReminderHoursBefore(request, coachT, 1);
    own = await createOwnClass(request, coachT, true);
    const declined = await request.post(`${API_BASE}/notify/cancel_attendance`, {
      headers: { Authorization: `Bearer ${await student2Token(request)}` },
      data: ownDecline(own),
    });
    expect(declined.ok(), `Student Two's decline: ${declined.status()} ${await declined.text()}`).toBe(true);
    const ownId = await ownInstanceId(request, coachT, own);
    const neverAsked = await studentClassPayload(request, studentT, ownId);
    expect(neverAsked.canDeclineProactively, "a never-asked student can decline proactively").toBe(true);
    await setReminderHoursBefore(request, coachT, 10000);
    const instantPast = await studentClassPayload(request, studentT, ownId);
    expect(instantPast.canDeclineProactively, "the reminder instant alone does not close it").toBe(true);
  } finally {
    if (own) await removeOwnClass(request, coachT, own.day);
    await restoreReminderTiming(request, coachT, previous);
    await resetStudentPresence(request, coachT);
  }
});

// ---------------------------------------------------------------------------
// US-73-04: Vacancy opens immediately, invitations still wait for their window
// ---------------------------------------------------------------------------

test("US-73-04: a proactive decline frees the spot immediately without inviting anyone yet", async ({
  request,
}) => {
  const coachT = await coachToken(request);
  const studentT = await studentToken(request);
  const previous = await setReminderHoursBefore(request, coachT, 1);

  // The invitation engine must actually be ARMED for the "no invites yet"
  // assertion to mean anything: with auto-notify off, `trigger_invitations`
  // returns before it ever consults the invitation-start window, so the test
  // would pass even if the engine fanned out instantly.
  const cfgBefore = await getConfig(request, coachT);
  const autoBefore = cfgBefore.autoNotifyEnabled ?? false;
  await request.post(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachT}` },
    data: { autoNotifyEnabled: true },
  });

  let own: OwnClass | null = null;
  try {
    own = await createOwnClass(request, coachT);

    const weekOf = async (t: string) => {
      const res = await request.get(`${API_BASE}/calendar?from=${CAL_FROM}&to=${CAL_TO}`, {
        headers: { Authorization: `Bearer ${t}` },
      });
      expect(res.ok(), "calendar should load").toBe(true);
      const events = await res.json();
      return events.find(
        (e: any) => e.title === OWN_CLASS_TITLE || e.name === OWN_CLASS_TITLE,
      );
    };

    const eventBefore = await weekOf(coachT);
    expect(eventBefore, "the own class must be on the coach's calendar").toBeDefined();
    const filledBefore = eventBefore.participantCount ?? 0;
    expect(filledBefore, "the student occupies a spot before declining").toBeGreaterThan(0);

    const before = await request.post(
      `${API_BASE}/class_instance?model=${own.model}&id=${own.originalId}&date=${own.date}`,
      { headers: { Authorization: `Bearer ${coachT}` }, data: {} },
    );
    const beforeJson = await before.json();
    const invitesBefore = (beforeJson.invitations ?? []).length;

    const declineRes = await request.post(`${API_BASE}/notify/cancel_attendance`, {
      headers: { Authorization: `Bearer ${studentT}` },
      data: ownDecline(own),
    });
    expect(declineRes.ok()).toBe(true);
    expect((await declineRes.json()).proactive).toBe(true);

    const ownId = await ownInstanceId(request, coachT, own);
    const presence = await presenceForStudent(request, coachT, ownId);
    expect(presence.status).toBe("absent");

    // "A vaga é aberta imediatamente": the freed spot is visible through the very
    // API the calendar renders from, on the next read — no batch tick in between.
    const eventAfter = await weekOf(coachT);
    expect(eventAfter.participantCount).toBe(filledBefore - 1);

    // ...but invitation TIMING is unchanged. The invitation-start window (24h
    // before start by default) has not been reached for a class five days out, so
    // nobody has been invited yet even though the vacancy is already open and
    // auto-notify is on.
    const after = await request.post(
      `${API_BASE}/class_instance?model=LessonInstance&id=${ownId}`,
      { headers: { Authorization: `Bearer ${coachT}` }, data: {} },
    );
    const afterJson = await after.json();
    expect((afterJson.invitations ?? []).length).toBe(invitesBefore);

    // Even an explicit engine run must not jump the gun (PAD-944: the new engine's run; the old
    // process_rounds tick is retired).
    engineTick();
    const afterTick = await request.post(
      `${API_BASE}/class_instance?model=LessonInstance&id=${ownId}`,
      { headers: { Authorization: `Bearer ${coachT}` }, data: {} },
    );
    expect(((await afterTick.json()).invitations ?? []).length).toBe(invitesBefore);
  } finally {
    await request.post(`${API_BASE}/notify/config`, {
      headers: { Authorization: `Bearer ${coachT}` },
      data: { autoNotifyEnabled: autoBefore },
    });
    await restoreReminderTiming(request, coachT, previous);
    if (own) await removeOwnClass(request, coachT, own.day);
  }
});

// ---------------------------------------------------------------------------
// US-73-05: Authorization — enrolment, not just "is a student" (PAD-88/PAD-115)
// ---------------------------------------------------------------------------

test("US-73-05: a student not enrolled in the class cannot decline it", async ({ request }) => {
  const foreignT = await student2Token(request);

  // e2e-student-2 is NOT enrolled in the seeded academy class.
  const res = await request.post(`${API_BASE}/notify/cancel_attendance`, {
    headers: { Authorization: `Bearer ${foreignT}` },
    data: { lessonInstanceId: INSTANCE_ID },
  });
  expect(res.status(), "declining someone else's class must be forbidden").toBe(403);

  // ...and neither can e2e-student decline a class they are not part of.
  const studentT2 = await studentToken(request);
  const res2 = await request.post(`${API_BASE}/notify/cancel_attendance`, {
    headers: { Authorization: `Bearer ${studentT2}` },
    data: { lessonInstanceId: FOREIGN_INSTANCE_ID },
  });
  expect(res2.status()).toBe(403);
});

// ---------------------------------------------------------------------------
// US-73-06: The affordance lives in the participants section (UI)
// ---------------------------------------------------------------------------

test("US-73-06: student declines from the participants section and it survives a reload", async ({
  page,
  request,
}) => {
  const coachT = await coachToken(request);
  const previous = await setReminderHoursBefore(request, coachT, 1);

  try {
    await resetStudentPresence(request, coachT);

    await loginAsStudent(page);
    await openCalendar(page);
    const found = await findClassOnCalendar(page, CLASS_TITLE);
    expect(found, "seeded class must be visible on the student's calendar").toBe(true);
    await page.getByText(CLASS_TITLE).first().click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });

    // PAD-313 rule 25: there is ONE decline action, and it carries this label.
    // Addressed by id, because matching the label is what broke this spec: the
    // confirmation dialog's own button still reads "Cancel attendance", so a
    // name matcher found the trigger and then never found the confirm.
    const declineBtn = page.getByTestId("class-cancel-attendance");
    await expect(declineBtn).toBeVisible({ timeout: 5000 });

    await declineBtn.click();
    const confirmDialog = page.locator('[role="alertdialog"]');
    await expect(confirmDialog).toBeVisible({ timeout: 5000 });
    await Promise.all([
      page.waitForResponse(
        (r) =>
          /\/api\/app\/notify\/cancel_attendance(\?|$)/.test(r.url()) && r.status() === 200,
        { timeout: 10_000 },
      ),
      page.getByTestId("class-cancel-attendance-confirm").click(),
    ]);

    // Rule 16 — the declined state is derived from the serialized presence, so
    // it is still there after a full reload.
    await page.reload();
    await openCalendar(page);
    await findClassOnCalendar(page, CLASS_TITLE);
    await page.getByText(CLASS_TITLE).first().click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
    // PAD-313: the declined state is ONE state word on the student's own row,
    // asserted by value rather than by text.
    const ownState = page.getByTestId("attendance-state").first();
    await expect(ownState).toBeVisible({ timeout: 5000 });
    await expect(ownState).toHaveAttribute("data-state", "not_coming");
  } finally {
    await restoreReminderTiming(request, coachT, previous);
    await resetStudentPresence(request, coachT);
  }
});
