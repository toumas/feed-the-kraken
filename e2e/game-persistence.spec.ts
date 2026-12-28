import { completeIdentifyPage, withRoleRevealed } from "./helpers";
import { expect, test } from "./test";

test("Game persistence across reloads", async ({ page }) => {
  // 1. Host creates a lobby
  // 1. Host creates a lobby
  await page.addInitScript(() => {
    localStorage.setItem("kraken_player_name", "Host");
    localStorage.setItem(
      "kraken_player_photo",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    );
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Create Voyage" }).click();
  await completeIdentifyPage(page);
  await expect(page).toHaveURL(/\/lobby/, { timeout: 15000 });

  const codeElement = page
    .locator("text=Ship Code")
    .locator("..")
    .locator("p.font-mono");
  await expect(codeElement).toBeVisible();

  // 2. Add 4 bots to reach minimum players (5)
  // We can use the debug "Debug Bot" button
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Debug Bot" }).click();
  }

  // 3. Start Game
  await expect(page.getByText("Crew Manifest (5)")).toBeVisible();
  await page.getByRole("button", { name: "Start Voyage" }).click();

  // Handle Captain Announcement Modal
  await expect(page.getByText("First Captain Appointed!")).toBeVisible();
  await page.getByRole("button", { name: /to the voyage|matkaan/i }).click();
  await expect(page.getByText("First Captain Appointed!")).toBeHidden();

  // 4. Verify Game Started and Role Assigned
  await expect(page.getByText("Crew Status")).toBeVisible();

  // Reveal role to check it was assigned
  const roleTitles = ["Sailor", "Pirate", "Cult Leader", "Cultist"];
  const assignedRole = await withRoleRevealed(page, async () => {
    const roleLocator = page
      .locator("h2")
      .filter({ hasText: new RegExp(roleTitles.join("|")) });
    await expect(roleLocator).toBeVisible();
    return await roleLocator.innerText();
  });

  expect(assignedRole).toBeTruthy();

  // 5. Reload Page
  await page.reload();

  // 6. Verify back in Game with same Role
  await expect(page.getByText("Crew Status")).toBeVisible();

  // Reveal role again to verify same role after reload
  if (typeof assignedRole !== "string") {
    throw new Error("Expected assignedRole to be defined");
  }
  await withRoleRevealed(page, async () => {
    await expect(
      page.locator("h2").filter({ hasText: assignedRole }),
    ).toBeVisible({ timeout: 10000 });
  });
});
