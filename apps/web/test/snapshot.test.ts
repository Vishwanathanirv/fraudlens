import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { evaluate, type Costs, type Staffing } from "../src/engine/policy";
import { changes, delta, figures, pin, valid, type Settings } from "../src/engine/snapshot";

const rows: [number, 0 | 1, number][] = [
  [1000, 1, 0.95],
  [200, 0, 0.9],
  [500, 1, 0.5],
  [300, 0, 0.45],
  [800, 1, 0.1],
  [100, 0, 0.05],
];
const d: Dataset = { kind: "own", name: "x", currency: "INR", timeKind: "epoch", t: rows.map((_, i) => i * 60), amount: rows.map((r) => r[0]), fraud: rows.map((r) => r[1]), models: ["m"], modelNames: { m: "m" }, score: { m: rows.map((r) => r[2]) }, probabilities: { m: true }, cats: {}, why: {}, features: [] };
const costs: Costs = { fraudMultiple: 2, reviewCost: 5, declineShare: 0.1 };
const team: Staffing = { analysts: 10, minutesPerReview: 1, timeoutMinutes: 1e6, order: "risk" };
const settings = (block: number, review: number): Settings => ({ model: "m", th: { block, review }, costs: { ...costs }, staffing: { ...team }, rules: null, route: null });
const outcome = (s: Settings) => evaluate(d, s.model, s.th, s.costs, s.staffing);

describe("figures, by hand", () => {
  it("reads the policy 0.9 / 0.4", () => {
    const f = figures(outcome(settings(0.9, 0.4)));
    // blocked: 1000 fraud, 200 genuine. reviewed: 500 fraud, 300 genuine. approved: 800 fraud, 100 genuine.
    expect(f).toMatchObject({ fraudStopped: 2, fraudStoppedAmt: 1500, fraudLet: 1, fraudLetAmt: 800, genuineDeclined: 1, declinedAmt: 200, reviewsSent: 2, reviewsDone: 2, reviewsTimedOut: 0 });
    // total = 800*2 + 2 reviews*5 + 200*0.1 = 1630; no screening = 2300*2 = 4600
    expect(f.total).toBe(1630);
    expect(f.saved).toBe(4600 - 1630);
  });
});

describe("the delta, B minus A", () => {
  it("is signed and exact: tightening the review line to 0.05 adds the 800 fraud and the 100 genuine to review", () => {
    const a = figures(outcome(settings(0.9, 0.4)));
    const b = figures(outcome(settings(0.9, 0.05)));
    const rows = Object.fromEntries(delta(a, b).map((r) => [r.key, r.delta]));
    // the 800 fraud is now reviewed: stopped +800 (1 payment), let through -800; two more reviews sent (0.1 and 0.05 payments)
    expect(rows.fraudStoppedAmt).toBe(800);
    expect(rows.fraudStopped).toBe(1);
    expect(rows.fraudLetAmt).toBe(-800);
    expect(rows.reviewsSent).toBe(2);
    // cost: fraud -1600, reviews +10, declines 0
    expect(rows.total).toBe(-1590);
    expect(rows.saved).toBe(1590);
  });
  it("is zero on every row against itself", () => {
    const a = figures(outcome(settings(0.9, 0.4)));
    expect(delta(a, a).every((r) => r.delta === 0)).toBe(true);
  });
  it("saved and total always move opposite and equal", () => {
    const a = figures(outcome(settings(0.9, 0.4)));
    const b = figures(outcome(settings(0.5, 0.3)));
    const r = Object.fromEntries(delta(a, b).map((x) => [x.key, x.delta]));
    expect(r.saved).toBeCloseTo(-r.total, 9);
  });
});

describe("a pinned snapshot is a copy", () => {
  it("does not change when the settings object it was taken from changes", () => {
    const s = settings(0.9, 0.4);
    const snap = pin(d, s, outcome(s));
    s.th.block = 0.1;
    s.costs.fraudMultiple = 99;
    s.staffing.analysts = 1;
    expect(snap.settings.th.block).toBe(0.9);
    expect(snap.settings.costs.fraudMultiple).toBe(2);
    expect(snap.settings.staffing.analysts).toBe(10);
    expect(snap.figures.total).toBe(1630);
  });
});

describe("scope guard", () => {
  it("is valid only against the data it was pinned on", () => {
    const s = settings(0.9, 0.4);
    const snap = pin(d, s, outcome(s));
    expect(valid(snap, d)).toBe(true);
    expect(valid(snap, { ...d })).toBe(false); // a different dataset object, such as another file or a mature-only view
    expect(valid(snap, null)).toBe(false);
    expect(valid(null, d)).toBe(false);
  });
});

describe("what changed, in words", () => {
  it("names the lines, costs and team that differ and nothing else", () => {
    const a = settings(0.9, 0.4);
    const b: Settings = { ...a, th: { block: 0.8, review: 0.4 }, costs: { ...a.costs, fraudMultiple: 3 }, staffing: { ...a.staffing, analysts: 4 } };
    expect(changes(a, b)).toEqual(["block line 90.00% to 80.00%", "fraud cost 2x to 3x", "analysts 10 to 4"]);
    expect(changes(a, a)).toEqual([]);
  });
});
