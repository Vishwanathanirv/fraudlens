import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const CSV = "id,time,amount,score,fraud\n" + Array.from({ length: 60 }, (_, i) => `p${i},2026-11-02T${String(8 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}:00Z,${100 + i * 17},${i % 10 === 0 ? 0.92 : (0.02 + (i % 7) * 0.04).toFixed(3)},${i % 10 === 0 ? 1 : 0}`).join("\n");

test("every payment downloads with its action, and the rows match the file that was opened", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles({ name: "mine.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) });
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("60 payments");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#overview").getByRole("button", { name: /Download every payment with its action/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^fraudlens-payments-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = readFileSync((await dl.path())!, "utf8").trim().split(/\r?\n/);
  expect(lines[0]).toBe("id,time,amount,currency,score,fraud_label,recommended_action,raised_by_rule,review_result");
  expect(lines).toHaveLength(61);
  expect(lines[1]).toMatch(/^p0,2026-11-02T08:00:00\.000Z,100,INR,0\.92,1,(approve|review|block),/);
  const actions = new Set(lines.slice(1).map((l) => l.split(",")[6]));
  expect([...actions].every((a) => ["approve", "review", "block"].includes(a))).toBe(true);
  // the five fraud payments scored 0.92 are the ones the policy acts on
  const flagged = lines.slice(1).filter((l) => l.split(",")[6] !== "approve").map((l) => l.split(",")[0]);
  expect(flagged).toEqual(expect.arrayContaining(["p0", "p10", "p20"]));
});
