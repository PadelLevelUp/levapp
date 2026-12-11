import { test, expect } from "@playwright/test";
import { loginAsCoach } from "../helpers/auth";
import { openPlayers } from "../helpers/navigation";
import { ui } from "../helpers/i18n";

test.use({ video: "on" });

test.describe("PAD-18: Player deletion with confirmation dialog", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page);
    await openPlayers(page);
  });

  test("PAD-18: coach can delete a player from the detail page", async ({
    page,
  }) => {
    // Search for the seeded inactive player (will be fully deleted)
    const searchInput = page.getByPlaceholder(/search/i).first();
    await searchInput.fill("Ghost Player");
    await expect(page.getByText("Ghost Player")).toBeVisible({
      timeout: 5000,
    });

    // Navigate to the player detail page
    await page.getByText("Ghost Player").click();
    await page.waitForURL(/\/players\/\d+/);

    // Ghost Player is a placeholder with a pending registration (seed.py), so since PAD-834
    // (players.remove rules 7, 9) its removal reads "Cancel invite", not "Delete player".
    const remove = page.getByTestId("player-remove");
    await expect(remove).toHaveText(ui("players.card.cancelInvite"), { timeout: 5000 });
    await remove.click();

    // Confirmation dialog should appear
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: 3000 });

    // Confirm. A placeholder is deletable, so cancelling its invite deletes the record.
    await dialog.getByTestId("player-remove-confirm").click();

    // Should redirect back to players list
    await page.waitForURL("**/players", { timeout: 5000 });

    // Verify the player list shows 0 results after searching
    await searchInput.fill("Ghost Player");
    // The pagination footer reads "Page 1 of 1 • 0 players"; anchor on the
    // bullet so the "N players without level defined" alert can never match too.
    await expect(page.getByText(/•\s*0 players/i)).toBeVisible({ timeout: 5000 });
  });

  test("PAD-18: cancel deletion keeps the player", async ({ page }) => {
    // Navigate to a seeded filler player detail
    await page.getByText("Filler Player 01", { exact: true }).click();
    await page.waitForURL(/\/players\/\d+/);

    // PAD-274 (players.remove): the action reads "Disconnect" for a student
    // with an account and "Delete player" only for a placeholder. Either way,
    // Cancel must keep the player. Filler Player 01 has a real account
    // (password set, status active — seed.py), so `canDelete` is false and
    // the button reads Disconnect.
    await page
      .getByRole("button", { name: ui("players.disconnectPlayer") })
      .click({ timeout: 5000 });

    // Confirmation dialog should appear
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: 3000 });

    // Cancel
    await dialog.getByRole("button", { name: ui("common.cancel") }).click();

    // Dialog should close, still on detail page
    await expect(dialog).not.toBeVisible({ timeout: 3000 });
    // Player heading should still be visible
    await expect(
      page.getByRole("heading", { name: "Filler Player 01" })
    ).toBeVisible();
  });
});
