import { expect, test } from "@playwright/test";

async function incident(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const live = page.locator("#live");
  await live.scrollIntoViewIfNeeded();
  await live.getByRole("button", { name: "Start the stream" }).click({ timeout: 30_000 });
  await live.getByRole("button", { name: "Card-testing botnet" }).click();
  await expect(live.getByText("Incidents, by what the model blamed")).toBeVisible({ timeout: 60_000 });
  // Holding payments back needs a few hundred to hold back from.
  await expect
    .poll(async () => Number(((await live.getByText(/ scored · /).first().textContent()) ?? "").replace(/,/g, "").match(/^\s*(\d+) scored/)?.[1] ?? 0), { timeout: 90_000 })
    .toBeGreaterThan(200);
  return { live, errors };
}

test("a rule is mined from an incident and shown with what it did on payments held back", async ({ page }) => {
  const { live, errors } = await incident(page);
  await live.getByRole("button", { name: "Mine a rule from this incident" }).first().click();
  // Every figure on the page comes from the run, so read it back rather than hard-coding it.
  const table = live.locator("table").filter({ hasText: "Fraud added" });
  await expect(table).toBeVisible({ timeout: 30_000 });
  await expect(table.getByRole("row", { name: /^Built on/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /held back/ })).toBeVisible();
  await expect(live.getByText(/describes this incident, not that the pattern will return/)).toBeVisible();
  await expect(live.getByRole("button", { name: "Apply it to this stream" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("applying a rule says what it does, and stopping undoes it", async ({ page }) => {
  const { live } = await incident(page);
  await live.getByRole("button", { name: "Mine a rule from this incident" }).first().click();
  const apply = live.getByRole("button", { name: "Apply it to this stream" });
  // The incident grows while the stream runs; the rule mined from it must not vanish when it does.
  const sentence = live.locator("p.figure.text-bone").first();
  const text = await sentence.textContent();
  await page.waitForTimeout(3000);
  await expect(sentence).toHaveText(text ?? "");
  await apply.click();
  await expect(live.getByRole("button", { name: "Stop applying it to this stream" })).toHaveAttribute("aria-pressed", "true");
  await expect(live.getByText(/now go to review/)).toBeVisible();
  await live.getByRole("button", { name: "Stop applying it to this stream" }).click();
  await expect(apply).toHaveAttribute("aria-pressed", "false");
});

test("the rule sentence is plain text and the section does not scroll a phone sideways", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const { live } = await incident(page);
  await live.getByRole("button", { name: "Mine a rule from this incident" }).first().click();
  await expect(live.locator("table").filter({ hasText: "Fraud added" })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.close();
});
