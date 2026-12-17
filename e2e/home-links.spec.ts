import { expect, test } from "@playwright/test";

// A tap before the page hydrates, common on a slow phone, must still
// navigate, so the home actions must work without scripts.
test.use({ javaScriptEnabled: false });

test("home actions navigate before the page hydrates", async ({ page }) => {
  // Before hydration the labels are still English, so find it by address.
  await page.goto("/fi");
  await page.locator('a[href="/fi/join"]').click();
  await expect(page).toHaveURL(/\/fi\/join/);
  await page.goto("/en");
  await page.getByRole("link", { name: "Create Voyage" }).click();
  await expect(page).toHaveURL(/\/en\/identify\?next=create/);
});
