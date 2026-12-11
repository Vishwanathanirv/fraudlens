import { expect, test, type Page } from "@playwright/test";

/** n simulated payments, about 60 bytes a row, deterministic. */
function file(n: number, name = "big.csv") {
  const out = ["id,time,amount,score,fraud"];
  const t0 = Date.UTC(2026, 0, 1);
  for (let i = 0; i < n; i++) {
    const f = i % 97 === 0 ? 1 : 0;
    out.push(`p${i},${new Date(t0 + i * 20000).toISOString()},${(5 + ((i * 37) % 900)).toFixed(2)},${(f ? 0.5 + ((i * 13) % 50) / 100 : ((i * 7) % 60) / 100).toFixed(3)},${f}`);
  }
  return { name, mimeType: "text/csv", buffer: Buffer.from(out.join("\n")) };
}
const open = async (page: Page) => {
  await page.goto("/");
  await page.locator("#data").scrollIntoViewIfNeeded();
};

test("a file past the hard row limit is refused before it is parsed, with what to do", async ({ page }) => {
  await open(page);
  const worker: string[] = [];
  page.on("worker", (w) => worker.push(w.url()));
  await page.getByLabel("Your transactions file").setInputFiles(file(560_000, "huge.csv"));
  await expect(page.getByRole("alert")).toContainText(/rows\. Over 500,000 is more than the browser can safely hold: sample it or split it/);
  await expect(page.getByRole("alert")).toContainText("about");
  expect(worker.filter((u) => /ingest/.test(u))).toEqual([]);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.locator("header")).toContainText("payments"); // the page is still the one it was
});

test("a large file shows a plain warning and a progress bar, then opens with every row counted", async ({ page }) => {
  await open(page);
  await page.getByLabel("Your transactions file").setInputFiles(file(160_000));
  await expect(page.getByRole("button", { name: "Analyse" })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole("status")).toContainText(/A large file .* 160,000 rows/);
  await expect(page.getByRole("status")).toContainText("Every total still counts every row");
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("160,000 payments", { timeout: 180_000 });
});

test("the progress bar moves and Cancel stops a read, leaving the page as it was", async ({ page }) => {
  await open(page);
  await page.getByLabel("Your transactions file").setInputFiles(file(480_000, "slow.csv"));
  const bar = page.getByRole("progressbar");
  await expect(bar).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Starting|Reading rows: [\d,]+ of [\d,]+/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Analyse" })).toHaveCount(0);
  await expect(page.getByText("Drop a CSV of scored, labelled transactions.")).toBeVisible();
  // And it works again afterwards.
  await page.getByLabel("Your transactions file").setInputFiles(file(300, "small.csv"));
  await expect(page.getByRole("button", { name: "Analyse" })).toBeVisible({ timeout: 30_000 });
});

test("on a large file the lower sections build as they are scrolled to, and the scatter says it is a sample", async ({ page }) => {
  await open(page);
  await page.getByLabel("Your transactions file").setInputFiles(file(160_000));
  await page.getByRole("button", { name: "Analyse" }).click({ timeout: 120_000 });
  await expect(page.locator("header")).toContainText("160,000 payments", { timeout: 180_000 });
  await expect(page.getByText(/one in \d+ of the approved payments/)).toBeVisible({ timeout: 60_000 });
  // A section far down the page has not been built yet; one near the top of the viewport's reach has.
  await expect(page.locator("#drift").getByText("Loads as you scroll to it.")).toBeVisible();
  const seg = page.locator("#segments");
  await seg.scrollIntoViewIfNeeded();
  await expect(seg.getByRole("tab", { name: "Amount quartile" })).toBeVisible({ timeout: 60_000 });
  await expect(seg.getByText("Loads as you scroll to it.")).toHaveCount(0);
  // Totals are exact whatever is drawn: the quartiles hold every payment.
  await seg.getByRole("tab", { name: "Amount quartile" }).click();
  const counts = (await seg.locator("tbody tr td:nth-child(2)").allInnerTexts()).map((t) => Number(t.replace(/,/g, "")));
  expect(counts.reduce((a, b) => a + b, 0)).toBe(160_000);
});

test("a small file is unchanged: no warning, no lazy sections, no sampling", async ({ page }) => {
  await open(page);
  await page.getByLabel("Your transactions file").setInputFiles(file(500));
  await page.getByRole("button", { name: "Analyse" }).click({ timeout: 30_000 });
  await expect(page.locator("header")).toContainText("500 payments");
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByText("Loads as you scroll to it.")).toHaveCount(0);
  await expect(page.getByText(/one in \d+ of the approved payments/)).toHaveCount(0);
});
