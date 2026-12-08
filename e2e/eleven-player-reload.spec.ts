import { mkdir } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { completeIdentifyPage, withRoleRevealed } from "./helpers";

const evidenceDirectory =
  process.env.KRAKEN_EVIDENCE_DIR ?? "/private/tmp/kraken-eleven-round-three";
test.use({ actionTimeout: 10_000 });

test("Eleven players recover pending actions across reloads and finish a voyage", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  const name = (index: number) => `Return ${String(index).padStart(2, "0")}`;
  await mkdir(evidenceDirectory, { recursive: true });
  const capture = async (page: Page, bug: string, phase: string) => {
    await page.screenshot({
      path: `${evidenceDirectory}/${bug}-${phase}.png`,
      fullPage: true,
      animations: "disabled",
    });
  };
  try {
    for (let i = 0; i < 11; i++) {
      const context = await browser.newContext({
        viewport: { width: 430, height: 932 },
      });
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((playerName) => {
        localStorage.setItem("kraken_player_name", playerName);
        localStorage.setItem(
          "kraken_player_photo",
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        );
      }, name(i));
      await page.goto("/");
      if (i === 0)
        await page
          .getByRole("button", { name: "Create Voyage", exact: true })
          .click();
      else {
        await page
          .getByRole("button", { name: "Join Crew", exact: true })
          .click();
        await page
          .getByPlaceholder("XP7K9L")
          .fill(await pages[0].locator("p.font-mono").innerText());
      }
      await completeIdentifyPage(page);
      await expect(
        page.getByText(`Crew Manifest (${i + 1})`, { exact: true }),
      ).toBeVisible();
      pages.push(page);
    }
    const host = pages[0];
    const captain = pages[2];
    const select = async (page: Page, index: number) => {
      await page
        .locator("label")
        .filter({
          has: page.getByRole("radio", {
            name: new RegExp(name(index)),
          }),
        })
        .click();
    };
    const returnToShip = async () => {
      for (const page of pages)
        await page
          .getByRole("button", { name: "Return to Ship", exact: true })
          .click({ timeout: 40_000 });
    };
    const dismissResults = async () => {
      for (const page of pages)
        await page.getByRole("button", { name: "Done", exact: true }).click();
    };
    const beginConversion = async () => {
      await host
        .getByRole("button", { name: "Conversion to Cult", exact: true })
        .click();
      for (const page of pages.slice(1))
        await page
          .getByRole("button", { name: "Accepted", exact: true })
          .click();
    };
    const answerQuiz = async () => {
      for (const page of pages.slice(1))
        await page.getByRole("button", { name: /^A\./ }).click();
    };
    await test.step("Assign eleven roles and check the original cultist's privacy", async () => {
      await host.getByRole("button", { name: "Manual", exact: true }).click();
      await host
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();
      const roles = [
        "Cult Leader",
        "Cultist",
        ...Array(5).fill("Sailor"),
        ...Array(4).fill("Pirate"),
      ];
      for (let i = 0; i < 11; i++) {
        await pages[i]
          .getByRole("button", { name: new RegExp(`^${roles[i]}`) })
          .click();
        await pages[i]
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
      }
      for (const page of pages)
        await page
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .click();
      await withRoleRevealed(pages[1], async () => {
        await capture(pages[1], "role-reveal", "verified");
        await expect(
          pages[1].getByRole("heading", { name: "Cultist", exact: true }),
        ).toBeVisible();
        await expect(
          pages[1].getByRole("heading", { name: "Your Leader", exact: true }),
        ).toBeHidden();
      });
    });

    await test.step("Explain why guns-stash readiness is blocked by an offline participant", async () => {
      await pages[10].close();
      await expect(
        host
          .getByTestId("sailor-card")
          .filter({ hasText: name(10) })
          .getByText("Offline", { exact: true }),
      ).toBeVisible();
      await host
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages.slice(1, 10))
        await page
          .getByRole("button", { name: "I'm Ready", exact: true })
          .click();
      await host.locator(".max-h-60:visible").evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await capture(
        host,
        "offline-ready",
        process.env.KRAKEN_OFFLINE_PHASE ?? "current",
      );
      await expect(
        host.getByText(name(10), { exact: true }).filter({ visible: true }),
      ).toBeVisible();
      await expect(
        host.getByText("Offline", { exact: true }).filter({ visible: true }),
      ).toBeVisible();
      pages[10] = await contexts[10].newPage();
      pages[10].on("pageerror", (error) => errors.push(error.message));
      await pages[10].goto("/en/game");
      await pages[10]
        .getByRole("button", { name: "I'm Ready", exact: true })
        .click();
      const plus = host
        .locator("button")
        .filter({ has: host.locator("svg.lucide-plus") })
        .first();
      await plus.click();
      await plus.click();
      await plus.click();
      await expect(host.getByText("3 / 3 Used", { exact: true })).toBeVisible();
      await answerQuiz();
      await returnToShip();
    });

    await test.step("Convert the original cultist, then prevent a duplicate conversion", async () => {
      await beginConversion();
      await select(host, 1);
      await answerQuiz();
      await returnToShip();
      await withRoleRevealed(pages[1], async () => {
        await expect(
          pages[1].getByRole("heading", { name: "Your Leader", exact: true }),
        ).toBeVisible();
      });
      await beginConversion();
      await capture(
        host,
        "repeat-cultist",
        process.env.KRAKEN_CULTIST_PHASE ?? "current",
      );
      await expect(
        host.getByRole("radio", { name: new RegExp(name(1)) }),
      ).toBeDisabled();
      await select(host, 7);
      await answerQuiz();
      await returnToShip();
    });

    await test.step("Search, flog, silence and inspect cabins with eleven participants", async () => {
      await captain
        .getByRole("button", { name: "Cabin Search", exact: true })
        .click();
      await select(captain, 8);
      await captain
        .getByRole("button", { name: "Confirm Search", exact: true })
        .click();
      await captain.reload();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeVisible();
      await pages[8].reload();
      await pages[8]
        .getByRole("button", { name: "Decline", exact: true })
        .click();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeHidden();
      await captain
        .getByRole("button", { name: "Cabin Search", exact: true })
        .click();
      await select(captain, 8);
      await captain
        .getByRole("button", { name: "Confirm Search", exact: true })
        .click();
      await pages[8]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await withRoleRevealed(captain, async () => {
        await expect(
          captain.getByRole("heading", { name: "Pirate", exact: true }),
        ).toBeVisible();
      });
      await captain.getByRole("button", { name: "Done", exact: true }).click();
      await captain
        .getByRole("button", { name: "Flogging", exact: true })
        .click();
      await select(captain, 9);
      await captain
        .getByRole("button", { name: "Flog Player", exact: true })
        .click();
      await captain.reload();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeVisible();
      await pages[9].reload();
      await pages[9]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await captain.setViewportSize({ width: 932, height: 430 });
      const done = captain.getByRole("button", { name: "Done", exact: true });
      await done.scrollIntoViewIfNeeded();
      await captain.screenshot({
        path: `${evidenceDirectory}/landscape-flogging-${process.env.KRAKEN_RESULT_PHASE ?? "after"}.png`,
        animations: "disabled",
      });
      await expect(done).toBeInViewport({ ratio: 1 });
      await expect(
        captain.getByRole("heading", { name: name(9), exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await dismissResults();
      await captain.setViewportSize({ width: 430, height: 932 });
      await captain
        .getByRole("button", { name: "Off with the Tongue", exact: true })
        .click();
      await select(captain, 10);
      await captain
        .getByRole("button", { name: "Silence Sailor", exact: true })
        .click();
      await captain.reload();
      await expect(
        captain.getByText("Waiting for Confirmation", { exact: true }),
      ).toBeVisible();
      await pages[10].reload();
      await pages[10]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      const claims = [
        "Crew Member",
        "Crew Member",
        "Captain",
        "Navigator",
        "Lieutenant",
        ...Array(6).fill("Crew Member"),
      ];
      for (let i = 0; i < 11; i++)
        await pages[i]
          .getByRole("button", { name: claims[i], exact: true })
          .click();
      await answerQuiz();
      await returnToShip();
    });

    await test.step("Eliminate crew, reach cult victory and return all eleven to the lobby", async () => {
      await pages[6]
        .getByRole("button", { name: "Denial of Command?", exact: true })
        .click();
      await pages[6]
        .getByRole("button", { name: "Yes, I Deny Command", exact: true })
        .click();
      for (const victim of [7, 0]) {
        await captain
          .getByRole("button", { name: "Feed the Kraken", exact: true })
          .click();
        await select(captain, victim);
        await captain
          .getByRole("button", { name: "Feed to Kraken", exact: true })
          .click();
        await captain.reload();
        await expect(
          captain.getByText("Waiting for Confirmation", { exact: true }),
        ).toBeVisible();
        await pages[victim].reload();
        await pages[victim]
          .getByRole("button", { name: "Accept Fate", exact: true })
          .click();
        if (victim === 0)
          for (const page of pages)
            await expect(
              page.getByText("CULT WINS!", { exact: true }),
            ).toBeVisible();
        if (victim === 0) await capture(host, "cult-victory", "verified");
        await dismissResults();
      }
      await host
        .getByRole("button", { name: "Back to Lobby?", exact: true })
        .click();
      await host.getByRole("button", { name: "Confirm", exact: true }).click();
      for (const page of pages)
        await expect(
          page.getByText("Crew Manifest (11)", { exact: true }),
        ).toBeVisible();
    });
    await capture(host, "eleven-back-in-lobby", "verified");
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
