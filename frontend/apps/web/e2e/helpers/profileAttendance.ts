import { expect, type Page } from "@playwright/test";

/**
 * PAD-834 (players.profile rule 12): open the player card's Presenças or Faltas list in place, on the
 * first period that has data. The seed's history (seed_dates.py) is 8–250 days old, so the month is
 * empty early in a month and the calendar year early in January; the month is tried first, then the
 * year. A card whose period is empty keeps its toggle disabled, which is why a period with data is
 * needed before the list (and its "Ver página completa") can open.
 *
 * The card keeps the previous period's answer on screen (and in `data-total`) while the next one
 * loads, so after a period chip is clicked the total is read only once THAT period's own response
 * has arrived and the card shows it. Reading `data-total` straight after the click read the month's
 * 0 for the year on days 1–10 of a month (the seeded absences 10 and 20 days back both sit in the
 * previous month), and the helper threw "no seeded absences" with three in the year.
 */
export async function openProfileList(page: Page, kind: "attendance" | "absences") {
  const card = page.getByTestId(`profile-${kind}-card`);
  const toggle = page.getByTestId(`profile-${kind}-toggle`);
  const endpoint = kind === "attendance" ? "/api/app/attendance_history" : "/api/app/absence_history";
  for (const period of ["1m", "1y"]) {
    const chip = page.getByTestId(`profile-period-${period}`);
    let total: number;
    if ((await chip.getAttribute("aria-pressed")) === "true") {
      // The period already on screen (the month, on arrival): its first answer is what the card shows.
      await expect(card).toHaveAttribute("data-total", /\d+/, { timeout: 15_000 });
      total = Number(await card.getAttribute("data-total"));
    } else {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().includes(endpoint) && r.request().method() === "GET", { timeout: 15_000 }),
        chip.click(),
      ]);
      expect(response.ok(), `${endpoint} for ${period}`).toBeTruthy();
      total = Number((await response.json()).total ?? 0);
      await expect(card).toHaveAttribute("data-total", String(total), { timeout: 15_000 });
    }
    if (total > 0) {
      await expect(toggle).toBeEnabled();
      await toggle.click();
      await expect(page.getByTestId(`profile-${kind}-list`)).toBeVisible();
      return { period, total };
    }
  }
  throw new Error(`no seeded ${kind} in this month or this calendar year (seed_dates.py: 8–250 days back)`);
}
