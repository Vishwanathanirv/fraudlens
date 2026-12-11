import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { DEFAULT_COSTS, evaluate, type Staffing } from "../src/engine/policy";
import { summaryReport } from "../src/engine/summaryReport";

const d: Dataset = {
  kind: "own",
  name: "mine | v2.csv",
  currency: "INR",
  timeKind: "epoch",
  t: [0, 3600, 7200, 10800],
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
const base = { d, model: "m", th, costs: DEFAULT_COSTS, staffing, rules: [{ x: "amount >= 900", a: "block" as const, on: true }, { x: "off", a: "review" as const, on: false }], o, current: null, mature: false, leftOutBlocked: null, drift: null, stability: null, at: new Date("2026-12-11T10:00:00Z") };

describe("summary report", () => {
  const md = summaryReport(base);
  it("states the data and the policy", () => {
    expect(md).toContain("Made 2026-12-11.");
    expect(md).toContain("mine / v2.csv (your file), 4 payments, 2 fraud (INR 1,500), over 3.0 hours");
    expect(md).toContain("- Block at score >= 90%");
    expect(md).toContain("- Review from score >= 40%, otherwise approve");
    expect(md).toContain("- Rule, block: `amount >= 900`");
    expect(md).not.toContain("`off`");
  });
  it("prices the policy by hand: 1500 of 1500 fraud stopped, one genuine 200 declined, one review", () => {
    // 0.95 and 0.9 block (fraud 1000 stopped, genuine 200 declined); 0.5 reviews (fraud 500 stopped, cost 5); 0.05 approves.
    // Cost = 0 fraud lost + 5 review + 20 decline = 25; no screening = 1500.
    expect(md).toContain("| Total cost | INR 1,500 | INR 25 |");
    expect(md).toContain("| Saved against no screening | INR 0 | INR 1,475 |");
    expect(md).toContain("| Fraud stopped (money) | INR 0 (0.0%) | INR 1,500 (100.0%) |");
    expect(md).toContain("| Fraud stopped (payments) | 0 of 2 | 2 of 2 |");
    expect(md).toContain("| Genuine declined | 0 (0.0%) | 1 (50.0%) |");
    expect(md).toContain("| Sent to review | 0 | 1 |");
    expect(md).toContain("| Fraud let through per 10,000 payments | 5000.0 | 0.0 |");
  });
  it("does not call a synthetic sample a file of yours", () => {
    const s = summaryReport({ ...base, d: { ...d, name: "Checkout sample (synthetic)" } });
    expect(s).toContain("Checkout sample (synthetic) (synthetic, not real payments)");
    expect(s).not.toContain("your file");
  });
  it("adds the current policy as its own column, and says what was left out", () => {
    const worse = evaluate(d, "m", { block: Infinity, review: Infinity }, DEFAULT_COSTS, staffing);
    const md2 = summaryReport({ ...base, current: { label: "The file's own decisions", outcome: worse }, leftOutBlocked: 12, mature: true });
    expect(md2).toContain("| | No screening | The file's own decisions | This policy |");
    expect(md2).toContain("12 payments the old policy blocked were left out");
    expect(md2).toContain("only payments old enough for their reports to be in");
  });
  it("writes working hours and checks when they are known", () => {
    const md3 = summaryReport({ ...base, staffing: { ...staffing, hours: { from: 9, to: 17, offset: 5.5 } }, drift: { reading: "steady", psi: 0.0042 } as never, stability: { first: { auc: 0.99 }, last: { auc: 0.95 }, verdict: "steady" } as never });
    expect(md3).toContain("working 09:00 to 17:00 (UTC+5.5)");
    expect(md3).toContain("- Score drift, earlier half against later: steady (stability index 0.004)");
    expect(md3).toContain("0.990 to 0.950, no change beyond chance");
  });
  it("carries no payment rows and no link", () => {
    expect(md).not.toMatch(/https?:|@/);
  });
});
