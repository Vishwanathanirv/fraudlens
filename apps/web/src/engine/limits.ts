/**
 * How big a file the browser can be asked to hold. The numbers come from measuring this app: at 500,000 rows the parsed
 * table and the dataset together took about 400 MB of heap, and most of the sections sort the whole file once.
 */
export const SOFT_ROWS = 150_000;
export const SOFT_BYTES = 35 * 1024 * 1024;
export const HARD_ROWS = 500_000;
export const HARD_BYTES = 100 * 1024 * 1024;

export type Size = { level: "ok" | "soft" | "hard"; message: string | null };

const n = (v: number) => Math.round(v).toLocaleString("en");
const mb = (b: number) => `${(b / 1048576).toFixed(b < 10 * 1048576 ? 1 : 0)} MB`;

/** Whole lines in a piece cut from a file: the first and last lines of a cut piece may be partial. */
function wholeLines(piece: string): string[] {
  const lines = piece.split(/\r?\n/);
  return lines.length > 2 ? lines.slice(1, -1) : [];
}

/** Where to cut pieces from, as fractions of the file: ids and times grow longer down a file, so one end alone is biased. */
export const SAMPLE_AT = [0, 0.25, 0.5, 0.75, 1] as const;
export const SAMPLE_BYTES = 65536;

/**
 * Rows in a file, guessed from its size and pieces cut at SAMPLE_AT. The first piece starts with the header, which
 * wholeLines drops with every other cut line. Null when no piece holds a whole line.
 */
export function estimateRows(pieces: string[], fileBytes: number): number | null {
  const lines = pieces.flatMap(wholeLines);
  if (!lines.length) return null;
  const enc = new TextEncoder();
  const per = lines.reduce((a, l) => a + enc.encode(l).length + 1, 0) / lines.length;
  return per > 0 ? Math.max(0, Math.round(fileBytes / per) - 1) : null;
}

/** An early refusal needs a clear overshoot, because an estimate can be a few percent off; the exact count settles the rest. */
export const EARLY_MARGIN = 1.05;

/** Where a file stands against the limits. `rows` is an estimate before parsing and the exact count after. */
export function judge(bytes: number, rows: number | null, exact = false): Size {
  const near = exact ? "" : "about ";
  const hardRows = exact ? HARD_ROWS : HARD_ROWS * EARLY_MARGIN;
  if (bytes > HARD_BYTES) return { level: "hard", message: `This file is ${mb(bytes)}. The browser can't safely hold more than ${mb(HARD_BYTES)} here: sample it or split it, then open the parts.` };
  if (rows !== null && rows > hardRows) return { level: "hard", message: `This file has ${near}${n(rows)} rows. Over ${n(HARD_ROWS)} is more than the browser can safely hold: sample it or split it, then open the parts.` };
  if (bytes > SOFT_BYTES || (rows !== null && rows > SOFT_ROWS))
    return { level: "soft", message: `A large file (${mb(bytes)}${rows !== null ? `, ${near}${n(rows)} rows` : ""}). It can take several seconds, the sections below load as you scroll to them, and the scatter draws a sample of the ordinary payments. Every total still counts every row.` };
  return { level: "ok", message: null };
}

/** The step that keeps about `cap` of `count` items, evenly. 1 keeps all. */
export const thinStep = (count: number, cap: number): number => (count <= cap || cap <= 0 ? 1 : Math.ceil(count / cap));

/** Whether a file is big enough that the page should hold off the sections it does not yet need. */
export const isBig = (rows: number): boolean => rows > SOFT_ROWS;
