import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { completeIdentifyPage, identifyRole } from "./helpers";

test.use({ actionTimeout: 10_000 });

test("Five-player voyage with non-host actions, reloads, and a second voyage", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  try {
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      contexts.push(context);
      const page = await context.newPage();
      await page.addInitScript((index) => {
        localStorage.setItem("kraken_player_name", `Recovery ${index}`);
        localStorage.setItem(
          "kraken_player_photo",
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        );
      }, i);
      await page.goto("/");
      if (i === 0) {
        await page.getByRole("button", { name: "Create Voyage" }).click();
      } else {
        await page.getByRole("button", { name: "Join Crew" }).click();
        await page
          .getByPlaceholder("XP7K9L")
          .fill(await pages[0].locator("p.font-mono").innerText());
      }
      await completeIdentifyPage(page);
      await expect(page.getByText(/Crew Manifest/)).toBeVisible();
      pages.push(page);
    }
    const host = pages[0];
    await host
      .getByRole("button", { name: "Start Voyage", exact: true })
      .click();
    for (const page of pages)
      await page
        .getByRole("button", { name: "To the Voyage!", exact: true })
        .click();
    const roles = [];
    for (const page of pages) roles.push(await identifyRole(page));
    const leaderIndex = roles.indexOf("CULT_LEADER");
    expect(leaderIndex).toBeGreaterThanOrEqual(0);
    const leader = pages[leaderIndex];
    const other = pages[leaderIndex === 0 ? 1 : 0];
    const select = async (page: Page, index: number) => {
      await page
        .locator("label")
        .filter({
          has: page.getByRole("radio", {
            name: new RegExp(`Recovery ${index}`),
          }),
        })
        .click();
    };
    const dismissResults = async () => {
      for (const page of pages)
        await page.getByRole("button", { name: "Done", exact: true }).click();
    };
    const returnToShip = async () => {
      for (const page of pages)
        await page
          .getByRole("button", { name: "Return to Ship", exact: true })
          .click({ timeout: 40_000 });
    };

    await test.step("Non-host flogging uses the actual requester and routes denial back", async () => {
      await pages[1]
        .getByRole("button", { name: "Flogging", exact: true })
        .click();
      await select(pages[1], 2);
      await pages[1]
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      const prompt = pages[2].locator(".fixed").filter({
        has: pages[2].getByRole("heading", { name: "Flogging", exact: true }),
      });
      await expect(
        prompt.getByText("Recovery 1", { exact: true }),
      ).toBeVisible();
      await prompt
        .getByRole("button", { name: "Decline", exact: true })
        .click();
      await expect(
        pages[1].getByText("Waiting for Confirmation", { exact: true }),
      ).toBeHidden();
      await expect(
        pages[1]
          .getByText("The player denied the flogging.", { exact: true })
          .filter({ visible: true }),
      ).toBeVisible();
      await expect(
        host.getByText("The player denied the flogging.", { exact: true }),
      ).toBeHidden();
      await pages[1]
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      await pages[2]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await dismissResults();
    });

    await test.step("Gun allocation survives reload and can still be edited", async () => {
      await leader
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      await other.getByRole("button", { name: "Cancel", exact: true }).click();
      await dismissResults();
      await leader
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages) {
        if (page !== leader)
          await page
            .getByRole("button", { name: "I'm Ready", exact: true })
            .click();
      }
      const plus = () =>
        leader
          .locator("button")
          .filter({ has: leader.locator("svg.lucide-plus") })
          .first();
      await plus().click();
      await plus().click();
      await expect(
        leader.getByText("2 / 3 Used", { exact: true }),
      ).toBeVisible();
      await leader.reload();
      await expect(
        leader.getByText("2 / 3 Used", { exact: true }),
      ).toBeVisible();
      await leader
        .locator("button")
        .filter({ has: leader.locator("svg.lucide-minus") })
        .first()
        .click();
      await expect(
        leader.getByText("1 / 3 Used", { exact: true }),
      ).toBeVisible();
      for (const page of pages) {
        if (page !== leader)
          await page.getByRole("button", { name: /^A\./ }).click();
      }
      await returnToShip();
    });

    await test.step("Conversion choice survives a leader reload", async () => {
      await leader
        .getByRole("button", { name: "Conversion to Cult", exact: true })
        .click();
      for (const page of pages) {
        if (page !== leader)
          await page
            .getByRole("button", { name: "Accepted", exact: true })
            .click();
      }
      const chosenIndex = pages.findIndex((page) => page !== leader);
      await select(leader, chosenIndex);
      const chosen = () =>
        leader.getByRole("radio", {
          name: new RegExp(`Recovery ${chosenIndex}`),
        });
      await expect(chosen()).toBeChecked();
      await leader.reload();
      await expect(chosen()).toBeChecked();
      for (const page of pages) {
        if (page !== leader)
          await page.getByRole("button", { name: /^A\./ }).click();
      }
      await returnToShip();
    });

    await test.step("Cult victory, lobby return, and fresh ritual state", async () => {
      const captain = other;
      await captain
        .getByRole("button", { name: "Feed the Kraken", exact: true })
        .click();
      await select(captain, leaderIndex);
      await captain
        .getByRole("button", { name: "Feed to Kraken", exact: true })
        .click();
      await leader
        .getByRole("button", { name: "Accept Fate", exact: true })
        .click();
      for (const page of pages)
        await expect(
          page.getByText("CULT WINS!", { exact: true }),
        ).toBeVisible();
      await dismissResults();
      await host
        .getByRole("button", { name: "Back to Lobby?", exact: true })
        .click();
      await host.getByRole("button", { name: "Confirm", exact: true }).click();
      for (const page of pages)
        await expect(
          page.getByText("Crew Manifest (5)", { exact: true }),
        ).toBeVisible();
      await host
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();
      for (const page of pages)
        await page
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .click();
      const secondRoles = [];
      for (const page of pages) secondRoles.push(await identifyRole(page));
      const nextLeaderIndex = secondRoles.indexOf("CULT_LEADER");
      expect(nextLeaderIndex).toBeGreaterThanOrEqual(0);
      await host
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages.slice(1))
        await page
          .getByRole("button", { name: "I'm Ready", exact: true })
          .click();
      // The leader's distribution view must start empty, regardless of who led the prior voyage.
      await expect(
        pages[nextLeaderIndex].getByText("0 / 3 Used", { exact: true }),
      ).toBeVisible();
      await returnToShip();
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
