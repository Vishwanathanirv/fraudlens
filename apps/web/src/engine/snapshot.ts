/**
 * A pinned policy to compare the live one against. The record holds the settings that made it and the
 * figures it produced, both copied, so later changes to the sliders cannot alter it.
 */
import type { Dataset } from "./dataset";
import type { Costs, Outcome, Staffing, Thresholds } from "./policy";
import type { RouteSettings } from "./evPolicyOptimizer";
import type { Rule } from "./rules";

export type Figures = {
  /** Total cost, and what the policy saved against approving everything. */
  total: number;
  saved: number;
  fraudStopped: number;
  fraudStoppedAmt: number;
  fraudLet: number;
  fraudLetAmt: number;
  genuineDeclined: number;
  declinedAmt: number;
  reviewsSent: number;
  reviewsDone: number;
  reviewsTimedOut: number;
};

export function figures(o: Outcome): Figures {
  return {
    total: o.cost.total,
    saved: o.baseline - o.cost.total,
    fraudStopped: o.fraud.stopped,
    fraudStoppedAmt: o.fraud.stoppedAmt,
    fraudLet: o.fraud.lost,
    fraudLetAmt: o.fraud.lostAmt,
    genuineDeclined: o.genuine.blocked,
    declinedAmt: o.genuine.blockedAmt,
    reviewsSent: o.counts.review,
    reviewsDone: o.counts.reviewed,
    reviewsTimedOut: o.counts.expired,
  };
}

/** Everything needed to put the page back as it was, besides the data itself. */
export type Settings = { model: string; th: Thresholds; costs: Costs; staffing: Staffing; rules: Rule[] | null; /** The router's lines and cap, kept so a restore puts them back; the table compares the two-line policy only. */ route: RouteSettings | null };

export type Snapshot = { settings: Settings; figures: Figures; /** The data it was measured on; a snapshot is never shown against any other. */ on: Dataset };

const copy = <T,>(v: T): T => structuredClone(v);

export function pin(d: Dataset, settings: Settings, o: Outcome): Snapshot {
  return { settings: copy(settings), figures: figures(o), on: d };
}

/** The snapshot, or nothing if the data under it has changed (another file, or a different slice of this one). */
export const valid = (s: Snapshot | null, d: Dataset | null | undefined): s is Snapshot => !!s && !!d && s.on === d;

export type Row = { key: keyof Figures; label: string; money: boolean; /** Is a rise good? Decides the tone. */ goodUp: boolean | null; a: number; b: number; delta: number };

const ROWS: [keyof Figures, string, boolean, boolean | null][] = [
  ["saved", "Saved against no screening", true, true],
  ["total", "Total cost", true, false],
  ["fraudStoppedAmt", "Fraud stopped", true, true],
  ["fraudLetAmt", "Fraud let through", true, false],
  ["fraudStopped", "Fraud payments stopped", false, true],
  ["genuineDeclined", "Genuine declined", false, false],
  ["declinedAmt", "Genuine declined, value", true, false],
  ["reviewsSent", "Sent to review", false, null],
  ["reviewsDone", "Reviews done in time", false, null],
  ["reviewsTimedOut", "Reviews timed out", false, false],
];

/** B minus A, row by row. */
export const delta = (a: Figures, b: Figures): Row[] => ROWS.map(([key, label, money, goodUp]) => ({ key, label, money, goodUp, a: a[key], b: b[key], delta: b[key] - a[key] }));

/** The settings that differ, in words, so the table says what was moved and not only what changed. */
export function changes(a: Settings, b: Settings): string[] {
  const out: string[] = [];
  const pct = (v: number) => (Math.abs(v) <= 1 ? `${(v * 100).toFixed(2)}%` : v.toFixed(2));
  if (a.model !== b.model) out.push(`score ${a.model} to ${b.model}`);
  if (a.th.block !== b.th.block) out.push(`block line ${pct(a.th.block)} to ${pct(b.th.block)}`);
  if (a.th.review !== b.th.review) out.push(`review line ${pct(a.th.review)} to ${pct(b.th.review)}`);
  if (a.costs.fraudMultiple !== b.costs.fraudMultiple) out.push(`fraud cost ${a.costs.fraudMultiple}x to ${b.costs.fraudMultiple}x`);
  if (a.costs.reviewCost !== b.costs.reviewCost) out.push("review cost");
  if (a.costs.declineShare !== b.costs.declineShare) out.push(`decline cost ${Math.round(a.costs.declineShare * 100)}% to ${Math.round(b.costs.declineShare * 100)}%`);
  const sa = a.staffing;
  const sb = b.staffing;
  if (sa.analysts !== sb.analysts) out.push(`analysts ${sa.analysts} to ${sb.analysts}`);
  if (sa.minutesPerReview !== sb.minutesPerReview) out.push(`minutes a review ${sa.minutesPerReview} to ${sb.minutesPerReview}`);
  if (sa.timeoutMinutes !== sb.timeoutMinutes) out.push(`timeout ${sa.timeoutMinutes} to ${sb.timeoutMinutes} min`);
  if (sa.order !== sb.order) out.push(`queue order ${sa.order} to ${sb.order}`);
  if (JSON.stringify(sa.hours ?? null) !== JSON.stringify(sb.hours ?? null)) out.push("team hours");
  if (JSON.stringify(a.rules ?? null) !== JSON.stringify(b.rules ?? null)) out.push("rules");
  if (JSON.stringify(a.route ?? null) !== JSON.stringify(b.route ?? null)) out.push("router lines or cap (not in this table)");
  return out;
}
