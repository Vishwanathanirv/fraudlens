/**
 * A one-page risk memo as a self-contained HTML file: what the open policy does, what it gets right
 * and wrong, what the review team costs, and where the card programs' limits stand. Every figure comes
 * from the run on screen. Amounts are shown in the chosen currency, converted at the stated rate.
 * No payment rows and no link are included. Text from the user's file is escaped.
 */
import type { Dataset } from "./dataset";
import { DEFAULT_LIMITS, mcStatus, visaStatus, type Limits, type MonitorResult, type Status } from "./monitor";
import type { Costs, Outcome, Staffing } from "./policy";
import type { Regret } from "./regret";

export type MemoInput = {
  d: Dataset;
  o: Outcome;
  r: Regret;
  costs: Costs;
  staffing: Staffing;
  monitor: MonitorResult | null;
  limits?: Limits;
  /** The currency shown, the rate from the file's own currency to it, and where that rate came from. */
  view: string;
  k: number;
  fmt: (v: number) => string;
  rate: { source: string; date: string } | null;
  at: Date;
};

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const num = (v: number) => Math.round(v).toLocaleString("en");
const pct = (v: number, of: number) => (of ? `${((v / of) * 100).toFixed(1)}%` : "n/a");

const STATUS: Record<Status, string> = { clear: "Within limits", ecm: "Early warning (ECM)", hecm: "High-risk (HECM)", excessive: "Excessive" };

export function memoHtml(i: MemoInput): string {
  const { d, o, r, costs, staffing, monitor, view, k, fmt, rate, at } = i;
  const limits = i.limits ?? DEFAULT_LIMITS;
  const m = (v: number) => esc(fmt(v * k));
  const n = d.t.length;
  const fraudN = d.fraud.reduce<number>((a, b) => a + b, 0);
  const fraudAmt = d.fraud.reduce<number>((a, f, x) => a + (f ? d.amount[x] : 0), 0);
  const saved = o.baseline - o.cost.total;
  const kind = d.kind === "public" ? "public card data" : /\(synthetic\)/.test(d.name) ? "synthetic, not real payments" : "your own file";
  const last = monitor && monitor.months.length ? monitor.months[monitor.months.length - 1] : null;
  const visa = last ? visaStatus(last.visa.policy, limits) : null;
  const mc = last ? mcStatus(last.mc.policy, limits) : null;

  const cell = (title: string, head: string, line: string, tone: "good" | "bad" | "plain") => `<div class="cell ${tone}"><div class="k">${esc(title)}</div><div class="v">${head}</div><div class="s">${line}</div></div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Risk memo</title>
<style>
:root{color-scheme:dark;--bg:#101214;--ink:#ecece6;--mut:#a5a69f;--line:#2a2d30;--good:#7fd6a4;--bad:#ff8a73}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:820px;margin:0 auto;padding:40px 28px 56px}h1{font:600 28px/1.2 Georgia,serif;margin:0 0 4px}h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--mut);margin:30px 0 10px;font-weight:600}
p{margin:6px 0}.mut{color:var(--mut)}.head{font:600 21px/1.35 Georgia,serif;margin:18px 0 0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line)}
.cell{background:var(--bg);padding:14px 16px}.k{font-size:12px;color:var(--mut)}.v{font:600 22px/1.3 Georgia,serif;margin:2px 0}.s{font-size:13px;color:var(--mut)}
.good .v{color:var(--good)}.bad .v{color:var(--bad)}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line)}th{font-weight:600;color:var(--mut);font-size:12px}
td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}.note{font-size:12.5px;color:var(--mut);margin-top:26px}
@media print{:root{color-scheme:light;--bg:#fff;--ink:#111;--mut:#555;--line:#ccc;--good:#136b3c;--bad:#a8281a}main{padding:0}body{font-size:12.5px}}
</style></head><body><main>
<h1>Risk memo</h1>
<p class="mut">${esc(d.name)} (${esc(kind)}), ${num(n)} payments. Made ${esc(at.toISOString().slice(0, 10))}. Amounts in ${esc(view)}.</p>
<p class="head">This policy costs ${m(o.cost.total)} on this data, ${saved >= 0 ? `${m(saved)} less than` : `${m(-saved)} more than`} approving everything. It stops ${esc(pct(o.fraud.stoppedAmt, fraudAmt))} of the fraud by value and declines ${num(o.genuine.blocked)} genuine payments.</p>

<h2>What the policy gets right and wrong</h2>
<div class="grid">
${cell("Fraud stopped", `${num(r.fraudStopped.payments)} of ${num(fraudN)}`, `${m(r.fraudStopped.amount)} kept from fraudsters`, "good")}
${cell("Fraud let through", num(r.fraudMissed.payments), `${m(r.fraudMissed.amount)}, costing ${m(r.fraudMissed.cost)}${r.fraudMissed.timedOutInReview ? `; ${num(r.fraudMissed.timedOutInReview)} timed out in review` : ""}`, "bad")}
${cell("Genuine customers stopped", `${num(r.genuineStopped.blocked)} declined, ${num(r.genuineStopped.reviewed)} reviewed`, `${m(r.genuineStopped.blockedAmount)} declined; costing ${m(r.genuineStopped.cost)}`, "bad")}
${cell("Genuine payments passed", num(r.genuinePassed.payments), `${m(r.genuinePassed.amount)} approved`, "good")}
</div>

<h2>The review team</h2>
<table>
<tr><th>Analysts</th><th class="r">Minutes a review</th><th class="r">Sent to review</th><th class="r">Done in time</th><th class="r">Timed out</th><th class="r">Review cost</th></tr>
<tr><td>${num(staffing.analysts)}</td><td class="r">${num(staffing.minutesPerReview)}</td><td class="r">${num(o.counts.review)}</td><td class="r">${num(o.counts.reviewed)}</td><td class="r">${num(o.counts.expired)}</td><td class="r">${m(o.cost.reviews)}</td></tr>
</table>
<p class="mut">A review not started within ${num(staffing.timeoutMinutes)} minutes is approved without one.</p>

<h2>Card program limits${last ? `, ${esc(last.label)}` : ""}</h2>
${
  last && visa && mc
    ? `<table>
<tr><th>Program</th><th class="r">Ratio</th><th class="r">Reports</th><th>Standing</th></tr>
<tr><td>Visa VAMP</td><td class="r">${(last.visa.policy.ratio * 100).toFixed(2)}%</td><td class="r">${num(last.visa.policy.count)}</td><td>${esc(STATUS[visa])}</td></tr>
<tr><td>Mastercard ECM</td><td class="r">${(last.mc.policy.ratio * 100).toFixed(2)}%</td><td class="r">${num(last.mc.policy.count)}</td><td>${esc(STATUS[mc])}</td></tr>
</table>
<p class="mut">Under this policy, against limits of ${(limits.visaRatio * 100).toFixed(1)}% with ${num(limits.visaCount)} reports for Visa, and ${(limits.ecmRatio * 100).toFixed(1)}% with ${num(limits.ecmCount)} for Mastercard early warning. All channels are counted${last.partial ? ". The month is incomplete, so its ratios run low" : ""}. Fraud labels stand in for disputes unless the file has them. Check the current limits with your acquirer.</p>`
    : `<p class="mut">The file has too little to work out the programs' monthly ratios.</p>`
}

<h2>Assumptions</h2>
<p class="mut">Fraud let through costs ${esc(String(costs.fraudMultiple))} times its amount. A review costs ${m(costs.reviewCost)}. A declined genuine payment costs ${Math.round(costs.declineShare * 100)}% of its amount. A review done in time is assumed to stop any fraud it sees. Fraud is the file's own label. Nothing here is a forecast.</p>
<p class="note">${rate && view !== d.currency ? `Converted from ${esc(d.currency)} to ${esc(view)} at ${esc(rate.source)}, ${esc(rate.date)}. ` : `Shown in the file's own currency, ${esc(d.currency)}. `}Every figure was measured on the data above. No payment rows are included.</p>
</main></body></html>`;
}
