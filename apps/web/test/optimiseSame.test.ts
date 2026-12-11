import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTER_COSTS, buildLedger, evaluateAt, optimise, priceAt, type Limits4, type Row, type RouterCosts } from "../src/engine/evPolicyOptimizer";
// The version before the allocation-free rewrite, kept as the reference the new one must reproduce.
import { optimiseReference } from "./optimiseReference";

function ledger(n: number, seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const rows: Row[] = [];
  for (let i = 0; i < n; i++) {
    const fraud = rnd() < 0.04 ? 1 : 0;
    const p = Math.min(0.999, Math.max(0.001, fraud ? 0.35 + rnd() * 0.65 : rnd() * rnd() * 0.8));
    rows.push({ p, amount: 50 + Math.floor(rnd() * rnd() * 20_000), fraud: fraud as 0 | 1 });
  }
  return buildLedger(rows);
}

describe("allocation-free pricing", () => {
  const L = ledger(3000, 11);
  it("agrees with evaluateAt to the last bit on many policies", () => {
    const out = new Float64Array(3);
    let s = 5;
    const rnd = () => ((s = (s * 22695477 + 1) >>> 0) / 2 ** 32);
    for (let k = 0; k < 400; k++) {
      const a = [Math.floor(rnd() * (L.n + 1)), Math.floor(rnd() * (L.n + 1)), Math.floor(rnd() * (L.n + 1))].sort((x, y) => x - y);
      priceAt(L, a[0], a[1], a[2], DEFAULT_ROUTER_COSTS, out);
      const o = evaluateAt(L, a[0], a[1], a[2], DEFAULT_ROUTER_COSTS);
      expect(out[0]).toBe(o.profit);
      expect(out[1]).toBe(o.chargebackBps);
      expect(out[2]).toBe(o.approval);
    }
  });
});

describe("the search gives the same answer as before", () => {
  const cases: [string, number, number, Limits4, Partial<RouterCosts>][] = [
    ["default limits", 2500, 3, { maxBps: 15, minApproval: 0.97 }, {}],
    ["a tight cap that cannot be met", 2500, 4, { maxBps: 1, minApproval: 0.995 }, {}],
    ["a loose cap", 2000, 5, { maxBps: 400, minApproval: 0.5 }, {}],
    ["expensive reviews", 2500, 6, { maxBps: 20, minApproval: 0.96 }, { review: 4000 }],
    ["a small file", 150, 7, { maxBps: 15, minApproval: 0.97 }, {}],
  ];
  for (const [name, n, seed, limits, patch] of cases)
    it(name, () => {
      const L = ledger(n, seed);
      const c = { ...DEFAULT_ROUTER_COSTS, ...patch };
      const a = optimise(L, c, limits, 60);
      const b = optimiseReference(L, c, limits, 60);
      expect(a.cuts).toEqual(b.cuts);
      expect(a.feasible).toBe(b.feasible);
      expect(a.tried).toBe(b.tried);
      expect(a.outcome).toEqual(b.outcome);
      expect(a.frontier).toEqual(b.frontier);
    });
});

describe("speed", () => {
  it("searches the default grid on a large ledger without allocating per policy", () => {
    const L = ledger(60_000, 9);
    const t0 = performance.now();
    const o = optimise(L, DEFAULT_ROUTER_COSTS, { maxBps: 15, minApproval: 0.97 });
    const ms = performance.now() - t0;
    expect(o.tried).toBeGreaterThan(100_000);
    expect(ms).toBeLessThan(5000);
  });
});
