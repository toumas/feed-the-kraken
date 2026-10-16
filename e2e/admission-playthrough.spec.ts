import { mkdir } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { completeIdentifyPage, withRoleRevealed } from "./helpers";

const evidenceDirectory =
  process.env.KRAKEN_EVIDENCE_DIR ?? "/private/tmp/kraken-admission-evidence";
test.use({ actionTimeout: 10_000 });

test("Five-player voyage rejects late entrants and completes all rituals", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  await mkdir(evidenceDirectory, { recursive: true });
  const capture = async (page: Page, name: string, phase: string) => {
    await page.screenshot({
      path: `${evidenceDirectory}/${name}-${phase}.png`,
      fullPage: true,
      animations: "disabled",
    });
  };
  try {
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext({
        viewport: { width: 430, height: 932 },
      });
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((index) => {
        localStorage.setItem("kraken_player_name", `Sailor ${index}`);
        localStorage.setItem(
          "kraken_player_photo",
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        );
      }, i);
      await page.goto("/");
      if (i === 0) {
        await page
          .getByRole("button", { name: "Create Voyage", exact: true })
          .click();
      } else {
        await page
          .getByRole("button", { name: "Join Crew", exact: true })
          .click();
        await page
          .getByPlaceholder("XP7K9L")
          .fill(await pages[0].locator("p.font-mono").innerText());
      }
      await completeIdentifyPage(page);
      await expect(page.getByText(/Crew Manifest/)).toBeVisible();
      pages.push(page);
    }
    const host = pages[0];
    const captain = pages[1];
    const target = pages[2];
    const voyageCode = await host.locator("p.font-mono").innerText();
    const select = async (page: Page, index: number) => {
      await page
        .locator("label")
        .filter({
          has: page.getByRole("radio", { name: new RegExp(`Sailor ${index}`) }),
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

    await test.step("Cancel and reopen a unique manual role choice", async () => {
      await host.getByRole("button", { name: "Manual", exact: true }).click();
      await host.getByLabel("Sailor", { exact: true }).fill("2");
      await expect(host.getByLabel("Sailor", { exact: true })).toHaveValue("2");
      await host.getByLabel("Pirate", { exact: true }).fill("2");
      await host
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();
      await host.getByRole("button", { name: /^Cult Leader/ }).click();
      await host
        .locator(".fixed")
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(
        host.getByRole("heading", { name: "Confirm Your Role", exact: true }),
      ).toBeHidden();
      await expect(
        host.getByRole("button", { name: /^Cult Leader/ }),
      ).toBeVisible();
      await host.getByRole("button", { name: /^Cult Leader/ }).click();
      await host.getByRole("button", { name: "Confirm", exact: true }).click();
      const roles = ["Sailor", "Sailor", "Pirate", "Pirate"];
      for (let i = 1; i < 5; i++) {
        await pages[i]
          .getByRole("button", { name: new RegExp(`^${roles[i - 1]}`) })
          .click();
        await pages[i]
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
      }
      for (const page of pages)
        await page
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .click();
    });

    await test.step("Reject a new player after role assignment", async () => {
      const lateContext = await browser.newContext({
        viewport: { width: 430, height: 932 },
      });
      contexts.push(lateContext);
      const late = await lateContext.newPage();
      await late.addInitScript(() => {
        localStorage.setItem("kraken_player_name", "Late Arrival");
        localStorage.setItem(
          "kraken_player_photo",
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        );
      });
      await late.goto("/");
      await late
        .getByRole("button", { name: "Join Crew", exact: true })
        .click();
      await late.getByPlaceholder("XP7K9L").fill(voyageCode);
      await completeIdentifyPage(late);
      const rejection = late.getByText(
        "This voyage has already started. New players can join when the crew returns to the lobby.",
        { exact: true },
      );
      await rejection
        .waitFor({ state: "visible", timeout: 1500 })
        .catch(() => {});
      if (
        await late
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .isVisible()
      ) {
        await late
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .click();
      }
      await capture(
        late,
        "late-join",
        process.env.KRAKEN_ADMISSION_PHASE ?? "current",
      );
      await expect(rejection).toBeVisible();
      await late.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(
        late.getByRole("button", { name: "Create Voyage", exact: true }),
      ).toBeVisible();
      await expect(host.getByTestId("sailor-card")).toHaveCount(5);
      // Existing members can still reconnect to their original role.
      await captain.reload();
      await expect(
        captain.getByText("Crew Status", { exact: true }),
      ).toBeVisible();
    });

    await test.step("Refresh the requester during a pending cabin search", async () => {
      await captain
        .getByRole("button", { name: "Cabin Search", exact: true })
        .click();
      await select(captain, 2);
      await captain
        .getByRole("button", { name: "Confirm Search", exact: true })
        .click();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeVisible();
      await captain.reload();
      await expect(captain).toHaveURL(/\/game/);
      // Wait for the restored lobby rather than photographing the loading screen.
      await expect
        .poll(
          async () =>
            (await captain
              .getByText("Crew Status", { exact: true })
              .isVisible()) ||
            (await captain
              .getByText("Waiting for Confirmation", { exact: true })
              .isVisible()),
        )
        .toBe(true);
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeVisible();
      await target.getByRole("button", { name: "Accept", exact: true }).click();
      await withRoleRevealed(captain, async () => {
        await expect(
          captain.getByRole("heading", { name: "Sailor", exact: true }),
        ).toBeVisible();
      });
      await captain.getByRole("button", { name: "Done", exact: true }).click();
    });

    await test.step("Complete the remaining rituals and elimination", async () => {
      await captain
        .getByRole("button", { name: "Flogging", exact: true })
        .click();
      await select(captain, 3);
      await captain
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      await pages[3]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await dismissResults();
      await host
        .getByRole("button", { name: "Conversion to Cult", exact: true })
        .click();
      for (const page of pages.slice(1))
        await page
          .getByRole("button", { name: "Accepted", exact: true })
          .click();
      await select(host, 4);
      for (const page of pages.slice(1))
        await page.getByRole("button", { name: /^A\./ }).click();
      await returnToShip();
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      const roles = [
        "Crew Member",
        "Captain",
        "Navigator",
        "Lieutenant",
        "Crew Member",
      ];
      for (let i = 0; i < 5; i++)
        await pages[i]
          .getByRole("button", { name: roles[i], exact: true })
          .click();
      for (const page of pages.slice(1))
        await page.getByRole("button", { name: /^A\./ }).click();
      await returnToShip();
      await host
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages.slice(1))
        await page
          .getByRole("button", { name: "I'm Ready", exact: true })
          .click();
      await host
        .locator("button")
        .filter({ has: host.locator("svg.lucide-plus") })
        .first()
        .click();
      for (const page of pages.slice(1))
        await page.getByRole("button", { name: /^A\./ }).click();
      await returnToShip();
      await pages[4]
        .getByRole("button", { name: "Denial of Command?", exact: true })
        .click();
      await pages[4]
        .getByRole("button", { name: "Yes, I Deny Command", exact: true })
        .click();
      await expect(
        captain
          .getByTestId("sailor-card")
          .filter({ hasText: "Sailor 4" })
          .getByText("Eliminated", { exact: true }),
      ).toBeVisible();
    });

    await test.step("Reach cult victory and return everyone to the lobby", async () => {
      await captain
        .getByRole("button", { name: "Feed the Kraken", exact: true })
        .click();
      await select(captain, 0);
      await captain
        .getByRole("button", { name: "Feed to Kraken", exact: true })
        .click();
      await host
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
    });
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
