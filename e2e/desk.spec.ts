import { expect, test } from "@playwright/test";

test("the desk ranks the queue, explains a case and replays its decision", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const desk = page.locator("#desk");
  await desk.scrollIntoViewIfNeeded();
  await expect(desk.getByText(/payments went to a person/)).toBeVisible({ timeout: 60_000 });
  await expect(desk.locator("table").first().locator("tbody tr")).toHaveCount(4);
  await expect(desk.getByText("What would have to differ")).toBeVisible();
  await desk.getByRole("button", { name: "Replay this decision" }).click();
  await expect(desk.getByText("Same score, same decision, from the recorded inputs.")).toBeVisible();
  await desk.getByRole("combobox", { name: "Queue order" }).selectOption("probability");
  await expect(desk.locator("tbody tr").nth(4)).toBeVisible();
  expect(errors).toEqual([]);
});

test("a case file downloads as JSON that says it is simulated", async ({ page }) => {
  await page.goto("/");
  const desk = page.locator("#desk");
  await desk.scrollIntoViewIfNeeded();
  await expect(desk.getByText(/payments went to a person/)).toBeVisible({ timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent("download"), desk.getByRole("button", { name: "Case file, JSON" }).click()]);
  const body = JSON.parse(await (await import("node:fs/promises")).readFile((await dl.path())!, "utf8"));
  expect(body).toMatchObject({ kind: "case file", synthetic: true, currency: "INR" });
  expect(body.decision.zone).not.toBe("approve");
});

test("the shadow router states what it changed, and the desk fits a phone", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/");
  const desk = page.locator("#desk");
  await desk.scrollIntoViewIfNeeded();
  await expect(desk.getByText("Shadow router")).toBeVisible({ timeout: 60_000 });
  await expect(desk.getByText(/Nothing was changed for any customer/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.close();
});
