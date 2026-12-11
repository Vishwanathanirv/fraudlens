/**
 * What the open policy gets right and wrong, in payments and in money, and what moving the block
 * line a little would change. Everything is priced with the same costs as the rest of the page.
 */
import type { Dataset } from "./dataset";
import { evaluate, type Costs, type Outcome, type Staffing, type Thresholds } from "./policy";

/** Fraud and genuine payments, against whether the policy stopped them (blocked, or reviewed in time). */
export type Regret = {
  fraudStopped: { payments: number; amount: number; saved: number };
  fraudMissed: { payments: number; amount: number; cost: number; timedOutInReview: number };
  genuineStopped: { blocked: number; blockedAmount: number; declineCost: number; reviewed: number; reviewCost: number; cost: number };
  genuinePassed: { payments: number; amount: number };
  /** Everything the reviews cost, genuine and fraud alike. */
  reviewsDone: number;
  reviewsCost: number;
};

export function regret(d: Dataset, o: Outcome, costs: Costs): Regret {
  // A genuine payment passes if the policy did not stop it: approved, or its review timed out and it was approved.
  let passed = 0;
  let passedAmt = 0;
  for (let i = 0; i < d.t.length; i++)
    if (!d.fraud[i] && !o.stopped[i]) {
      passed++;
      passedAmt += d.amount[i];
    }
  const declineCost = o.genuine.blockedAmt * costs.declineShare;
  const reviewCost = o.genuine.reviewed * costs.reviewCost;
  return {
    fraudStopped: { payments: o.fraud.stopped, amount: o.fraud.stoppedAmt, saved: o.fraud.stoppedAmt * costs.fraudMultiple },
    fraudMissed: { payments: o.fraud.lost, amount: o.fraud.lostAmt, cost: o.fraud.lostAmt * costs.fraudMultiple, timedOutInReview: o.fraud.inExpired },
    genuineStopped: { blocked: o.genuine.blocked, blockedAmount: o.genuine.blockedAmt, declineCost, reviewed: o.genuine.reviewed, reviewCost, cost: declineCost + reviewCost },
    genuinePassed: { payments: passed, amount: passedAmt },
    reviewsDone: o.counts.reviewed,
    reviewsCost: o.cost.reviews,
  };
}

/** What one move of the block line does, against the policy as it stands. Negative cost is cheaper. */
export type Step = { block: number; review: number; dTotal: number; dFraudCost: number; dDeclineCost: number; dReviewCost: number; dFraudStopped: number; dGenuineBlocked: number };
export type Marginal = { delta: number; tighter: Step | null; looser: Step | null };

/** Half a step of 0.02 in probability, or 2% of the score's range when it is not a probability. */
export function stepSize(d: Dataset, model: string): number {
  if (d.probabilities[model]) return 0.02;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of d.score[model]) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return Math.max(1e-9, (hi - lo) * 0.02);
}

export function marginal(d: Dataset, model: string, th: Thresholds, costs: Costs, staffing: Staffing, o: Outcome, force?: Uint8Array): Marginal | null {
  if (!Number.isFinite(th.block)) return null;
  const delta = stepSize(d, model);
  const prob = d.probabilities[model];
  const price = (block: number): Step | null => {
    if (prob && (block < 0 || block > 1)) return null;
    // The review line never sits above the block line.
    const next: Thresholds = { block, review: Math.min(th.review, block) };
    const n = evaluate(d, model, next, costs, staffing, force);
    return {
      block,
      review: next.review,
      dTotal: n.cost.total - o.cost.total,
      dFraudCost: n.cost.fraud - o.cost.fraud,
      dDeclineCost: n.cost.declines - o.cost.declines,
      dReviewCost: n.cost.reviews - o.cost.reviews,
      dFraudStopped: n.fraud.stopped - o.fraud.stopped,
      dGenuineBlocked: n.genuine.blocked - o.genuine.blocked,
    };
  };
  return { delta, tighter: price(th.block - delta), looser: price(th.block + delta) };
}

/** Payments ranked by score, in ten equal groups: how much of the fraud sits in the top few. */
export type Decile = { payments: number; fraud: number; cumPayments: number; cumFraud: number; /** Share of all fraud found in this group and the ones above it. */ gain: number; /** That share over the share of payments it took: 1 is no better than random. */ lift: number };
export type Gains = { deciles: Decile[]; liftTop: number };

export function gains(d: Dataset, model: string): Gains | null {
  const n = d.t.length;
  const s = d.score[model];
  let fraudTotal = 0;
  for (const f of d.fraud) fraudTotal += f;
  if (n < 50 || fraudTotal < 1) return null;
  // Highest score first; ties by position, so the order is always the same.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => s[b] - s[a] || a - b);
  const deciles: Decile[] = [];
  let cumFraud = 0;
  for (let k = 0; k < 10; k++) {
    const from = Math.round((k * n) / 10);
    const to = Math.round(((k + 1) * n) / 10);
    let fraud = 0;
    for (let j = from; j < to; j++) fraud += d.fraud[order[j]];
    cumFraud += fraud;
    deciles.push({ payments: to - from, fraud, cumPayments: to, cumFraud, gain: cumFraud / fraudTotal, lift: cumFraud / fraudTotal / (to / n) });
  }
  return { deciles, liftTop: deciles[0].lift };
}
