/**
 * PAD-941 (classes.edit rules 4, 11; CLASSES-EDIT-24): a capacity edit on a series date that is still
 * virtual (`model: "Lesson"`, nothing materialised yet) lands on that date. Before the fix the first
 * "Apenas esta aula" capacity edit of such a date answered 201, said "Aula atualizada" and changed
 * nothing: the occurrence was created with its override dropped, so it read the series' capacity.
 * The web and iOS send the same request, so this is the web half of the ticket's "the web works".
 *
 * Each test makes its own weekly class through the API and removes it. Locators by test id (R-013).
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { COACH_PASSWORD, COACH_USERNAME, loginAsCoach } from "../helpers/auth";
import { API_APP, API_ROOT } from "../helpers/api";
import { removeClassesOnDay } from "../helpers/cleanup";
import { findClassOnCalendar } from "../helpers/calendar-navigation";
import { openCalendar } from "../helpers/navigation";

type FeedEvent = { title: string; model: string; originalId: number; date: string; maxPlayers: number };

async function coachAuth(request: APIRequestContext) {
  const res = await request.post(`${API_ROOT}/auth/login`, { data: { username: COACH_USERNAME, password: COACH_PASSWORD } });
  expect(res.ok()).toBeTruthy();
  const json = await res.json();
  return { Authorization: `Bearer ${(json.accessToken ?? json.access_token) as string}` };
}

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

async function feed(request: APIRequestContext, auth: Record<string, string>, day: string, name: string) {
  const res = await request.get(`${API_APP}/calendar?from=${day}T00:00:00&to=${day}T23:59:59`, { headers: auth });
  return ((await res.json()) as FeedEvent[]).find((e) => e.title === name);
}

async function makeWeekly(request: APIRequestContext, auth: Record<string, string>, name: string, day: string) {
  await removeClassesOnDay(request, auth, day, (e) => e.title === name);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 = Sunday, the calendar's convention
  const made = await request.post(`${API_APP}/add_class`, {
    headers: auth,
    data: {
      name, classType: "academy", maxPlayers: 6, date: day, startTime: "07:00", endTime: "08:00",
      isRecurring: true, recurrenceRule: { frequency: "weekly", daysOfWeek: [weekday] },
      recursUntilSeasonEnd: false, endDate: isoDay(45), playerIds: [],
    },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
}

async function removeSeries(request: APIRequestContext, auth: Record<string, string>, name: string, day: string) {
  const left = await feed(request, auth, day, name);
  if (left) await request.post(`${API_APP}/remove_class`, { headers: auth, data: { event: left, scope: "future" } });
}

/** Opens the class from the calendar, lowers its capacity by one, saves with `scope`. Returns the edit's status. */
async function lowerCapacity(page: Page, name: string, scope: "single" | "future") {
  await page.getByText(name, { exact: true }).first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  const save = sheet.getByTestId("class-edit-save");
  for (let attempt = 0; attempt < 3; attempt++) {
    await sheet.getByTestId("class-edit").click({ timeout: 10_000 });
    if (await save.isVisible({ timeout: 5_000 }).catch(() => false)) break;
  }
  await sheet.getByTestId("class-edit-max-players-decrement").click();
  const edited = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/app/edit_class"));
  await save.click();
  await page.getByTestId(`class-scope-${scope}`).click();
  const res = await edited;
  const body = res.request().postDataJSON();
  expect(body.scope).toBe(scope);
  expect(body.updates).toEqual({ maxPlayers: 5 });
  return res.status();
}

test("[CLASSES-EDIT-24] web: 'Apenas esta aula' on a date still virtual lowers that date's capacity only", async ({ page, request }) => {
  test.setTimeout(180_000);
  const auth = await coachAuth(request);
  const name = "PAD-941 single";
  const day = isoDay(10);
  const nextWeek = isoDay(17);
  await makeWeekly(request, auth, name, day);
  try {
    expect((await feed(request, auth, day, name))?.model, "the date is still virtual").toBe("Lesson");
    await loginAsCoach(page);
    await openCalendar(page);
    expect(await findClassOnCalendar(page, name)).toBe(true);

    expect(await lowerCapacity(page, name, "single")).toBe(201);

    await expect.poll(async () => (await feed(request, auth, day, name))?.maxPlayers, { timeout: 15_000 }).toBe(5);
    expect((await feed(request, auth, nextWeek, name))?.maxPlayers, "next week keeps the series' capacity").toBe(6);
    // Reopened, the sheet shows the new capacity.
    await page.keyboard.press("Escape");
    await page.getByText(name, { exact: true }).first().click();
    await expect(page.getByRole("dialog").getByTestId("class-detail-capacity")).toContainText("/5");
  } finally {
    await removeSeries(request, auth, name, day);
  }
});

test("[CLASSES-EDIT-24] web: 'Esta e as seguintes' from a date still virtual lowers it and every later date", async ({ page, request }) => {
  test.setTimeout(180_000);
  const auth = await coachAuth(request);
  const name = "PAD-941 future";
  const day = isoDay(11);
  await makeWeekly(request, auth, name, day);
  try {
    await loginAsCoach(page);
    await openCalendar(page);
    expect(await findClassOnCalendar(page, name)).toBe(true);

    expect(await lowerCapacity(page, name, "future")).toBe(201);

    await expect.poll(async () => (await feed(request, auth, day, name))?.maxPlayers, { timeout: 15_000 }).toBe(5);
    expect((await feed(request, auth, isoDay(18), name))?.maxPlayers).toBe(5);
  } finally {
    await removeSeries(request, auth, name, day);
  }
});
