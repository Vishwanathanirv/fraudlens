import { expect, test } from "@playwright/test";
import { NS, sheet, zip } from "../apps/web/test/xlsxFixture";

const cell = (ref: string, v: string | number, style = 0) => (typeof v === "number" ? `<c r="${ref}" s="${style}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`);

function workbook(rows: (string | number)[][]) {
  const body = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(`${String.fromCharCode(65 + j)}${i + 1}`, v, i > 0 && j === 0 ? 1 : 0)).join("")}</row>`).join("");
  return Buffer.from(
    zip({
      "xl/workbook.xml": `<workbook ${NS}><sheets><sheet name="Tx" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/styles.xml": `<styleSheet ${NS}><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": sheet(body),
    }),
  );
}

test("an .xlsx file is read in the browser and maps like a CSV", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto("/");
  const rows: (string | number)[][] = [["timestamp", "amount", "is_fraud", "score"]];
  for (let i = 0; i < 60; i++) rows.push([46023 + i / 60, 50 + i * 10, i % 7 === 0 ? 1 : 0, i % 7 === 0 ? 0.9 : 0.1 + (i % 5) / 100]);
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.getByLabel("Your transactions file").setInputFiles({ name: "payments.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: workbook(rows) });
  await expect(page.getByRole("combobox", { name: "Column for Amount" })).toHaveValue("1", { timeout: 15_000 });
  await expect(page.getByRole("combobox", { name: "Column for Fraud outcome" })).toHaveValue("2");
  expect(requests.filter((u) => /\.(xlsx|csv)$/i.test(u))).toEqual([]);
});

test("an old .xls file gets a plain instruction", async ({ page }) => {
  await page.goto("/");
  await page.locator("#data").scrollIntoViewIfNeeded();
  await page.getByLabel("Your transactions file").setInputFiles({ name: "old.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]) });
  await expect(page.getByText(/Save the sheet as \.xlsx or CSV/)).toBeVisible();
});
