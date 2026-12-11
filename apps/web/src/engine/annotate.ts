/**
 * The open file's payments with what the policy did to each, as CSV for a spreadsheet or a script.
 * These are the columns that were mapped when the file was opened, not the file's original columns:
 * the original rows are not kept. Nothing leaves the browser; this is built in memory and downloaded.
 */
import { CAT_FIELDS, CAT_LABEL, type Dataset } from "./dataset";
import { bandOf, type Outcome, type Thresholds } from "./policy";

/** A text cell that a spreadsheet would run as a formula is made inert; numbers are written as they are. */
const text = (v: string): string => {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const num = (v: number): string => (Number.isFinite(v) ? String(+v.toPrecision(10)) : "");

export const ANNOTATED_COLUMNS = ["id", "time", "amount", "currency", "score", "fraud_label", "recommended_action", "raised_by_rule", "review_result"] as const;

export function annotatedCsv(d: Dataset, model: string, th: Thresholds, o: Outcome): string {
  const cats = CAT_FIELDS.filter((f) => d.cats[f]);
  const head = ["id", "time", "amount", "currency", "score", "fraud_label", "recommended_action", "raised_by_rule", "review_result", ...cats.map((f) => CAT_LABEL[f].toLowerCase().replace(/ /g, "_"))];
  const lines = [head.join(",")];
  const score = d.score[model];
  for (let i = 0; i < d.t.length; i++) {
    const byScore = bandOf(score[i], th);
    const reviewResult = o.band[i] !== "review" ? "" : o.queue.reviewed.has(i) ? "reviewed" : "timed_out_approved";
    lines.push(
      [
        text(d.id?.[i] ?? ""),
        d.timeKind === "epoch" ? new Date(d.t[i] * 1000).toISOString() : num(d.t[i]),
        num(d.amount[i]),
        d.currency,
        num(score[i]),
        String(d.fraud[i]),
        o.band[i],
        o.band[i] !== byScore ? "yes" : "",
        reviewResult,
        ...cats.map((f) => text(d.cats[f]![i] ?? "")),
      ].join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
