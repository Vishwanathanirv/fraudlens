import { describe, expect, it } from "vitest";
import { currentOf, currentOutcome, readDecisions, withoutBlocked } from "../src/engine/current";
import type { Dataset } from "../src/engine/dataset";
import { evaluate, type Costs, type Staffing } from "../src/engine/policy";

const costs: Costs = { fraudMultiple: 1, reviewCost: 5, declineShare: 0.1 };
const team: Staffing = { analysts: 100, minutesPerReview: 1, timeoutMinutes: 1e9, order: "risk" };

// Six payments: id, amount, fraud, score, the file's own decision.
const rows: [number, 0 | 1, number, string][] = [
  [1000, 1, 0.95, "Declined"],
  [200, 0, 0.9, "BLOCKED"],
  [500, 1, 0.5, "Manual review"],
  [300, 0, 0.45, "Approved"],
  [800, 1, 0.1, "approved"],
  [100, 0, 0.05, "Approved"],
];
const d = (decision?: string[]): Dataset => ({
  kind: "own",
  name: "x",
  currency: "EUR",
  timeKind: "elapsed",
  t: rows.map((_, i) => i * 60),
  amount: rows.map((r) => r[0]),
  fraud: rows.map((r) => r[1]),
  models: ["m"],
  modelNames: { m: "m" },
  score: { m: rows.map((r) => r[2]) },
  probabilities: { m: true },
  cats: decision ? { decision } : {},
  why: {},
  features: [],
});
const col = rows.map((r) => r[3]);

describe("reading a decision column", () => {
  it("reads block, review and approve words, and reports what it could not read", () => {
    const r = readDecisions([...col, "weird", "weird", "Soft hold"])!;
    expect(r.band.slice(0, 6)).toEqual(["block", "block", "review", "approve", "approve", "approve"]);
    expect(r).toMatchObject({ blocked: 2, reviewed: 2 });
    expect(r.unread).toEqual(["weird"]);
  });
  it("gives up when nothing was blocked or reviewed", () => {
    expect(readDecisions(["Approved", "approved", "ok"])).toBeNull();
    expect(readDecisions(undefined)).toBeNull();
    expect(readDecisions([])).toBeNull();
  });
});

describe("the current policy as a baseline", () => {
  it("prices the file's own decisions, by hand", () => {
    const c = currentOf(d(col), null)!;
    const o = currentOutcome(d(col), "m", c, costs, team);
    // Blocked: #0 fraud 1000 stopped, #1 genuine 200 declined (cost 20). Reviewed: #2 fraud 500 stopped (review cost 5).
    // Approved fraud lost: #4 800. Total = 800 + 5 + 20.
    expect(o.fraud.stoppedAmt).toBe(1500);
    expect(o.fraud.lostAmt).toBe(800);
    expect(o.cost.reviews).toBe(5);
    expect(o.cost.declines).toBeCloseTo(20, 9);
    expect(o.cost.total).toBeCloseTo(825, 9);
  });
  it("prices typed-in lines exactly as the recommended policy is priced", () => {
    const th = { block: 0.9, review: 0.4 };
    const c = currentOf(d(), th)!;
    expect(c.kind).toBe("lines");
    expect(currentOutcome(d(), "m", c, costs, team)).toEqual(evaluate(d(), "m", th, costs, team));
  });
  it("prefers typed-in lines to the file's decision column, and has nothing without either", () => {
    expect(currentOf(d(col), { block: 0.9, review: 0.4 })!.kind).toBe("lines");
    expect(currentOf(d(), null)).toBeNull();
  });
  it("a team too small to finish the reviews loses some of them to the timeout, as for any policy", () => {
    const tiny: Staffing = { analysts: 1, minutesPerReview: 600, timeoutMinutes: 1, order: "risk" };
    const many = ["Declined", "Manual review", "Manual review", "Manual review", "Manual review", "Approved"];
    const roomy = currentOutcome(d(many), "m", currentOf(d(many), null)!, costs, team);
    const o = currentOutcome(d(many), "m", currentOf(d(many), null)!, costs, tiny);
    expect(roomy.counts.expired).toBe(0);
    expect(o.counts.expired).toBeGreaterThan(0);
    expect(o.cost.total).toBeGreaterThan(roomy.cost.total - 1e-9);
  });
});

describe("leaving out what the old policy blocked", () => {
  it("drops exactly the blocked payments and keeps the columns aligned", () => {
    const base = d(col);
    const read = readDecisions(base.cats.decision)!;
    const kept = withoutBlocked(base, read);
    expect(kept.t).toHaveLength(4);
    expect(kept.amount).toEqual([500, 300, 800, 100]);
    expect(kept.fraud).toEqual([1, 0, 1, 0]);
    expect(kept.score.m).toEqual([0.5, 0.45, 0.1, 0.05]);
    expect(kept.cats.decision).toEqual(["Manual review", "Approved", "approved", "Approved"]);
  });
  it("can also cut by time in the same pass", () => {
    const base = d(col);
    const kept = withoutBlocked(base, readDecisions(base.cats.decision)!, 3 * 60);
    expect(kept.t).toEqual([120, 180]); // payments 2 and 3: not blocked, not after 180 s
  });
});
