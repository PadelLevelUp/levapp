import { test, expect, type Locator, type Page } from "@playwright/test";
import { loginAsCoach } from "../helpers/auth";
import { openCalendar } from "../helpers/navigation";
import { findClassOnCalendar } from "../helpers/calendar-navigation";
import { ui } from "../helpers/i18n";

// PAD-971 (classes.delete rule 12, CLASSES-DELETE-24): at a phone's width the web cancel dialogs keep
// everything inside them. The recurring one (ClassScopeDialog) had scope buttons that never wrapped
// (the shared Button's whitespace-nowrap), which pushed the whole dialog's content past the screen's
// right edge: "Repor mensagem original", the chips, the preview and the reason counter were cut off.

const PHONE = { width: 375, height: 667 };

async function openDelete(page: Page, title: string): Promise<Locator> {
  expect(await findClassOnCalendar(page, title)).toBe(true);
  await page.getByTestId("calendar-event-card").filter({ hasText: title }).first().click();
  await page.getByTestId("class-delete").first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("cancel-reason-input").fill("Chuva forte");
  await expect(dialog.getByTestId("cancel-reason-preview")).toBeVisible({ timeout: 10_000 });
  return dialog;
}

/** Every element of the dialog that sticks out of it sideways, and the dialog's own sideways scroll. */
async function sideways(dialog: Locator) {
  return dialog.evaluate((d: HTMLElement) => {
    const box = d.getBoundingClientRect();
    const out = Array.from(d.querySelectorAll("*"))
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5);
      })
      .map((e) => e.getAttribute("data-testid") || e.tagName.toLowerCase());
    return { scroll: d.scrollWidth - d.clientWidth, out, page: document.documentElement.scrollWidth - window.innerWidth };
  });
}

async function fitsAndReaches(page: Page, dialog: Locator, buttons: string[]) {
  for (const top of [0, 10_000]) {
    await dialog.evaluate((d: HTMLElement, y: number) => { d.scrollTop = y; }, top);
    expect(await sideways(dialog)).toEqual({ scroll: 0, out: [], page: 0 });
  }
  for (const id of buttons) {
    const button = dialog.getByTestId(id);
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
    const b = (await button.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(PHONE.width);
  }
  const cancel = dialog.getByRole("button", { name: ui("common.cancel", { exact: true }) });
  await cancel.scrollIntoViewIfNeeded();
  await expect(cancel).toBeInViewport();
}

test.describe("PAD-971: the cancel dialogs at a phone's width", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await loginAsCoach(page);
    await openCalendar(page);
  });

  test("[CLASSES-DELETE-24] the one-off delete dialog fits 375 px, buttons reachable", async ({ page }) => {
    const dialog = await openDelete(page, "E2E Academy Class");
    await fitsAndReaches(page, dialog, ["class-delete-confirm"]);
  });

  test("[CLASSES-DELETE-24] the recurring delete dialog fits 375 px, scope buttons wrap and are reachable", async ({ page }) => {
    const dialog = await openDelete(page, "E2E Recurring Class");
    await fitsAndReaches(page, dialog, ["class-scope-single", "class-scope-future"]);
  });
});
