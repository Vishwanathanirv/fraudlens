import { describe, expect, it } from "vitest";
import { buildDataset, guessMapping } from "../src/engine/mapping";
import { serialToText, xlsxToTable } from "../src/engine/xlsx";
import { NS, base, book, sheet, zip } from "./xlsxFixture";

describe("reading an .xlsx", () => {
  it("reads the first visible sheet, shared and inline strings, gaps, booleans and entities", async () => {
    const t = await xlsxToTable(zip(base));
    expect(t.header).toEqual(["Time", "Amount", "Card", "", "Flag"]);
    expect(t.rows).toHaveLength(3); // the empty row is dropped
    expect(t.rows[0]).toEqual(["2026-01-01 12:00:00", "1234.5", "R&D <x>", "", "TRUE"]);
    expect(t.rows[1][2]).toBe("Fraud"); // rich-text runs joined
    expect(t.rows[2][2]).toBe("a"); // phonetic run left out
  });
  it("turns only date-formatted numbers into dates", async () => {
    const t = await xlsxToTable(zip(base));
    expect(t.rows[0][0]).toBe("2026-01-01 12:00:00"); // custom yyyy-mm-dd hh:mm:ss
    expect(t.rows[1][0]).toBe("2026-01-02"); // built-in 14, midnight
    expect(t.rows[2][0]).toBe("46025"); // general number stays a number
    expect(t.rows[0][1]).toBe("1234.5"); // 0.00 format is not a date
  });
  it("reads stored (uncompressed) parts too", async () => {
    const t = await xlsxToTable(zip(base, false));
    expect(t.rows[0][2]).toBe("R&D <x>");
  });
  it("feeds the same pipeline as a CSV", async () => {
    const t = await xlsxToTable(
      zip({
        ...base,
        "xl/worksheets/sheet2.xml": sheet(
          '<row r="1"><c r="A1" t="inlineStr"><is><t>timestamp</t></is></c><c r="B1" t="inlineStr"><is><t>amount</t></is></c><c r="C1" t="inlineStr"><is><t>is_fraud</t></is></c><c r="D1" t="inlineStr"><is><t>score</t></is></c></row>' +
            ["46023.1|10|0|0.1", "46023.2|20|1|0.9", "46023.3|30|0|0.2", "46023.4|40|1|0.8"]
              .map((r, i) => {
                const [a, b, c, d] = r.split("|");
                return `<row r="${i + 2}"><c r="A${i + 2}" s="2"><v>${a}</v></c><c r="B${i + 2}"><v>${b}</v></c><c r="C${i + 2}"><v>${c}</v></c><c r="D${i + 2}"><v>${d}</v></c></row>`;
              })
              .join(""),
        ),
      }),
    );
    const { dataset } = buildDataset(t, guessMapping(t.header), "sheet.xlsx", "INR");
    expect(dataset.amount).toEqual([10, 20, 30, 40]);
    expect(dataset.fraud).toEqual([0, 1, 0, 1]);
    expect(dataset.timeKind).toBe("epoch");
  });
  it("honours the 1904 date system", async () => {
    const t = await xlsxToTable(zip({ ...base, "xl/workbook.xml": book('<sheet name="P" sheetId="1" r:id="rId2"/>', '<workbookPr date1904="1"/>') }));
    expect(t.rows[0][0]).toBe(serialToText(46023.5, true));
    expect(serialToText(46023.5, true)).not.toBe(serialToText(46023.5, false));
  });
  it("says what is wrong with files it cannot read", async () => {
    const old = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).buffer;
    await expect(xlsxToTable(old)).rejects.toThrow(/old \.xls|password/);
    await expect(xlsxToTable(new TextEncoder().encode("a,b\n1,2\n").buffer)).rejects.toThrow(/isn't an \.xlsx/);
    await expect(xlsxToTable(zip({ "readme.txt": "hi" }))).rejects.toThrow(/no workbook/);
    await expect(xlsxToTable(zip({ ...base, "xl/worksheets/sheet2.xml": sheet("") }))).rejects.toThrow(/empty/);
  });
  it("converts serial dates exactly, including the 1900 leap-year quirk", () => {
    expect(serialToText(44927, false)).toBe("2023-01-01");
    expect(serialToText(59, false)).toBe("1900-02-28");
    expect(serialToText(61, false)).toBe("1900-03-01");
    expect(serialToText(44927.75, false)).toBe("2023-01-01 18:00:00");
  });
});

describe("hostile and odd files", () => {
  const withSheet = (rows: string, extra: Record<string, string> = {}) => zip({ ...base, "xl/workbook.xml": book('<sheet name="P" sheetId="1" r:id="rId2"/>'), "xl/worksheets/sheet2.xml": sheet(rows), ...extra });

  it("rejects thousands of unclosed tags at once instead of scanning to the end for each", async () => {
    const bomb = '<row r="1"><c r="A1"><v>1</v></c>'.repeat(60_000);
    const t0 = performance.now();
    await expect(xlsxToTable(withSheet(bomb))).rejects.toThrow(/valid \.xlsx/);
    expect(performance.now() - t0).toBeLessThan(1500);
    const cells = `<row r="1">${'<c r="A1" t="inlineStr"><is><t>x'.repeat(40_000)}</row>`;
    const t1 = performance.now();
    await expect(xlsxToTable(withSheet(cells))).rejects.toThrow(/valid \.xlsx/);
    expect(performance.now() - t1).toBeLessThan(1500);
  });
  it("refuses a column beyond XFD instead of allocating billions of cells", async () => {
    await expect(xlsxToTable(withSheet('<row r="1"><c r="ZZZZZZZZ1"><v>1</v></c></row>'))).rejects.toThrow(/beyond column XFD/);
    await expect(xlsxToTable(withSheet('<row r="1"><c r="XFE1"><v>1</v></c></row>'))).rejects.toThrow(/beyond column XFD/);
  });
  it("reads a cell in the last allowed column without padding every row to that width", async () => {
    const t = await xlsxToTable(withSheet('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="2"><c r="A2"><v>1</v></c></row>'));
    expect(t.header).toEqual(["a"]);
    expect(t.rows).toEqual([["1"]]);
  });
  it("refuses a part that claims to unpack to a bomb, and a truncated file", async () => {
    const b = new Uint8Array(zip(base));
    const v = new DataView(b.buffer);
    for (let i = 0; i + 28 < b.length; i++) if (v.getUint32(i, true) === 0x02014b50) v.setUint32(i + 24, 0x7fffffff, true);
    await expect(xlsxToTable(b.buffer)).rejects.toThrow(/too large once unpacked/);
    const cut = zip(base).slice(0, 120);
    await expect(xlsxToTable(cut)).rejects.toThrow(/valid \.xlsx|isn't an \.xlsx/);
    const zip64 = new Uint8Array(zip(base));
    const dv = new DataView(zip64.buffer);
    for (let i = 0; i + 46 < zip64.length; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + 42, 0xffffffff, true);
    await expect(xlsxToTable(zip64.buffer)).rejects.toThrow(/zip64/);
  });
  it("reads single-quoted attributes and a <v> with attributes", async () => {
    const t = await xlsxToTable(
      withSheet(
        "<row r='1'><c r='A1' t='s'><v>0</v></c><c r='B1' t='inlineStr'><is><t>b</t></is></c></row><row r='2'><c r='A2'><v xml:space=\"preserve\">5</v></c><c r='B2' t='s'><v>1</v></c></row>",
      ),
    );
    expect(t.header).toEqual(["Time", "b"]);
    expect(t.rows).toEqual([["5", "Amount"]]);
  });
  it("does not turn an elapsed-time format into a date", async () => {
    const st = `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="165" formatCode="[h]:mm:ss"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="165"/></cellXfs></styleSheet>`;
    const t = await xlsxToTable(withSheet('<row r="1"><c r="A1" t="inlineStr"><is><t>d</t></is></c></row><row r="2"><c r="A2" s="1"><v>1.5</v></c></row>', { "xl/styles.xml": st }));
    expect(t.rows[0][0]).toBe("1.5");
  });
  it("keeps data to the right of the header and names its column", async () => {
    const t = await xlsxToTable(withSheet('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="2"><c r="A2"><v>1</v></c><c r="C2"><v>3</v></c></row>'));
    expect(t.header).toEqual(["a", "", "Column 3"]);
    expect(t.rows).toEqual([["1", "", "3"]]);
  });
  it("is not fooled by a tag whose name merely starts the same", async () => {
    const st = `<styleSheet ${NS}><cellXfs count="1"><xf numFmtId="14"/></cellXfs><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs></styleSheet>`;
    const t = await xlsxToTable(withSheet('<row r="1"><c r="A1" t="inlineStr"><is><t>d</t></is></c></row><row r="2"><c r="A2" s="0"><v>46023</v></c></row>', { "xl/styles.xml": st }));
    expect(t.rows[0][0]).toBe("2026-01-01");
  });
});
