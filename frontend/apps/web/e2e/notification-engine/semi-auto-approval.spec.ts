/**
 * E2E tests — Semi-Automatic Replacement Approval (notifications.semi-auto-approval)
 *
 * Spec: .specflow/specs/notifications/semi-auto-approval.spec.md + the
 * `invitation_mode` addition in notifications.config.
 *
 * In semi-automatic mode (`invitation_mode: "semi_automatic"`), when the coach
 * marks a player absent while confirming presences, NO invitations are sent.
 * PAD-944: every prod coach is on the new engine, which asks the coach before
 * each group (notifications.engine-planning rule 14): one planning run raises an
 * approval request per group about to start, shown on the class (with "Sim" and
 * "Ignorar") and posted in the coach's Assistant conversation (with "Sim" only).
 * The old per-vacancy prompt ("Yes, right now" / "Yes, at …" / "No") is the old
 * engine's and is no longer asserted here.
 *
 * Run:
 *   npx playwright test e2e/notification-engine/semi-auto-approval.spec.ts
 */

import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import {
  loginAsCoach,
  STUDENT2_USERNAME,
  STUDENT2_PASSWORD,
} from "../helpers/auth";
import { openCalendar, openSettings, openMessages } from "../helpers/navigation";
import { API_APP, API_AUTH } from "../helpers/api";
import { ui } from "../helpers/i18n";
import { engineTick, restoreOldEngine, switchCoachToNewEngine } from "../helpers/engine";

// PAD-944: this file runs on the new engine whatever the seed's coach is on: the real switch first and
// back after, as new-engine-bubble does (switching an already-switched coach adopts only what is due).
// Every prod coach is on the new engine, whose semi-automatic mode asks the coach before each group
// (notifications.semi-auto-approval, new-engine section N1-N5; notifications.engine-planning rule 14).
test.beforeAll(() => {
  switchCoachToNewEngine("e2e-coach");
});
test.afterAll(() => {
  restoreOldEngine("e2e-coach");
});

// ---------------------------------------------------------------------------
// Constants / API helpers
// ---------------------------------------------------------------------------

const CLASS_TITLE = "E2E Academy Class";
// Each test uses its OWN class (created in setup): the spec mandates ONE
// prompt per vacancy (idempotent), so a test reusing a vacancy already
// decided earlier (by the other test here, or by reminder-flow specs running
// before this file in the full suite) could never see a fresh pending prompt.
const APPROVAL_CLASS_TITLE_A = "E2E Approval Class A";
const APPROVAL_CLASS_TITLE_B = "E2E Approval Class B";
const API_BASE = API_APP;
const AUTH_BASE = API_AUTH;

/** Classes created by these tests, removed again in afterEach. */
const createdClasses: Array<{ model: string; originalId: number; date: string }> = [];

// State hygiene for the rest of the suite: restore automatic mode (the seed
// default) and remove the classes these tests created, so later specs (e.g.
// schedule-calendar, attendance) don't run against semi-automatic mode or an
// unexpected extra class on the calendar.
test.afterEach(async ({ request }) => {
  const coachToken = await getToken(request, "e2e-coach", "E2eCoach123!");
  await setCoachConfig(request, coachToken, {
    autoNotifyEnabled: true,
    invitationMode: "automatic",
  });
  await setSameDayRestriction(request, coachToken, true);
  while (createdClasses.length > 0) {
    const event = createdClasses.pop()!;
    await request.post(`${API_BASE}/remove_class`, {
      headers: { Authorization: `Bearer ${coachToken}` },
      data: { event, scope: "single" },
    });
  }
});

async function getToken(
  request: APIRequestContext,
  username: string,
  password: string
): Promise<string> {
  const res = await request.post(`${AUTH_BASE}/login`, {
    data: { username, password },
  });
  expect(res.ok(), `Login failed for ${username}: ${res.status()}`).toBeTruthy();
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

/** Update the coach notification config via the API. */
/**
 * PAD-685 (notifications.config rule 6e): "no other class that day" is on by default, and the
 * seed gives the queue's students other classes on the test day. This spec is about the approval
 * card, not that restriction, so it switches it off for its run and back on in afterEach. The
 * whole restrictions object is sent back so no other restriction moves.
 */
async function setSameDayRestriction(
  request: APIRequestContext,
  coachToken: string,
  enabled: boolean
): Promise<void> {
  const res = await request.get(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachToken}` },
  });
  expect(res.ok()).toBeTruthy();
  const restrictions = { ...((await res.json()).restrictions ?? {}), noSameDayClass: { enabled } };
  await setCoachConfig(request, coachToken, { restrictions });
}

async function setCoachConfig(
  request: APIRequestContext,
  coachToken: string,
  patch: Record<string, unknown>
): Promise<void> {
  const res = await request.post(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachToken}` },
    data: patch,
  });
  expect(
    res.ok(),
    `Failed to update notification config: ${res.status()} ${await res.text()}`
  ).toBeTruthy();
}

/**
 * Counts the `notification_invite` messages the given user currently has
 * across all of their conversations.
 */
async function countInviteMessages(
  request: APIRequestContext,
  token: string
): Promise<number> {
  const convsRes = await request.get(`${API_BASE}/conversations`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!convsRes.ok()) return 0;
  // GET /app/conversations returns { conversations: [...], hasMore } (paginated)
  const convsJson = await convsRes.json();
  const conversations: Array<{ id: number }> = Array.isArray(convsJson)
    ? convsJson
    : (convsJson.conversations ?? []);

  let count = 0;
  for (const conv of conversations) {
    const detailRes = await request.get(`${API_BASE}/conversation/${conv.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!detailRes.ok()) continue;
    const detail: { messages: Array<{ messageType: string }> } =
      await detailRes.json();
    count +=
      detail.messages?.filter((m) => m.messageType === "notification_invite")
        .length ?? 0;
  }
  return count;
}

/**
 * Poll until the user has MORE `notification_invite` messages than the given
 * baseline (or timeout). Count-based so invites sent by earlier specs in the
 * same suite run don't produce false positives.
 */
async function pollForNewInviteMessage(
  request: APIRequestContext,
  token: string,
  baseline: number,
  maxWaitMs: number
): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if ((await countInviteMessages(request, token)) > baseline) return true;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return false;
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

/** A one-hour slot starting about 20 h from now on the machine's (club) clock, never past 22:00: inside
 *  the seed coach's invitation window (24 h before the class), so one planning run asks for the group at
 *  once (PAD-944; notifications.engine-planning rule 14).
 *
 *  Never on Monday when today is Sunday. The seed's "E2E Academy Class" is the first Monday after today at
 *  10:00, with E2E Student in it, and on a Sunday that Monday is tomorrow:
 *  - a slot over it is refused (409 busy_same_hour: E2E Student is already in a class at that hour);
 *  - and from Sunday 10:00 its invitation window is open, so the engine invites E2E Student Two to it,
 *    which postpones them for every other class that club day (engine-tiers rule 10): the queue below
 *    would not list them.
 *  So on a Sunday the slot stays on Sunday: an hour from now, or ten minutes from now after 20:00 (a run
 *  after 23:50 on a Sunday still lands on Monday). */
function slotAboutTwentyHoursAhead(): { date: string; startTime: string; endTime: string } {
  const now = new Date();
  let start = new Date(now.getTime() + 20 * 3600_000);
  if (start.getHours() >= 22) start.setHours(21, 0, 0, 0);
  if (now.getDay() === 0 && start.getDate() !== now.getDate()) {
    start = new Date(now.getTime() + (now.getHours() < 20 ? 3600_000 : 600_000));
  }
  start.setMinutes(start.getMinutes() - (start.getMinutes() % 5), 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { date, startTime: hhmm(start), endTime: hhmm(new Date(start.getTime() + 3600_000)) };
}

/**
 * Create a dedicated single class about 20 h ahead with E2E Student enrolled
 * (test-isolation setup — see the APPROVAL_CLASS_TITLE_A/B note). The class
 * is tracked in `createdClasses` and removed again in afterEach.
 */
async function createApprovalTestClass(
  request: APIRequestContext,
  coachToken: string,
  title: string
): Promise<void> {
  const playersRes = await request.get(`${API_BASE}/coach_players`, {
    headers: { Authorization: `Bearer ${coachToken}` },
  });
  expect(playersRes.ok()).toBeTruthy();
  const players: Array<{ playerId: number; levelId: number | null; name: string }> =
    await playersRes.json();
  const student = players.find((p) => p.name === "E2E Student");
  expect(student, "seeded E2E Student must exist").toBeTruthy();

  const { date, startTime, endTime } = slotAboutTwentyHoursAhead();
  const res = await request.post(`${API_BASE}/add_class`, {
    headers: { Authorization: `Bearer ${coachToken}` },
    data: {
      name: title,
      classType: "academy",
      maxPlayers: 4,
      levelId: student!.levelId,
      date,
      startTime,
      endTime,
      playerIds: [student!.playerId],
      isRecurring: false,
      notificationsEnabled: true,
    },
  });
  expect(
    res.ok(),
    `Failed to create approval test class: ${res.status()} ${await res.text()}`
  ).toBeTruthy();
  const created = await res.json();
  createdClasses.push({
    model: created.model ?? "Lesson",
    originalId: created.originalId,
    date,
  });
}

/**
 * Navigate the calendar until the given class is visible, then click it. Each week is given time to
 * load before moving on: weeks start on Sunday (calendar.view rule 5a, PAD-682), so on a Sunday the
 * class ("next Monday") is in the week shown first, and a check made before that week's events
 * rendered clicked past it and never came back (PR #986's subset run, 2026-11-15).
 */
async function openClassDetail(page: Page, title: string = CLASS_TITLE) {
  await openCalendar(page);
  const target = page.getByText(title).first();
  for (let i = 0; i < 5; i++) {
    const visible = await target
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true, () => false);
    if (visible) break;
    await page.getByRole("button", { name: ui("calendar.toolbar.nextWeek") }).first().click();
  }
  await target.click();
  await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
}

/**
 * In the open ClassDetailSheet, enter attendance mode, mark the (single
 * seeded) participant E2E Student absent (unjustified), and confirm presences.
 */
async function markSeededStudentAbsentAndConfirm(page: Page) {
  const dialog = page.locator('[role="dialog"]');

  await dialog
    .getByRole("button", { name: /mark attendance|edit attendance/i })
    .first()
    .click();

  // The seeded class has exactly one participant (E2E Student)
  await expect(
    dialog.getByText("E2E Student", { exact: true })
  ).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: ui("calendar.attendance.absent") }).first().click();
  await dialog.getByRole("button", { name: ui("calendar.attendance.unjustified") }).first().click();

  await dialog.getByRole("button", { name: ui("calendar.detail.confirm") }).first().click();
  await page.waitForTimeout(1000);
}

/** Enable the auto-invite engine master toggle in the open Notifications tab. */
async function enableAutoInviteEngine(page: Page) {
  const masterToggle = page.locator('[role="switch"]').first();
  await expect(masterToggle).toBeVisible({ timeout: 5000 });
  // PAD-506 (settings.explicit-save): the toggle is only held; the caller's Save sends it with the
  // rest of the tab. (The engine is already on via the API in the specs that call this.)
  if ((await masterToggle.getAttribute("data-state")) === "unchecked") {
    await masterToggle.click();
    await expect(masterToggle).toHaveAttribute("data-state", "checked");
    await page.waitForTimeout(900); // the toggle initialises the default groups after ~700 ms
  }
}

// ---------------------------------------------------------------------------
// US-NSA-01: presence-confirmation path → the engine asks for the group → "Sim" sends
// ---------------------------------------------------------------------------

/** The class's open sheet, re-read: the engine's request is planned by a run, then shown on open. */
async function reopenClassDetail(page: Page, title: string) {
  await page.keyboard.press("Escape");
  await openClassDetail(page, title);
}

test("US-NSA-01: semi-automatic mode holds invitations until the coach approves the group, and 'Sim' sends them", async ({
  page,
  request,
}) => {
  // ── Step 1: Coach enables the engine + semi-automatic mode in Settings ────
  // Earlier specs in the suite may have left the engine off — ensure it is on
  // via API so the Invitation mode control renders (the radio interaction
  // below is the behavior under test).
  const coachToken = await getToken(request, "e2e-coach", "E2eCoach123!");
  await setCoachConfig(request, coachToken, { autoNotifyEnabled: true });
  await setSameDayRestriction(request, coachToken, false);

  await loginAsCoach(page);
  await openSettings(page);
  // PAD-112 added a second sidebar button whose label also matches
  // /notifications/i ("My notifications"), so the old role+name locator is
  // ambiguous for a coach. Target the stable testid instead.
  await page.getByTestId("settings-nav-notifications").click();
  await expect(page.getByTestId("notification-engine-title")).toBeVisible({
    timeout: 5000,
  });

  await enableAutoInviteEngine(page);

  await expect(
    page.getByTestId("notification-engine-invitation-mode"),
    "Settings → Notifications must expose an 'Invitation mode' control (automatic | semi-automatic)"
  ).toBeVisible({ timeout: 5000 });

  // PAD-506: choosing the mode is held; the tab's one Save sends it.
  await page
    .getByRole("radio", { name: /semi.automatic/i })
    .or(page.getByRole("button", { name: /semi.automatic/i }))
    .or(page.getByRole("option", { name: /semi.automatic/i }))
    .or(page.getByLabel(/semi.automatic/i))
    .first()
    .click();
  const [saveResponse] = await Promise.all([
    page.waitForResponse(
      (resp) =>
        resp.url().includes("/notify/config") && resp.request().method() === "POST",
      { timeout: 8000 }
    ),
    page.getByTestId("settings-header-save").click(),
  ]);
  expect(saveResponse.status()).toBeLessThan(300);
  expect(saveResponse.request().postDataJSON()).toMatchObject({ invitationMode: "semi_automatic" });
  await expect(page.getByTestId("settings-header-save")).toBeDisabled();

  const configRes = await request.get(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachToken}` },
  });
  expect(configRes.ok()).toBeTruthy();
  const savedConfig = await configRes.json();
  expect(savedConfig.autoNotifyEnabled, "autoNotifyEnabled must be true").toBe(true);
  expect(
    savedConfig.invitationMode,
    "config must persist invitationMode = semi_automatic"
  ).toBe("semi_automatic");

  // ── Step 2: Coach marks E2E Student absent via presence confirmation ──────
  await createApprovalTestClass(
    request, coachToken, APPROVAL_CLASS_TITLE_A
  );
  const student2Token = await getToken(request, STUDENT2_USERNAME, STUDENT2_PASSWORD);
  const inviteBaseline = await countInviteMessages(request, student2Token);

  await openClassDetail(page, APPROVAL_CLASS_TITLE_A);
  await markSeededStudentAbsentAndConfirm(page);

  // ── Step 3: one engine run asks for the group about to start; nothing is sent ─
  // PAD-944: the new engine raises an ApprovalRequest per group (engine-planning rule 14) in place of
  // the old per-vacancy prompt; the class's card shows the group and its queue (N1, N5).
  engineTick();
  await reopenClassDetail(page, APPROVAL_CLASS_TITLE_A);
  const card = page.getByTestId("replacement-approval-card").first();
  await expect(card, "the class shows the engine's approval request").toBeVisible({ timeout: 10_000 });
  await expect(card.getByTestId("approval-group"), "the card names the group it asks for").toBeVisible();
  await expect(
    card.getByText("E2E Student Two").first(),
    "the group's queue lists the first eligible candidate"
  ).toBeVisible({ timeout: 5000 });
  await expect(card.getByTestId("approval-yes"), "the class's card offers 'Sim'").toBeVisible();
  await expect(card.getByTestId("approval-dismiss"), "the class's card offers 'Ignorar' (PAD-545)").toBeVisible();
  expect(
    await countInviteMessages(request, student2Token),
    "no invitation may be sent before the coach approves"
  ).toBe(inviteBaseline);

  // ── Step 4: Coach approves the group; the next run sends from it ───────────
  const [approveResponse] = await Promise.all([
    page.waitForResponse(
      (resp) => resp.url().includes("/notify/approval/respond") && resp.request().method() === "POST",
      { timeout: 8000 }
    ),
    card.getByTestId("approval-yes").click(),
  ]);
  expect(approveResponse.status()).toBeLessThan(300);
  expect(await approveResponse.json()).toMatchObject({ engine: "new", result: "approved" });
  engineTick();

  // ── Step 5: e2e-student-2 receives the invitation ─────────────────────────
  const invited = await pollForNewInviteMessage(
    request, student2Token, inviteBaseline, 30_000
  );
  expect(
    invited,
    "e2e-student-2 must receive a notification_invite message after 'Sim'"
  ).toBe(true);

  // UI proof: student 2 logs in and sees the invitation with its answer buttons
  await page.goto("/auth");
  // Language-agnostic selectors: pre-auth login page renders in the default locale (pt).
  await page.locator("#username").fill(STUDENT2_USERNAME);
  await page.locator("#password").fill(STUDENT2_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
    timeout: 10_000,
  });
  await openMessages(page);
  await expect(page.getByText(/e2e coach/i).first()).toBeVisible({
    timeout: 10_000,
  });
  await page.getByText(/e2e coach/i).first().click();
  // The new engine's invite bubble (notifications.invitations NB4): its Yes is `invite-respond-yes-<id>`.
  await expect(
    page.getByTestId(/^invite-respond-yes-/).first(),
    "invitation message must offer the usual Yes action to the student"
  ).toBeVisible({ timeout: 10_000 });
});

// ---------------------------------------------------------------------------
// US-NSA-02: "Ignorar" on the class dismisses the group without sending; the request is in the
// Assistant conversation (whose card has no dismiss); the class can recompute, which asks again and
// still sends nothing (PAD-545, rule 12; new-engine N2-N5)
// ---------------------------------------------------------------------------

test("US-NSA-02: 'Ignorar' on the class dismisses the group, sends nothing, the Assistant card has no dismiss, and the class can recompute", async ({
  page,
  request,
}) => {
  // ── Step 1: enable engine + semi-automatic mode via API ───────────────────
  const coachToken = await getToken(request, "e2e-coach", "E2eCoach123!");
  await setCoachConfig(request, coachToken, {
    autoNotifyEnabled: true,
    invitationMode: "semi_automatic",
  });
  await setSameDayRestriction(request, coachToken, false);

  const configRes = await request.get(`${API_BASE}/notify/config`, {
    headers: { Authorization: `Bearer ${coachToken}` },
  });
  expect(configRes.ok()).toBeTruthy();
  expect(
    (await configRes.json()).invitationMode,
    "config must persist invitationMode = semi_automatic"
  ).toBe("semi_automatic");

  // ── Step 2: coach marks the student absent via presence confirmation ──────
  await createApprovalTestClass(
    request, coachToken, APPROVAL_CLASS_TITLE_B
  );
  const student2Token = await getToken(request, STUDENT2_USERNAME, STUDENT2_PASSWORD);
  const inviteBaseline = await countInviteMessages(request, student2Token);

  await loginAsCoach(page);
  await openClassDetail(page, APPROVAL_CLASS_TITLE_B);
  await markSeededStudentAbsentAndConfirm(page);
  engineTick();
  await reopenClassDetail(page, APPROVAL_CLASS_TITLE_B);

  // ── Step 3: the class's card offers Ignorar; the coach ignores the group ───
  const card = page.getByTestId("replacement-approval-card").first();
  await expect(card, "the class shows the engine's approval request").toBeVisible({ timeout: 10_000 });
  const firstGroup = (await card.getByTestId("approval-group").textContent())?.trim() ?? "";
  expect(firstGroup, "the card names its group").not.toBe("");
  const [dismissResponse] = await Promise.all([
    page.waitForResponse(
      (resp) => resp.url().includes("/notify/approval/respond") && resp.request().method() === "POST",
      { timeout: 8000 }
    ),
    card.getByTestId("approval-dismiss").click(),
  ]);
  expect(await dismissResponse.json()).toMatchObject({ engine: "new", result: "dismissed" });

  // ── Step 4: no invitations were sent ──────────────────────────────────────
  await page.waitForTimeout(3000);
  expect(
    await countInviteMessages(request, student2Token),
    "dismissing the group must not send any invitations"
  ).toBe(inviteBaseline);

  // ── Step 5: the request is in the coach's Assistant conversation, without a dismiss ─
  await page.keyboard.press("Escape");
  await openMessages(page);
  const assistantConv = page.getByTestId("conversation-assistant").first();
  await expect(
    assistantConv,
    "coach must have an Assistant conversation containing the approval request"
  ).toBeVisible({ timeout: 10_000 });
  await assistantConv.click();
  const messageCard = page.getByTestId("replacement-approval-card").first();
  await expect(messageCard, "the request is persisted as a message (rule 6, N4)").toBeVisible({ timeout: 10_000 });
  await expect(messageCard.getByTestId("approval-dismiss"), "the conversation's card has no 'Ignorar'").toHaveCount(0);

  // ── Step 6: back on the class, the dismissed group survived a reload; recompute asks again ─
  await openClassDetail(page, APPROVAL_CLASS_TITLE_B);
  const recompute = page.getByTestId("recompute-suggestions");
  await expect(recompute, "a class with a dismissed group offers a fresh computation after a reload").toBeVisible({ timeout: 10_000 });
  await recompute.click();
  await expect(page.getByTestId("replacement-approval-card").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("approval-yes").first()).toBeVisible();
  await page.waitForTimeout(3000);
  expect(
    await countInviteMessages(request, student2Token),
    "recomputing must not send any invitations"
  ).toBe(inviteBaseline);
});
