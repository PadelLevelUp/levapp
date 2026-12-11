import { test, expect, type Page, type Response } from "@playwright/test";
import { loginAsStudent } from "../helpers/auth";
import { openDashboard } from "../helpers/navigation";
import { GREETING_KEYS, uiIn } from "../helpers/i18n";

// PAD-944: this file runs on the new engine whatever the seed's coach is on: the real switch first and
// back after, as new-engine-bubble does (switching an already-switched coach adopts only what is due).
test.beforeAll(() => {
  switchCoachToNewEngine("e2e-coach");
});
test.afterAll(() => {
  restoreOldEngine("e2e-coach");
});

/**
 * PAD-202 — the student dashboard speaks the coach home's design language.
 *
 * Spec: dashboard.blocks rules 3, 3a, 3b; dashboard.navigation rule 9 and the
 * "Student invite opens that exact class" criterion.
 *
 * The seeded e2e-student is enrolled in "E2E Academy Class" (next Monday
 * 10:00, always inside the student's 30-day schedule window — the coach's list
 * is 7 days and uses its own fixture, PAD-343) with a Presence that is invited but
 * not yet confirmed — so the payload carries a hero, one invite in the queue,
 * and one schedule row, and the page can be asserted on real data rather than
 * empty states.
 */

const SEEDED_CLASS = "E2E Academy Class";

type Block = { id?: string; type?: string; data?: Record<string, unknown> };
type Payload = { id?: string; blocks?: Block[] };

/**
 * The dashboard payload, read the moment its response lands. Reading `.json()` after `openDashboard`
 * raced the page's own navigation ("Response body is not available for a response that was navigated
 * away from" — #613 and #661): the body is now read inside the response listener, and a body a
 * navigation wiped is skipped for the next dashboard response.
 */
async function loadDashboard(page: Page): Promise<Payload> {
  const body = new Promise<Payload>((resolve, reject) => {
    const timer = setTimeout(() => {
      page.off("response", onResponse);
      reject(new Error("no readable /api/app/dashboard response within 15 s"));
    }, 15_000);
    async function onResponse(r: Response) {
      if (!/\/api\/app\/dashboard/.test(r.url()) || r.status() !== 200) return;
      try {
        const json = (await r.json()) as Payload;
        clearTimeout(timer);
        page.off("response", onResponse);
        resolve(json);
      } catch {
        // Navigated away before the body was read: the next dashboard response will do.
      }
    }
    page.on("response", onResponse);
  });
  await openDashboard(page);
  return body;
}

test.describe("PAD-202: student dashboard home", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsStudent(page);
  });

  test("PAD-202: the payload is the home vocabulary, keyed by id", async ({ page }) => {
    const payload = await loadDashboard(page);

    expect(payload.id).toBe("player_default_v1");
    const types = (payload.blocks ?? []).map((b) => b.type);
    expect(types).toEqual([
      "messages_overview",
      "next_class",
      "needs_you",
      "schedule_7d",
      "kpi_grid",
    ]);

    // The seeded invite reaches the queue — the old class_list never could.
    const queue = payload.blocks?.find((b) => b.type === "needs_you");
    const items = (queue?.data?.items ?? []) as Array<{ kind: string; classTitle?: string }>;
    expect(items.some((i) => i.kind === "invite" && i.classTitle === SEEDED_CLASS)).toBe(true);
  });

  test("PAD-202: desktop renders greeting, hero, queue, schedule and KPI tiles", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadDashboard(page);

    const home = page.getByTestId("student-dashboard");
    await expect(home).toBeVisible({ timeout: 10_000 });

    // The greeting is the page's orientation; there is no "Dashboard" heading.
    // Read from the en locale (the seeded student renders English), so a copy change like
    // PAD-419's "Morning, …" → "Good morning, …" follows the file instead of breaking the spec.
    await expect(page.getByRole("heading", { name: uiIn(GREETING_KEYS, "en") })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^(Dashboard|Painel)$/ })).toHaveCount(0);

    // The same sections the coach home exposes, under the student root.
    await expect(home.getByTestId("dashboard-next-class")).toBeVisible();
    await expect(home.getByTestId("dashboard-needs-you")).toBeVisible();
    await expect(home.getByTestId("dashboard-schedule")).toBeVisible();
    await expect(home.getByText(/NEEDS YOU/)).toBeVisible();
    // PAD-202 correction: a student's list is the next 30 days, not the week.
    await expect(home.getByText(/UPCOMING ·/)).toBeVisible();

    // The hero is the soonest class — whichever the seed puts first today.
    const firstRow = home.getByTestId("dashboard-schedule-row").first();
    const firstTitle = (await firstRow.locator("span.truncate").first().textContent())?.trim() ?? "";
    expect(firstTitle.length).toBeGreaterThan(0);
    await expect(home.getByTestId("dashboard-next-class")).toContainText(firstTitle);

    // KPI tiles keep their ids and link policy, and now carry a denominator.
    const attended = home.getByTestId("dashboard-kpi-attended");
    await expect(attended).toBeVisible();
    await expect(attended).toHaveAttribute("data-clickable", "true");
    await expect(attended).toContainText(/of \d+ lessons?/);
    await expect(home.getByTestId("dashboard-kpi-missed")).toContainText(/of \d+ lessons?/);
    await expect(home.getByTestId("dashboard-kpi-invites")).toHaveAttribute(
      "data-clickable",
      "false"
    );

    // The invite is a queue card that says which class and when.
    const invite = home.getByTestId("dashboard-queue-invite").first();
    await expect(invite).toBeVisible();
    await expect(invite).toContainText(SEEDED_CLASS);
  });

  test("PAD-202: mobile stacks the same blocks in priority order", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loadDashboard(page);

    const home = page.getByTestId("student-dashboard");
    await expect(home).toBeVisible({ timeout: 10_000 });

    // Every section renders exactly once — the breakpoint is resolved in JS,
    // so nothing is duplicated-and-hidden.
    for (const id of ["dashboard-next-class", "dashboard-needs-you", "dashboard-schedule"]) {
      await expect(home.getByTestId(id)).toHaveCount(1);
    }
    const ids = await home
      .locator("[data-testid^='dashboard-']")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    const order = ids.filter((id) =>
      ["dashboard-next-class", "dashboard-needs-you", "dashboard-schedule", "dashboard-kpis"].includes(
        id ?? ""
      )
    );
    expect(order).toEqual([
      "dashboard-next-class",
      "dashboard-needs-you",
      "dashboard-schedule",
      "dashboard-kpis",
    ]);
  });

  test("PAD-202: the invite card opens that exact class on the calendar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadDashboard(page);

    const invite = page.getByTestId("dashboard-queue-invite").first();
    await expect(invite).toBeVisible({ timeout: 10_000 });
    await invite.getByRole("button", { name: /open|abrir/i }).click();

    await page.waitForURL((url) => url.pathname === "/calendar", { timeout: 10_000 });
    const sheet = page.locator('[role="dialog"]').first();
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByText(SEEDED_CLASS).first()).toBeVisible();
  });
});

/**
 * PAD-202 correction — a student answers a reminder where they see the class.
 *
 * Spec: dashboard.blocks rule 3a (Yes/No on a pending row) and
 * notifications.reminders rule 13 (answering marks the reminder read).
 *
 * The debug endpoint creates a class two days out with e2e-student enrolled and
 * fires the real reminder job a few seconds later, so the row, the buttons and
 * the unread badge are all driven by a genuine reminder message.
 */
import { API_ROOT } from "../helpers/api";
import { engineTick, restoreOldEngine, switchCoachToNewEngine } from "../helpers/engine";
import { deleteNewCleanupRows, cleanupRowIds, removeClassesOnDay } from "../helpers/cleanup";
import {
  COACH_PASSWORD,
  COACH_USERNAME,
  STUDENT_PASSWORD,
  STUDENT_USERNAME,
} from "../helpers/auth";
import { cleanupReminderTestClasses } from "../helpers/reminder-test-class";

type Row = { title: string; lessonInstanceId: number | null; pendingConfirmation: boolean };
type Overview = { unreadMessages: number };

async function token(request: import("@playwright/test").APIRequestContext, username: string, password: string) {
  const res = await request.post(`${API_ROOT}/auth/login`, { data: { username, password } });
  expect(res.ok()).toBeTruthy();
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

async function studentDashboard(request: import("@playwright/test").APIRequestContext, jwt: string) {
  const res = await request.get(`${API_ROOT}/app/dashboard`, { headers: { Authorization: `Bearer ${jwt}` } });
  expect(res.ok()).toBeTruthy();
  const payload = await res.json();
  const blocks = (payload.blocks ?? []) as Array<{ type: string; data: Record<string, unknown> }>;
  const rows = (blocks.find((b) => b.type === "schedule_7d")?.data.items ?? []) as Row[];
  const overview = blocks.find((b) => b.type === "messages_overview")?.data as Overview | undefined;
  return { rows, unread: overview?.unreadMessages ?? 0 };
}

/**
 * The debug endpoint creates a one-off Lesson AND an instance of it that is not
 * keyed to the Lesson's occurrence, so the coach's calendar shows the class
 * twice. Remove both, found by the instance's own date and start time.
 */
async function removeDebugClass(
  request: import("@playwright/test").APIRequestContext,
  coachAuth: Record<string, string>,
  instanceId: number
) {
  const days = [1, 2, 3].map((n) => {
    const d = new Date(Date.now() + n * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  for (const day of days) {
    const res = await request.get(`${API_ROOT}/app/calendar?from=${day}T00:00:00&to=${day}T23:59:59`, { headers: coachAuth });
    const events = (await res.json()) as Array<Record<string, unknown>>;
    const own = events.find((e) => e.model === "LessonInstance" && String(e.originalId) === String(instanceId));
    if (!own) continue;
    await removeClassesOnDay(
      request,
      coachAuth,
      day,
      (e) => e.title === own.title && e.startTime === own.startTime
    );
    return;
  }
}

test.describe("PAD-202: answering a reminder on the dashboard", () => {
  // B-131: the test below seeds an "E2E Auto-Reminder Test" class via the
  // debug endpoint. It already tries to remove it by hand (`removeDebugClass`
  // above, keyed on the calendar day it lands), which can miss the class; this
  // is the backstop that always finds it by title, on the calling coach.
  test.afterAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    try {
      const coachToken = await token(request, COACH_USERNAME, COACH_PASSWORD);
      await cleanupReminderTestClasses(request, coachToken);
    } finally {
      await request.dispose();
    }
  });

  test("PAD-202: Yes on the class row confirms, clears the buttons and drops the unread count", async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const coachJwt = await token(request, COACH_USERNAME, COACH_PASSWORD);
    const coachAuth = { Authorization: `Bearer ${coachJwt}` };
    // PAD-341: this test rewrites the coach's reminder timing and creates a class
    // two days out with two students answering it. Both go back in `finally`, or
    // the class takes a row of every later dashboard's 5-row schedule.
    const savedCfg = await (await request.get(`${API_ROOT}/app/notify/config`, { headers: coachAuth })).json();
    let instanceId: number | undefined;
    try {
      // The debug class starts 48h + 5s from now; the reminder fires "48h before",
      // i.e. in 5 seconds — only if the coach's config says 48h (default is 24h).
      const cfg = await request.post(`${API_ROOT}/app/notify/config`, {
        headers: { Authorization: `Bearer ${coachJwt}` },
        data: {
          autoNotifyEnabled: true,
          reminderTiming: {
            firstReminder: { type: "hours_before", value: 48 },
            reminderCount: 1,
            hoursBetweenReminders: 24,
            invitationStart: { type: "hours_before", value: 24 },
          },
        },
      });
      expect(cfg.ok(), `config ${cfg.status()}`).toBeTruthy();
      const scheduled = await request.post(`${API_ROOT}/app/notify/debug/schedule_reminder_test`, {
        headers: { Authorization: `Bearer ${coachJwt}` },
        data: { secondsUntilReminderFires: 5 },
      });
      expect(scheduled.ok(), `debug endpoint ${scheduled.status()} — is E2E_DEBUG_ENDPOINTS set?`).toBeTruthy();
      ({ instanceId } = (await scheduled.json()) as { instanceId: number });

      // Wait for the real reminder job to fire. The debug endpoint may already
      // leave the presence pending; the signal that the REMINDER MESSAGE exists is
      // the unread count rising above its pre-schedule baseline.
      const studentJwt = await token(request, STUDENT_USERNAME, STUDENT_PASSWORD);
      const baseline = (await studentDashboard(request, studentJwt)).unread;
      let before = await studentDashboard(request, studentJwt);
      await expect
        .poll(
          async () => {
            // PAD-944: the debug class is the new engine's from creation; its run sends the reminder once the
            // instant has passed, so drive a run on each poll rather than wait for the minute run.
            engineTick();
            before = await studentDashboard(request, studentJwt);
            const pending = before.rows.find((r) => r.lessonInstanceId === instanceId)?.pendingConfirmation ?? false;
            return pending && before.unread > baseline;
          },
          { timeout: 60_000, intervals: [2_000] }
        )
        .toBe(true);

      await page.setViewportSize({ width: 1280, height: 900 });
      await loginAsStudent(page);
      await loadDashboard(page);

      const row = page.getByTestId("dashboard-schedule-row").filter({ hasText: "E2E Auto-Reminder Test" }).first();
      await expect(row).toBeVisible({ timeout: 10_000 });
      const yes = row.getByTestId("dashboard-confirm-yes");
      await expect(yes).toBeVisible();
      await expect(row.getByTestId("dashboard-confirm-no")).toBeVisible();

      const refetch = page.waitForResponse(
        (r) => /\/api\/app\/dashboard/.test(r.url()) && r.status() === 200,
        { timeout: 15_000 }
      );
      await yes.click();
      await refetch;

      await expect(row.getByTestId("dashboard-confirm-yes")).toHaveCount(0);

      const after = await studentDashboard(request, studentJwt);
      expect(after.rows.find((r) => r.lessonInstanceId === instanceId)?.pendingConfirmation).toBe(false);
      expect(after.unread).toBeLessThan(before.unread);
    } finally {
      await request.post(`${API_ROOT}/app/notify/config`, {
        headers: coachAuth,
        data: { autoNotifyEnabled: savedCfg.autoNotifyEnabled, reminderTiming: savedCfg.reminderTiming },
      });
      if (instanceId !== undefined) await removeDebugClass(request, coachAuth, instanceId);
    }
  });
});


/**
 * PAD-236: a waiting-list offer is the most time-sensitive ask a student gets,
 * and it used to live only in the chat. Sent through the engine's own
 * `_offer_waiting_list` (the E2E debug endpoint PAD-124 added), it must show up
 * on the dashboard with Yes/No, and answering there settles it everywhere.
 */
test.describe("PAD-236: chat-born asks reach the student's queue", () => {
  test("PAD-236: a waiting-list offer is a queue card and Yes settles it", async ({
    page,
    request,
  }) => {
    const coachJwt = await token(request, COACH_USERNAME, COACH_PASSWORD);
    const studentJwt = await token(request, STUDENT_USERNAME, STUDENT_PASSWORD);

    // PAD-944: the seed's coach is on the new engine, where the offer comes from a real lost spot: a Yes
    // into a full class is "sorry", and the engine's next run sends the waiting-list offer (engine-answers
    // rule 4; engine_outbox sorry -> waiting_list_offer). A class of two with a left-sider going leaves one
    // right place; a right-side filler and this (right-side) student are invited, the coach records the
    // filler's yes, then the student's late yes is sorry.
    const coachAuth = { Authorization: `Bearer ${coachJwt}` };
    const studentAuth = { Authorization: `Bearer ${studentJwt}` };
    const roster = (await (await request.get(`${API_ROOT}/app/coach_players`, { headers: coachAuth })).json()) as
      Array<{ playerId: number; name: string; levelId: number | null }>;
    const named = (name: string) => roster.find((p) => p.name === name)!;
    const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
    const offerClass = `E2E PAD-236 Offer ${Date.now()}`;
    // The seed's academy class (e2e-student, this coach) is on next Monday, so on a Wednesday `day` is the
    // student's second class with this coach that day and the coach's same-day restriction (on in the
    // seed, new engine) refuses the Yes to the waiting-list offer. Not under test here: pinned off, and the
    // whole restrictions object put back in `finally` (as pad358 and semi-auto-approval do).
    const savedRestrictions = ((await (await request.get(`${API_ROOT}/app/notify/config`, { headers: coachAuth })).json())
      .restrictions ?? {}) as Record<string, unknown>;
    const pinned = await request.post(`${API_ROOT}/app/notify/config`, {
      headers: coachAuth, data: { restrictions: { ...savedRestrictions, noSameDayClass: { enabled: false } } } });
    expect(pinned.ok()).toBeTruthy();
    const entriesBefore = await cleanupRowIds(request, coachAuth, "waitinglistentry");
    try {
      const add = await request.post(`${API_ROOT}/app/add_class`, {
        headers: coachAuth,
        data: { name: offerClass, classType: "academy", maxPlayers: 2, levelId: named("E2E Student Two").levelId, date: day,
                startTime: "17:00", endTime: "18:00", playerIds: [named("E2E Student Two").playerId], isRecurring: false,
                notificationsEnabled: true },
      });
      expect(add.ok(), `add_class: ${add.status()}`).toBeTruthy();
      const made = await add.json();
      const ref = { model: made.model ?? "Lesson", originalId: made.originalId, date: day };
      const notify = await request.post(`${API_ROOT}/app/notify/manual`, {
        headers: coachAuth, data: { ...ref, playerIds: [named("Filler Player 16").playerId, named("E2E Student").playerId] },
      });
      expect((await notify.json()).sent, "both invited").toBe(2);
      const detail = await (await request.post(
        `${API_ROOT}/app/class_instance?model=${ref.model}&id=${ref.originalId}&date=${day}`, { headers: coachAuth })).json();
      const invitations = detail.invitations as Array<{ id: number; invitationId: number; playerId: string }>;
      const winner = invitations.find((i) => i.playerId === String(named("Filler Player 16").playerId))!;
      const mine = invitations.find((i) => i.playerId === String(named("E2E Student").playerId))!;
      expect((await request.post(`${API_ROOT}/app/notify/coach_respond`, {
        headers: coachAuth, data: { invitationId: winner.invitationId, action: "yes" } })).ok()).toBeTruthy();
      const late = await request.post(`${API_ROOT}/app/notify/respond`, {
        headers: studentAuth, data: { invitationId: mine.invitationId, action: "yes" } });
      expect((await late.json()).action, "the late yes into a full class").toBe("sorry");
      engineTick();

      await page.setViewportSize({ width: 1280, height: 900 });
      await loginAsStudent(page);
      await loadDashboard(page);

      const card = page.getByTestId("dashboard-queue-waiting-list-offer").first();
      await expect(card).toBeVisible({ timeout: 10_000 });
      await expect(card).toContainText(offerClass);
      const eyebrow = page.getByTestId("student-dashboard").getByText(/NEEDS YOU · \d+/);
      const before = Number((await eyebrow.textContent())?.match(/\d+/)?.[0] ?? "0");

      const refetch = page.waitForResponse(
        (r) => /\/api\/app\/dashboard/.test(r.url()) && r.status() === 200,
      );
      await card.getByTestId("dashboard-confirm-yes").click();
      await refetch;

      await expect(page.getByTestId("dashboard-queue-waiting-list-offer")).toHaveCount(0);
      const after = Number((await eyebrow.textContent())?.match(/\d+/)?.[0] ?? "0");
      expect(after).toBe(before - 1);

      // Settled server-side, not just hidden: the offer no longer comes back.
      const again = await request.get(`${API_ROOT}/app/dashboard`, {
        headers: { Authorization: `Bearer ${studentJwt}` },
      });
      const blocks = ((await again.json()).blocks ?? []) as Array<{ type: string; data: { items?: Array<{ kind: string }> } }>;
      const kinds = (blocks.find((b) => b.type === "needs_you")?.data.items ?? []).map((i) => i.kind);
      expect(kinds).not.toContain("waiting_list_offer");
    } finally {
      await deleteNewCleanupRows(request, coachAuth, "waitinglistentry", entriesBefore);
      await removeClassesOnDay(request, coachAuth, day, (e: { title: string }) => e.title === offerClass);
      await request.post(`${API_ROOT}/app/notify/config`, { headers: coachAuth, data: { restrictions: savedRestrictions } });
    }
  });

  test("[DASHBOARD-BLOCKS-67] the answer strip is full width and 44px high", async ({ page, request }) => {
    const coachJwt = await token(request, COACH_USERNAME, COACH_PASSWORD);
    const studentJwt = await token(request, STUDENT_USERNAME, STUDENT_PASSWORD);
    const { rows } = await studentDashboard(request, studentJwt);
    const seeded = rows.find((r) => r.title === SEEDED_CLASS && typeof r.lessonInstanceId === "number");
    expect(seeded, "seeded class row with an instance id").toBeTruthy();

    const entriesBefore = await cleanupRowIds(request, { Authorization: `Bearer ${coachJwt}` }, "waitinglistentry");
    try {
      const offered = await request.post(`${API_ROOT}/app/notify/debug/offer_waiting_list`, {
        headers: { Authorization: `Bearer ${coachJwt}` },
        data: { lessonInstanceId: seeded!.lessonInstanceId, username: STUDENT_USERNAME },
      });
      expect(offered.ok(), `debug endpoint ${offered.status()} — is E2E_DEBUG_ENDPOINTS set?`).toBeTruthy();

      await page.setViewportSize({ width: 1280, height: 900 });
      await loginAsStudent(page);
      await loadDashboard(page);

      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const card = page.getByTestId("dashboard-queue-waiting-list-offer").first();
        await expect(card).toBeVisible({ timeout: 10_000 });
        const strip = card.getByTestId("dashboard-answer-strip");
        await expect(strip, `${width}px: the card has an answer strip`).toBeVisible({ timeout: 10_000 });
        const yes = strip.getByTestId("dashboard-confirm-yes");
        const no = strip.getByTestId("dashboard-confirm-no");
        // The dashboard re-renders after a width change and the card can remount, so a box read at once
        // may be null (2 red of 5 runs). Measure only once all four boxes exist and two reads agree.
        const measure = () => Promise.all([card, strip, yes, no].map((l) => l.boundingBox()));
        let boxes: Awaited<ReturnType<typeof measure>> = [null, null, null, null];
        await expect
          .poll(
            async () => {
              const first = await measure();
              boxes = await measure();
              return first.every(Boolean) && JSON.stringify(first) === JSON.stringify(boxes);
            },
            { message: `${width}px: the card's layout settles`, timeout: 10_000 },
          )
          .toBe(true);
        const [cardBox, stripBox, yesBox, noBox] = boxes;
        expect(yesBox!.height, `${width}px: Yes is at least 44px high`).toBeGreaterThanOrEqual(44);
        expect(noBox!.height, `${width}px: No is at least 44px high`).toBeGreaterThanOrEqual(44);
        expect(Math.abs(yesBox!.width - noBox!.width), `${width}px: equal share`).toBeLessThanOrEqual(1);
        // The strip spans the card's inside edges: the 1px outline on the right, the 4px amber bar on the left.
        expect(Math.abs(stripBox!.x - (cardBox!.x + 4)), `${width}px: strip starts at the accent bar`).toBeLessThanOrEqual(1);
        expect(
          Math.abs(stripBox!.x + stripBox!.width - (cardBox!.x + cardBox!.width - 1)),
          `${width}px: strip ends at the outline`,
        ).toBeLessThanOrEqual(1);
      }

      // Settle the offer so no later spec inherits it.
      const refetch = page.waitForResponse((r) => /\/api\/app\/dashboard/.test(r.url()) && r.status() === 200);
      await page.getByTestId("dashboard-queue-waiting-list-offer").first().getByTestId("dashboard-confirm-no").click();
      await refetch;
    } finally {
      await deleteNewCleanupRows(request, { Authorization: `Bearer ${coachJwt}` }, "waitinglistentry", entriesBefore);
    }
  });
});
