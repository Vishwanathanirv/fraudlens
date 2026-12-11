import { expect, test } from "@playwright/test";

test("a synthetic file opens in one click, says it is synthetic, and makes no request", async ({ page }) => {
  const requests: string[] = [];
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  page.on("request", (r) => requests.push(r.url()));
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.locator("#data").getByRole("button", { name: "Blocked labels" }).click();
  await expect(page.locator("header")).toContainText("Blocked labels sample (synthetic)");
  await expect(page.locator("header")).toContainText("3,000 payments");
  await expect(page.locator("#overview")).toContainText("not real payments");
  // the file's own decision column gives a baseline, and its blocked payments offer the censor switch
  await expect(page.locator("#overview")).toContainText("Your current policy, the file's own decisions");
  await expect(page.locator("#overview").getByRole("button", { name: "leave them out" })).toBeVisible();
  expect(requests.filter((u) => /sample|\.csv|\.xlsx/i.test(u))).toEqual([]);
});

test("each of the three opens", async ({ page }) => {
  for (const [name, n] of [["Checkout", "3,000 payments"], ["Digital goods", "3,000 payments"]] as const) {
    await page.goto("/");
    await page.locator("#data").scrollIntoViewIfNeeded();
    await page.locator("#data").getByRole("button", { name }).click();
    await expect(page.locator("header")).toContainText(`${name} sample (synthetic)`);
    await expect(page.locator("header")).toContainText(n);
  }
});
