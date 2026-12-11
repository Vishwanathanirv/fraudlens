import { expect, test } from "@playwright/test";

const cell = (page: import("@playwright/test").Page, label: string, col: number) => page.locator("#compare tbody tr", { hasText: label }).locator("td").nth(col);

test("with nothing pinned it offers to pin and shows no table", async ({ page }) => {
  await page.goto("/");
  const c = page.locator("#compare");
  await c.scrollIntoViewIfNeeded();
  await expect(c.getByRole("button", { name: "Pin the current policy as A" })).toBeVisible();
  await expect(c.locator("table")).toHaveCount(0);
});

test("pinned, then moved: the table says what changed and the difference is B minus A", async ({ page }) => {
  await page.goto("/");
  await page.locator("#thresholds").scrollIntoViewIfNeeded();
  await page.locator("#compare").getByRole("button", { name: "Pin the current policy as A" }).click();
  await expect(page.locator("#compare")).toContainText("Nothing has changed since A was pinned.");
  for (let i = 0; i < 3; i++) await page.locator("#thresholds").getByRole("button", { name: "Lower: review line" }).click();
  const c = page.locator("#compare");
  await c.scrollIntoViewIfNeeded();
  await expect(c).toContainText(/Changed since A: review line/);
  // Sent to review rises when the review line falls; A and B read from copies, so A is unmoved.
  const num = async (loc: import("@playwright/test").Locator) => Number((await loc.innerText()).replace(/[^0-9]/g, ""));
  const a = await num(cell(page, "Sent to review", 1));
  const b = await num(cell(page, "Sent to review", 2));
  const dlt = await cell(page, "Sent to review", 3).innerText();
  expect(b).toBeGreaterThan(a);
  expect(dlt.startsWith("+")).toBe(true);
  expect(Number(dlt.replace(/[^0-9]/g, ""))).toBe(b - a);
});

test("restore puts the pinned policy back and the table reads no change", async ({ page }) => {
  await page.goto("/");
  await page.locator("#compare").getByRole("button", { name: "Pin the current policy as A" }).click();
  const line = page.locator("#thresholds").getByRole("group", { name: "review line" });
  const before = (await line.textContent())!.replace(/\s+/g, " ").trim();
  await page.locator("#thresholds").getByRole("button", { name: "Lower: review line" }).click();
  await page.locator("#thresholds").getByRole("button", { name: "Lower: review line" }).click();
  expect(((await line.textContent())!).replace(/\s+/g, " ").trim()).not.toBe(before);
  await page.locator("#compare").getByRole("button", { name: "Restore A" }).click();
  await expect(line).toHaveText(before);
  await expect(page.locator("#compare")).toContainText("Nothing has changed since A was pinned.");
  await expect(page.locator("#compare").getByRole("button", { name: "Restore A" })).toBeDisabled();
});

test("swap makes the current policy A and brings the old A back", async ({ page }) => {
  await page.goto("/");
  const line = page.locator("#thresholds").getByRole("group", { name: "review line" });
  const first = (await line.textContent())!.replace(/\s+/g, " ").trim();
  await page.locator("#compare").getByRole("button", { name: "Pin the current policy as A" }).click();
  await page.locator("#thresholds").getByRole("button", { name: "Lower: review line" }).click();
  await page.locator("#thresholds").getByRole("button", { name: "Lower: review line" }).click();
  const moved = (await line.textContent())!.replace(/\s+/g, " ").trim();
  await page.locator("#compare").getByRole("button", { name: "Swap A and current" }).click();
  await expect(line).toHaveText(first);
  // A is now the moved policy: restoring it returns there.
  await page.locator("#compare").getByRole("button", { name: "Restore A" }).click();
  await expect(line).toHaveText(moved);
});

test("opening another file drops the snapshot so numbers never cross files", async ({ page }) => {
  await page.goto("/");
  await page.locator("#compare").getByRole("button", { name: "Pin the current policy as A" }).click();
  await expect(page.locator("#compare table")).toBeVisible();
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.locator("#data").getByRole("button", { name: "Checkout" }).click();
  await expect(page.locator("header")).toContainText("Checkout sample (synthetic)");
  await page.locator("#compare").scrollIntoViewIfNeeded();
  await expect(page.locator("#compare table")).toHaveCount(0);
  await expect(page.locator("#compare").getByRole("button", { name: "Pin the current policy as A" })).toBeVisible();
});
