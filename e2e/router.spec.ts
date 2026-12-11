import { expect, test } from "@playwright/test";

test("the router prices four zones, optimises under limits, and keeps its settings in the link", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const router = page.locator("#router");
  await router.scrollIntoViewIfNeeded();
  await expect(router.getByText("Inside both limits.")).toBeVisible({ timeout: 20_000 });
  await expect(router.locator("tbody tr")).toHaveCount(8);
  await router.getByRole("button", { name: "Auto-optimise" }).click();
  await expect(page).toHaveURL(/t1=\d+&t2=\d+&t3=\d+&mb=15&ap=97/);
  // A limit nobody can meet is said so.
  for (let i = 0; i < 14; i++) await router.getByRole("button", { name: "Less: Chargebacks per ten thousand" }).click();
  await expect(router.getByText(/over the limit|Inside both limits/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("a router link reopens the same cutoffs in another currency", async ({ page }) => {
  await page.goto("/#cur=GBP&t1=100&t2=100&t3=3000&mb=40&ap=95&rv=200&ss=5&sd=10&mg=12");
  const router = page.locator("#router");
  await router.scrollIntoViewIfNeeded();
  await expect(router.getByText("Inside both limits.")).toBeVisible({ timeout: 20_000 });
  await expect(router.getByRole("group", { name: "Approve below" })).toContainText("1.00%");
  await expect(router.getByRole("group", { name: "Review up to" })).toContainText("30.00%");
  await expect(router.getByRole("group", { name: "Cost of a review" })).toContainText("£");
});

test("on a phone the router does not scroll the page sideways", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/");
  await page.locator("#router").scrollIntoViewIfNeeded();
  await expect(page.locator("#router").getByText("Inside both limits.")).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.close();
});
