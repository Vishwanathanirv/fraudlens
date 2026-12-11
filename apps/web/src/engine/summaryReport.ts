/**
 * A Markdown summary of the open policy run, to paste into Slack, a ticket or a pull request.
 * Every figure comes from the run on screen; no payment rows and no link are included.
 */
import type { Dataset } from "./dataset";
import type { Drift } from "./drift";
import { shiftShare, type Costs, type Outcome, type Staffing, type Thresholds } from "./policy";
import type { Rule } from "./rules";
import type { Stability } from "./stability";

export type ReportInput = {
  d: Dataset;
  model: string;
  th: Thresholds;
  costs: Costs;
  staffing: Staffing;
  rules: Rule[];
  o: Outcome;
  /** The policy run today, priced the same way, when it is known. */
  current: { label: string; outcome: Outcome } | null;
  mature: boolean;
  /** Payments left out because the old policy blocked them, when that switch is on. */
  leftOutBlocked: number | null;
  drift: Drift | null;
  stability: Stability | null;
  at: Date;
};

const cell = (s: string) => s.replace(/\|/g, "/").replace(/\r?\n/g, " ");
const line = (v: number, prob: boolean) => (!Number.isFinite(v) ? "off" : prob ? `${+(v * 100).toPrecision(3)}%` : String(+v.toPrecision(5)));

export function summaryReport(i: ReportInput): string {
  const { d, model, th, costs, staffing, rules, o, current, mature, leftOutBlocked, drift, stability, at } = i;
  const money = (v: number) => `${d.currency} ${Math.round(v).toLocaleString("en")}`;
  const n = d.t.length;
  const fraudN = d.fraud.reduce<number>((a, b) => a + b, 0);
  const fraudAmt = d.fraud.reduce<number>((a, f, k) => a + (f ? d.amount[k] : 0), 0);
  const genuine = n - fraudN;
  const prob = d.probabilities[model];
  const span = d.t.length > 1 ? (d.t[n - 1] - d.t[0]) / 3600 : 0;
  const live = rules.filter((r) => r.on && r.x.trim());
  const hours = staffing.hours && shiftShare(staffing.hours) < 1 ? staffing.hours : null;
  const pad2 = (v: number) => String(v).padStart(2, "0");

  const cols: { name: string; o: Outcome | null }[] = [{ name: "No screening", o: null }];
  if (current) cols.push({ name: cell(current.label), o: current.outcome });
  cols.push({ name: "This policy", o });
  const sharePct = (v: number, of: number) => (of ? `${((v / of) * 100).toFixed(1)}%` : "n/a");
  const rowsDef: [string, (x: Outcome | null) => string][] = [
    ["Total cost", (x) => money(x ? x.cost.total : o.baseline)],
    ["Saved against no screening", (x) => (x ? money(o.baseline - x.cost.total) : money(0))],
    ["Fraud stopped (money)", (x) => (x ? `${money(x.fraud.stoppedAmt)} (${sharePct(x.fraud.stoppedAmt, fraudAmt)})` : `${money(0)} (0.0%)`)],
    ["Fraud stopped (payments)", (x) => (x ? `${x.fraud.stopped.toLocaleString("en")} of ${fraudN.toLocaleString("en")}` : `0 of ${fraudN.toLocaleString("en")}`)],
    ["Fraud let through per 10,000 payments", (x) => (((x ? x.fraud.lost : fraudN) / n) * 1e4).toFixed(1)],
    ["Genuine declined", (x) => (x ? `${x.genuine.blocked.toLocaleString("en")} (${sharePct(x.genuine.blocked, genuine)})` : "0 (0.0%)")],
    ["Sent to review", (x) => (x ? x.counts.review.toLocaleString("en") : "0")],
    ["Reviews done in time", (x) => (x ? x.counts.reviewed.toLocaleString("en") : "0")],
    ["Reviews timed out", (x) => (x ? x.counts.expired.toLocaleString("en") : "0")],
  ];

  const out: string[] = [
    "# FraudLens audit summary",
    "",
    `Made ${at.toISOString().slice(0, 10)}. Figures are measured on the data below, in ${d.currency}.`,
    "",
    "## Scope",
    `- Data: ${cell(d.name)} (${d.kind === "public" ? "public card data" : /\(synthetic\)/.test(d.name) ? "synthetic, not real payments" : "your file"}), ${n.toLocaleString("en")} payments, ${fraudN.toLocaleString("en")} fraud (${money(fraudAmt)})${span ? `, over ${span >= 48 ? `${(span / 24).toFixed(1)} days` : `${span.toFixed(1)} hours`}` : ""}`,
    `- Score: ${cell(d.modelNames[model] ?? model)}${prob ? " (probability)" : " (raw scale, higher is riskier)"}`,
    `- Labels: ${mature ? "only payments old enough for their reports to be in" : "all payments"}; ${leftOutBlocked === null ? "no payments left out" : `${leftOutBlocked.toLocaleString("en")} payments the old policy blocked were left out (their fraud was never observed)`}`,
    `- Team: ${staffing.analysts} ${staffing.analysts === 1 ? "analyst" : "analysts"}, ${staffing.minutesPerReview} min a review, unreviewed approved after ${staffing.timeoutMinutes} min, ${staffing.order === "risk" ? "riskiest" : "oldest"} first${hours ? `, working ${pad2(hours.from)}:00 to ${pad2(hours.to)}:00 (UTC${hours.offset >= 0 ? "+" : ""}${hours.offset})` : ", around the clock"}`,
    "",
    "## Policy",
    `- Block at score >= ${line(th.block, prob)}`,
    `- Review from score >= ${line(th.review, prob)}, otherwise approve`,
    ...(live.length ? live.map((r) => `- Rule, ${r.a}: \`${r.x.replace(/`/g, "'")}\``) : ["- No rules"]),
    "",
    "## Comparison",
    `| | ${cols.map((c) => c.name).join(" | ")} |`,
    `| --- | ${cols.map(() => "---").join(" | ")} |`,
    ...rowsDef.map(([name, f]) => `| ${name} | ${cols.map((c) => f(c.o)).join(" | ")} |`),
    "",
    "## Checks",
    drift ? `- Score drift, earlier half against later: ${drift.reading} (stability index ${drift.psi.toFixed(3)})` : "- Score drift: too few payments to split",
    stability
      ? `- Score quality, first window against last: ${stability.first.auc.toFixed(3)} to ${stability.last.auc.toFixed(3)}, ${stability.verdict === "steady" ? "no change beyond chance" : stability.verdict === "fell" ? "worse, beyond chance" : "better, beyond chance"}`
      : "- Score quality over time: too little fraud to judge",
    "",
    "## Assumptions",
    `- Cost of fraud let through: ${costs.fraudMultiple}x its amount; a review: ${money(costs.reviewCost)}; a declined genuine payment: ${Math.round(costs.declineShare * 100)}% of its amount`,
    "- A review done in time is assumed to stop every fraud it sees; a payment whose review timed out is approved",
    `- Fraud is the file's own label${d.kind === "public" ? " (public card data)" : ""}; nothing here is a forecast`,
    "",
  ];
  return out.join("\n");
}
