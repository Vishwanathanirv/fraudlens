import { expect, test } from "@playwright/test";

test("drift shows the score's ranking quality window by window, with intervals", async ({ page }) => {
  await page.goto("/");
  const drift = page.locator("#drift");
  await drift.scrollIntoViewIfNeeded();
  const rows = drift.locator("table").last().locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(2);
  await expect(drift.getByText(/ranks fraud/)).toBeVisible();
  const text = await drift.locator("table").last().innerText();
  // every row carries a ranking quality between 0 and 1 and an interval around it
  for (const r of text.split("\n").filter((l) => /0\.\d{3}/.test(l))) expect(r).toMatch(/0\.\d{3}\s+0\.\d{3}\s*[–-]\s*[01]\.\d{3}/);
});
