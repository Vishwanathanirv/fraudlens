import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTER_COSTS, approveAll, buildLedger, evaluate, optimise, type Cuts, type Row, type RouterCosts } from "../src/engine/evPolicyOptimizer";

/** A repeatable ledger where risk really does separate fraud, with noise. */
function rows(n: number, seed = 5): Row[] {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  return Array.from({ length: n }, () => {
    const fraud = rnd() < 0.03 ? 1 : 0;
    const p = Math.min(0.999, Math.max(0.0001, fraud ? 0.25 + rnd() * 0.7 : Math.pow(rnd(), 4) * 0.5));
    return { p, amount: Math.round(200 + rnd() * rnd() * 20000), fraud: fraud as 0 | 1 };
  });
}

/** The same policy priced one payment at a time. */
function naive(rs: Row[], t: Cuts, c: RouterCosts) {
  let profit = 0;
  let chargebacks = 0;
  let completedGenuine = 0;
  let genuine = 0;
  let completed = 0;
  for (const r of rs) {
    if (!r.fraud) genuine++;
    if (r.p < t.t1) {
      if (r.fraud) {
        profit -= r.amount;
        chargebacks++;
        completed++;
      } else {
        profit += c.margin * r.amount;
        completedGenuine++;
        completed++;
      }
    } else if (r.p < Math.max(t.t1, t.t2)) {
      profit -= c.stepUp;
      if (r.fraud) {
        profit -= c.leak * r.amount;
        chargebacks += c.leak;
        completed += c.leak;
      } else {
        profit += c.margin * r.amount * (1 - c.dropoff);
        completedGenuine += 1 - c.dropoff;
        completed += 1 - c.dropoff;
      }
    } else if (r.p < Math.max(t.t1, t.t2, t.t3)) {
      profit -= c.review;
      if (r.fraud) {
        profit -= (1 - c.reviewCatch) * r.amount;
        chargebacks += 1 - c.reviewCatch;
        completed += 1 - c.reviewCatch;
      } else {
        profit += c.margin * r.amount * (1 - c.reviewWrong);
        completedGenuine += 1 - c.reviewWrong;
        completed += 1 - c.reviewWrong;
      }
    }
  }
  return { profit, chargebacks, approval: completedGenuine / genuine, bps: completed > 0 ? (chargebacks / completed) * 1e4 : 0 };
}

describe("pricing a policy", () => {
  const rs = rows(3000);
  const L = buildLedger(rs);
  it("matches a payment-by-payment calculation", () => {
    for (const t of [
      { t1: 0.01, t2: 0.05, t3: 0.4 },
      { t1: 0.002, t2: 0.002, t3: 0.9 },
      { t1: 0.3, t2: 0.3, t3: 0.3 },
      { t1: 0, t2: 0, t3: 0 },
      { t1: 2, t2: 2, t3: 2 },
    ]) {
      const a = evaluate(L, t, DEFAULT_ROUTER_COSTS);
      const b = naive(rs, t, DEFAULT_ROUTER_COSTS);
      expect(a.profit).toBeCloseTo(b.profit, 4);
      expect(a.chargebacks).toBeCloseTo(b.chargebacks, 6);
      expect(a.approval).toBeCloseTo(b.approval, 9);
      expect(a.chargebackBps).toBeCloseTo(b.bps, 6);
    }
  });
  it("counts every payment in exactly one zone", () => {
    const o = evaluate(L, { t1: 0.01, t2: 0.05, t3: 0.4 }, DEFAULT_ROUTER_COSTS);
    const z = o.zones;
    expect(z.approve.payments + z.stepUp.payments + z.review.payments + z.block.payments).toBe(3000);
    expect(z.approve.fraud + z.stepUp.fraud + z.review.fraud + z.block.fraud).toBe(rs.filter((r) => r.fraud).length);
  });
  it("approving everything has no friction and takes every chargeback", () => {
    const o = approveAll(L, DEFAULT_ROUTER_COSTS);
    expect(o.approval).toBe(1);
    expect(o.reviews + o.stepUps).toBe(0);
    expect(o.chargebacks).toBe(rs.filter((r) => r.fraud).length);
  });
});

describe("the optimiser", () => {
  const rs = rows(2500, 9);
  const L = buildLedger(rs);
  const c = DEFAULT_ROUTER_COSTS;
  const randomPolicies = (k: number) => {
    let s = 77;
    const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
    return Array.from({ length: k }, () => {
      const v = [rnd() ** 3, rnd() ** 3, rnd() ** 2].sort((a, b) => a - b);
      return { t1: v[0], t2: v[1], t3: v[2] };
    });
  };
  it("never loses to approve-everything or to random policies", () => {
    const best = optimise(L, c, { maxBps: 1e9, minApproval: 0 });
    expect(best.feasible).toBe(true);
    expect(best.outcome.profit).toBeGreaterThanOrEqual(approveAll(L, c).profit);
    for (const t of randomPolicies(1500)) expect(best.outcome.profit).toBeGreaterThanOrEqual(evaluate(L, t, c).profit - 1e-6);
  });
  it("keeps to both limits when it can, and the cutoffs it returns reproduce its numbers", () => {
    const limits = { maxBps: 20, minApproval: 0.97 };
    const best = optimise(L, c, limits);
    expect(best.feasible).toBe(true);
    expect(best.outcome.chargebackBps).toBeLessThanOrEqual(limits.maxBps);
    expect(best.outcome.approval).toBeGreaterThanOrEqual(limits.minApproval);
    const again = evaluate(L, best.cuts, c);
    expect(again.profit).toBeCloseTo(best.outcome.profit, 6);
    // Nothing random that also meets the limits does better.
    for (const t of randomPolicies(1500)) {
      const o = evaluate(L, t, c);
      if (o.chargebackBps <= limits.maxBps && o.approval >= limits.minApproval) expect(best.outcome.profit).toBeGreaterThanOrEqual(o.profit - 1e-6);
    }
  });
  it("a tighter chargeback limit never earns more", () => {
    const loose = optimise(L, c, { maxBps: 60, minApproval: 0.9 });
    const tight = optimise(L, c, { maxBps: 8, minApproval: 0.9 });
    expect(tight.outcome.profit).toBeLessThanOrEqual(loose.outcome.profit + 1e-6);
  });
  it("says so when no policy can meet the limits, and returns the fewest chargebacks", () => {
    const best = optimise(L, c, { maxBps: -1, minApproval: 0.9 });
    expect(best.feasible).toBe(false);
    for (const t of randomPolicies(500)) {
      const o = evaluate(L, t, c);
      if (o.approval >= 0.9) expect(best.outcome.chargebackBps).toBeLessThanOrEqual(o.chargebackBps + 1e-9);
    }
  });
  it("returns a frontier where each step trades more chargebacks for more profit", () => {
    const { frontier } = optimise(L, c, { maxBps: 1e9, minApproval: 0.5 });
    expect(frontier.length).toBeGreaterThan(5);
    for (let i = 1; i < frontier.length; i++) {
      expect(frontier[i].bps).toBeGreaterThanOrEqual(frontier[i - 1].bps);
      expect(frontier[i].profit).toBeGreaterThan(frontier[i - 1].profit);
    }
  });
});

describe("when the limits cannot be met", () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({ p: (i + 1) / 401, amount: 100 + i, fraud: (i % 40 === 0 ? 1 : 0) as 0 | 1 }));
  const L = buildLedger(rows);
  it("keeps the approval floor instead of blocking everyone to look safe", () => {
    const o = optimise(L, DEFAULT_ROUTER_COSTS, { maxBps: 0, minApproval: 0.9 });
    expect(o.feasible).toBe(false);
    expect(o.outcome.approval).toBeGreaterThanOrEqual(0.9);
    expect(o.outcome.zones.block.payments).toBeLessThan(L.n);
  });
  it("falls back to the highest approval when even the floor is unreachable", () => {
    const o = optimise(L, DEFAULT_ROUTER_COSTS, { maxBps: 0, minApproval: 1.5 });
    expect(o.feasible).toBe(false);
    expect(o.outcome.approval).toBeCloseTo(1, 9);
  });
  it("reports exactly the policy its cutoffs reproduce", () => {
    const o = optimise(L, DEFAULT_ROUTER_COSTS, { maxBps: 200, minApproval: 0.9 });
    const again = evaluate(L, o.cuts, DEFAULT_ROUTER_COSTS);
    expect(again.profit).toBeCloseTo(o.outcome.profit, 6);
    expect(again.approval).toBeCloseTo(o.outcome.approval, 12);
    expect(o.feasible).toBe(o.outcome.chargebackBps <= 200 && o.outcome.approval >= 0.9);
  });
});
