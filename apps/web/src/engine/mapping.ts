import { PROGRESS_EVERY, type Table } from "./csv";
import { checkScore } from "./scoreCheck";
import { CAT_FIELDS, type CatField, type Dataset } from "./dataset";

/** The fields a file can provide. Four are required; the rest unlock more analysis. */
export const REQUIRED = ["time", "amount", "score", "fraud"] as const;
export type Field = (typeof REQUIRED)[number] | "id" | "score2" | "reported" | CatField;

export const FIELD_LABEL: Record<Field, string> = {
  time: "Time",
  amount: "Amount",
  score: "Score",
  fraud: "Fraud outcome",
  id: "Transaction id",
  score2: "Second score",
  reported: "Reported at",
  merchant: "Merchant",
  category: "Category",
  country: "Country",
  channel: "Channel",
  device: "Device",
  network: "Card network",
  decision: "Decision",
};

const ALIASES: Record<Field, string[]> = {
  time: ["time", "timestamp", "date", "datetime", "created", "created_at", "transaction_date", "trans_date_trans_time", "event_time", "ts"],
  amount: ["amount", "amt", "value", "transaction_amount", "total", "price", "gross", "gross_amount", "tx_amt", "txn_amt"],
  score: ["score", "risk", "risk_score", "fraud_score", "probability", "prob", "prediction", "model_score"],
  fraud: ["fraud", "is_fraud", "isfraud", "label", "class", "target", "chargeback", "is_chargeback", "fraudulent"],
  id: ["id", "transaction_id", "txn_id", "trans_num", "payment_id", "charge_id", "order_id"],
  score2: ["score2", "challenger", "challenger_score", "new_score", "score_b"],
  reported: ["reported_at", "reported", "report_date", "dispute_date", "disputed_at", "chargeback_date", "chargeback_at", "fraud_reported_at", "label_date"],
  network: ["network", "card_network", "card_brand", "brand", "scheme", "card_scheme"],
  merchant: ["merchant", "merchant_name", "merchant_id", "store"],
  category: ["category", "mcc", "merchant_category", "product_category"],
  country: ["country", "country_code", "billing_country", "ip_country", "card_country"],
  channel: ["channel", "payment_channel", "entry_mode", "type", "pos_entry_mode", "rail", "payment_rail", "payment_method", "mode"],
  device: ["device", "device_id", "device_type", "fingerprint"],
  decision: ["decision", "outcome", "action", "status", "result"],
};

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s.-]+/g, "_");

export type Mapping = Partial<Record<Field, number>>;

/**
 * A column whose name merely contains the word, such as amount_inr or risk_score_v2, for the four fields every
 * file needs. Whole words only, so "discount" is not an amount; used after every exact name has been placed.
 */
const WORDS: Partial<Record<Field, string[]>> = {
  time: ["timestamp", "datetime", "time", "date"],
  amount: ["amount", "amt", "gross"],
  score: ["score", "probability"],
  fraud: ["fraud", "chargeback", "fraudulent"],
};

/** Best guess of which column holds which field. Each column is used at most once. */
export function guessMapping(header: string[]): Mapping {
  const m: Mapping = {};
  const used = new Set<number>();
  const take = (f: Field, i: number) => {
    m[f] = i;
    used.add(i);
  };
  for (const f of Object.keys(ALIASES) as Field[]) {
    const i = header.findIndex((h, k) => !used.has(k) && ALIASES[f].includes(norm(h)));
    if (i >= 0) take(f, i);
  }
  for (const f of Object.keys(WORDS) as Field[]) {
    if (m[f] !== undefined) continue;
    const i = header.findIndex((h, k) => !used.has(k) && norm(h).split("_").some((w) => WORDS[f]!.includes(w)));
    if (i >= 0) take(f, i);
  }
  return m;
}

export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Columns that look like full card numbers: 13 to 19 digits that pass the Luhn check, in at least
 * a fifth of the sampled rows. These must not be analysed, so the import stops.
 */
export function cardNumberColumns(t: Table, sample = 2000): number[] {
  const rows = t.rows.slice(0, sample);
  return t.header
    .map((_, c) => c)
    .filter((c) => {
      let hits = 0;
      for (const r of rows) {
        const v = (r[c] ?? "").replace(/[\s-]/g, "");
        if (/^\d{13,19}$/.test(v) && luhn(v)) hits++;
      }
      return rows.length > 0 && hits / rows.length >= 0.2;
    });
}

const outcome = (v: string): 0 | 1 | null => {
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "y", "t", "fraud", "fraudulent", "chargeback"].includes(s)) return 1;
  if (["0", "false", "no", "n", "f", "", "legit", "genuine", "ok", "approved"].includes(s)) return 0;
  return null;
};

/** Whether 11/2/2026 means 2 November (month first) or 11 February (day first). */
export type DateOrder = "dmy" | "mdy";

/** 11/2/2026 9:14, 11-02-26, 3.4.2026 2:05 PM: two numbers and a year, then an optional time. A year first (2026-11-02) is not this form. */
const SLASH = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AP]M)?)?$/i;
const slashParts = (s: string) => {
  const m = SLASH.exec(s.trim());
  return m ? { a: +m[1], b: +m[2], y: m[3].length === 2 ? 2000 + +m[3] : +m[3], h: m[4] === undefined ? 0 : +m[4], mi: m[5] === undefined ? 0 : +m[5], se: m[6] === undefined ? 0 : +m[6], ap: m[7]?.toUpperCase() } : null;
};

/**
 * Which order a column of slash dates uses, from the values themselves: a first number above 12 can only be a day,
 * a second number above 12 can only be a day the other way. When nothing settles it, month first (what Excel writes
 * in the US) is assumed and `ambiguous` says that a guess was made, with an example for the user to check.
 */
export function detectOrder(values: Iterable<string>): { order: DateOrder; certain: boolean; ambiguous: boolean; example?: string } {
  let dayFirst = false;
  let monthFirst = false;
  let ambiguous = false;
  let example: string | undefined;
  for (const v of values) {
    const p = slashParts(v);
    if (!p) continue;
    if (p.a > 12) dayFirst = true;
    if (p.b > 12) monthFirst = true;
    if (p.a <= 12 && p.b <= 12 && p.a !== p.b) {
      ambiguous = true;
      example ??= v.trim();
    }
  }
  if (dayFirst !== monthFirst) return { order: dayFirst ? "dmy" : "mdy", certain: true, ambiguous: false };
  return { order: "mdy", certain: false, ambiguous, example };
}

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = (a: number, b: number, y: number, order: DateOrder) => {
  const [d, m] = order === "dmy" ? [a, b] : [b, a];
  return `${d} ${MONTH[m - 1] ?? "?"} ${y}`;
};

/**
 * Seconds since the epoch, or NaN. A time with no zone is taken as written (as UTC), so the same file
 * reads the same on every machine and 09:14 is hour 9 wherever it is opened.
 */
const timeOf = (v: string, order: DateOrder = "mdy"): number => {
  const s = v.trim();
  if (!s) return NaN;
  const n = Number(s);
  if (!Number.isNaN(n)) return n > 1e11 ? n / 1000 : n;
  const p = slashParts(s);
  if (p) {
    const [day, month] = order === "dmy" ? [p.a, p.b] : [p.b, p.a];
    let h = p.h;
    if (p.ap) {
      if (h < 1 || h > 12) return NaN;
      h = (h % 12) + (p.ap === "PM" ? 12 : 0);
    }
    if (month < 1 || month > 12 || day < 1 || h > 23 || p.mi > 59 || p.se > 59) return NaN;
    const ms = Date.UTC(p.y, month - 1, day, h, p.mi, p.se);
    // A day that does not exist in that month (31/2) rolls over in Date.UTC; refuse it instead.
    return new Date(ms).getUTCDate() === day ? ms / 1000 : NaN;
  }
  const iso = s.includes(" ") && !s.includes("T") ? s.replace(" ", "T") : s;
  return Date.parse(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(iso) ? iso + "Z" : iso) / 1000;
};

/** Reads 1,234.56 and 1.234,56 alike: the last separator is the decimal one when both appear. */
export function amountOf(v: string): number {
  let s = v.replace(/[^\d.,-]/g, "");
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) s = dot > comma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  else if ((s.match(/\./g) ?? []).length > 1) s = s.replace(/\./g, "");
  return s ? Number(s) : NaN;
}

export type BuildResult = { dataset: Dataset; skipped: number; firstBad?: number; notes: string[] };

/** Turns a mapped table into a dataset, or throws an Error that says what to fix. */
export function buildDataset(t: Table, m: Mapping, name: string, currency: string, opts: { dateOrder?: "auto" | DateOrder; onProgress?: (done: number, total: number) => void } = {}): BuildResult {
  const missing = REQUIRED.filter((f) => m[f] === undefined);
  if (missing.length) {
    const noScore = missing.includes("score") ? " FraudLens prices decisions on your model's risk score, so the file needs one: a number per payment, higher meaning riskier (0 to 1 works best). The template shows the layout." : "";
    throw new Error(`Choose a column for: ${missing.map((f) => FIELD_LABEL[f]).join(", ")}.${noScore}`);
  }
  const pans = cardNumberColumns(t);
  if (pans.length) throw new Error(`Column "${t.header[pans[0]]}" holds full card numbers. Remove it and open the file again; card numbers are never analysed.`);

  const choose = (col: number | undefined) => {
    if (col === undefined) return null;
    if (opts.dateOrder === "dmy" || opts.dateOrder === "mdy") return { order: opts.dateOrder, certain: true, ambiguous: false, example: undefined };
    return detectOrder(t.rows.map((r) => r[col] ?? ""));
  };
  const timeOrder = choose(m.time) ?? { order: "mdy" as DateOrder, certain: true, ambiguous: false, example: undefined };
  const reportedOrder = choose(m.reported);
  type Row = { t: number; a: number; s: number; s2: number; f: 0 | 1; i: number };
  const rows: Row[] = [];
  let skipped = 0;
  let firstBad: number | undefined;
  for (let k = 0; k < t.rows.length; k++) {
    if (opts.onProgress && k % PROGRESS_EVERY === 0) opts.onProgress(k, t.rows.length);
    const r = t.rows[k];
    const time = timeOf(r[m.time!] ?? "", timeOrder.order);
    const a = amountOf(r[m.amount!] ?? "");
    const s = Number(r[m.score!]);
    const s2 = m.score2 === undefined ? 0 : Number(r[m.score2]);
    const f = outcome(r[m.fraud!] ?? "");
    if (!Number.isFinite(time) || !Number.isFinite(a) || !Number.isFinite(s) || !Number.isFinite(s2) || f === null) {
      skipped++;
      firstBad ??= k + 2;
      continue;
    }
    rows.push({ t: time, a: Math.abs(a), s, s2, f, i: k });
  }
  opts.onProgress?.(t.rows.length, t.rows.length);
  if (!rows.length) throw new Error(`No row could be read. Row ${firstBad} is the first problem: time must be a date or seconds, amount and score numbers, fraud 1/0 or true/false.`);
  if (skipped > rows.length * 0.05) throw new Error(`${skipped.toLocaleString("en")} of ${t.rows.length.toLocaleString("en")} rows couldn't be read, starting at row ${firstBad}. Check the mapping.`);
  if (!rows.some((r) => r.f)) throw new Error("No row is marked as fraud. The fraud column needs the confirmed outcome.");

  const notes: string[] = [];
  for (const [col, o] of [[m.time, timeOrder], [m.reported, reportedOrder]] as const)
    if (col !== undefined && o && o.ambiguous && o.example) {
      const p = slashParts(o.example)!;
      notes.push(`Dates like ${o.example} could be ${dayName(p.a, p.b, p.y, "mdy")} or ${dayName(p.a, p.b, p.y, "dmy")}; they were read month first. If your file is day first, open it again and choose that.`);
    }
  const first = checkScore(t.header[m.score!] || "score", rows.map((r) => r.s), rows.map((r) => r.f));
  notes.push(...first.notes);
  if (first.sign === -1) for (const r of rows) r.s = -r.s;
  if (m.score2 !== undefined) {
    const second = checkScore(t.header[m.score2] || "second score", rows.map((r) => r.s2), rows.map((r) => r.f));
    notes.push(...second.notes);
    if (second.sign === -1) for (const r of rows) r.s2 = -r.s2;
  }
  rows.sort((x, y) => x.t - y.t);
  const models = m.score2 === undefined ? ["own"] : ["own", "own2"];
  const score: Record<string, number[]> = { own: rows.map((r) => r.s) };
  if (m.score2 !== undefined) score.own2 = rows.map((r) => r.s2);
  const cats: Dataset["cats"] = {};
  for (const f of CAT_FIELDS) {
    const c = m[f];
    if (c !== undefined) cats[f] = rows.map((r) => t.rows[r.i][c] || "(blank)");
  }
  const dataset: Dataset = {
    kind: "own",
    name,
    currency,
    timeKind: rows[0].t > 1e8 ? "epoch" : "elapsed",
    t: rows.map((r) => r.t),
    amount: rows.map((r) => r.a),
    fraud: rows.map((r) => r.f),
    models,
    modelNames: { own: t.header[m.score!] || "Your score", ...(m.score2 !== undefined ? { own2: t.header[m.score2] || "Second score" } : {}) },
    score,
    probabilities: Object.fromEntries(models.map((id) => [id, score[id].every((v) => v >= 0 && v <= 1)])),
    cats,
    id: m.id === undefined ? undefined : rows.map((r) => t.rows[r.i][m.id!]),
    why: {},
    features: [],
  };
  if (m.reported !== undefined) {
    // An empty or unreadable report date means nothing was reported; the payment still counts.
    dataset.reported = rows.map((r) => timeOf(t.rows[r.i][m.reported!] ?? "", reportedOrder?.order));
    dataset.disputed = rows.map((r, k) => (r.f || Number.isFinite(dataset.reported![k]) ? 1 : 0));
  }
  return { dataset, skipped, firstBad, notes };
}

export { timeOf };

export const TEMPLATE = `id,time,amount,score,fraud,reported_at,merchant,category,country,channel,network
t1,2026-11-02T09:14:05Z,42.10,0.012,0,,Northline Grocers,grocery,IE,card_present,visa
t2,2026-11-02T09:14:31Z,1899.00,0.874,1,2026-11-19T16:02:00Z,Volt Electronics,electronics,NG,online,mastercard
t3,2026-11-02T09:15:02Z,7.99,0.003,0,,Streamhaus,digital,IE,online,visa
t4,2026-11-02T09:16:47Z,260.00,0.231,0,2026-12-01T10:30:00Z,Aster Travel,travel,FR,online,visa
t5,2026-11-02T10:02:10Z,15.00,0.640,1,2026-11-05T08:45:00Z,Giftly,gift_cards,IE,online,mastercard
`;
