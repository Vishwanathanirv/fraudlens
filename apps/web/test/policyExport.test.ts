import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { DEFAULT_COSTS, evaluate, type Staffing } from "../src/engine/policy";
import { decide, policyExport, POLICY_SCHEMA } from "../src/engine/policyExport";

const d: Dataset = {
  kind: "own",
  name: "mine.csv",
  currency: "INR",
  timeKind: "epoch",
  t: [0, 60, 120, 180],
  amount: [1000, 200, 500, 80],
  fraud: [1, 0, 1, 0],
  models: ["m"],
  modelNames: { m: "Risk score" },
  score: { m: [0.95, 0.9, 0.5, 0.05] },
  probabilities: { m: true },
  cats: {},
  why: {},
  features: [],
};
const staffing: Staffing = { analysts: 5, minutesPerReview: 1, timeoutMinutes: 600, order: "risk" };
const th = { block: 0.9, review: 0.4 };
const o = evaluate(d, "m", th, DEFAULT_COSTS, staffing);
const out = policyExport({ d, model: "m", th, costs: DEFAULT_COSTS, staffing, rules: [{ x: "amount >= 900", a: "block", on: true }, { x: "  ", a: "review", on: true }], o, mature: false, at: new Date("2026-12-11T10:00:00Z") });

describe("policy export", () => {
  it("carries the lines, the rules and the measured outcome, by hand", () => {
    expect(out.schema).toBe(POLICY_SCHEMA);
    expect(out.score).toMatchObject({ name: "Risk score", probability: true, block: 0.9, review: 0.4 });
    // 0.95 and 0.9 block (fraud 1000 stopped, genuine 200 declined); 0.5 reviews (fraud 500 stopped); 0.05 approves.
    expect(out.measured.fraudStopped).toEqual({ payments: 2, amount: 1500 });
    expect(out.measured.genuineDeclined).toEqual({ payments: 1, amount: 200 });
    expect(out.measured.reviews).toEqual({ sent: 1, done: 1, timedOut: 0 });
    expect(out.rules).toEqual([{ when: "amount >= 900", action: "block", enabled: true }]);
    expect(out.team.hours).toBeNull();
  });
  it("writes lines that are off as null and survives a round trip through JSON", () => {
    const off = policyExport({ d, model: "m", th: { block: Infinity, review: 0.4 }, costs: DEFAULT_COSTS, staffing, rules: [], o, mature: false, at: new Date(0) });
    expect(off.score.block).toBeNull();
    expect(JSON.parse(JSON.stringify(off))).toEqual(off);
  });
  it("leaves out payment rows and anything personal", () => {
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/"t":|"amount":\s*\[|http|@/);
  });
  it("exports working hours only when they limit the day", () => {
    const shift = policyExport({ d, model: "m", th, costs: DEFAULT_COSTS, staffing: { ...staffing, hours: { from: 9, to: 17, offset: 5.5 } }, rules: [], o, mature: false, at: new Date(0) });
    expect(shift.team.hours).toEqual({ from: 9, to: 17, utcOffset: 5.5 });
    const all = policyExport({ d, model: "m", th, costs: DEFAULT_COSTS, staffing: { ...staffing, hours: { from: 6, to: 6, offset: 0 } }, rules: [], o, mature: false, at: new Date(0) });
    expect(all.team.hours).toBeNull();
  });
});

describe("reading the export back", () => {
  it("decides every payment as the app did: score band, raised by matching rules", () => {
    expect(decide(out, 0.95, [])).toBe("block");
    expect(decide(out, 0.9, [])).toBe("block");
    expect(decide(out, 0.5, [])).toBe("review");
    expect(decide(out, 0.05, [])).toBe("approve");
    expect(decide(out, 0.05, ["review"])).toBe("review");
    expect(decide(out, 0.5, ["block"])).toBe("block");
    expect(decide(out, 0.95, ["review"])).toBe("block"); // a rule never relaxes
  });
  it("matches evaluate() on every payment when no rule applies", () => {
    d.score.m.forEach((s, i) => expect(decide(out, s, [])).toBe(o.band[i]));
  });
});
