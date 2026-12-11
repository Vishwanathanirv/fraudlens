import { expect, test } from "@playwright/test";

test("the audit contrasts random and out-of-time evaluation", async ({ page }) => {
  await page.goto("/");
  const rigor = page.locator("#rigor");
  await rigor.scrollIntoViewIfNeeded();
  await expect(rigor.locator("tbody tr")).toHaveCount(6, { timeout: 20_000 });
  await expect(rigor.getByText(/Random split reads/)).toBeVisible();
  await expect(rigor.getByText(/Simulated INR card traffic/)).toBeVisible();
});

test("drift gauges wait for enough payments, then read the stream against training", async ({ page }) => {
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await expect(live.getByText(/Needs 200 payments/)).toBeVisible({ timeout: 30_000 });
  await live.getByRole("button", { name: "Start the stream" }).click();
  const more = live.getByRole("button", { name: "More: payments per second" });
  while (await more.isEnabled()) await more.click();
  await expect(live.getByText(/Drift, last \d+ payments against training/)).toBeVisible({ timeout: 40_000 });
});
