import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { DEFAULT_COSTS, evaluate, type Staffing } from "../src/engine/policy";
import { regret } from "../src/engine/regret";
import { memoHtml, esc } from "../src/engine/memo";

const d: Dataset = {
  kind: "own",
  name: "<script>alert(1)</script> & co.csv",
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
const o = evaluate(d, "m", { block: 0.9, review: 0.4 }, DEFAULT_COSTS, staffing);
const input = { d, o, r: regret(d, o, DEFAULT_COSTS), costs: DEFAULT_COSTS, staffing, monitor: null, view: "INR", k: 1, fmt: (v: number) => `INR ${Math.round(v).toLocaleString("en")}`, rate: null, at: new Date("2026-12-12T00:00:00Z") };

describe("risk memo", () => {
  const html = memoHtml(input);
  it("escapes text from the user's own file", () => {
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co.csv");
    expect(esc(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
  it("states the same figures the audit summary does, priced by hand", () => {
    // Cost 25 against 1,500 with no screening; both fraud payments stopped; one genuine declined.
    expect(html).toContain("This policy costs INR 25 on this data, INR 1,475 less than approving everything.");
    expect(html).toContain("It stops 100.0% of the fraud by value and declines 1 genuine payments.");
    expect(html).toContain("2 of 2");
  });
  it("is honest when the programs cannot be worked out, and when no rate was used", () => {
    expect(html).toContain("too little to work out the programs");
    expect(html).toContain("Shown in the file's own currency, INR.");
  });
  it("names the rate source and date when it converted", () => {
    const usd = memoHtml({ ...input, view: "USD", k: 0.012, fmt: (v) => `USD ${v.toFixed(2)}`, rate: { source: "a test rate", date: "2026-12-01" } });
    expect(usd).toContain("Converted from INR to USD at a test rate, 2026-12-01.");
    expect(usd).toContain("USD 0.30");
  });
  it("carries no payment rows and no link", () => {
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<a /);
  });
});
