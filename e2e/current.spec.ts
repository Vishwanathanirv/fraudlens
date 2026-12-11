import { expect, test, type Page } from "@playwright/test";

/** 120 simulated payments: a score, a fraud label, and the decision the old policy made. Blocked payments carry no fraud label of their own: they never completed. */
function file() {
  const rows = ["id,time,amount,score,is_fraud,decision"];
  for (let i = 0; i < 120; i++) {
    const hi = i % 10 === 0;
    const score = hi ? 0.9 : 0.05 + (i % 7) * 0.05;
    const fraud = hi || i % 23 === 0 ? 1 : 0;
    const decision = hi ? "Declined" : score > 0.25 ? "Manual review" : "Approved";
    rows.push(`p${i},2026-11-02T${String(8 + Math.floor(i / 12)).padStart(2, "0")}:${String((i % 12) * 5).padStart(2, "0")}:00Z,${100 + i * 13},${score},${fraud},${decision}`);
  }
  return { name: "history.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}

const open = async (page: Page) => {
  await page.goto("/");
  await page.getByLabel("Your transactions file").setInputFiles(file());
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator("header")).toContainText("history.csv");
};

test("the file's own decisions become the baseline, priced like the recommendation", async ({ page }) => {
  await open(page);
  const top = page.locator("#overview");
  await expect(top.getByText(/Your current policy, the file's own decisions \(12 blocked, \d+ to review\)/)).toBeVisible();
  await expect(top.getByText(/The policy below costs/)).toBeVisible();
  await expect(top.getByText(/\d.*(less|more)\.|about the same/).first()).toBeVisible();
});

test("leaving out what the old policy blocked removes those payments everywhere, and says so", async ({ page }) => {
  await open(page);
  const top = page.locator("#overview");
  await expect(top.getByText(/12 payments in your file were blocked/)).toBeVisible();
  await expect(page.locator("header")).toContainText("120 payments");
  await top.getByRole("button", { name: "leave them out" }).click();
  await expect(top.getByText(/12 payments your file blocked are left out/)).toBeVisible();
  await expect(page.locator("header")).toContainText("108 payments");
  await expect(page).toHaveURL(/cn=1/);
  await top.getByRole("button", { name: "Put them back" }).click();
  await expect(page.locator("header")).toContainText("120 payments");
  await expect(page).not.toHaveURL(/cn=1/);
});

test("typed-in lines are a baseline too, and travel in the link", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText(/of ₹[\d,]+ fraud/);
  await page.locator("#overview").getByRole("button", { name: "Compare with the policy you run today" }).click();
  await expect(page.locator("#overview").getByText(/Your current policy, block at/)).toBeVisible();
  await expect(page).toHaveURL(/cb=[\d.]+&cr=[\d.]+/);
  await page.locator("#overview").getByRole("button", { name: "Lower: current review line" }).click();
  await page.reload();
  await expect(page.locator("#overview").getByText(/Your current policy, block at/)).toBeVisible();
});
