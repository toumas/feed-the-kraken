import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { completeIdentifyPage } from "./helpers";

const evidenceDirectory =
  process.env.KRAKEN_EVIDENCE_DIR ?? "/private/tmp/kraken-admission-evidence";

test("Unknown voyage code displays a useful error", async ({ page }) => {
  await mkdir(evidenceDirectory, { recursive: true });
  await page.setViewportSize({ width: 430, height: 932 });
  await page.addInitScript(() => {
    localStorage.setItem("kraken_player_name", "Lost Sailor");
    localStorage.setItem(
      "kraken_player_photo",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    );
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Join Crew", exact: true }).click();
  await page
    .getByPlaceholder("XP7K9L")
    .fill(Math.random().toString(36).slice(2, 8).toUpperCase());
  await completeIdentifyPage(page);
  const rejection = page.getByText("Lobby not found.", { exact: true });
  await rejection.waitFor({ state: "visible", timeout: 1500 }).catch(() => {});
  await page.screenshot({
    path: `${evidenceDirectory}/unknown-room-${process.env.KRAKEN_ADMISSION_PHASE ?? "current"}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await expect(rejection).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create Voyage", exact: true }),
  ).toBeVisible();
});
