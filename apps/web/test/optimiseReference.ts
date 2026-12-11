import { evaluate, evaluateAt, type Frontier, type Ledger, type Limits4, type Optimum, type Outcome4, type RouterCosts } from "../src/engine/evPolicyOptimizer";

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
export function optimiseReference(L: Ledger, c: RouterCosts, limits: Limits4, steps = 110): Optimum {
  const cand = candidates(L.n, steps);
  let best: { o: Outcome4; at: [number, number, number] } | null = null;
  let fewest: { o: Outcome4; at: [number, number, number] } | null = null;
  const pts: { bps: number; profit: number; at: [number, number, number] }[] = [];
  let tried = 0;
  for (let x = 0; x < cand.length; x++) {
    for (let y = x; y < cand.length; y++) {
      for (let z = y; z < cand.length; z++) {
        const o = evaluateAt(L, cand[x], cand[y], cand[z], c);
        tried++;
        if (o.approval >= limits.minApproval) pts.push({ bps: o.chargebackBps, profit: o.profit, at: [cand[x], cand[y], cand[z]] });
        const ok = o.approval >= limits.minApproval;
        const fOk = fewest !== null && fewest.o.approval >= limits.minApproval;
        const better = !fewest || (ok && !fOk) || (ok === fOk && (ok ? o.chargebackBps < fewest.o.chargebackBps || (o.chargebackBps === fewest.o.chargebackBps && o.profit > fewest.o.profit) : o.approval > fewest.o.approval));
        if (better) fewest = { o, at: [cand[x], cand[y], cand[z]] };
        if (o.chargebackBps <= limits.maxBps && o.approval >= limits.minApproval && (!best || o.profit > best.o.profit)) best = { o, at: [cand[x], cand[y], cand[z]] };
      }
    }
  }
  const pick = best ?? fewest!;
  const cuts = { t1: cutAt(L, pick.at[0]), t2: cutAt(L, pick.at[1]), t3: cutAt(L, pick.at[2]) };
  // Frontier: sweeping chargeback rate upwards, keep each policy that beats every cleaner one.
  pts.sort((a, b) => a.bps - b.bps || b.profit - a.profit);
  const frontier: Frontier = [];
  let top = -Infinity;
  for (const p of pts) {
    if (p.profit > top) {
      top = p.profit;
      frontier.push({ bps: p.bps, profit: p.profit, cuts: { t1: cutAt(L, p.at[0]), t2: cutAt(L, p.at[1]), t3: cutAt(L, p.at[2]) } });
    }
  }
  return { cuts, outcome: evaluate(L, cuts, c), feasible: best !== null, frontier, tried };
}

