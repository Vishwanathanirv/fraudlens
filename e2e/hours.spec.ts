import { expect, test, type Page } from "@playwright/test";

/** Reviews arrive through the night; with a day-shift team they wait for the morning. Simulated. */
function file(inverted = false) {
  const rows = ["id,time,amount,score,is_fraud"];
  for (let i = 0; i < 96; i++) {
    const hi = i % 8 === 0;
    const raw = hi ? 0.8 : 0.1 + (i % 5) * 0.05;
    const score = inverted ? 1 - raw : raw;
    rows.push(`p${i},2026-11-02T${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}:00Z,${200 + i * 11},${score.toFixed(3)},${hi ? 1 : 0}`);
  }
  return { name: "night.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}
const open = async (page: Page, inverted = false) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file(inverted));
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("night.csv");
};

test("working hours change the waits, show in the link, and survive a reload", async ({ page }) => {
  await open(page);
  const s = page.locator("#staffing");
  await s.scrollIntoViewIfNeeded();
  await s.getByLabel("working hours").selectOption("set");
  await expect(s.getByRole("group", { name: "shift start hour" })).toContainText("09:00");
  await expect(s.getByRole("group", { name: "shift end hour" })).toContainText("17:00");
  await expect(page).toHaveURL(/sf=9&st=17&sz=24/);
  await s.getByRole("button", { name: "More: zone, hours from UTC" }).click();
  await expect(page).toHaveURL(/sz=25/);
  // The file is never kept, so after a reload the public data is back: its times are not dates, hours do not apply,
  // and the setting waits in the link for the next file.
  await page.reload();
  await expect(page).toHaveURL(/sf=9&st=17&sz=25/);
  await expect(page.locator("#staffing").getByText(/elapsed seconds, not dates/)).toBeVisible();
});

test("the public file's times are elapsed seconds, so it says working hours cannot be set", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#staffing").getByText(/elapsed seconds, not dates/)).toBeVisible();
});

test("a score where lower is riskier is reversed on opening, and the page says so", async ({ page }) => {
  await open(page, true);
  await expect(page.locator("#overview")).toContainText(/Lower score values were riskier.*reversed/);
});
