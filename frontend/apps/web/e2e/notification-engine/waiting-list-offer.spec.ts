/**
 * E2E for the `waiting_list_offer` message's Yes/No (PAD-124).
 *
 * The offer is sent on the "sorry, that spot was just filled" path and is the
 * entire self-service route onto the waiting list. Until PAD-124 the message
 * rendered as plain text on both web and iOS, so `POST
 * /api/app/notify/respond_waiting_list` had no caller anywhere and the student
 * half of `notifications.waiting-list` rule 1 was unreachable.
 *
 * The offer is seeded through the E2E debug endpoint, which calls the engine's
 * own `_offer_waiting_list()` — producing the real message shape rather than a
 * hand-built row. Driving the natural path would need two students racing for
 * one vacancy, which is the invitation engine's test, not this one.
 *
 * Run a single test:
 *   npx playwright test e2e/notification-engine/waiting-list-offer.spec.ts --headed
 */

import { test, expect, type APIRequestContext } from "@playwright/test";
import { loginAsStudent } from "../helpers/auth";
import { openMessages } from "../helpers/navigation";
import { API_APP, API_AUTH } from "../helpers/api";
import { ui } from "../helpers/i18n";
import { dayEvents, removeClassesOnDay } from "../helpers/cleanup";

const API_BASE = API_APP;
const AUTH_BASE = API_AUTH;

/** Log in as coach via API and return a JWT token. */
async function coachApiToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${AUTH_BASE}/login`, {
    data: { username: "e2e-coach", password: "E2eCoach123!" },
  });
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

// Each test makes its own offer class (seedOffer); remove them, with the waiting-list rows they hold.
test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  try {
    const auth = { Authorization: `Bearer ${await coachApiToken(request)}` };
    for (const day of offerDays) await removeClassesOnDay(request, auth, day, (e) => e.title.startsWith(OFFER_CLASS));
  } finally {
    await request.dispose();
  }
});

/**
 * A fresh full class e2e-student is not in, plus a `waiting_list_offer` on it for e2e-student.
 *
 * PAD-944: on the new engine a Yes to the offer joins the session's students' list through the engine
 * (invitations NB2, NB7), which refuses a student already in the class (`already_enrolled`) or outside
 * the session's pool (a class that day: `ineligible`). The debug reminder class enrols e2e-student, so
 * the spec makes its own one-place class, held by E2E Student Two, on a day e2e-student has no class.
 * The coach's single-occurrence edit materialises it, so the offer has an instance.
 */
const OFFER_CLASS = "E2E PAD-124 Offer Class";
const offerDays = new Set<string>();
/** Each test's class two hours apart and with its own title: both may fall on one day, Student Two holds
 * both, and both stay until afterAll. */
let offerHour = 17;

function isoDaysAhead(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function seedOffer(request: APIRequestContext, token: string): Promise<number> {
  const auth = { Authorization: `Bearer ${token}` };
  const studentToken = (await (await request.post(`${AUTH_BASE}/login`, {
    data: { username: "e2e-student", password: "E2eStudent123!" },
  })).json()) as { accessToken?: string; access_token?: string };
  const studentAuth = { Authorization: `Bearer ${studentToken.accessToken ?? studentToken.access_token}` };
  let day = "";
  for (let n = 3; n <= 14 && !day; n++) {
    const candidate = isoDaysAhead(n);
    const own = await request.get(`${API_BASE}/calendar?from=${candidate}T00:00:00&to=${candidate}T23:59:59`, {
      headers: studentAuth,
    });
    expect(own.ok()).toBe(true);
    if (((await own.json()) as unknown[]).length === 0) day = candidate;
  }
  expect(day, "a day in the next two weeks without a class of the student's").not.toBe("");
  offerDays.add(day);
  const hour = offerHour;
  offerHour += 2;
  const title = `${OFFER_CLASS} ${hour}h`;

  const roster = (await (await request.get(`${API_BASE}/coach_players`, { headers: auth })).json()) as Array<{
    playerId: number; name: string; levelId: number | null;
  }>;
  const student = roster.find((p) => p.name === "E2E Student");
  const studentTwo = roster.find((p) => p.name === "E2E Student Two");
  expect(student && studentTwo, "the seeded students are on the roster").toBeTruthy();
  const added = await request.post(`${API_BASE}/add_class`, {
    headers: auth,
    data: {
      name: title, classType: "academy", date: day, startTime: `${hour}:00`, endTime: `${hour + 1}:00`, isRecurring: false,
      notificationsEnabled: true, maxPlayers: 1, levelId: student!.levelId, playerIds: [studentTwo!.playerId],
    },
  });
  expect(added.ok(), `add_class: ${added.status()} ${await added.text()}`).toBe(true);
  const event = (await dayEvents(request, auth, day)).find((e) => e.title === title);
  expect(event, "the offer class is on the coach's day").toBeTruthy();
  const edited = await request.post(`${API_BASE}/edit_class`, {
    headers: auth,
    data: { event: { model: event!.model, originalId: event!.originalId, date: day }, scope: "single", updates: { maxPlayers: 1 } },
  });
  expect(edited.ok(), `edit_class: ${edited.status()} ${await edited.text()}`).toBe(true);
  const made = (await dayEvents(request, auth, day)).find((e) => e.title === title);
  expect(made?.model, "the offer class is materialised").toBe("LessonInstance");
  const instanceId = Number(made!.originalId);

  const offerRes = await request.post(`${API_BASE}/notify/debug/offer_waiting_list`, {
    headers: auth,
    data: { lessonInstanceId: instanceId, username: "e2e-student" },
  });
  expect(offerRes.ok()).toBe(true);

  return instanceId;
}

// ---------------------------------------------------------------------------
// US-WL-01: the student can answer Yes on a waiting-list offer
// ---------------------------------------------------------------------------

test("US-WL-01: Yes on a waiting_list_offer queues the student and settles the bubble", async ({
  request,
  browser,
}) => {
  const token = await coachApiToken(request);
  const instanceId = await seedOffer(request, token);

  const studentCtx = await browser.newContext();
  try {
    const studentPage = await studentCtx.newPage();
    await loginAsStudent(studentPage);
    await openMessages(studentPage);

    const coachConv = studentPage.getByText(/e2e coach/i).first();
    await expect(coachConv).toBeVisible({ timeout: 5000 });
    await Promise.all([
      studentPage
        .waitForResponse(
          (r) => /\/api\/app\/conversation\/\d+/.test(r.url()) && r.status() === 200,
          { timeout: 10_000 }
        )
        .catch(() => null),
      coachConv.click(),
    ]);

    // Before PAD-124 this block does not exist at all — the offer is plain text.
    const actions = studentPage.getByTestId("waiting-list-offer-actions").last();
    await expect(actions).toBeVisible({ timeout: 10_000 });

    const yes = actions.getByRole("button", { name: ui("messages.yes") });
    await expect(yes).toBeVisible();

    const [respondRes] = await Promise.all([
      studentPage.waitForResponse(
        (r) => r.url().includes("/notify/respond_waiting_list"),
        { timeout: 10_000 }
      ),
      yes.click(),
    ]);
    expect(respondRes.status()).toBe(200);
    expect((await respondRes.json()).action).toBe("added_to_waiting_list");

    // The bubble settles into the answered state, exactly as the reminder does.
    // Locale is pt pre-auth on some runs, so match either language.
    await expect(
      actions.getByText(ui("messages.waitingListJoined"))
    ).toBeVisible({ timeout: 5000 });
    await expect(actions.getByRole("button", { name: ui("messages.yes") })).toHaveCount(0);

    // And it survives a reload — the answer is recorded on the message, not
    // just in component state.
    await studentPage.reload();
    await expect(
      studentPage.getByText(ui("messages.waitingListJoined")).last()
    ).toBeVisible({ timeout: 15_000 });

    // The entry the coach sees is the one the student just created.
    const listRes = await request.get(`${API_BASE}/notify/waiting_list/${instanceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.ok()).toBe(true);
    expect((await listRes.json()).length).toBeGreaterThan(0);
  } finally {
    await studentCtx.close();
  }
});

// ---------------------------------------------------------------------------
// US-WL-02: answering No closes the offer without queueing anyone
// ---------------------------------------------------------------------------

test("US-WL-02: No on a waiting_list_offer closes it and queues nobody", async ({
  request,
  browser,
}) => {
  const token = await coachApiToken(request);
  const instanceId = await seedOffer(request, token);

  const studentCtx = await browser.newContext();
  try {
    const studentPage = await studentCtx.newPage();
    await loginAsStudent(studentPage);
    await openMessages(studentPage);

    const coachConv = studentPage.getByText(/e2e coach/i).first();
    await expect(coachConv).toBeVisible({ timeout: 5000 });
    await Promise.all([
      studentPage
        .waitForResponse(
          (r) => /\/api\/app\/conversation\/\d+/.test(r.url()) && r.status() === 200,
          { timeout: 10_000 }
        )
        .catch(() => null),
      coachConv.click(),
    ]);

    const actions = studentPage.getByTestId("waiting-list-offer-actions").last();
    await expect(actions).toBeVisible({ timeout: 10_000 });

    const [respondRes] = await Promise.all([
      studentPage.waitForResponse(
        (r) => r.url().includes("/notify/respond_waiting_list"),
        { timeout: 10_000 }
      ),
      actions.getByRole("button", { name: ui("messages.no") }).click(),
    ]);
    expect(respondRes.status()).toBe(200);
    expect((await respondRes.json()).action).toBe("declined");

    await expect(
      actions.getByText(ui("messages.declined"))
    ).toBeVisible({ timeout: 5000 });

    const listRes = await request.get(`${API_BASE}/notify/waiting_list/${instanceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.ok()).toBe(true);
    expect((await listRes.json()).length).toBe(0);
  } finally {
    await studentCtx.close();
  }
});
