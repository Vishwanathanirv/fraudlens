import { expect, test } from "@playwright/test";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("the audit summary copies as Markdown a risk lead can paste, with the run's own numbers", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  await page.locator("#overview").getByRole("button", { name: "Copy the audit summary (Markdown)" }).click();
  await expect(page.locator("#overview")).toContainText("Copied");
  const md = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  expect(md).toMatch(/^# FraudLens audit summary\n/);
  for (const h of ["## Scope", "## Policy", "## Comparison", "## Checks", "## Assumptions"]) expect(md).toContain(h);
  expect(md).toContain("| | No screening | This policy |");
  expect(md).toContain("56,962 payments");
  expect(md).toMatch(/\| Total cost \| EUR [\d,]+ \| EUR [\d,]+ \|/);
  expect(md).toMatch(/Score drift, earlier half against later: (steady|moving|shifted)/);
  expect(md).not.toMatch(/https?:|@/);
  // the headline on screen is in rupees; the report states its own currency and says which
  expect(md).toContain("in EUR");
});

test("the summary names the old policy and the payments left out once the switch is on", async ({ page }) => {
  await page.goto("/");
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.locator("#data").getByRole("button", { name: "Blocked labels" }).click();
  await expect(page.locator("header")).toContainText("3,000 payments");
  await page.locator("#overview").getByRole("button", { name: "leave them out" }).click();
  await page.locator("#overview").getByRole("button", { name: "Copy the audit summary (Markdown)" }).click();
  const md = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  expect(md).toMatch(/\| \| No screening \| The file's own decisions \| This policy \|/);
  expect(md).toMatch(/\d+ payments the old policy blocked were left out/);
  expect(md).toContain("INR");
});

test("calibration plots predicted against seen, and leaving blocked payments out moves it towards the diagonal", async ({ page }) => {
  await page.goto("/");
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.locator("#data").getByRole("button", { name: "Blocked labels" }).click();
  await expect(page.locator("header")).toContainText("3,000 payments");
  const cal = page.locator("#calibration");
  await cal.scrollIntoViewIfNeeded();
  await expect(cal.getByRole("img", { name: /Predicted fraud rate against fraud rate seen/ })).toBeVisible();
  const read = async () => {
    const t = await cal.innerText();
    return { ece: Number(/Expected calibration error ([\d.]+)/.exec(t)![1]), brier: Number(/Brier score ([\d.]+)/.exec(t)![1]) };
  };
  const before = await read();
  await page.locator("#overview").getByRole("button", { name: "leave them out" }).click();
  await cal.scrollIntoViewIfNeeded();
  const after = await read();
  expect(after.ece).toBeLessThan(before.ece);
  expect(after.brier).toBeLessThan(before.brier);
});
