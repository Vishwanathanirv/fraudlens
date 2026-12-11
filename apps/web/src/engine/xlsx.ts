/**
 * A spreadsheet (.xlsx) to a table, read in this browser with no library and no network.
 * An .xlsx file is a zip of XML parts: the first visible sheet is read, shared strings are looked
 * up, and number cells that carry a date format become "YYYY-MM-DD HH:MM:SS" text, because a
 * transaction file's timestamps are the cells most likely to be stored as serial numbers.
 */
import type { Table } from "./csv";

/** The most a single decompressed part may grow to, whatever the zip claims. */
const MAX_PART = 400 * 1024 * 1024;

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
  if (eocd < 0) throw new Error("This isn't a valid .xlsx file.");
  const count = u16(v, eocd + 10);
  let p = u32(v, eocd + 16);
  const out = new Map<string, Entry>();
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || u32(v, p) !== 0x02014b50) throw new Error("This isn't a valid .xlsx file.");
    const nameLen = u16(v, p + 28);
    const extra = u16(v, p + 30);
    const comment = u16(v, p + 32);
    const name = td.decode(buf.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method: u16(v, p + 10), size: u32(v, p + 20), usize: u32(v, p + 24), offset: u32(v, p + 42) });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

async function part(buf: Uint8Array, e: Entry): Promise<string> {
  if (e.usize > MAX_PART) throw new Error("A sheet inside this file is over 400 MB once unpacked. Export fewer rows or save as CSV.");
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (u32(v, e.offset) !== 0x04034b50) throw new Error("This isn't a valid .xlsx file.");
  const start = e.offset + 30 + u16(v, e.offset + 26) + u16(v, e.offset + 28);
  const data = buf.subarray(start, start + e.size);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error("This .xlsx uses a compression this reader doesn't support. Save as CSV.");
  if (typeof DecompressionStream === "undefined") throw new Error("This browser can't unpack .xlsx files. Save the sheet as CSV.");
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PART) {
      await reader.cancel();
      throw new Error("A sheet inside this file is over 400 MB once unpacked. Export fewer rows or save as CSV.");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g: string) => {
      if (g[0] === "#") {
        const cp = g[1].toLowerCase() === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      return ENT[g.toLowerCase()] ?? m;
    })
    .replace(/_x([0-9a-f]{4})_/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

const attr = (tag: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : undefined;
};

/** Text of every <t> in a fragment, leaving out phonetic runs. */
function textOf(xml: string): string {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) out += m[1] ? decode(m[1]) : "";
  return out;
}

function sharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(m[1] ? textOf(m[1]) : "");
  return out;
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(bare) && !/^(general|0|#)/i.test(bare.trim());
}

/** Which cell styles (by index) are dates. */
function dateStyles(xml: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!xml) return out;
  const custom = new Map<number, string>();
  const nf = /<numFmt\b[^>]*>/g;
  for (let m = nf.exec(xml); m; m = nf.exec(xml)) {
    const id = Number(attr(m[0], "numFmtId"));
    const code = attr(m[0], "formatCode");
    if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
  }
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!block) return out;
  const xf = /<xf\b[^>]*>/g;
  let i = 0;
  for (let m = xf.exec(block[1]); m; m = xf.exec(block[1]), i++) {
    const id = Number(attr(m[0], "numFmtId"));
    if (BUILTIN_DATE.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) out.add(i);
  }
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** An Excel serial date as wall-clock text, with no time zone, rounded to the second. */
export function serialToText(serial: number, date1904: boolean): string {
  let days = serial;
  if (!date1904 && days < 61) days += 1; // Excel counts a 29 February 1900 that never existed
  const ms = Math.round((days - (date1904 ? 24107 : 25569)) * 86_400_000 / 1000) * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return time === "00:00:00" ? date : `${date} ${time}`;
}

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
};

export async function xlsxToTable(input: ArrayBuffer): Promise<Table> {
  const buf = new Uint8Array(input);
  if (isOldExcel(buf)) throw new Error("This is an old .xls file, or a password-protected one. Save it as .xlsx or CSV.");
  if (!isZip(buf)) throw new Error("This isn't an .xlsx file. Save the sheet as .xlsx or CSV.");
  const files = entries(buf);
  const read = async (name: string) => {
    const e = files.get(name);
    return e ? part(buf, e) : undefined;
  };
  const wb = await read("xl/workbook.xml");
  if (!wb) throw new Error("This zip has no workbook: it isn't an .xlsx file. For Numbers or other formats, export CSV.");
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/i.test(wb);
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const target = new Map<string, string>();
  const rr = /<Relationship\b[^>]*>/g;
  for (let m = rr.exec(rels); m; m = rr.exec(rels)) {
    const id = attr(m[0], "Id");
    const t = attr(m[0], "Target");
    if (id && t) target.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  let path: string | undefined;
  const sh = /<sheet\b[^>]*>/g;
  for (let m = sh.exec(wb); m; m = sh.exec(wb)) {
    if (/hidden/i.test(attr(m[0], "state") ?? "")) continue;
    const rid = attr(m[0], "r:id") ?? attr(m[0], "id");
    path = rid ? target.get(rid) : undefined;
    if (path) break;
  }
  path ??= "xl/worksheets/sheet1.xml";
  const xml = await read(path);
  if (!xml) throw new Error("The first sheet couldn't be found in this file.");
  const strings = sharedStrings(await read("xl/sharedStrings.xml"));
  const dates = dateStyles(await read("xl/styles.xml"));

  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  for (let r = rowRe.exec(xml); r; r = rowRe.exec(xml)) {
    const cells: string[] = [];
    if (r[1]) {
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let next = 0;
      for (let c = cellRe.exec(r[1]); c; c = cellRe.exec(r[1])) {
        const head = c[1];
        const ref = attr(head, "r");
        const at = ref ? colIndex(ref) : next;
        next = at + 1;
        const t = attr(head, "t");
        const body = c[2] ?? "";
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = "";
        if (t === "s") text = v === undefined ? "" : (strings[Number(v)] ?? "");
        else if (t === "inlineStr") text = textOf(body);
        else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (t === "d" || t === "str" || t === "e") text = v === undefined ? "" : decode(v);
        else if (v !== undefined) {
          const n = Number(v);
          const s = Number(attr(head, "s"));
          text = Number.isFinite(n) && dates.has(s) ? serialToText(n, date1904) : decode(v);
        }
        while (cells.length < at) cells.push("");
        cells[at] = text.trim();
      }
    }
    rows.push(cells);
  }
  const first = rows.findIndex((r) => r.some((x) => x !== ""));
  if (first < 0) throw new Error("The first sheet is empty.");
  const header = rows[first].map((h) => h.trim());
  const width = header.length;
  const body = rows
    .slice(first + 1)
    .filter((r) => r.some((x) => x !== ""))
    .map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  return { header, rows: body, delimiter: "xlsx" };
}
