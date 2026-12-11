import { expect, test } from "@playwright/test";

// Six made-up payments, exactly as Excel writes a sheet to CSV: slash dates, no seconds, no zone.
const CSV = "id,time,amount,score,fraud\na1,11/2/2026 9:14,1250,0.05,0\na2,11/2/2026 9:20,899.5,0.12,0\na3,11/2/2026 10:02,15400,0.91,1\na4,11/2/2026 11:45,320,0.08,0\na5,11/2/2026 12:30,7800.25,0.77,1\na6,11/2/2026 14:05,450,0.03,0\n";
const file = { name: "Book 1(Sheet1).csv", mimeType: "text/csv", buffer: Buffer.from(CSV) };

test("a CSV saved from Excel opens, and the page says how it read the dates", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file);
  await expect(page.getByLabel("Order of day and month in slash dates")).toHaveValue("auto");
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("Book 1(Sheet1).csv");
  await expect(page.locator("header")).toContainText("6 payments");
  await expect(page.locator("#overview")).toContainText("11/2/2026 9:14 could be 2 Nov 2026 or 11 Feb 2026; they were read month first");
  await expect(page.locator("#overview")).not.toContainText("unreadable rows");
});

test("choosing day first reads the same file as February, with no warning", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file);
  await page.getByLabel("Order of day and month in slash dates").selectOption("dmy");
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("6 payments");
  await expect(page.locator("#overview")).not.toContainText("could be 2 Nov 2026");
});
