import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { aucSe, stability } from "../src/engine/stability";

describe("AUC standard error", () => {
  it("matches a hand calculation (A=0.8, 10 fraud, 90 genuine)", () => {
    expect(aucSe(0.8, 10, 90)).toBeCloseTo(0.086467, 4);
  });
  it("shrinks as the sample grows", () => {
    expect(aucSe(0.8, 100, 900)).toBeLessThan(aucSe(0.8, 10, 90) / 2);
  });
  it("is zero for a perfect ranking", () => {
    expect(aucSe(1, 20, 80)).toBeCloseTo(0, 12);
  });
});

/** A file where, per window, fraud gets `fraudScore` and genuine gets `genuineScore`, plus jitter. */
function file(windows: { fraudShift: number }[], per = 400, fraudPer = 40): Dataset {
  const t: number[] = [];
  const amount: number[] = [];
  const fraud: (0 | 1)[] = [];
  const s: number[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  windows.forEach((w, wi) => {
    for (let i = 0; i < per; i++) {
      const f = i % Math.round(per / fraudPer) === 0 ? 1 : 0;
      t.push((wi * per + i) * 60);
      amount.push(100);
      fraud.push(f as 0 | 1);
      s.push(rnd() * 0.5 + (f ? w.fraudShift : 0));
    }
  });
  return { kind: "own", name: "x", currency: "EUR", timeKind: "epoch", t, amount, fraud, models: ["m"], modelNames: { m: "m" }, score: { m: s }, probabilities: { m: true }, cats: {}, why: {}, features: [] };
}

describe("score quality over time", () => {
  it("calls a score that stays equally good steady", () => {
    const r = stability(file(Array.from({ length: 4 }, () => ({ fraudShift: 0.4 }))), "m")!;
    // 160 fraud cases, at most six windows: each holds about 26 or 27 of them.
    expect(r.windows).toHaveLength(6);
    expect(r.verdict).toBe("steady");
    expect(r.windows.reduce((a, w) => a + w.fraud, 0)).toBe(160);
    for (const w of r.windows) {
      expect(w.fraud).toBeGreaterThanOrEqual(26);
      expect(w.fraud).toBeLessThanOrEqual(27);
      expect(w.lo).toBeLessThan(w.auc);
      expect(w.hi).toBeGreaterThanOrEqual(w.auc);
    }
  });
  it("sees a score that stops working", () => {
    const r = stability(file([{ fraudShift: 0.45 }, { fraudShift: 0.3 }, { fraudShift: 0.1 }, { fraudShift: 0 }]), "m")!;
    expect(r.verdict).toBe("fell");
    expect(r.last.auc).toBeLessThan(r.first.auc);
    expect(r.last.hi).toBeLessThan(r.first.lo);
  });
  it("sees a score that gets better, and does not call a small wobble a change", () => {
    expect(stability(file([{ fraudShift: 0 }, { fraudShift: 0.1 }, { fraudShift: 0.3 }, { fraudShift: 0.45 }]), "m")!.verdict).toBe("rose");
    expect(stability(file([{ fraudShift: 0.3 }, { fraudShift: 0.3 }, { fraudShift: 0.28 }]), "m")!.verdict).toBe("steady");
  });
  it("says nothing when there is too little fraud to split", () => {
    expect(stability(file([{ fraudShift: 0.4 }], 400, 12), "m")).toBeNull();
  });
});
