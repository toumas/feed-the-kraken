import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { completeIdentifyPage, withRoleRevealed } from "./helpers";

const TEST_PHOTO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const INVALID_ROLE_COUNTS =
  "Role counts must be nonnegative, include exactly one Cult Leader, and total the number of players.";

type TestPlayer = {
  context: BrowserContext;
  page: Page;
};

type RoleCounts = {
  sailor: number;
  pirate: number;
  cultLeader: number;
  cultist: number;
};

async function openProfiledPage(
  browser: Browser,
  name: string,
): Promise<TestPlayer> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(
    ({ playerName, photo }) => {
      localStorage.setItem("kraken_player_name", playerName);
      localStorage.setItem("kraken_player_photo", photo);
    },
    { playerName: name, photo: TEST_PHOTO },
  );
  return { context, page };
}

async function createLobby(page: Page): Promise<string> {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Create Voyage", exact: true })
    .click();
  await completeIdentifyPage(page);
  await expect(page).toHaveURL(/\/lobby/);
  await expect(
    page.getByText("Crew Manifest (1)", { exact: true }),
  ).toBeVisible();

  return await page.locator("p.font-mono").innerText();
}

async function joinLobby(page: Page, code: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Join Crew", exact: true }).click();
  await page.getByPlaceholder("XP7K9L").fill(code);
  await expect(page).toHaveURL(/\/identify\?next=join/);
  await completeIdentifyPage(page);
  await expect(page).toHaveURL(/\/lobby/);
}

async function addBots(
  page: Page,
  currentPlayerCount: number,
  targetPlayerCount: number,
): Promise<void> {
  for (
    let playerCount = currentPlayerCount + 1;
    playerCount <= targetPlayerCount;
    playerCount += 1
  ) {
    await page.getByRole("button", { name: "Debug Bot", exact: true }).click();
    await expect(
      page.getByText(`Crew Manifest (${playerCount})`, { exact: true }),
    ).toBeVisible();
  }
}

async function setRoleCounts(
  page: Page,
  counts: RoleCounts,
  playerCount: number,
): Promise<void> {
  const updateCount = async (label: string, value: number) => {
    const input = page.getByLabel(label, { exact: true });
    const [sailor, pirate, cultist] = await Promise.all([
      page.getByLabel("Sailor", { exact: true }).inputValue(),
      page.getByLabel("Pirate", { exact: true }).inputValue(),
      page.getByLabel("Cultist", { exact: true }).inputValue(),
    ]).then((values) => values.map(Number));
    const currentValue = Number(await input.inputValue());

    if (currentValue === value) return;

    const currentTotal = sailor + pirate + 1 + cultist;
    const nextTotal = currentTotal + value - currentValue;
    await input.fill(String(value));
    await expect(
      page.getByText(`${nextTotal}/${playerCount}`, { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(input).toHaveValue(String(value));
  };

  await updateCount("Sailor", counts.sailor);
  await updateCount("Pirate", counts.pirate);
  await updateCount("Cultist", counts.cultist);

  await expect(
    page.getByText(`${playerCount}/${playerCount}`, { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByLabel("Sailor", { exact: true })).toHaveValue(
    String(counts.sailor),
  );
  await expect(page.getByLabel("Pirate", { exact: true })).toHaveValue(
    String(counts.pirate),
  );
  await expect(page.getByLabel("Cultist", { exact: true })).toHaveValue(
    String(counts.cultist),
  );
  await expect(page.getByLabel("Cult Leader", { exact: true })).toHaveValue(
    String(counts.cultLeader),
  );
}

async function closePlayers(players: TestPlayer[]): Promise<void> {
  await Promise.all(players.map(({ context }) => context.close()));
}

test.describe("Role count configuration", () => {
  test("host editing, read-only synchronization, scaling, invalid totals, and reset", async ({
    browser,
  }) => {
    test.setTimeout(180000);

    const host = await openProfiledPage(browser, "Role Count Host");
    const viewer = await openProfiledPage(browser, "Role Count Viewer");
    const players = [host, viewer];

    try {
      const code = await createLobby(host.page);
      await joinLobby(viewer.page, code);
      await expect(
        host.page.getByText("Crew Manifest (2)", { exact: true }),
      ).toBeVisible();

      await expect(
        host.page.getByLabel("Pirate", { exact: true }),
      ).toBeEnabled();
      await expect(
        host.page.getByLabel("Cult Leader", { exact: true }),
      ).toBeDisabled();
      await expect(
        viewer.page.getByLabel("Pirate", { exact: true }),
      ).toBeDisabled();
      await expect(
        viewer.page.getByText(
          "The host is configuring the role counts for this voyage.",
          { exact: true },
        ),
      ).toBeVisible();

      await addBots(host.page, 2, 5);
      // Five players default to either 3/1 or 2/2 at random, so a Cultist
      // guarantees these counts differ from the default.
      await setRoleCounts(
        host.page,
        { sailor: 2, pirate: 1, cultLeader: 1, cultist: 1 },
        5,
      );
      await expect(
        host.page.getByRole("button", {
          name: "Reset to automatic defaults",
          exact: true,
        }),
      ).toBeVisible();

      // The customized configuration preserves Pirates/Cultists and adds the
      // eight new players as Sailors, allowing the lobby to reach 13 players.
      await addBots(host.page, 5, 13);
      await expect(host.page.getByLabel("Sailor", { exact: true })).toHaveValue(
        "10",
      );
      await expect(host.page.getByLabel("Pirate", { exact: true })).toHaveValue(
        "1",
      );
      await expect(
        host.page.getByLabel("Cult Leader", { exact: true }),
      ).toHaveValue("1");
      await expect(
        host.page.getByLabel("Cultist", { exact: true }),
      ).toHaveValue("1");
      await expect(host.page.getByText("13/13", { exact: true })).toBeVisible();

      await host.page.getByLabel("Pirate", { exact: true }).fill("3");
      await expect(
        host.page.getByText(INVALID_ROLE_COUNTS, { exact: true }).first(),
      ).toBeVisible();
      await host.page
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();
      await expect(
        host.page.getByText(INVALID_ROLE_COUNTS, { exact: true }),
      ).toHaveCount(2);

      await host.page
        .getByRole("button", {
          name: "Reset to automatic defaults",
          exact: true,
        })
        .click();
      await expect(host.page.getByLabel("Sailor", { exact: true })).toHaveValue(
        "6",
      );
      await expect(host.page.getByLabel("Pirate", { exact: true })).toHaveValue(
        "5",
      );
      await expect(
        host.page.getByLabel("Cult Leader", { exact: true }),
      ).toHaveValue("1");
      await expect(
        host.page.getByLabel("Cultist", { exact: true }),
      ).toHaveValue("1");
      await expect(host.page.getByText("13/13", { exact: true })).toBeVisible();
      await expect(
        host.page.getByRole("button", {
          name: "Reset to automatic defaults",
          exact: true,
        }),
      ).toBeHidden();
    } finally {
      await closePlayers(players);
    }
  });

  test("custom counts drive automatic role assignment", async ({ browser }) => {
    test.setTimeout(180000);

    const host = await openProfiledPage(browser, "Automatic Role Host");
    const players = [host];

    try {
      const code = await createLobby(host.page);

      for (let index = 1; index <= 4; index += 1) {
        const player = await openProfiledPage(
          browser,
          `Automatic Player ${index}`,
        );
        players.push(player);
        await joinLobby(player.page, code);
      }

      await expect(
        host.page.getByText("Crew Manifest (5)", { exact: true }),
      ).toBeVisible();
      await setRoleCounts(
        host.page,
        { sailor: 2, pirate: 1, cultLeader: 1, cultist: 1 },
        5,
      );
      await host.page
        .getByRole("button", { name: "Automatic", exact: true })
        .click();
      await host.page
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();

      const allPages = players.map(({ page }) => page);
      await Promise.all(
        allPages.map((page) =>
          expect(page).toHaveURL(/\/game/, { timeout: 15000 }),
        ),
      );

      for (const page of allPages) {
        await expect(page.getByText("First Captain Appointed!")).toBeVisible({
          timeout: 15000,
        });
        await page
          .getByRole("button", { name: /to the voyage|matkaan/i })
          .click();
        await expect(page.getByText("First Captain Appointed!")).toBeHidden();
      }

      const roles: Array<string | null> = [];
      for (const page of allPages) {
        const role = await withRoleRevealed(page, async () =>
          page.locator("h2.text-4xl").innerText(),
        );
        roles.push(role);
      }

      expect(roles.filter((role) => role === "Sailor")).toHaveLength(2);
      expect(roles.filter((role) => role === "Pirate")).toHaveLength(1);
      expect(roles.filter((role) => role === "Cult Leader")).toHaveLength(1);
      expect(roles.filter((role) => role === "Cultist")).toHaveLength(1);
    } finally {
      await closePlayers(players);
    }
  });

  test("custom counts determine the manual role pool", async ({ browser }) => {
    test.setTimeout(120000);

    const host = await openProfiledPage(browser, "Manual Role Host");

    try {
      await createLobby(host.page);
      await addBots(host.page, 1, 5);
      await host.page
        .getByRole("button", { name: "Manual", exact: true })
        .click();
      await setRoleCounts(
        host.page,
        { sailor: 1, pirate: 3, cultLeader: 1, cultist: 0 },
        5,
      );
      await host.page
        .getByRole("button", { name: "Start Voyage", exact: true })
        .click();

      await expect(
        host.page.getByRole("heading", {
          name: "Choose Your Role",
          level: 1,
          exact: true,
        }),
      ).toBeVisible({ timeout: 15000 });
      await expect(
        host.page.getByRole("button", { name: /^Sailor/ }),
      ).toBeVisible();
      await expect(
        host.page.getByRole("button", { name: /^Pirate/ }),
      ).toBeVisible();
      await expect(
        host.page.getByRole("button", { name: /^Cult Leader/ }),
      ).toBeVisible();
      await expect(
        host.page.getByRole("button", { name: /^Cultist/ }),
      ).toHaveCount(0);
    } finally {
      await host.context.close();
    }
  });
});
