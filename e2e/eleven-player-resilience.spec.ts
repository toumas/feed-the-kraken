import { mkdir } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { completeIdentifyPage, withRoleRevealed } from "./helpers";

const evidenceDirectory =
  process.env.KRAKEN_EVIDENCE_DIR ?? "/private/tmp/kraken-eleven-round-two";
test.use({ actionTimeout: 10_000 });

test("Eleven players recover from competing cabin claims and disconnected gun recipients", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  const eliminated = new Set<number>();
  let delayCabinUpdates = false;
  const queuedUpdates: Array<() => void> = [];
  const name = (index: number) => `Voyager ${String(index).padStart(2, "0")}`;
  await mkdir(evidenceDirectory, { recursive: true });
  const capture = async (page: Page, bug: string, phase: string) => {
    await page.screenshot({
      path: `${evidenceDirectory}/${bug}-${phase}.png`,
      fullPage: bug !== "duplicate-claims-cancelled",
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
      if (i === 3)
        await page.routeWebSocket(/localhost:1999/, (socket) => {
          const server = socket.connectToServer();
          server.onMessage((message) => {
            if (delayCabinUpdates)
              queuedUpdates.push(() => socket.send(message));
            else socket.send(message);
          });
        });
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
      for (const page of pages.filter((_, i) => !eliminated.has(i)))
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
      for (const page of pages.filter((_, i) => i !== 0 && !eliminated.has(i)))
        await page
          .getByRole("button", { name: "Accepted", exact: true })
          .click();
    };
    const answerQuiz = async () => {
      for (const page of pages.filter((_, i) => i !== 0 && !eliminated.has(i)))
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
        await expect(
          pages[1].getByRole("heading", { name: "Cultist", exact: true }),
        ).toBeVisible();
        await expect(
          pages[1].getByRole("heading", { name: "Your Leader", exact: true }),
        ).toBeHidden();
      });
    });

    await test.step("Eliminate a sailor before starting the rituals", async () => {
      await captain
        .getByRole("button", { name: "Feed the Kraken", exact: true })
        .click();
      await select(captain, 6);
      await captain
        .getByRole("button", { name: "Feed to Kraken", exact: true })
        .click();
      await pages[6]
        .getByRole("button", { name: "Accept Fate", exact: true })
        .click();
      await dismissResults();
      eliminated.add(6);
    });

    await test.step("Resolve competing Captain claims with a delayed connection", async () => {
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      await host
        .getByRole("button", { name: "Crew Member", exact: true })
        .click();
      await expect(
        pages[3].getByRole("button", { name: "Captain", exact: true }),
      ).toBeVisible();
      delayCabinUpdates = true;
      await captain
        .getByRole("button", { name: "Captain", exact: true })
        .click();
      await expect(
        host.getByText("Captain", { exact: true }).filter({ visible: true }),
      ).toHaveCount(1);
      await pages[3]
        .getByRole("button", { name: "Captain", exact: true })
        .click();
      delayCabinUpdates = false;
      for (const send of queuedUpdates.splice(0)) send();
      const cancellation =
        "Invalid role distribution: Must have exactly one Captain, one Navigator, and one Lieutenant.";
      for (const page of pages)
        await expect(
          page.getByText(cancellation, { exact: true }),
        ).toBeVisible();
      await capture(host, "duplicate-claims-cancelled", "after");
      await dismissResults();
      // A cancelled ritual remains available for a new attempt.
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      // Also exercise an ordinary duplicate after the first claim is visible.
      await pages[3]
        .getByRole("button", { name: "Navigator", exact: true })
        .click();
      await expect(
        pages[4].getByRole("button", { name: /Navigator Claimed by/ }),
      ).toBeVisible();
      await pages[4]
        .getByRole("button", { name: /Navigator Claimed by/ })
        .click();
      for (const page of pages)
        await expect(
          page.getByText(cancellation, { exact: true }),
        ).toBeVisible();
      await dismissResults();
      await captain
        .getByRole("button", { name: "Cult Cabin Search", exact: true })
        .click();
      await host
        .getByRole("button", { name: "Crew Member", exact: true })
        .click();
      await captain
        .getByRole("button", { name: "Captain", exact: true })
        .click();
      await pages[3]
        .getByRole("button", { name: "Navigator", exact: true })
        .click();
      await pages[4]
        .getByRole("button", { name: "Lieutenant", exact: true })
        .click();
      for (const i of [1, 5, 7, 8, 9, 10])
        await pages[i]
          .getByRole("button", { name: "Crew Member", exact: true })
          .click();
      await answerQuiz();
      await returnToShip();
    });

    await test.step("Recover allocated guns when the recipient disconnects", async () => {
      await host
        .getByRole("button", { name: "Cult's Guns Stash", exact: true })
        .click();
      for (const page of pages.filter((_, i) => i !== 0 && !eliminated.has(i)))
        await page
          .getByRole("button", { name: "I'm Ready", exact: true })
          .click();
      const recipientRow = () =>
        host
          .locator("div.flex.items-center.justify-between.p-3.rounded-xl")
          .filter({ hasText: name(10) });
      for (let i = 0; i < 3; i++) {
        await recipientRow().locator("button").last().click();
        await expect(
          host.getByText(`${i + 1} / 3 Used`, { exact: true }),
        ).toBeVisible();
      }
      await expect(host.getByText("3 / 3 Used", { exact: true })).toBeVisible();
      await pages[10].close();
      // Wait until presence is actually updated, independently of the allocation list.
      await expect(
        host
          .getByTestId("sailor-card")
          .filter({ hasText: name(10) })
          .getByText("Offline", { exact: true }),
      ).toHaveCount(1);
      await host
        .getByText("3 / 3 Used", { exact: true })
        .scrollIntoViewIfNeeded();
      await capture(
        host,
        "hidden-allocation",
        process.env.KRAKEN_ALLOCATION_PHASE ?? "current",
      );
      await expect(recipientRow()).toBeVisible();
      for (let i = 3; i > 0; i--) {
        await recipientRow().locator("button").first().click();
        await expect(
          host.getByText(`${i - 1} / 3 Used`, { exact: true }),
        ).toBeVisible();
      }
      await expect(host.getByText("0 / 3 Used", { exact: true })).toBeVisible();
      const firstRecipient = host
        .locator("div.flex.items-center.justify-between.p-3.rounded-xl")
        .filter({ hasText: name(1) })
        .first();
      for (let i = 0; i < 3; i++) {
        await firstRecipient.locator("button").last().click();
        await expect(
          host.getByText(`${i + 1} / 3 Used`, { exact: true }),
        ).toBeVisible();
      }
      pages[10] = await contexts[10].newPage();
      pages[10].on("pageerror", (error) => errors.push(error.message));
      await pages[10].goto("/en/game");
      await answerQuiz();
      await host.reload();
      await expect(host.getByText("3 / 3 Used", { exact: true })).toBeVisible();
      await returnToShip();
    });

    await test.step("Complete conversion and captain actions after an elimination", async () => {
      await beginConversion();
      await select(host, 7);
      await answerQuiz();
      await returnToShip();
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
      await pages[9]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await dismissResults();
      await captain
        .getByRole("button", { name: "Off with the Tongue", exact: true })
        .click();
      await select(captain, 10);
      await captain
        .getByRole("button", { name: "Silence Sailor", exact: true })
        .click();
      await pages[10]
        .getByRole("button", { name: "Accept", exact: true })
        .click();
    });

    await test.step("Reach victory and start a fresh voyage with all eleven", async () => {
      await pages[5]
        .getByRole("button", { name: "Denial of Command?", exact: true })
        .click();
      await pages[5]
        .getByRole("button", { name: "Yes, I Deny Command", exact: true })
        .click();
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
          page.getByText("Crew Manifest (11)", { exact: true }),
        ).toBeVisible();
      await host
        .getByRole("button", { name: "Automatic", exact: true })
        .click();
      await host
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();
      for (const page of pages) {
        await page
          .getByRole("button", { name: "To the Voyage!", exact: true })
          .click();
        await expect(page.getByTestId("sailor-card")).toHaveCount(11);
      }
    });
    expect(errors).toEqual([]);
  } finally {
    delayCabinUpdates = false;
    await Promise.all(contexts.map((context) => context.close()));
  }
});
