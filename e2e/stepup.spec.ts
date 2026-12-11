import { expect, test, type Page } from "@playwright/test";

/** 400 simulated payments in rupees or dollars: probabilities when \`prob\`, a 0 to 1000 scale otherwise. */
function file(prob: boolean) {
  const rows = ["id,time,amount,score,is_fraud"];
  for (let i = 0; i < 400; i++) {
    const fraud = i % 20 === 0 ? 1 : 0;
    const p = fraud ? 0.55 + (i % 7) * 0.06 : 0.02 + (i % 11) * 0.045;
    rows.push(`p${i},2026-11-02T${String(Math.floor(i / 24)).padStart(2, "0")}:${String((i % 24) * 2).padStart(2, "0")}:00Z,${300 + i * 9},${(prob ? p : p * 1000).toFixed(prob ? 3 : 1)},${fraud}`);
  }
  return { name: prob ? "probs.csv" : "scale.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}
const open = async (page: Page, prob: boolean) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file(prob));
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText(prob ? "probs.csv" : "scale.csv");
};

test("the public data prices a step-up zone in its own currency, with the assumptions stated", async ({ page }) => {
  await page.goto("/");
  const s = page.locator("#stepup");
  await s.scrollIntoViewIfNeeded();
  await expect(s.getByText("Ask before you decline.")).toBeVisible();
  await expect(s.getByRole("row", { name: /Approve everything/ })).toBeVisible();
  await expect(s.getByRole("row", { name: /Your two lines/ })).toBeVisible();
  await expect(s.getByText(/payments from this file/)).toBeVisible();
  await expect(s.getByText(/Assumed, not measured/)).toBeVisible();
});

test("a file with probabilities gets its own step-up pricing, and Auto-optimise finds a policy", async ({ page }) => {
  await open(page, true);
  const s = page.locator("#stepup");
  await s.scrollIntoViewIfNeeded();
  await expect(s.getByText(/400 payments from this file, 20 of them fraud/)).toBeVisible();
  await s.getByRole("button", { name: "Auto-optimise" }).click();
  await expect(s.getByRole("row", { name: /Yours/ })).toBeVisible();
  // the simulated router in the Lab keeps its own, separate numbers
  await page.locator("#router").scrollIntoViewIfNeeded();
  await expect(page.locator("#router")).toContainText("simulated", { timeout: 30_000 });
});

test("a file whose score is not a probability says why there is no step-up pricing", async ({ page }) => {
  await open(page, false);
  const s = page.locator("#stepup");
  await s.scrollIntoViewIfNeeded();
  await expect(s.getByText(/needs a score between 0 and 1/)).toBeVisible();
  await expect(s.getByRole("row", { name: /Approve everything/ })).toHaveCount(0);
});
