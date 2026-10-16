import { expect, type Page, test } from "@playwright/test";
import { completeIdentifyPage, identifyRole } from "./helpers";

test.use({ actionTimeout: 10_000 });

test("Five-player continuous voyage, victory, and replay without reloading", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const contexts = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((name) => {
        localStorage.setItem("kraken_player_name", name);
        localStorage.setItem(
          "kraken_player_photo",
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        );
      }, `Voyager ${i}`);
      await page.goto("/");
      if (i === 0) {
        await page.getByRole("button", { name: "Create Voyage" }).click();
      } else {
        const code = await pages[0].locator("p.font-mono").innerText();
        await page.getByRole("button", { name: "Join Crew" }).click();
        await page.getByPlaceholder("XP7K9L").fill(code);
      }
      await completeIdentifyPage(page);
      await expect(page.getByText(/Crew Manifest/)).toBeVisible();
      pages.push(page);
    }
    const host = pages[0];
    await host.getByRole("button", { name: "Start Voyage" }).click();
    for (const page of pages) {
      await page.getByRole("button", { name: "To the Voyage!" }).click();
    }
    const roles = [];
    for (const page of pages) roles.push(await identifyRole(page));
    const leaderIndex = roles.indexOf("CULT_LEADER");
    expect(leaderIndex).toBeGreaterThanOrEqual(0);
    const leader = pages[leaderIndex];
    const captain = pages.find((page) => page !== leader) as Page;
    const target = pages.find(
      (page) => page !== captain && page !== leader,
    ) as Page;
    const targetIndex = pages.indexOf(target);
    const targetName = `Voyager ${targetIndex}`;
    const selectTarget = async (page: Page, name: string) => {
      await page
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: new RegExp(name) }) })
        .click();
    };
    const returnToShip = async () => {
      for (const page of pages) {
        await page
          .getByRole("button", { name: "Return to Ship", exact: true })
          .click({ timeout: 45_000 });
        await expect(
          page.getByText("Crew Status", { exact: true }),
        ).toBeVisible();
      }
    };

    await test.step("Conversion followed by other rituals", async () => {
      await leader.getByRole("button", { name: "Conversion to Cult" }).click();
      for (const page of pages) {
        if (page !== leader)
          await page
            .getByRole("button", { name: "Accepted", exact: true })
            .click();
      }
      await selectTarget(leader, targetName);
      for (const page of pages) {
        if (page !== leader)
          await page.getByRole("button", { name: /^A\./ }).click();
      }
      await returnToShip();
    });

    await test.step("Cabin search and flogging in the same voyage", async () => {
      await captain
        .getByRole("button", { name: "Cabin Search", exact: true })
        .click();
      await selectTarget(captain, targetName);
      await captain
        .getByRole("button", { name: "Confirm Search", exact: true })
        .click();
      await target.getByRole("button", { name: "Accept", exact: true }).click();
      await captain.getByRole("button", { name: "Done", exact: true }).click();
      await captain
        .getByRole("button", { name: "Confirm", exact: true })
        .click();
      await captain
        .getByRole("button", { name: "Flogging", exact: true })
        .click();
      await selectTarget(captain, targetName);
      await captain
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      await target.getByRole("button", { name: "Accept", exact: true }).click();
      for (const page of pages)
        await page.getByRole("button", { name: "Done", exact: true }).click();
    });

    await test.step("Silencing then cult cabin search", async () => {
      await captain
        .getByRole("button", { name: "Off with the Tongue", exact: true })
        .click();
      await selectTarget(captain, targetName);
      await captain
        .getByRole("button", { name: "Silence Sailor", exact: true })
        .click();
      await target.getByRole("button", { name: "Accept", exact: true }).click();
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      const claimants = [captain, ...pages.filter((page) => page !== captain)];
      const claims = [
        "Captain",
        "Navigator",
        "Lieutenant",
        "Crew Member",
        "Crew Member",
      ];
      for (let i = 0; i < claimants.length; i++) {
        await claimants[i]
          .getByRole("button", { name: claims[i], exact: true })
          .click();
      }
      for (const page of pages) {
        if (page !== leader)
          await page.getByRole("button", { name: /^A\./ }).click();
      }
      await returnToShip();
    });

    await test.step("Guns stash after completed rituals", async () => {
      await leader
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages) {
        if (page !== leader)
          await page
            .getByRole("button", { name: "I'm Ready", exact: true })
            .click();
      }
      const plus = leader
        .locator("button")
        .filter({ has: leader.locator("svg.lucide-plus") })
        .first();
      await plus.click();
      for (const page of pages) {
        if (page !== leader)
          await page.getByRole("button", { name: /^A\./ }).click();
      }
      await returnToShip();
    });

    await test.step("Feed cult leader and verify victory for every player", async () => {
      await captain
        .getByRole("button", { name: "Feed the Kraken", exact: true })
        .click();
      await selectTarget(captain, `Voyager ${leaderIndex}`);
      await captain
        .getByRole("button", { name: "Feed to Kraken", exact: true })
        .click();
      await leader
        .getByRole("button", { name: "Accept Fate", exact: true })
        .click();
      for (const page of pages) {
        await expect(
          page.getByText("CULT WINS!", { exact: true }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Done", exact: true }).click();
      }
    });

    await test.step("Reset and play another action without refreshing", async () => {
      await host
        .getByRole("button", { name: "Reset Game?", exact: true })
        .click();
      await host
        .getByRole("button", { name: "Reset Game?", exact: true })
        .last()
        .click();
      await captain
        .getByRole("button", { name: "Flogging", exact: true })
        .click();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeHidden();
      await selectTarget(captain, targetName);
      await captain
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      await target.getByRole("button", { name: "Accept", exact: true }).click();
      for (const page of pages)
        await page.getByRole("button", { name: "Done", exact: true }).click();
    });
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
