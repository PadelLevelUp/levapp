/**
 * PAD-196 — Settings › Tutorials › "Understand invites" (settings.tutorials,
 * fed by notifications.invite-simulation).
 *
 * The tutorial is a REHEARSAL of the invitation engine: pick a class, pick
 * the student who cancels, read who would be invited right now and why, and
 * look up any single student who is missing. Nothing is sent or placed.
 *
 * Seeded world (e2e/scripts/seed.py): coach `e2e-coach` with levels I1
 * (strongest) and B1; `E2E Student` (B1, right) and `E2E Student Two` (B1,
 * left); 27 "Filler Player NN" at I1/right; default engine config (auto on,
 * default invitation groups, maxSimultaneous 3, maxTotal 10).
 *
 * PAD-812 (B-721): the tutorial previews a B1 class this spec creates 10 days
 * out with `E2E Student` enrolled, not the seed's "E2E Academy Class". That one
 * is next Monday, so on a Sunday it is inside the invitation window and the
 * released scheduler really invites for it, filling maxTotal within a minute;
 * the preview then shows no first batch. A class 10 days out is never inside
 * the window, whatever the weekday.
 *
 * Run:
 *   npx playwright test e2e/settings/tutorials-understand-invites.spec.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import {
  loginAsCoach,
  loginAsStudent,
  COACH_USERNAME,
  COACH_PASSWORD,
} from "../helpers/auth";
import { restoreOldEngine, switchCoachToNewEngine } from "../helpers/engine";
import { openSettings } from "../helpers/navigation";
import { API_ROOT } from "../helpers/api";

const CLASS_TITLE = `PAD-812 Tutorial Class ${Date.now()}`;
const CLASS_DAYS_AHEAD = 10;
const ENROLLED_STUDENT = "E2E Student";
const FILLER_ABOVE_BAR = "Filler Player 01";

async function getToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API_ROOT}/auth/login`, {
    data: { username: COACH_USERNAME, password: COACH_PASSWORD },
  });
  expect(res.ok(), `login failed: ${res.status()}`).toBeTruthy();
  const json = await res.json();
  return (json.accessToken ?? json.access_token) as string;
}

function isoDaysAhead(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The previewed class: B1, `ENROLLED_STUDENT` enrolled, CLASS_DAYS_AHEAD days out. Returns its calendar event. */
async function createPreviewClass(request: APIRequestContext): Promise<Record<string, unknown>> {
  const auth = { Authorization: `Bearer ${await getToken(request)}` };
  const levels = (await (await request.get(`${API_ROOT}/app/coach_levels`, { headers: auth })).json()) as Array<{
    id: number;
    code: string;
  }>;
  const b1 = levels.find((l) => l.code === "B1");
  expect(b1, "seed level B1").toBeTruthy();
  const players = (await (await request.get(`${API_ROOT}/app/coach_players`, { headers: auth })).json()) as Array<{
    playerId: number | string;
    name: string;
  }>;
  const student = players.find((p) => p.name === ENROLLED_STUDENT);
  expect(student, `seed player ${ENROLLED_STUDENT}`).toBeTruthy();
  const res = await request.post(`${API_ROOT}/app/add_class`, {
    headers: auth,
    data: {
      name: CLASS_TITLE,
      classType: "academy",
      maxPlayers: 4,
      levelId: b1!.id,
      date: isoDaysAhead(CLASS_DAYS_AHEAD),
      startTime: "10:00",
      endTime: "11:00",
      playerIds: [String(student!.playerId)],
    },
  });
  expect(res.ok(), `add_class failed: ${res.status()}`).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function setEligibility(request: APIRequestContext, rules: unknown[] | null) {
  const token = await getToken(request);
  const res = await request.post(`${API_ROOT}/app/notify/config`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { eligibilityRules: rules },
  });
  expect(res.ok(), `config save failed: ${res.status()}`).toBeTruthy();
}

function sideReasonPattern(): RegExp {
  const sentences: string[] = [];
  for (const lang of ["pt", "en"]) {
    // ESM: no __dirname here; the locale files sit at frontend/src/locales.
    const json = JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../src/locales/${lang}/tutorials.json`, import.meta.url)), "utf8"));
    const reasons = json.tutorials.sideReason as Record<string, string | Record<string, string>>;
    for (const v of Object.values(reasons)) {
      for (const s of typeof v === "string" ? [v] : Object.values(v)) sentences.push(s);
    }
  }
  const escaped = sentences.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{\\\{(left|right)\\\}\\\}/g, "\\d+"));
  return new RegExp(`^(${escaped.join("|")})$`);
}

async function openTutorial(page: Page) {
  await openSettings(page);
  await page.getByTestId("settings-nav-tutorials").click();
  await page.getByTestId("tutorial-understand-invites").click();
  await expect(page.getByTestId("tutorial-understand-invites-screen")).toBeVisible();
}

async function pickClassAndPlayer(page: Page) {
  await page.getByRole("button", { name: CLASS_TITLE }).click();
  await page.getByRole("button", { name: ENROLLED_STUDENT, exact: true }).click();
  await expect(page.getByTestId("tutorial-results")).toBeVisible({ timeout: 15_000 });
}

test.describe("PAD-196: Settings › Tutorials › Understand invites", () => {
  let previewClass: Record<string, unknown> | null = null;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    try {
      previewClass = await createPreviewClass(request);
    } finally {
      await request.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    if (!previewClass) return;
    const request = await playwright.request.newContext();
    try {
      await request.post(`${API_ROOT}/app/remove_class`, {
        headers: { Authorization: `Bearer ${await getToken(request)}` },
        data: { event: previewClass, scope: "single" },
      });
    } finally {
      await request.dispose();
    }
  });

  test("US-196-01: coach sees Tutorials right after Notifications; a student does not", async ({
    page,
  }) => {
    await loginAsCoach(page);
    await openSettings(page);
    const nav = page.getByTestId("settings-nav-tutorials");
    await expect(nav).toBeVisible();
    // Directly after Notifications, on the desktop sidebar.
    const ids = await page
      .locator('[data-testid^="settings-nav-"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-testid")));
    const notificationsIndex = ids.indexOf("settings-nav-notifications");
    expect(ids[notificationsIndex + 1]).toBe("settings-nav-tutorials");

    await page.context().clearCookies();
    await page.evaluate(() => localStorage.clear());
    await loginAsStudent(page);
    await openSettings(page);
    await expect(page.getByTestId("settings-nav-profile")).toBeVisible();
    await expect(page.getByTestId("settings-nav-tutorials")).toHaveCount(0);
  });

  test("US-196-02: picking a class then a player shows the engine's spot types and tiers", async ({
    page,
  }) => {
    // PAD-944: the seed's coach is on the new engine, whose simulation shows the open spot types and, under
    // each, the tiers in order with their students (notifications.invite-simulation, new-engine readings);
    // the old engine's rounds and first-batch badges are gone with it. This test switches the coach itself
    // and back after (as new-engine-bubble does), so it holds whatever the seed's coach is on; US-196-03 and
    // -04 still read the old simulation until the lookup fix lands.
    switchCoachToNewEngine("e2e-coach");
    try {
      await loginAsCoach(page);
      await openTutorial(page);
      await pickClassAndPlayer(page);

      const results = page.getByTestId("tutorial-results");
      await expect(results.getByTestId("tutorial-type-header").first()).toBeVisible();
      await expect(results.locator('[data-testid^="tutorial-tier-"]').first()).toBeVisible();
      const rows = results.locator('[data-testid^="tutorial-row-"]:not([data-testid$="-stage"])');
      expect(await rows.count(), "the simulation lists students for the open spot").toBeGreaterThan(0);
      // The enrolled student (the one who cancels here) is never a candidate row; their name may still
      // appear elsewhere in the results (the departing player, the roster the spot is read from).
      await expect(rows.filter({ has: page.getByText(ENROLLED_STUDENT, { exact: true }) })).toHaveCount(0);
    } finally {
      restoreOldEngine("e2e-coach");
    }
  });

  test("US-196-03: the lookup explains a student below the bar with the failed rule", async ({
    page,
    request,
  }) => {
    await setEligibility(request, [{ attribute: "level", operation: "same_as_class" }]);
    try {
      await loginAsCoach(page);
      await openTutorial(page);
      await pickClassAndPlayer(page);

      await page.getByTestId("tutorial-lookup-input").fill(FILLER_ABOVE_BAR);
      // Scoped to the lookup: a same-named button can exist in the player
      // picker when an earlier spec enrolled that student.
      await page
        .getByTestId("tutorial-lookup")
        .getByRole("button", { name: FILLER_ABOVE_BAR, exact: true })
        .click();

      const verdict = page.getByTestId("tutorial-verdict");
      await expect(verdict).toBeVisible();
      // PAD-944: on the new engine the stage is the engine's own (a student below the bar is out of the pool);
      // the failed rule is what the coach reads.
      await expect(verdict.locator('[data-testid^="tutorial-verdict-stage-"]').first()).toBeVisible();
      // I1 is one ladder step above B1: the failed rule names the distance.
      await expect(verdict).toContainText(/1 level above this class|1 nível acima desta aula/);
    } finally {
      await setEligibility(request, null);
    }
  });

  test("US-196-04: the lookup explains an invited student's position", async ({ page }) => {
    await loginAsCoach(page);
    await openTutorial(page);
    await pickClassAndPlayer(page);

    // Self-consistent in any suite order: whoever the simulation lists first in
    // the first non-empty round must be explained as "invited, position 1" in
    // that same round. (A hard-coded student can be enrolled, blocked or
    // excluded by an earlier spec; the seed's `E2E Student Two` usually is
    // the one, but the tutorial's own answer is the oracle here.)
    const results = page.getByTestId("tutorial-results");
    const firstRoundWithCandidates = results
      .locator('[data-testid^="tutorial-round-"]')
      .filter({ has: page.locator('[data-testid^="tutorial-candidate-"]') })
      .first();
    const roundNumber = (await firstRoundWithCandidates.getAttribute("data-testid"))!.replace(
      "tutorial-round-",
      "",
    );
    const firstCandidate = firstRoundWithCandidates
      .locator('[data-testid^="tutorial-candidate-"]')
      .first();
    const candidateName = (await firstCandidate.getByTestId("tutorial-name").textContent())!.trim();
    expect(candidateName.length).toBeGreaterThan(0);

    await page.getByTestId("tutorial-lookup-input").fill(candidateName);
    await page
      .getByTestId("tutorial-lookup")
      .getByRole("button", { name: candidateName, exact: true })
      .click();

    const verdict = page.getByTestId("tutorial-verdict");
    await expect(verdict).toBeVisible();
    await expect(verdict.getByTestId("tutorial-verdict-stage-invited")).toBeVisible();
    await expect(verdict).toContainText(
      new RegExp(`(round|ronda) ${roundNumber}, (position|posição) 1`),
    );

  });

  test("US-196-05: switching class resets the player step and clears the results", async ({
    page,
  }) => {
    await loginAsCoach(page);
    await openTutorial(page);
    await pickClassAndPlayer(page);

    const classButtons = page.locator('[data-testid^="tutorial-class-"]');
    const count = await classButtons.count();
    // The seed carries several upcoming classes with enrolled players; pick a
    // different one than the first.
    test.skip(count < 2, "seed offers a single pickable class");
    const first = await classButtons.first().getAttribute("aria-pressed");
    const target = first === "true" ? classButtons.nth(1) : classButtons.first();
    await target.click();

    await expect(page.getByTestId("tutorial-results")).toHaveCount(0);
    await expect(page.getByTestId("tutorial-verdict")).toHaveCount(0);
    await expect(
      page.locator('[data-testid^="tutorial-player-"][aria-pressed="true"]'),
    ).toHaveCount(0);
  });
});
