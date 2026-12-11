import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

test("the policy downloads as JSON that a rules engine can read back", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#overview").getByRole("button", { name: "Download the policy as JSON" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^fraudlens-policy-\d{4}-\d{2}-\d{2}\.json$/);
  const p = JSON.parse(readFileSync((await dl.path())!, "utf8"));
  expect(p.schema).toBe("fraudlens.policy/1");
  expect(p.decision).toBe("most_severe_of_score_band_and_matching_rules");
  expect(typeof p.score.block === "number" || p.score.block === null).toBe(true);
  expect(p.measured.on).toMatchObject({ kind: "public", matureOnly: false });
  expect(p.measured.on.payments).toBeGreaterThan(50_000);
  expect(p.measured.cost.total).toBeGreaterThan(0);
  expect(p.costs.currency).toBe("EUR");
  const text = JSON.stringify(p);
  expect(text).not.toMatch(/https?:|@/);
});
