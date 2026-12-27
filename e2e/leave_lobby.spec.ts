import { completeIdentifyPage } from "./helpers";
import { expect, type Page, test } from "./test";

/** Opens the app as a named player and lists the rooms their phone joins. */
async function openPhone(page: Page, name: string) {
  const rooms: string[] = [];
  page.on("websocket", (socket) => {
    const room = socket.url().match(/\/parties\/main\/([^/?]+)/)?.[1];
    if (room) rooms.push(room);
  });
  await page.addInitScript((playerName) => {
    localStorage.setItem("kraken_player_name", playerName);
    localStorage.setItem(
      "kraken_player_photo",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    );
  }, name);
  await page.goto("/en");
  return rooms;
}

async function createVoyage(page: Page) {
  await page.getByRole("link", { name: "Create Voyage" }).click();
  await completeIdentifyPage(page);
  await expect(page.getByText("Crew Manifest (1)")).toBeVisible();
  const code = await page.evaluate(() =>
    localStorage.getItem("kraken_lobby_code"),
  );
  return code as string;
}

async function join(page: Page, code: string) {
  await page.getByRole("link", { name: "Join Crew" }).click();
  await page.getByPlaceholder("XP7K9L").fill(code);
  await completeIdentifyPage(page);
}

test("a phone that leaves connects to no other room, and can rejoin", async ({
  browser,
}) => {
  const hostPage = await (await browser.newContext()).newPage();
  const guestPage = await (await browser.newContext()).newPage();
  await openPhone(hostPage, "Host");
  const rooms = await openPhone(guestPage, "Guest");
  const first = await createVoyage(hostPage);

  await join(guestPage, first);
  await expect(hostPage.getByText("Crew Manifest (2)")).toBeVisible();
  await guestPage.getByRole("button", { name: "Abandon Ship" }).click();
  await expect(hostPage.getByText("Crew Manifest (1)")).toBeVisible();

  // Back into the same room, then on to one of their own.
  await join(guestPage, first);
  await expect(guestPage.getByText("Crew Manifest (2)")).toBeVisible();
  await guestPage.getByRole("button", { name: "Abandon Ship" }).click();
  await expect(hostPage.getByText("Crew Manifest (1)")).toBeVisible();
  const second = await createVoyage(guestPage);

  // After each leave the phone looks once more whether its seat is gone.
  expect(rooms).toEqual([first, first, first, first, second]);
});

test("a refused join connects to no other room", async ({ page }) => {
  const rooms = await openPhone(page, "Lost Sailor");
  await join(page, "NOROOM");
  await expect(page.getByText("Lobby not found.")).toBeVisible();
  // Nothing marks the end of a connection that must not come.
  await page.waitForTimeout(500);
  expect(rooms).toEqual(["NOROOM"]);
});
