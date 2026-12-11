import { expect, test } from "@playwright/test";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function copyCase(page: import("@playwright/test").Page) {
  await page.goto("/");
  const desk = page.locator("#desk");
  await desk.scrollIntoViewIfNeeded();
  await expect(desk.getByRole("button", { name: "Copy a link to this case" })).toBeVisible({ timeout: 60_000 });
  const title = await desk.locator("p.eyebrow", { hasText: "Case" }).first().innerText();
  await desk.getByRole("button", { name: "Copy a link to this case" }).click();
  await expect(desk.getByText(/Copied\. The link holds this simulated case/)).toBeVisible();
  return { url: await page.evaluate(() => navigator.clipboard.readText()), title };
}

test("a copied case opens in a fresh tab as a card and waterfall, with nothing else loaded", async ({ page, browser }) => {
  const { url } = await copyCase(page);
  expect(url).toMatch(/#case=[A-Za-z0-9_-]+$/);
  expect(url.length).toBeLessThan(2500);

  const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const fresh = await ctx.newPage();
  const requests: string[] = [];
  fresh.on("request", (r) => requests.push(new URL(r.url()).pathname));
  const errors: string[] = [];
  fresh.on("pageerror", (e) => errors.push(e.message));
  await fresh.goto(url.replace(/^https?:\/\/[^/]+/, "http://localhost:4173"));
  await expect(fresh.getByRole("button", { name: "Close shared case" })).toBeVisible();
  await expect(fresh.getByText(/Shared case · simulated payment/)).toBeVisible();
  await expect(fresh.getByText(/The effects add up exactly\./)).toBeVisible();
  expect(await fresh.getByRole("list", { name: /Effects on the score/ }).locator("li").count()).toBeGreaterThanOrEqual(3);
  // The benchmark data and the workbench are not fetched for a shared case.
  expect(requests.filter((p) => /replay|audit/.test(p))).toEqual([]);
  await expect(fresh.locator("#thresholds")).toHaveCount(0);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("the shared view converts money and says where the rate comes from", async ({ page, browser }) => {
  const { url } = await copyCase(page);
  const ctx = await browser.newContext();
  const fresh = await ctx.newPage();
  await fresh.goto(url.replace(/^https?:\/\/[^/]+/, "http://localhost:4173"));
  const sel = fresh.getByRole("combobox", { name: "Currency" });
  await expect(sel).toHaveValue("INR");
  await expect(fresh.getByText(/₹/).first()).toBeVisible();
  await sel.selectOption("USD");
  await expect(fresh.getByText(/\$/).first()).toBeVisible();
  await expect(fresh.getByText(/converted at the .* rate of \d{4}-\d{2}-\d{2}/)).toBeVisible();
  await ctx.close();
});

test("closing returns to the workbench and takes the case out of the address", async ({ page, browser }) => {
  const { url } = await copyCase(page);
  const ctx = await browser.newContext();
  const fresh = await ctx.newPage();
  await fresh.goto(url.replace(/^https?:\/\/[^/]+/, "http://localhost:4173"));
  await fresh.getByRole("button", { name: "Close shared case" }).click();
  await expect(fresh.locator("h1")).toContainText("fraud", { timeout: 30_000 });
  expect(fresh.url()).not.toContain("case=");
  expect(fresh.url()).toContain("cur=INR");
  await expect(fresh.getByRole("button", { name: "Close shared case" })).toHaveCount(0);
  await ctx.close();
});

test("a damaged link says so, and does not open an empty case", async ({ browser }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto("http://localhost:4173/#case=eyJ2IjoxLCJpZCI6");
  await expect(p.getByText("This case link is damaged.")).toBeVisible();
  await p.getByRole("button", { name: "Open FraudLens" }).click();
  await expect(p.locator("h1")).toContainText("fraud", { timeout: 30_000 });
  await ctx.close();
});

test("markup in a link is shown as text, never run", async ({ browser }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const bad = { v: 1, id: "x1", t: 1761000000000, a: 100, cat: "shop", ch: "web", p: 0.5, m: 0, base: -1, z: "review", stage: "full", s: "either", rule: null, reasons: ["<img src=x onerror=window.__hit=1>"], d: [{ f: "a", l: "<b>Bold</b>", x: 1, e: 1 }], model: "m" };
  const token = Buffer.from(JSON.stringify(bad)).toString("base64url");
  await p.goto(`http://localhost:4173/#case=${token}`);
  await expect(p.getByText("<img src=x onerror=window.__hit=1>")).toBeVisible();
  await expect(p.getByText("<b>Bold</b>")).toBeVisible();
  expect(await p.evaluate(() => (window as unknown as { __hit?: number }).__hit)).toBeUndefined();
  expect(await p.locator("main img, main b").count()).toBe(0);
  await ctx.close();
});
