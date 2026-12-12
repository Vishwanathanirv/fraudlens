import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

test("one click plays a simulated card-testing surge with what was stopped and what got through", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Play a card-testing surge" }).click({ timeout: 30_000 });
  const strip = live.getByRole("status", { name: "Card-testing surge, so far" });
  await expect(strip).toContainText("Card-testing surge, simulated:", { timeout: 30_000 });
  await expect(strip).toContainText(/\d+ payments, \d+ flagged/);
  await expect(strip).toContainText(/got through\. Each payment scored in [\d.]+ µs/);
  expect(errors).toEqual([]);
});

test("the risk memo saves as one self-contained page with no links and the stated currency", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save the one-page risk memo (HTML)" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^fraudlens-risk-memo-\d{4}-\d{2}-\d{2}\.html$/);
  const html = readFileSync((await dl.path())!, "utf8");
  expect(html).toContain("<title>Risk memo</title>");
  expect(html).toContain("What the policy gets right and wrong");
  expect(html).toMatch(/Visa VAMP|too little to work out the programs/);
  expect(html).not.toMatch(/https?:\/\//);
  expect(html).not.toMatch(/<script/);
});
