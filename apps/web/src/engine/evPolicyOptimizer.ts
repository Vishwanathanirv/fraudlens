/**
 * The four-zone router: calibrated risk and amount decide Approve, Step-up (an authentication
 * challenge), Review (an analyst) or Block, with three cutoffs t1 <= t2 <= t3 on the probability.
 *
 * A history is judged in expectation, not by sampling: a step-up lets a stated share of fraud
 * through and loses a stated share of genuine customers; a review catches a stated share of fraud
 * and wrongly declines a few genuine ones. Rows are kept sorted by probability, so each zone is
 * one contiguous range and any policy is priced in constant time from prefix sums. That is what
 * lets every triple of cutoffs on a fine grid be tried, exactly, in a few milliseconds.
 */

export type Row = { p: number; amount: number; fraud: 0 | 1 };

export type Ledger = {
  n: number;
  p: Float64Array;
  /** Prefix sums over rows in ascending probability: entry i covers rows 0..i-1. */
  count: Float64Array;
  fraudCount: Float64Array;
  fraudAmount: Float64Array;
  genuineAmount: Float64Array;
};

export function buildLedger(rows: readonly Row[]): Ledger {
  const s = [...rows].sort((a, b) => a.p - b.p);
  const n = s.length;
  const L: Ledger = { n, p: new Float64Array(n), count: new Float64Array(n + 1), fraudCount: new Float64Array(n + 1), fraudAmount: new Float64Array(n + 1), genuineAmount: new Float64Array(n + 1) };
  s.forEach((r, i) => {
    L.p[i] = r.p;
    L.count[i + 1] = i + 1;
    L.fraudCount[i + 1] = L.fraudCount[i] + r.fraud;
    L.fraudAmount[i + 1] = L.fraudAmount[i] + (r.fraud ? r.amount : 0);
    L.genuineAmount[i + 1] = L.genuineAmount[i] + (r.fraud ? 0 : r.amount);
  });
  return L;
}

export type RouterCosts = {
  /** Cost of one analyst review. */
  review: number;
  /** Cost of one step-up challenge. */
  stepUp: number;
  /** Share of genuine customers who give up at a step-up. */
  dropoff: number;
  /** Share of a genuine sale kept as profit, and so lost when it is declined. */
  margin: number;
  /** Share of fraud that gets through a step-up. */
  leak: number;
  /** Share of fraud an analyst catches. */
  reviewCatch: number;
  /** Share of genuine payments an analyst wrongly declines. */
  reviewWrong: number;
};

export const DEFAULT_ROUTER_COSTS: RouterCosts = { review: 150, stepUp: 3, dropoff: 0.12, margin: 0.1, leak: 0.2, reviewCatch: 0.92, reviewWrong: 0.03 };

export type Cuts = { t1: number; t2: number; t3: number };

export type Zone4 = { payments: number; fraud: number; fraudAmount: number; genuineAmount: number };

export type Outcome4 = {
  zones: Record<"approve" | "stepUp" | "review" | "block", Zone4>;
  profit: number;
  /** Chargebacks (fraud that got through), as a count and per ten thousand completed payments. */
  chargebacks: number;
  chargebackBps: number;
  /** Share of genuine payments that completed. */
  approval: number;
  fraudLoss: number;
  reviews: number;
  stepUps: number;
};

/** First row index whose probability is at least `t`. */
export function lowerBound(p: Float64Array, t: number): number {
  let lo = 0;
  let hi = p.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Prices the policy that cuts at row indices i1 <= i2 <= i3. */
export function evaluateAt(L: Ledger, i1: number, i2: number, i3: number, c: RouterCosts): Outcome4 {
  const seg = (a: number, b: number): Zone4 & { genuine: number } => {
    const payments = L.count[b] - L.count[a];
    const fraud = L.fraudCount[b] - L.fraudCount[a];
    return { payments, fraud, fraudAmount: L.fraudAmount[b] - L.fraudAmount[a], genuineAmount: L.genuineAmount[b] - L.genuineAmount[a], genuine: payments - fraud };
  };
  const a = seg(0, i1);
  const s = seg(i1, i2);
  const r = seg(i2, i3);
  const k = seg(i3, L.n);
  const total = seg(0, L.n);
  const profit =
    c.margin * a.genuineAmount - a.fraudAmount +
    c.margin * s.genuineAmount * (1 - c.dropoff) - s.fraudAmount * c.leak - c.stepUp * s.payments +
    c.margin * r.genuineAmount * (1 - c.reviewWrong) - r.fraudAmount * (1 - c.reviewCatch) - c.review * r.payments;
  const chargebacks = a.fraud + s.fraud * c.leak + r.fraud * (1 - c.reviewCatch);
  const completedGenuine = a.genuine + s.genuine * (1 - c.dropoff) + r.genuine * (1 - c.reviewWrong);
  const completed = completedGenuine + chargebacks;
  const z = ({ payments, fraud, fraudAmount, genuineAmount }: Zone4): Zone4 => ({ payments, fraud, fraudAmount, genuineAmount });
  return {
    zones: { approve: z(a), stepUp: z(s), review: z(r), block: z(k) },
    profit,
    chargebacks,
    chargebackBps: completed > 0 ? (chargebacks / completed) * 1e4 : 0,
    approval: total.genuine > 0 ? completedGenuine / total.genuine : 1,
    fraudLoss: a.fraudAmount + s.fraudAmount * c.leak + r.fraudAmount * (1 - c.reviewCatch),
    reviews: r.payments,
    stepUps: s.payments,
  };
}

/**
 * The three numbers the search compares, written into `out` as [profit, chargebacks per ten thousand,
 * genuine approval] without allocating, so a search of hundreds of thousands of policies stays cheap.
 * The arithmetic is the same, operation for operation, as `evaluateAt`, so the two agree exactly.
 */
export function priceAt(L: Ledger, i1: number, i2: number, i3: number, c: RouterCosts, out: Float64Array): void {
  const n = L.n;
  const aPay = L.count[i1] - L.count[0];
  const aFraud = L.fraudCount[i1] - L.fraudCount[0];
  const aFA = L.fraudAmount[i1] - L.fraudAmount[0];
  const aGA = L.genuineAmount[i1] - L.genuineAmount[0];
  const sPay = L.count[i2] - L.count[i1];
  const sFraud = L.fraudCount[i2] - L.fraudCount[i1];
  const sFA = L.fraudAmount[i2] - L.fraudAmount[i1];
  const sGA = L.genuineAmount[i2] - L.genuineAmount[i1];
  const rPay = L.count[i3] - L.count[i2];
  const rFraud = L.fraudCount[i3] - L.fraudCount[i2];
  const rFA = L.fraudAmount[i3] - L.fraudAmount[i2];
  const rGA = L.genuineAmount[i3] - L.genuineAmount[i2];
  const totalGenuine = L.count[n] - L.count[0] - (L.fraudCount[n] - L.fraudCount[0]);
  const profit =
    c.margin * aGA - aFA +
    c.margin * sGA * (1 - c.dropoff) - sFA * c.leak - c.stepUp * sPay +
    c.margin * rGA * (1 - c.reviewWrong) - rFA * (1 - c.reviewCatch) - c.review * rPay;
  const chargebacks = aFraud + sFraud * c.leak + rFraud * (1 - c.reviewCatch);
  const completedGenuine = aPay - aFraud + (sPay - sFraud) * (1 - c.dropoff) + (rPay - rFraud) * (1 - c.reviewWrong);
  const completed = completedGenuine + chargebacks;
  out[0] = profit;
  out[1] = completed > 0 ? (chargebacks / completed) * 1e4 : 0;
  out[2] = totalGenuine > 0 ? completedGenuine / totalGenuine : 1;
}

export function evaluate(L: Ledger, cuts: Cuts, c: RouterCosts): Outcome4 {
  const i1 = lowerBound(L.p, cuts.t1);
  const i2 = Math.max(i1, lowerBound(L.p, cuts.t2));
  const i3 = Math.max(i2, lowerBound(L.p, cuts.t3));
  return evaluateAt(L, i1, i2, i3, c);
}

export type Limits4 = { maxBps: number; minApproval: number };
export type Frontier = { bps: number; profit: number; cuts: Cuts }[];

export type Optimum = { cuts: Cuts; outcome: Outcome4; feasible: boolean; frontier: Frontier; tried: number };

/** Row indices to try as cutoffs: dense where fraud lives (the top of the ranking), sparse below. */
function candidates(n: number, steps: number): number[] {
  const set = new Set<number>([0, n]);
  for (let j = 0; j <= steps; j++) set.add(n - Math.round(Math.pow(n, j / steps))); // log-spaced counts from the top
  for (let j = 0; j <= 20; j++) set.add(Math.round((n * j) / 20));
  return [...set].filter((i) => i >= 0 && i <= n).sort((a, b) => a - b);
}

/** A cutoff that sits between two rows, so the policy reproduces exactly when typed back in. */
function cutAt(L: Ledger, i: number): number {
  if (i <= 0) return 0;
  if (i >= L.n) return 1.0001;
  return (L.p[i - 1] + L.p[i]) / 2;
}

/**
 * The most profitable cutoffs that keep chargebacks at or under `maxBps` and genuine approval at
 * or over `minApproval`. When nothing qualifies, the policy with the fewest chargebacks among those that
 * still meet the approval floor, so the fallback never turns away customers to look safe (blocking
 * everything completes nothing and would otherwise read as zero chargebacks).
 * Also returns the Pareto frontier of profit against chargeback rate over every policy tried.
 */
export function optimise(L: Ledger, c: RouterCosts, limits: Limits4, steps = 110): Optimum {
  const cand = candidates(L.n, steps);
  const m = cand.length;
  // Every policy that meets the approval floor is kept as three typed-array entries, not an object each.
  const total = (m * (m + 1) * (m + 2)) / 6;
  const ptBps = new Float64Array(total);
  const ptProfit = new Float64Array(total);
  const ptAt = new Int32Array(total * 3);
  let kept = 0;
  const out = new Float64Array(3);
  let best = -1; // index into the kept arrays of the most profitable policy inside both limits
  let bestProfit = -Infinity;
  let fewestAt: [number, number, number] | null = null;
  let fProfit = 0;
  let fBps = 0;
  let fApproval = 0;
  let tried = 0;
  for (let x = 0; x < m; x++) {
    for (let y = x; y < m; y++) {
      for (let z = y; z < m; z++) {
        priceAt(L, cand[x], cand[y], cand[z], c, out);
        tried++;
        const profit = out[0];
        const bps = out[1];
        const approval = out[2];
        const ok = approval >= limits.minApproval;
        if (ok) {
          ptBps[kept] = bps;
          ptProfit[kept] = profit;
          ptAt[kept * 3] = cand[x];
          ptAt[kept * 3 + 1] = cand[y];
          ptAt[kept * 3 + 2] = cand[z];
          if (bps <= limits.maxBps && profit > bestProfit) {
            best = kept;
            bestProfit = profit;
          }
          kept++;
        }
        const fOk = fewestAt !== null && fApproval >= limits.minApproval;
        const better = !fewestAt || (ok && !fOk) || (ok === fOk && (ok ? bps < fBps || (bps === fBps && profit > fProfit) : approval > fApproval));
        if (better) {
          fewestAt = [cand[x], cand[y], cand[z]];
          fProfit = profit;
          fBps = bps;
          fApproval = approval;
        }
      }
    }
  }
  const at: [number, number, number] = best >= 0 ? [ptAt[best * 3], ptAt[best * 3 + 1], ptAt[best * 3 + 2]] : fewestAt!;
  const cuts = { t1: cutAt(L, at[0]), t2: cutAt(L, at[1]), t3: cutAt(L, at[2]) };
  // Frontier: sweeping chargeback rate upwards, keep each policy that beats every cleaner one.
  const order = new Uint32Array(kept);
  for (let i = 0; i < kept; i++) order[i] = i;
  order.sort((a, b) => ptBps[a] - ptBps[b] || ptProfit[b] - ptProfit[a]);
  const frontier: Frontier = [];
  let top = -Infinity;
  for (const i of order) {
    if (ptProfit[i] > top) {
      top = ptProfit[i];
      frontier.push({ bps: ptBps[i], profit: ptProfit[i], cuts: { t1: cutAt(L, ptAt[i * 3]), t2: cutAt(L, ptAt[i * 3 + 1]), t3: cutAt(L, ptAt[i * 3 + 2]) } });
    }
  }
  return { cuts, outcome: evaluate(L, cuts, c), feasible: best >= 0, frontier, tried };
}

/** Reference policies priced on the same ledger. */
export const approveAll = (L: Ledger, c: RouterCosts) => evaluateAt(L, L.n, L.n, L.n, c);

/** What a shared link carries: cutoffs in basis points of probability, the two limits, the costs you set. */
export type RouteSettings = { t1: number; t2: number; t3: number; maxBps: number; minApproval: number; costs: RouterCosts };
export const DEFAULT_LIMITS4: Limits4 = { maxBps: 15, minApproval: 0.97 };

export const toBp = (t: number) => Math.round(Math.min(1, Math.max(0, t)) * 1e4);
export const fromBp = (bp: number) => bp / 1e4;
