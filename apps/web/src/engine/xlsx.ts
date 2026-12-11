/**
 * A spreadsheet (.xlsx) to a table, read in this browser with no library and no network.
 * An .xlsx file is a zip of XML parts: the first visible sheet is read, shared strings are looked
 * up, and number cells that carry a date format become "YYYY-MM-DD HH:MM:SS" text, because a
 * transaction file's timestamps are the cells most likely to be stored as serial numbers.
 *
 * The file is untrusted. XML is walked with a single linear scan (no backtracking patterns), an
 * unclosed tag is an error rather than a search to the end of the file, and the unpacked size,
 * column count and row count are all capped.
 */
import type { Table } from "./csv";

/** The most one decompressed part, and all parts together, may grow to, whatever the zip claims. */
const MAX_PART = 100 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;
/** Excel's own limits: column XFD and 1,048,576 rows. */
const MAX_COLS = 16_384;
const MAX_ROWS = 1_048_576;

const BAD = "This isn't a valid .xlsx file.";
const TOO_BIG = "This file is too large once unpacked (over 200 MB). Export fewer rows or save as CSV.";

type Entry = { name: string; method: number; size: number; usize: number; offset: number };

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

export function isOldExcel(b: Uint8Array): boolean {
  return b.length > 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
}
export function isZip(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
}

function entries(buf: Uint8Array): Map<string, Entry> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (u32(v, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(BAD);
  const count = u16(v, eocd + 10);
  let p = u32(v, eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error("This .xlsx uses zip64, which this reader doesn't support. Save as CSV.");
  const out = new Map<string, Entry>();
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || u32(v, p) !== 0x02014b50) throw new Error(BAD);
    const nameLen = u16(v, p + 28);
    const extra = u16(v, p + 30);
    const comment = u16(v, p + 32);
    if (p + 46 + nameLen > buf.length) throw new Error(BAD);
    const name = td.decode(buf.subarray(p + 46, p + 46 + nameLen));
    const e = { name, method: u16(v, p + 10), size: u32(v, p + 20), usize: u32(v, p + 24), offset: u32(v, p + 42) };
    if (e.size === 0xffffffff || e.usize === 0xffffffff || e.offset === 0xffffffff) throw new Error("This .xlsx uses zip64, which this reader doesn't support. Save as CSV.");
    out.set(name, e);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** Unpacks one part, spending from a shared budget so many parts cannot add up to a bomb. */
async function part(buf: Uint8Array, e: Entry, budget: { left: number }): Promise<string> {
  if (e.usize > MAX_PART || e.usize > budget.left) throw new Error(TOO_BIG);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (e.offset + 30 > buf.length || u32(v, e.offset) !== 0x04034b50) throw new Error(BAD);
  const start = e.offset + 30 + u16(v, e.offset + 26) + u16(v, e.offset + 28);
  if (start + e.size > buf.length) throw new Error(BAD);
  const data = buf.subarray(start, start + e.size);
  const td = new TextDecoder();
  if (e.method === 0) {
    budget.left -= data.length;
    return td.decode(data);
  }
  if (e.method !== 8) throw new Error("This .xlsx uses a compression this reader doesn't support. Save as CSV.");
  if (typeof DecompressionStream === "undefined") throw new Error("This browser can't unpack .xlsx files. Save the sheet as CSV.");
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const pieces: string[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_PART || total > budget.left) {
        await reader.cancel();
        throw new Error(TOO_BIG);
      }
      pieces.push(td.decode(value, { stream: true }));
    }
  } catch (err) {
    if (err instanceof Error && err.message === TOO_BIG) throw err;
    throw new Error(BAD);
  }
  pieces.push(td.decode());
  budget.left -= total;
  return pieces.join("");
}

/* ---------- a linear XML walk ---------- */

type El = { attrs: string; body: string };

/** Every <tag> element in order. A tag with no closing tag is an error, never a search to the end. */
function* elements(xml: string, tag: string): Generator<El> {
  const open = `<${tag}`;
  let pos = 0;
  for (;;) {
    const at = xml.indexOf(open, pos);
    if (at < 0) return;
    const after = xml.charCodeAt(at + open.length);
    // `<c` must not match `<cellXfs`: the name has to end here.
    if (!(after === 32 || after === 62 || after === 47 || after === 9 || after === 10 || after === 13)) {
      pos = at + open.length;
      continue;
    }
    const gt = xml.indexOf(">", at);
    if (gt < 0) throw new Error(BAD);
    const selfClosing = xml.charCodeAt(gt - 1) === 47;
    const attrs = xml.slice(at + open.length, selfClosing ? gt - 1 : gt);
    if (selfClosing) {
      yield { attrs, body: "" };
      pos = gt + 1;
      continue;
    }
    const close = xml.indexOf(`</${tag}>`, gt + 1);
    if (close < 0) throw new Error(BAD);
    yield { attrs, body: xml.slice(gt + 1, close) };
    pos = close + tag.length + 3;
  }
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.indexOf("&") < 0 && s.indexOf("_x") < 0
    ? s
    : s
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g: string) => {
          if (g[0] === "#") {
            const cp = g[1].toLowerCase() === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
            return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
          }
          return ENT[g.toLowerCase()] ?? m;
        })
        .replace(/_x([0-9a-f]{4})_/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** An attribute from the text of one tag (short, so a pattern here is safe). Single or double quotes. */
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decode(m[1] ?? m[2]) : undefined;
};

/** Removes every <rPh>…</rPh> phonetic run. */
function withoutPhonetic(xml: string): string {
  if (xml.indexOf("<rPh") < 0) return xml;
  let out = "";
  let pos = 0;
  for (;;) {
    const at = xml.indexOf("<rPh", pos);
    if (at < 0) return out + xml.slice(pos);
    const close = xml.indexOf("</rPh>", at);
    if (close < 0) throw new Error(BAD);
    out += xml.slice(pos, at);
    pos = close + 6;
  }
}

/** Text of every <t> in a fragment. */
function textOf(xml: string): string {
  let out = "";
  for (const t of elements(withoutPhonetic(xml), "t")) out += decode(t.body);
  return out;
}

function sharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const out: string[] = [];
  for (const si of elements(xml, "si")) out.push(si.body ? textOf(si.body) : "");
  return out;
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(code: string): boolean {
  // Elapsed time ([h]:mm) is a duration, not a date.
  if (/\[(h+|m+|s+)\]/i.test(code)) return false;
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(bare) && !/^(general|0|#)/i.test(bare.trim());
}

/** Which cell styles (by index) are dates. */
function dateStyles(xml: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!xml) return out;
  const custom = new Map<number, string>();
  for (const nf of elements(xml, "numFmt")) {
    const id = Number(attr(nf.attrs, "numFmtId"));
    const code = attr(nf.attrs, "formatCode");
    if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
  }
  for (const block of elements(xml, "cellXfs")) {
    let i = 0;
    for (const xf of elements(block.body, "xf")) {
      const id = Number(attr(xf.attrs, "numFmtId"));
      if (BUILTIN_DATE.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) out.add(i);
      i++;
    }
    break;
  }
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** An Excel serial date as wall-clock text, with no time zone, rounded to the second. */
export function serialToText(serial: number, date1904: boolean): string {
  let days = serial;
  if (!date1904 && days < 61) days += 1; // Excel counts a 29 February 1900 that never existed
  const ms = Math.round(((days - (date1904 ? 24107 : 25569)) * 86_400_000) / 1000) * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return time === "00:00:00" ? date : `${date} ${time}`;
}

const colIndex = (ref: string) => {
  let n = 0;
  let i = 0;
  for (; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
    if (n > MAX_COLS) throw new Error("A cell sits beyond column XFD, which Excel doesn't allow: this file isn't a normal spreadsheet.");
  }
  if (i === 0) throw new Error(BAD);
  return n - 1;
};

export async function xlsxToTable(input: ArrayBuffer): Promise<Table> {
  const buf = new Uint8Array(input);
  if (isOldExcel(buf)) throw new Error("This is an old .xls file, or a password-protected one. Save it as .xlsx or CSV.");
  if (!isZip(buf)) throw new Error("This isn't an .xlsx file. Save the sheet as .xlsx or CSV.");
  try {
    return await read(buf);
  } catch (e) {
    // A truncated or doctored zip fails inside DataView reads; say so in words.
    if (e instanceof RangeError) throw new Error(BAD);
    throw e;
  }
}

async function read(buf: Uint8Array): Promise<Table> {
  const files = entries(buf);
  const budget = { left: MAX_TOTAL };
  const get = async (name: string) => {
    const e = files.get(name);
    return e ? part(buf, e, budget) : undefined;
  };
  const wb = await get("xl/workbook.xml");
  if (!wb) throw new Error("This zip has no workbook: it isn't an .xlsx file. For Numbers or other formats, export CSV.");
  let date1904 = false;
  for (const pr of elements(wb, "workbookPr")) date1904 = /^(1|true)$/i.test(attr(pr.attrs, "date1904") ?? "");
  const rels = (await get("xl/_rels/workbook.xml.rels")) ?? "";
  const target = new Map<string, string>();
  for (const r of elements(rels, "Relationship")) {
    const id = attr(r.attrs, "Id");
    const t = attr(r.attrs, "Target");
    if (id && t) target.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  let path: string | undefined;
  for (const sh of elements(wb, "sheet")) {
    if (/hidden/i.test(attr(sh.attrs, "state") ?? "")) continue;
    const rid = attr(sh.attrs, "r:id") ?? attr(sh.attrs, "id");
    path = rid ? target.get(rid) : undefined;
    if (path) break;
  }
  path ??= "xl/worksheets/sheet1.xml";
  const xml = await get(path);
  if (!xml) throw new Error("The first sheet couldn't be found in this file.");
  const strings = sharedStrings(await get("xl/sharedStrings.xml"));
  const dates = dateStyles(await get("xl/styles.xml"));

  const rows: string[][] = [];
  let widest = 0;
  for (const row of elements(xml, "row")) {
    if (rows.length > MAX_ROWS) throw new Error("This sheet has more rows than Excel allows: it isn't a normal spreadsheet.");
    const cells: string[] = [];
    if (row.body) {
      let next = 0;
      for (const c of elements(row.body, "c")) {
        const ref = attr(c.attrs, "r");
        const at = ref ? colIndex(ref) : next;
        if (at >= MAX_COLS) throw new Error("A cell sits beyond column XFD, which Excel doesn't allow: this file isn't a normal spreadsheet.");
        next = at + 1;
        const t = attr(c.attrs, "t");
        let v: string | undefined;
        for (const ve of elements(c.body, "v")) {
          v = ve.body;
          break;
        }
        let text = "";
        if (t === "s") text = v === undefined ? "" : (strings[Number(v)] ?? "");
        else if (t === "inlineStr") text = textOf(c.body);
        else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (t === "d" || t === "str" || t === "e") text = v === undefined ? "" : decode(v);
        else if (v !== undefined) {
          const n = Number(v);
          const s = Number(attr(c.attrs, "s"));
          text = Number.isFinite(n) && dates.has(s) ? serialToText(n, date1904) : decode(v);
        }
        text = text.trim();
        if (text === "") continue;
        while (cells.length < at) cells.push("");
        cells[at] = text;
        if (at + 1 > widest) widest = at + 1;
      }
    }
    rows.push(cells);
  }
  const first = rows.findIndex((r) => r.some((x) => x !== ""));
  if (first < 0) throw new Error("The first sheet is empty.");
  // Wide enough for the header and for any data to its right, which is kept and named rather than dropped.
  const width = Math.max(rows[first].length, 1, ...rows.slice(first + 1).map((r) => r.length));
  const header = Array.from({ length: width }, (_, i) => rows[first][i] ?? "");
  const used = new Set<number>();
  const body = rows
    .slice(first + 1)
    .filter((r) => r.some((x) => x !== ""))
    .map((r) => {
      r.forEach((x, i) => x !== "" && used.add(i));
      return Array.from({ length: width }, (_, i) => r[i] ?? "");
    });
  const named = header.map((h, i) => (h === "" && used.has(i) ? `Column ${i + 1}` : h));
  let end = named.length;
  while (end > 1 && named[end - 1] === "" && !used.has(end - 1)) end--;
  void widest;
  return { header: named.slice(0, end), rows: body.map((r) => r.slice(0, end)), delimiter: "xlsx" };
}
