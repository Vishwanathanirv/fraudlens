import { describe, expect, it } from "vitest";
import { annotatedCsv } from "../src/engine/annotate";
import { parseTable } from "../src/engine/csv";
import type { Dataset } from "../src/engine/dataset";
import { DEFAULT_COSTS, evaluate, type Staffing } from "../src/engine/policy";

const T0 = Date.UTC(2026, 10, 2, 9, 14, 5) / 1000;
const d: Dataset = {
  kind: "own",
  name: "x.csv",
  currency: "INR",
  timeKind: "epoch",
  t: [T0, T0 + 60, T0 + 120, T0 + 180],
  amount: [1250, 899.5, 15400, 320],
  fraud: [0, 0, 1, 0],
  models: ["m"],
  modelNames: { m: "m" },
  score: { m: [0.05, 0.5, 0.95, 0.1] },
  probabilities: { m: true },
  cats: { merchant: ["Shop, A", '=HYPERLINK("http://x")', "B", "+C"], country: ["IN", "IN", "AE", "IN"] },
  id: ["a1", "a2", "a3", "a4"],
  why: {},
  features: [],
};
const th = { block: 0.9, review: 0.4 };
// One analyst who takes 60 minutes a review and gives up after 1 minute: the first review is taken, none queued behind it exist.
const staffing: Staffing = { analysts: 1, minutesPerReview: 60, timeoutMinutes: 1, order: "risk" };
const rules = new Uint8Array([0, 0, 0, 2]); // a rule blocks payment 4
const o = evaluate(d, "m", th, DEFAULT_COSTS, staffing, rules);
const csv = annotatedCsv(d, "m", th, o);
const t = parseTable(csv);

describe("annotated payments", () => {
  it("has one row per payment and the columns it promises", () => {
    expect(t.rows).toHaveLength(4);
    expect(t.header.slice(0, 9)).toEqual(["id", "time", "amount", "currency", "score", "fraud_label", "recommended_action", "raised_by_rule", "review_result"]);
    expect(t.header.slice(9)).toEqual(["merchant", "country"]);
  });
  it("writes times in UTC and amounts as numbers", () => {
    expect(t.rows[0][1]).toBe("2026-11-02T09:14:05.000Z");
    expect(t.rows.map((r) => r[2])).toEqual(["1250", "899.5", "15400", "320"]);
    expect(t.rows[0][3]).toBe("INR");
  });
  it("gives each payment the action the policy gave it, and says when a rule raised it", () => {
    expect(t.rows.map((r) => r[6])).toEqual(["approve", "review", "block", "block"]);
    expect(t.rows.map((r) => r[7])).toEqual(["", "", "", "yes"]); // payment 4 scored 0.1 and was blocked by the rule
  });
  it("says what became of each review", () => {
    expect(t.rows[1][8]).toBe("reviewed");
    expect(t.rows.filter((r) => r[6] !== "review").every((r) => r[8] === "")).toBe(true);
  });
  it("quotes commas and defuses text a spreadsheet would run as a formula", () => {
    expect(t.rows[0][9]).toBe("Shop, A");
    expect(t.rows[1][9]).toBe(`'=HYPERLINK("http://x")`);
    expect(t.rows[3][9]).toBe("'+C");
    expect(csv).not.toMatch(/,=HYPERLINK/);
  });
  it("marks a review that timed out and was approved", () => {
    const two: Dataset = { ...d, score: { m: [0.5, 0.5, 0.95, 0.1] } };
    const o2 = evaluate(two, "m", th, DEFAULT_COSTS, staffing);
    const r = parseTable(annotatedCsv(two, "m", th, o2)).rows;
    expect(r.map((x) => x[8]).filter(Boolean).sort()).toEqual(["reviewed", "timed_out_approved"]);
  });
});
