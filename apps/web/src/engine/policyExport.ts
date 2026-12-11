/**
 * The chosen policy as data a rules engine can read, with what it measured on the file it was tuned on.
 * No payment rows, no file name beyond what the user called it, no link.
 *
 * How a payment is decided: take the band its score falls in (block at or above `block`, review at or
 * above `review`, otherwise approve), then raise it to the most severe action of any enabled rule whose
 * condition holds. Rules only ever make a decision stricter.
 */
import type { Dataset } from "./dataset";
import type { Costs, Outcome, Staffing, Thresholds } from "./policy";
import { shiftShare } from "./policy";
import type { Rule } from "./rules";

export const POLICY_SCHEMA = "fraudlens.policy/1";

export type PolicyExport = {
  schema: typeof POLICY_SCHEMA;
  madeAt: string;
  decision: "most_severe_of_score_band_and_matching_rules";
  score: { name: string; probability: boolean; block: number | null; review: number | null; note: string };
  rules: { when: string; action: string; enabled: boolean }[];
  team: { analysts: number; minutesPerReview: number; approveUnreviewedAfterMinutes: number; queueOrder: "riskiest" | "oldest"; hours: { from: number; to: number; utcOffset: number } | null };
  costs: { currency: string; fraudMultiple: number; reviewCost: number; declineShareOfAmount: number };
  measured: {
    on: { payments: number; kind: "public" | "own"; matureOnly: boolean };
    fraudStopped: { payments: number; amount: number };
    fraudLost: { payments: number; amount: number; timedOutInReview: number };
    genuineDeclined: { payments: number; amount: number };
    reviews: { sent: number; done: number; timedOut: number };
    cost: { total: number; fraud: number; reviews: number; declines: number; withoutScreening: number };
  };
};

/** A line that is off (infinite) is exported as null, since JSON has no infinity. */
const finite = (v: number): number | null => (Number.isFinite(v) ? +v.toPrecision(8) : null);

export function policyExport(i: { d: Dataset; model: string; th: Thresholds; costs: Costs; staffing: Staffing; rules: Rule[]; o: Outcome; mature: boolean; at: Date }): PolicyExport {
  const { d, model, th, costs, staffing, rules, o, mature, at } = i;
  const h = staffing.hours && shiftShare(staffing.hours) < 1 ? staffing.hours : null;
  const prob = d.probabilities[model];
  return {
    schema: POLICY_SCHEMA,
    madeAt: at.toISOString(),
    decision: "most_severe_of_score_band_and_matching_rules",
    score: {
      name: d.modelNames[model] ?? model,
      probability: prob,
      block: finite(th.block),
      review: finite(th.review),
      note: prob ? "Probabilities between 0 and 1. A line of null is off." : "Raw scores in the file's own scale, higher means riskier. A line of null is off.",
    },
    rules: rules.filter((r) => r.x.trim()).map((r) => ({ when: r.x.trim(), action: r.a, enabled: r.on })),
    team: { analysts: staffing.analysts, minutesPerReview: staffing.minutesPerReview, approveUnreviewedAfterMinutes: staffing.timeoutMinutes, queueOrder: staffing.order === "risk" ? "riskiest" : "oldest", hours: h ? { from: h.from, to: h.to, utcOffset: h.offset } : null },
    costs: { currency: d.currency, fraudMultiple: costs.fraudMultiple, reviewCost: costs.reviewCost, declineShareOfAmount: costs.declineShare },
    measured: {
      on: { payments: d.t.length, kind: d.kind, matureOnly: mature },
      fraudStopped: { payments: o.fraud.stopped, amount: +o.fraud.stoppedAmt.toFixed(2) },
      fraudLost: { payments: o.fraud.lost, amount: +o.fraud.lostAmt.toFixed(2), timedOutInReview: o.fraud.inExpired },
      genuineDeclined: { payments: o.genuine.blocked, amount: +o.genuine.blockedAmt.toFixed(2) },
      reviews: { sent: o.counts.review, done: o.counts.reviewed, timedOut: o.counts.expired },
      cost: { total: +o.cost.total.toFixed(2), fraud: +o.cost.fraud.toFixed(2), reviews: +o.cost.reviews.toFixed(2), declines: +o.cost.declines.toFixed(2), withoutScreening: +o.baseline.toFixed(2) },
    },
  };
}

/** What a rules engine does with the export, written once so the export and a reader agree. */
export function decide(p: Pick<PolicyExport, "score">, score: number, matched: readonly string[]): "approve" | "review" | "block" {
  const rank = { approve: 0, review: 1, block: 2 } as const;
  let band: keyof typeof rank = p.score.block !== null && score >= p.score.block ? "block" : p.score.review !== null && score >= p.score.review ? "review" : "approve";
  for (const a of matched) if (a in rank && rank[a as keyof typeof rank] > rank[band]) band = a as keyof typeof rank;
  return band;
}
