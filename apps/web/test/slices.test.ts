import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { evaluate, type Costs, type Staffing } from "../src/engine/policy";
import { dimensions, netSaved, quartileEdges, segment } from "../src/engine/segments";

const DAY = 86400;
const MON = Date.UTC(2026, 10, 2) / 1000; // 2 November 2026 is a Monday
const SAT = MON + 5 * DAY;
// Eight payments: time, amount, fraud, score
const rows: [number, number, 0 | 1, number][] = [
  [MON + 10 * 3600, 100, 0, 0.05],
  [MON + 11 * 3600, 200, 1, 0.95], // blocked fraud
  [MON + 22 * 3600, 300, 0, 0.9], // blocked genuine, off shift
  [SAT + 10 * 3600, 400, 1, 0.5], // reviewed fraud, weekend
  [SAT + 11 * 3600, 500, 0, 0.45], // reviewed genuine
  [MON + 12 * 3600, 600, 1, 0.1], // fraud approved
  [MON + 13 * 3600, 700, 0, 0.02],
  [MON + 14 * 3600, 800, 0, 0.03],
];
const d = (kind: "epoch" | "elapsed" = "epoch"): Dataset => ({ kind: "own", name: "x", currency: "INR", timeKind: kind, t: rows.map((r) => r[0]), amount: rows.map((r) => r[1]), fraud: rows.map((r) => r[2]), models: ["m"], modelNames: { m: "m" }, score: { m: rows.map((r) => r[3]) }, probabilities: { m: true }, cats: {}, why: {}, features: [] });
const costs: Costs = { fraudMultiple: 2, reviewCost: 5, declineShare: 0.1 };
const team: Staffing = { analysts: 10, minutesPerReview: 1, timeoutMinutes: 1e6, order: "risk" };
const o = evaluate(d(), "m", { block: 0.9, review: 0.4 }, costs, team);

describe("which slices are offered", () => {
  it("offers quartiles always, weekday for dated files, team hours only when set", () => {
    expect(dimensions(d()).map((x) => x.id)).toEqual(["amount", "quartile", "hour", "weekday"]);
    expect(dimensions(d("elapsed")).map((x) => x.id)).toEqual(["amount", "quartile", "hour"]);
    expect(dimensions(d(), { from: 9, to: 17, offset: 0 }).map((x) => x.id)).toContain("shift");
    expect(dimensions(d(), { from: 5, to: 5, offset: 0 }).map((x) => x.id)).not.toContain("shift");
  });
});

describe("amount quartiles", () => {
  it("cut a skewed file into four groups that are never empty", () => {
    const skew = [...Array(90).fill(10), 5000, 7000, 9000, 20000, 30000, 40000, 50000, 60000, 70000, 80000];
    const edges = quartileEdges(skew);
    expect(edges[0]).toBe(0);
    expect(edges[4]).toBe(Infinity);
    const x: Dataset = { ...d(), t: skew.map((_, i) => i), amount: skew, fraud: skew.map(() => 0 as const), score: { m: skew.map(() => 0.1) } };
    const seg = segment(x, "quartile", evaluate(x, "m", { block: 0.9, review: 0.4 }, costs, team));
    expect(seg.every((s) => s.payments > 0)).toBe(true);
    expect(seg.reduce((a, s) => a + s.payments, 0)).toBe(100);
  });
  it("on eight payments, hold two each", () => {
    const seg = segment(d(), "quartile", o);
    expect(seg.map((s) => s.payments)).toEqual([2, 2, 2, 2]);
    expect(seg.map((s) => s.range)).toEqual([[0, 300], [300, 500], [500, 700], [700, Infinity]]);
  });
});

describe("weekday and team hours", () => {
  it("splits weekend from weekdays", () => {
    const seg = segment(d(), "weekday", o);
    expect(seg.map((s) => [s.key, s.payments])).toEqual([["Weekdays", 6], ["Weekend", 2]]);
  });
  it("splits on shift from off shift using the same clock as staffing", () => {
    // 9 to 17 UTC: the 22:00 payment is the only one off shift
    const seg = segment(d(), "shift", o, 30, { from: 9, to: 17, offset: 0 });
    expect(seg.map((s) => [s.key, s.payments])).toEqual([["On shift", 7], ["Off shift", 1]]);
    expect(seg[1].falseDeclines).toBe(1);
  });
});

describe("per-slice money, by hand", () => {
  it("weekdays: fraud 200 stopped and 600 lost, genuine 300 declined, no reviews", () => {
    const wk = segment(d(), "weekday", o).find((s) => s.key === "Weekdays")!;
    expect(wk).toMatchObject({ payments: 6, fraud: 2, genuine: 4, fraudAmt: 800, stoppedAmt: 200, lostAmt: 600, falseDeclines: 1, declinedAmt: 300, reviewsDone: 0 });
    // saved = fraud 800*2 - (lost 600*2 + 0 reviews + declines 300*0.1) = 1600 - 1230 = 370
    expect(netSaved(wk, costs)).toBeCloseTo(370, 9);
  });
  it("weekend: both payments reviewed, fraud 400 stopped, so saved = 800 - (2 reviews * 5)", () => {
    const we = segment(d(), "weekday", o).find((s) => s.key === "Weekend")!;
    expect(we).toMatchObject({ fraud: 1, genuine: 1, stoppedAmt: 400, lostAmt: 0, reviewsDone: 2 });
    expect(netSaved(we, costs)).toBe(800 - 10);
  });
  it("slice savings add up to the policy's saving against no screening", () => {
    const total = segment(d(), "weekday", o).reduce((a, s) => a + netSaved(s, costs), 0);
    expect(total).toBeCloseTo(o.baseline - o.cost.total, 9);
  });
});
