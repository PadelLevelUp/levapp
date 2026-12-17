/**
 * PAD-967 (calendar.event-detail): the detail sheet shows the class that was clicked. A coach opened
 * class A, closed the sheet (X or a click outside, Safari), clicked class B and was shown class A
 * again, so an edit, an invitation or a validation could land on the wrong class.
 *
 * For each way of closing (X, a click outside, Escape, the browser's back), A is opened, closed, and
 * B opened, several times in a row; the sheet must show B's title, day and time. The second test
 * slows B's detail request: while it loads, the sheet must never show A.
 *
 * Locators by test id (R-013). Two one-off classes are made through the API on a free day and
 * removed afterwards.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { COACH_PASSWORD, COACH_USERNAME, loginAsCoach } from "../helpers/auth";
import { API_ROOT } from "../helpers/api";
import { ui } from "../helpers/i18n";
import { removeClassesOnDay } from "../helpers/cleanup";
import { findClassOnCalendar } from "../helpers/calendar-navigation";
import { openCalendar } from "../helpers/navigation";

const NAME_A = "PAD-967 class A";
const NAME_B = "PAD-967 class B";
/** The sheet's detail read (POST /api/app/class_instance?model=…&id=…&date=…), not its sub-paths. */
const DETAIL = /\/api\/app\/class_instance\?/;

async function coachAuth(request: APIRequestContext) {
  const res = await request.post(`${API_ROOT}/auth/login`, { data: { username: COACH_USERNAME, password: COACH_PASSWORD } });
  expect(res.ok()).toBeTruthy();
  const json = await res.json();
  return { Authorization: `Bearer ${(json.accessToken ?? json.access_token) as string}` };
}

async function addClass(request: APIRequestContext, auth: Record<string, string>, name: string, day: string, start: string, end: string) {
  const res = await request.post(`${API_ROOT}/app/add_class`, {
    headers: auth,
    data: { name, classType: "academy", maxPlayers: 4, date: day, startTime: start, endTime: end, isRecurring: false },
  });
  expect(res.ok()).toBeTruthy();
}

type Close = "x" | "outside" | "escape" | "back";

async function closeSheet(page: Page, how: Close) {
  const sheet = page.getByRole("dialog");
  if (how === "x") await sheet.getByRole("button", { name: ui("ui.dialog.close", { exact: true }) }).click();
  else if (how === "outside") await page.mouse.click(10, 300);
  else if (how === "escape") await page.keyboard.press("Escape");
  else {
    // The sheet adds no history entry: back leaves the calendar. The coach comes back to it.
    // WebKit never fires "load" for a same-document history step, so wait only for the commit.
    await page.goBack({ waitUntil: "commit" });
    await page.goto("/calendar", { waitUntil: "domcontentloaded" });
    await page.waitForURL("**/calendar", { waitUntil: "commit" });
  }
  await expect(sheet).toHaveCount(0);
}

async function openClass(page: Page, name: string) {
  await page.getByText(name, { exact: true }).first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  return sheet;
}

test.describe("PAD-967: the detail sheet shows the class that was clicked", () => {
  // WebKit sends the app's requests through its service worker (web push), where page.route never sees
  // them; blocked here so the slowed and failed loads reach the sheet on both engines.
  test.use({ serviceWorkers: "block" });

  // 10 days out: clear of today's week and of the seeded Monday's (PAD-525 uses 9).
  const day = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const dayOfMonth = String(Number(day.slice(8, 10)));

  test.beforeEach(async ({ request }) => {
    const auth = await coachAuth(request);
    await removeClassesOnDay(request, auth, day, (e) => e.title.startsWith("PAD-967"));
    await addClass(request, auth, NAME_A, day, "09:00", "10:00");
    await addClass(request, auth, NAME_B, day, "11:00", "12:00");
  });

  test.afterEach(async ({ request }) => {
    const auth = await coachAuth(request);
    await removeClassesOnDay(request, auth, day, (e) => e.title.startsWith("PAD-967"));
  });

  for (const how of ["x", "outside", "escape", "back"] as const) {
    test(`[CALENDAR-EVENT-DETAIL-57] after closing by ${how}, clicking another class shows that class`, async ({ page }) => {
      test.setTimeout(150_000);
      await loginAsCoach(page);
      await openCalendar(page);
      expect(await findClassOnCalendar(page, NAME_A)).toBe(true);

      for (let round = 0; round < 3; round++) {
        const a = await openClass(page, NAME_A);
        await expect(a.getByTestId("class-detail-title")).toHaveText(NAME_A);
        await closeSheet(page, how);
        if (how === "back") expect(await findClassOnCalendar(page, NAME_B)).toBe(true);

        const b = await openClass(page, NAME_B);
        await expect(b.getByTestId("class-detail-title"), `round ${round}: B's title`).toHaveText(NAME_B);
        await expect(b.getByTestId("class-detail-time"), `round ${round}: B's time`).toContainText("11:00");
        await expect(b.getByTestId("class-detail-date-tile"), `round ${round}: B's day`).toContainText(dayOfMonth);
        await closeSheet(page, how === "back" ? "escape" : how);
      }
    });
  }

  test("[CALENDAR-EVENT-DETAIL-57] while the clicked class loads, the sheet never shows the previous one", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsCoach(page);
    await openCalendar(page);
    expect(await findClassOnCalendar(page, NAME_A)).toBe(true);

    const a = await openClass(page, NAME_A);
    await expect(a.getByTestId("class-detail-title")).toHaveText(NAME_A);
    await closeSheet(page, "x");

    // B's detail answers slowly, as on a slow connection.
    await page.route(DETAIL, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.continue();
    });
    await page.getByText(NAME_B, { exact: true }).first().click();
    const seen = new Set<string>();
    const until = Date.now() + 1_800;
    while (Date.now() < until) {
      const titles = await page.getByTestId("class-detail-title").allTextContents();
      titles.forEach((title) => seen.add(title));
      await page.waitForTimeout(50);
    }
    expect([...seen], "titles shown while B loads").not.toContain(NAME_A);
    await expect(page.getByTestId("class-detail-title")).toHaveText(NAME_B, { timeout: 10_000 });
  });

  test("[CALENDAR-EVENT-DETAIL-57] a failed load shows the failure with retry, never the previous class", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAsCoach(page);
    await openCalendar(page);
    expect(await findClassOnCalendar(page, NAME_A)).toBe(true);

    const a = await openClass(page, NAME_A);
    await expect(a.getByTestId("class-detail-title")).toHaveText(NAME_A);
    await closeSheet(page, "outside");

    let failed = 0;
    await page.route(DETAIL, (route) => {
      failed += 1;
      return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    });
    await page.getByText(NAME_B, { exact: true }).first().click();
    const sheet = page.getByRole("dialog");
    await expect.poll(() => failed, { message: "B's detail request was answered 500" }).toBeGreaterThan(0);
    await expect(sheet.getByTestId("class-detail-load-failed")).toBeVisible();
    await expect(sheet.getByTestId("class-detail-title")).toHaveCount(0);
    await expect(sheet.getByTestId("class-edit")).toHaveCount(0);

    await page.unroute(DETAIL);
    await sheet.getByTestId("class-detail-load-retry").click();
    await expect(sheet.getByTestId("class-detail-title")).toHaveText(NAME_B);
    await expect(sheet.getByTestId("class-detail-time")).toContainText("11:00");
  });
});
