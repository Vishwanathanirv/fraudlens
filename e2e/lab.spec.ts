import { expect, test } from "@playwright/test";

test("the simulated sections sit after the sections that use your file, under a plain label", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  const order = await page.evaluate(() => [...document.querySelectorAll("main section[id], main #lab")].map((e) => e.id));
  const at = (id: string) => order.indexOf(id);
  for (const real of ["thresholds", "staffing", "cases", "rules", "labels", "disputes", "data", "method"]) expect(at(real), real).toBeGreaterThanOrEqual(0);
  for (const sim of ["router", "rigor", "desk", "live"]) expect(at(sim), sim).toBeGreaterThan(at("lab"));
  expect(at("lab")).toBeGreaterThan(at("method"));
  await expect(page.locator("#lab")).toContainText("Your file is not used here");
  await expect(page.getByRole("navigation", { name: "Sections" })).toContainText("Lab, simulated");
});

test("cases compares queue orders on the file's own labels", async ({ page }) => {
  await page.goto("/");
  const cases = page.locator("#cases");
  await cases.scrollIntoViewIfNeeded();
  await expect(cases.getByText(/The policy sends/)).toBeVisible();
  await expect(cases.locator("table").first().locator("tbody tr")).toHaveCount(4);
  await expect(cases.getByText("Score × amount")).toBeVisible();
  await expect(cases.getByText(/Measured on this file's own labels/)).toBeVisible();
});

test("an own file with scores that are not probabilities leaves out score × amount", async ({ page }) => {
  await page.goto("/");
  const rows = ["id,time,amount,score,is_fraud"];
  for (let i = 0; i < 80; i++) rows.push(`t${i},2026-11-02T${String(8 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}:00Z,${50 + i * 7},${i % 9 === 0 ? 880 : 100 + (i % 40) * 9},${i % 9 === 0 ? 1 : 0}`);
  await page.getByLabel("Your transactions file").setInputFiles({ name: "q.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("q.csv");
  const cases = page.locator("#cases");
  await cases.scrollIntoViewIfNeeded();
  if (await cases.getByText(/The policy sends/).count()) {
    await expect(cases.getByText("Score × amount")).toHaveCount(0);
    await expect(cases.getByText("Arrival")).toBeVisible();
  }
});
