import { expect, test, type Page } from "@playwright/test";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function desk(page: Page) {
  await page.goto("/");
  const d = page.locator("#desk");
  await d.scrollIntoViewIfNeeded();
  await expect(d.getByRole("button", { name: "Copy a link to this case" })).toBeVisible({ timeout: 60_000 });
  // The section is observed once it exists; give the observer a frame, with the section in view.
  await d.locator("table").nth(1).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  return d;
}
const selectedId = (d: ReturnType<Page["locator"]>) => d.locator("tr[aria-selected='true'] td").first().innerText();
const rowsOf = (d: ReturnType<Page["locator"]>) => d.locator("tr[tabindex='0']");

test("J and K move through the queue and the open case follows", async ({ page }) => {
  const d = await desk(page);
  const first = await selectedId(d);
  await page.keyboard.press("j");
  const second = await selectedId(d);
  expect(second).not.toBe(first);
  await expect(d.locator("tr[aria-selected='true']")).toHaveCount(1);
  await page.keyboard.press("k");
  expect(await selectedId(d)).toBe(first);
  // K at the top stays at the top.
  await page.keyboard.press("k");
  expect(await selectedId(d)).toBe(first);
});

test("A, R and B mark the open case and move on; U clears; the summary counts them", async ({ page }) => {
  const d = await desk(page);
  const rows = rowsOf(d);
  await page.keyboard.press("b");
  await expect(rows.nth(0).locator("td").last()).toHaveText("Block");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("a");
  await expect(rows.nth(1).locator("td").last()).toHaveText("Approve");
  await page.keyboard.press("r");
  await expect(rows.nth(2).locator("td").last()).toHaveText("Review");
  await expect(d.getByText(/You marked 3:/)).toBeVisible();
  // After R the open case is the fourth row. K goes back to the third, and U clears that one only.
  await page.keyboard.press("k");
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("u");
  await expect(rows.nth(2).locator("td").last()).toHaveText("·");
  await expect(rows.nth(1).locator("td").last()).toHaveText("Approve");
  await expect(rows.nth(0).locator("td").last()).toHaveText("Block");
  await expect(d.getByText(/You marked 2:/)).toBeVisible();
});

test("arrow keys work once a row has focus, and do not scroll-hijack before", async ({ page }) => {
  const d = await desk(page);
  const rows = rowsOf(d);
  const y = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("ArrowDown");
  expect(await rows.nth(1).getAttribute("aria-selected")).toBe("false");
  expect(await page.evaluate(() => window.scrollY)).not.toBe(y - 1); // the page was free to scroll
  await rows.nth(0).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("keys do nothing inside a field, and with Ctrl, Cmd or Alt held", async ({ page }) => {
  const d = await desk(page);
  const rows = rowsOf(d);
  // A field in the middle of the Desk: typing a letter there must not mark anything.
  await page.evaluate(() => {
    const i = document.createElement("input");
    i.id = "probe";
    document.querySelector("#desk")!.prepend(i);
  });
  await page.locator("#probe").focus();
  await page.keyboard.type("bar");
  expect(await page.locator("#probe").inputValue()).toBe("bar");
  await expect(d.getByText(/You marked/)).toHaveCount(0);
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+b");
  await page.keyboard.press("Alt+a");
  await page.keyboard.press("Meta+r");
  await expect(d.getByText(/You marked/)).toHaveCount(0);
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("keys do nothing while the Desk is off screen", async ({ page }) => {
  const d = await desk(page);
  await page.locator("#overview").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.keyboard.press("b");
  await page.keyboard.press("j");
  await d.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await expect(d.getByText(/You marked/)).toHaveCount(0);
  await expect(rowsOf(d).nth(0)).toHaveAttribute("aria-selected", "true");
});

test("C copies a link to the open case and E downloads its file", async ({ page }) => {
  const d = await desk(page);
  await page.keyboard.press("c");
  await expect(d.getByText(/Copied\. The link holds this simulated case/)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/#case=[A-Za-z0-9_-]+$/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("e")]);
  expect(dl.suggestedFilename()).toMatch(/^case-.+\.json$/);
});

test("the legend is on the page and ? opens the help, which names the guards", async ({ page }) => {
  const d = await desk(page);
  await expect(d.getByLabel("Keyboard shortcuts")).toContainText("J K move · A approve · R review · B block");
  await page.keyboard.press("?");
  await expect(d.getByText(/never inside a field, and never with Ctrl, Cmd or Alt held/)).toBeVisible();
  await page.keyboard.press("?");
  await expect(d.getByText(/never inside a field/)).toHaveCount(0);
});
