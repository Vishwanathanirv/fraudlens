import { expect, test } from "@playwright/test";

/** 240 simulated payments across two days, in the morning and the small hours. */
function file() {
  const rows = ["id,time,amount,score,is_fraud"];
  for (let i = 0; i < 240; i++) {
    const day = i < 120 ? "2026-11-02" : "2026-11-07"; // a Monday and a Saturday
    const h = (i * 7) % 24;
    const fraud = i % 12 === 0 ? 1 : 0;
    rows.push(`p${i},${day}T${String(h).padStart(2, "0")}:${String((i * 13) % 60).padStart(2, "0")}:00Z,${100 + ((i * 37) % 900) * 5},${fraud ? 0.6 + (i % 5) * 0.07 : 0.02 + (i % 9) * 0.03},${fraud}`);
  }
  return { name: "slices.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}

test("quartiles give four balanced groups, each with money saved and a decline rate", async ({ page }) => {
  await page.goto("/");
  const s = page.locator("#segments");
  await s.scrollIntoViewIfNeeded();
  await s.getByRole("tab", { name: "Amount quartile" }).click();
  await expect(s.locator("tbody tr")).toHaveCount(4);
  await expect(s.getByRole("columnheader", { name: "Saved" })).toBeVisible();
  await expect(s.getByRole("columnheader", { name: "Genuine declined" })).toBeVisible();
  const counts = (await s.locator("tbody tr td:nth-child(2)").allInnerTexts()).map((t) => Number(t.replace(/,/g, "")));
  // Many payments share one amount and stay together, so the groups are close, not identical.
  expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(56962 * 0.03);
  expect(counts.reduce((a, b) => a + b, 0)).toBe(56962);
});

test("the lift chart says how much fraud the top tenth of scores holds", async ({ page }) => {
  await page.goto("/");
  const s = page.locator("#segments");
  await s.scrollIntoViewIfNeeded();
  await expect(s.getByText(/The top tenth of scores holds \d+% of the fraud/)).toBeVisible();
  await expect(s.getByText(/times\s+what picking at random would find/)).toBeVisible();
  await expect(s.getByRole("img", { name: /Share of fraud found against share of payments/ })).toBeVisible();
});

test("weekday and team-hours slices appear for a file with real dates, and the hours come from Staffing", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file());
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("240 payments");
  const s = page.locator("#segments");
  await s.scrollIntoViewIfNeeded();
  await expect(s.getByRole("tab", { name: "Team hours" })).toHaveCount(0);
  await s.getByRole("tab", { name: "Weekday" }).click();
  await expect(s.locator("tbody tr")).toHaveCount(2);
  await expect(s.locator("tbody tr").first()).toContainText("Weekdays");
  await expect(s.locator("tbody tr").first().locator("td").nth(1)).toHaveText("120");
  await page.locator("#staffing").getByLabel("working hours").selectOption("set");
  await s.scrollIntoViewIfNeeded();
  await s.getByRole("tab", { name: "Team hours" }).click();
  await expect(s.locator("tbody tr")).toHaveCount(2);
  const [on, off] = (await s.locator("tbody tr td:nth-child(2)").allInnerTexts()).map(Number);
  expect(on + off).toBe(240);
  expect(on).toBeGreaterThan(0);
  expect(off).toBeGreaterThan(0);
});

test("the regret matrix prices all four outcomes and the two moves of the block line", async ({ page }) => {
  await page.goto("/");
  const r = page.locator("#regret");
  await r.scrollIntoViewIfNeeded();
  for (const t of ["Fraud stopped", "Fraud let through", "Genuine customers stopped", "Genuine customers passed"]) await expect(r.getByText(t, { exact: true })).toBeVisible();
  await expect(r.getByText(/If the block line moved by/)).toBeVisible();
  const moves = r.locator("li");
  await expect(moves).toHaveCount(2);
  await expect(moves.first()).toContainText("Lower, blocking more");
  await expect(moves.last()).toContainText("Higher, blocking less");
  await expect(moves.first()).toContainText(/overall|About the same/);
});
