import { test as base } from "@playwright/test";

export {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
} from "@playwright/test";

/**
 * Closes every phone a test opened, also when the test fails. Playwright
 * closes only its own page fixture; other contexts would play on beside the
 * tests that follow, and slow them past their timeouts.
 */
export const test = base.extend<{ closePhones: undefined }>({
  closePhones: [
    async ({ browser }, use) => {
      await use(undefined);
      await Promise.all(browser.contexts().map((phone) => phone.close()));
    },
    { auto: true },
  ],
});
