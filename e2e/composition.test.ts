import { completeIdentifyPage } from "./helpers";
import { expect, test } from "./test";

test("Team Composition component appears in game", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("kraken_player_name", "Captain Test");
    localStorage.setItem(
      "kraken_player_photo",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    );
  });
  await page.goto("/");
  // Create a voyage
  await page.click("text=Create Voyage");
  await completeIdentifyPage(page);

  // Wait for lobby
  await expect(page).toHaveURL(/\/lobby/, { timeout: 15000 });

  // Add bots until we have 5 players
  for (let i = 0; i < 4; i++) {
    await page.click("text=Debug Bot");
  }

  // Start game
  await expect(page.getByText("Crew Manifest (5)")).toBeVisible();
  await page.click("text=Start Voyage");

  // Dismiss "First Captain Appointed!" popup
  await expect(page.getByText("First Captain Appointed!")).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole("button", { name: /to the voyage|matkaan/i }).click();
  await expect(page.getByText("First Captain Appointed!")).toBeHidden();

  // Wait for game to load
  await expect(page.getByText("Crew Status")).toBeVisible({ timeout: 10000 });

  // Check text
  await expect(
    page.locator("text=Team Composition Overview (5)"),
  ).toBeVisible();

  // Expand
  await page.click("text=Team Composition Overview");

  // The overview displays this voyage's configured counts.
  const counts = page.getByTestId("team-composition").locator("span.font-mono");
  await expect(counts).toHaveCount(3);
  const [sailors, pirates, leaders] = (await counts.allTextContents()).map(
    Number,
  );
  expect([2, 3]).toContain(sailors);
  expect([1, 2]).toContain(pirates);
  expect(leaders).toBe(1);
  expect(sailors + pirates + leaders).toBe(5);
});
