import { deflateRawSync } from "node:zlib";

/** A minimal zip: each part stored or deflated, with a central directory. CRCs are left at zero; the reader doesn't check them. */
export function zip(parts: Record<string, string>, deflate = true): ArrayBuffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text, "utf8");
    const data = deflate ? deflateRawSync(raw) : raw;
    const nm = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nm.length, 26);
    chunks.push(local, nm, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nm.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nm);
    offset += 30 + nm.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...chunks, dir, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

export const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
export const book = (sheets: string, extra = "") => `<?xml version="1.0"?><workbook ${NS}>${extra}<sheets>${sheets}</sheets></workbook>`;
export const rels = (m: Record<string, string>) => `<Relationships>${Object.entries(m).map(([id, t]) => `<Relationship Id="${id}" Type="x" Target="${t}"/>`).join("")}</Relationships>`;
export const sheet = (rows: string) => `<worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`;
export const styles = `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="2"/></cellXfs></styleSheet>`;

export const base = {
  "xl/workbook.xml": book('<sheet name="Hidden" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Payments" sheetId="2" r:id="rId2"/>'),
  "xl/_rels/workbook.xml.rels": rels({ rId1: "worksheets/sheet1.xml", rId2: "worksheets/sheet2.xml" }),
  "xl/styles.xml": styles,
  "xl/sharedStrings.xml": `<sst ${NS}><si><t>Time</t></si><si><t>Amount</t></si><si><t>Card</t></si><si><r><t>Fra</t></r><r><t>ud</t></r></si><si><t>R&amp;D &lt;x&gt;</t></si><si><t>a</t><rPh><t>ignored</t></rPh></si></sst>`,
  "xl/worksheets/sheet1.xml": sheet('<row r="1"><c r="A1" t="inlineStr"><is><t>wrong sheet</t></is></c></row>'),
  "xl/worksheets/sheet2.xml": sheet(
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="E1" t="inlineStr"><is><t>Flag</t></is></c></row>' +
      '<row r="2"><c r="A2" s="2"><v>46023.5</v></c><c r="B2" s="3"><v>1234.5</v></c><c r="C2" t="s"><v>4</v></c><c r="D2"/><c r="E2" t="b"><v>1</v></c></row>' +
      '<row r="3"><c r="A3" s="1"><v>46024</v></c><c r="B3"><v>7</v></c><c r="C3" t="s"><v>3</v></c></row>' +
      '<row r="4"/>' +
      '<row r="5"><c r="A5" s="0"><v>46025</v></c><c r="B5"><v>9</v></c><c r="C5" t="s"><v>5</v></c></row>',
  ),
};

