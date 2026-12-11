import { expect, test } from "@playwright/test";

test("an injected attack is scored, tallied and clustered", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Start the stream" }).click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Card-testing botnet" }).click();
  await expect(live.getByText(/\d+ payments added/)).toBeVisible();
  const table = live.locator("table").filter({ hasText: "Got through" });
  await expect(table.getByRole("row", { name: /Card-testing botnet/ })).toBeVisible({ timeout: 30_000 });
  await expect(live.getByText("Incidents, by what the model blamed")).toBeVisible({ timeout: 30_000 });
  await expect(live.getByText(/Rings, last six hours/)).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test("a flagged payment can be probed for evasions without recording anything", async ({ page }) => {
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Start the stream" }).click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Card-testing botnet" }).click();
  await live.getByRole("tab", { name: "Flagged" }).click();
  await live.locator("tbody tr").first().click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Probe for evasions" }).click();
  // Probing 132 variants is synchronous; under a loaded machine the result can take a while to paint.
  await expect(live.getByText(/\d+ variants tried, \d+ pass/)).toBeVisible({ timeout: 30_000 });
  await expect(live.getByText("Nothing is recorded.")).toBeVisible({ timeout: 30_000 });
});

test("the live section does not scroll a phone sideways, attacks included", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Start the stream" }).click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Smurfing ring" }).click();
  await expect(live.locator("table").filter({ hasText: "Got through" })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.close();
});

test("a probe result stays on screen while the stream keeps running and no row is picked", async ({ page }) => {
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Start the stream" }).click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Card-testing botnet" }).click();
  await live.getByRole("tab", { name: "Flagged" }).click();
  // No row is clicked: the panel follows the newest payment, which changes every few hundred milliseconds.
  await live.getByRole("button", { name: "Probe for evasions" }).click({ timeout: 30_000 });
  await expect(live.getByText(/\d+ variants tried, \d+ pass/)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2000);
  await expect(live.getByText(/\d+ variants tried, \d+ pass/)).toBeVisible();
});
