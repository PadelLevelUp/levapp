/**
 * PAD-282 / PAD-288 (`attendance.confirm` rules 18–20, criteria "Student cancels
 * a class they requested that is still virtual" and "The class-detail payload offers the
 * cancel action on a virtual occurrence").
 *
 * A class the coach accepted from the student's own request, still VIRTUAL: the
 * student's class detail resolves to the Lesson, with no instance row and no
 * presence. The cancel action must still be offered, and cancelling must
 * materialise the occurrence and record the decline.
 *
 * The slot is four or more days out, outside the reminder window: since PAD-489
 * (notifications.reminders rule 22) a request accepted inside it (tomorrow, say)
 * is materialised at once with the student counted as coming, so it is no longer
 * virtual (B-287; the backend test moved the same way in 5902af516).
 *
 * Setup goes through the API (booking + accept), the assertion through the UI.
 * Everything created is removed in `finally`.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";
import { COACH_PASSWORD, COACH_USERNAME, loginAsStudent } from "../helpers/auth";
import { API_ROOT } from "../helpers/api";
import { dayEvents, deleteClassRequests, removeBlocksOnDay, removeClassesOnDay } from "../helpers/cleanup";
import { openCalendar } from "../helpers/navigation";
import { findClassOnCalendar } from "../helpers/calendar-navigation";
import { restoreOldEngine, switchCoachToNewEngine } from "../helpers/engine";

// PAD-944: this file runs on the new engine whatever the seed's coach is on: the real switch first and
// back after, as new-engine-bubble does (switching an already-switched coach adopts only what is due).
test.beforeAll(() => {
  switchCoachToNewEngine("e2e-coach");
});
test.afterAll(() => {
  restoreOldEngine("e2e-coach");
});

const STUDENT_NAME = "E2E Student";
const STUDENT_USERNAME = "e2e-student";
const STUDENT_PASSWORD = "E2eStudent123!";

function isoDaysAhead(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function token(request: APIRequestContext, username: string, password: string) {
  const res = await request.post(`${API_ROOT}/auth/login`, { data: { username, password } });
  expect(res.ok()).toBeTruthy();
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

test("US-PAD-282: a student can cancel a class they requested that is still virtual — it is materialised on demand", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const coachAuth = { Authorization: `Bearer ${await token(request, COACH_USERNAME, COACH_PASSWORD)}` };
  const studentAuth = { Authorization: `Bearer ${await token(request, STUDENT_USERNAME, STUDENT_PASSWORD)}` };
  const from = isoDaysAhead(4);
  const to = isoDaysAhead(11);
  let day = from;
  const requestIds: Array<string | number> = [];

  try {
    // The student books the first free slot 4 to 11 days out (classes.class-requests rules 1–2).
    const coachesRes = await request.get(`${API_ROOT}/app/class-requests/coaches`, { headers: studentAuth });
    expect(coachesRes.ok()).toBeTruthy();
    const coaches = (await coachesRes.json()) as Array<{ id: string | number; name: string }>;
    const coach = coaches.find((c) => c.name === "E2E Coach") ?? coaches[0];
    expect(coach, "the student is rostered with the seeded coach").toBeTruthy();
    const freeRes = await request.get(
      `${API_ROOT}/app/class-requests/free-blocks?coachId=${coach.id}&from=${from}&to=${to}`,
      { headers: studentAuth }
    );
    expect(freeRes.ok()).toBeTruthy();
    const blocks = (await freeRes.json()) as Array<{ date: string; startTime: string; endTime: string }>;
    const slot = blocks[0];
    expect(slot, "a free block 4 to 11 days out").toBeTruthy();
    day = slot.date;
    const [h, m] = slot!.startTime.split(":").map(Number);
    const end = `${String(h + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const createRes = await request.post(`${API_ROOT}/app/class-requests`, {
      headers: studentAuth,
      data: { coachId: String(coach.id), date: day, startTime: slot!.startTime, endTime: end },
    });
    expect(createRes.ok(), await createRes.text()).toBeTruthy();
    const created = await createRes.json();
    requestIds.push(created.id);

    // The coach accepts (rule 4): a private class with the student, no instance row.
    const acceptRes = await request.post(`${API_ROOT}/app/class-requests/${created.id}/accept`, { headers: coachAuth });
    expect(acceptRes.ok(), await acceptRes.text()).toBeTruthy();
    const before = await dayEvents(request, studentAuth, day);
    const virtual = before.find((e) => e.type === "class" && e.title === STUDENT_NAME);
    expect(virtual, "the student sees the accepted class").toBeTruthy();
    expect(virtual!.model, "no instance row exists yet — the event is the Lesson itself").toBe("Lesson");

    // The student opens it from the calendar; the cancel action is offered (rule 20).
    await loginAsStudent(page);
    await openCalendar(page);
    expect(await findClassOnCalendar(page, STUDENT_NAME, 2)).toBe(true);
    // The header shows the student's own name too; click the calendar card, not the user menu.
    await page.getByTestId("calendar-event-card").filter({ hasText: STUDENT_NAME }).first().click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
    const cancelBtn = page.getByTestId("class-cancel-attendance");
    await expect(cancelBtn).toBeVisible({ timeout: 5000 });
    await cancelBtn.click();
    const confirmDialog = page.locator('[role="alertdialog"]');
    await expect(confirmDialog).toBeVisible({ timeout: 5000 });
    const [cancelResponse] = await Promise.all([
      page.waitForResponse(
        (r) => /\/api\/app\/notify\/cancel_attendance(\?|$)/.test(r.url()),
        { timeout: 10_000 }
      ),
      page.getByTestId("class-cancel-attendance-confirm").click(),
    ]);
    expect(cancelResponse.status(), await cancelResponse.text()).toBe(200);
    const body = await cancelResponse.json();
    expect(body.action).toBe("declined");

    // The sheet now shows the not-attending state from server data — PAD-313
    // replaced the separate panel with ONE state word on the student's own row,
    // asserted by id and value rather than by text (the app renders in pt).
    const ownState = page.getByTestId("attendance-state").first();
    await expect(ownState).toBeVisible({ timeout: 10_000 });
    await expect(ownState).toHaveAttribute("data-state", "not_coming");

    // Rule 18: the occurrence was materialised and the decline recorded on it.
    const after = await dayEvents(request, coachAuth, day);
    const instance = after.find((e) => e.type === "class" && e.title === STUDENT_NAME);
    expect(instance, "the class is still on the coach's calendar").toBeTruthy();
    expect(instance!.model).toBe("LessonInstance");
    const presRes = await request.get(`${API_ROOT}/app/lesson_instance/${instance!.originalId}/presences`, { headers: coachAuth });
    expect(presRes.ok()).toBeTruthy();
    const presences = (await presRes.json()) as Array<{ status: string | null; justification: string | null }>;
    expect(presences).toHaveLength(1);
    expect(presences[0].status).toBe("absent");
    // PAD-944: the seed's coach is on the new engine, where the engine never writes a justification:
    // owner ruling D4 (attendance.confirm, rules for a new-engine session): the coach judges every absence.
    expect(presences[0].justification).toBeNull();
  } finally {
    // PAD-341: remove the class until it stops re-projecting, drop any hold, and
    // delete the request itself — removing the class leaves it `accepted`.
    await removeClassesOnDay(request, coachAuth, day, (e) => e.title === STUDENT_NAME);
    await removeBlocksOnDay(request, coachAuth, day, (e) => String(e.title).includes(STUDENT_NAME));
    await deleteClassRequests(request, coachAuth, requestIds);
  }
});
