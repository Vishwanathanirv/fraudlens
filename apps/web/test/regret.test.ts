import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { evaluate, type Costs, type Staffing } from "../src/engine/policy";
import { gains, marginal, regret, stepSize } from "../src/engine/regret";

// id: amount, fraud, score
const rows: [number, 0 | 1, number][] = [
  [1000, 1, 0.95], // blocked, fraud stopped
  [200, 0, 0.9], // blocked, genuine declined
  [500, 1, 0.5], // reviewed, fraud stopped
  [300, 0, 0.45], // reviewed, genuine
  [800, 1, 0.1], // approved, fraud missed
  [100, 0, 0.05], // approved, genuine passed
];
const d: Dataset = { kind: "own", name: "x", currency: "INR", timeKind: "epoch", t: rows.map((_, i) => i * 60), amount: rows.map((r) => r[0]), fraud: rows.map((r) => r[1]), models: ["m"], modelNames: { m: "m" }, score: { m: rows.map((r) => r[2]) }, probabilities: { m: true }, cats: {}, why: {}, features: [] };
const costs: Costs = { fraudMultiple: 2, reviewCost: 5, declineShare: 0.1 };
const team: Staffing = { analysts: 10, minutesPerReview: 1, timeoutMinutes: 1e6, order: "risk" };
const th = { block: 0.9, review: 0.4 };
const o = evaluate(d, "m", th, costs, team);

describe("the regret matrix, by hand", () => {
  const r = regret(d, o, costs);
  it("fraud stopped: 1000 blocked and 500 reviewed, worth 2x each", () => {
    expect(r.fraudStopped).toEqual({ payments: 2, amount: 1500, saved: 3000 });
  });
  it("fraud missed: the 800 approved, costing 2x", () => {
    expect(r.fraudMissed).toEqual({ payments: 1, amount: 800, cost: 1600, timedOutInReview: 0 });
  });
  it("genuine stopped: 200 declined at 10% and one genuine review at 5", () => {
    expect(r.genuineStopped).toEqual({ blocked: 1, blockedAmount: 200, declineCost: 20, reviewed: 1, reviewCost: 5, cost: 25 });
  });
  it("genuine passed: the 100 payment only", () => {
    expect(r.genuinePassed).toEqual({ payments: 1, amount: 100 });
  });
  it("accounts for every payment exactly once", () => {
    const n = r.fraudStopped.payments + r.fraudMissed.payments + r.genuineStopped.blocked + r.genuineStopped.reviewed + r.genuinePassed.payments;
    expect(n).toBe(6);
  });
  it("reviews cost both reviews, fraud and genuine", () => {
    expect(r.reviewsDone).toBe(2);
    expect(r.reviewsCost).toBe(10);
  });
  it("money agrees with the total cost: missed + friction + all reviews on fraud = total", () => {
    // total = lost fraud 1600 + reviews 10 + declines 20 = 1630
    expect(o.cost.total).toBe(1630);
    expect(r.fraudMissed.cost + r.genuineStopped.declineCost + r.reviewsCost).toBe(1630);
  });
});

describe("moving the block line", () => {
  it("tightening from 0.9 to 0.88 changes nothing here, and loosening past 0.95 lets the 1000 fraud through", () => {
    const m = marginal(d, "m", th, costs, team, o)!;
    expect(m.delta).toBe(0.02);
    expect(m.tighter).toMatchObject({ dTotal: 0, dFraudStopped: 0, dGenuineBlocked: 0 });
    // block at 0.92: payment 0.9 (genuine 200) moves from block to review: decline cost -20, review cost +5, nothing else changes
    expect(m.looser!.block).toBeCloseTo(0.92, 12);
    expect(m.looser).toMatchObject({ dDeclineCost: -20, dReviewCost: 5, dFraudCost: 0, dTotal: -15, dGenuineBlocked: -1 });
  });
  it("the review line follows the block line down so it never sits above it", () => {
    const m = marginal(d, "m", { block: 0.41, review: 0.4 }, costs, team, evaluate(d, "m", { block: 0.41, review: 0.4 }, costs, team))!;
    expect(m.tighter!.block).toBeCloseTo(0.39, 12);
    expect(m.tighter!.review).toBeCloseTo(0.39, 12);
  });
  it("has nothing to say when the block line is off, and refuses a line outside 0 to 1", () => {
    expect(marginal(d, "m", { block: Infinity, review: 0.4 }, costs, team, o)).toBeNull();
    const m = marginal(d, "m", { block: 0.99, review: 0.4 }, costs, team, evaluate(d, "m", { block: 0.99, review: 0.4 }, costs, team))!;
    expect(m.looser).toBeNull();
  });
  it("steps 2% of the range when the score is not a probability", () => {
    const raw: Dataset = { ...d, probabilities: { m: false }, score: { m: [0, 100, 50, 25, 75, 10] } };
    expect(stepSize(raw, "m")).toBeCloseTo(2, 12);
  });
});

describe("lift and gains", () => {
  // 100 payments, scores 100 down to 1, fraud only in the top 5 by score
  const n = 100;
  const g = gains({ ...d, t: Array.from({ length: n }, (_, i) => i), amount: Array(n).fill(1), fraud: Array.from({ length: n }, (_, i) => (i < 5 ? 1 : 0)) as (0 | 1)[], score: { m: Array.from({ length: n }, (_, i) => n - i) } }, "m")!;
  it("finds all the fraud in the top decile, a lift of 10", () => {
    expect(g.deciles).toHaveLength(10);
    expect(g.deciles[0]).toMatchObject({ payments: 10, fraud: 5, cumFraud: 5, gain: 1, lift: 10 });
    expect(g.liftTop).toBe(10);
  });
  it("is level with random at the bottom: the last decile has cumulative share 1 over share 1", () => {
    expect(g.deciles[9]).toMatchObject({ cumPayments: 100, gain: 1, lift: 1 });
  });
  it("is 1 for a score that carries no information", () => {
    const flat = gains({ ...d, t: Array.from({ length: n }, (_, i) => i), amount: Array(n).fill(1), fraud: Array.from({ length: n }, (_, i) => (i % 10 === 0 ? 1 : 0)) as (0 | 1)[], score: { m: Array(n).fill(0.5) } }, "m")!;
    // ties keep file order, so the top decile holds positions 0..9: exactly one fraud of ten, lift 1
    expect(flat.liftTop).toBeCloseTo(1, 12);
  });
  it("needs enough payments and some fraud", () => {
    expect(gains(d, "m")).toBeNull();
  });
});
