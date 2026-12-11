import { describe, expect, it } from "vitest";
import { buildDataset } from "../src/engine/mapping";
import { checkScore, rankAuc } from "../src/engine/scoreCheck";

describe("rank AUC", () => {
  it("is 1 for a perfect ranking, 0 for a reversed one, 0.5 for all ties", () => {
    expect(rankAuc([1, 2, 3, 4], [0, 0, 1, 1])).toBe(1);
    expect(rankAuc([4, 3, 2, 1], [0, 0, 1, 1])).toBe(0);
    expect(rankAuc([5, 5, 5, 5], [0, 1, 0, 1])).toBe(0.5);
  });
  it("counts ties half, by hand: fraud scores 2,3 vs genuine 1,2 gives (1+1+0.5+1)/4", () => {
    expect(rankAuc([2, 3, 1, 2], [1, 1, 0, 0])).toBeCloseTo(0.875, 12);
  });
  it("is undefined when a class is missing", () => {
    expect(rankAuc([1, 2], [0, 0])).toBeNaN();
  });
});

describe("score check", () => {
  const fraud = [0, 0, 0, 0, 1, 1] as (0 | 1)[];
  it("leaves a sensible score alone and says nothing", () => {
    const v = checkScore("score", [0.1, 0.2, 0.1, 0.3, 0.9, 0.8], fraud);
    expect(v.sign).toBe(1);
    expect(v.notes).toEqual([]);
  });
  it("reverses a score where lower is riskier, and says so", () => {
    const v = checkScore("trust", [0.9, 0.8, 0.9, 0.7, 0.1, 0.2], fraud);
    expect(v.sign).toBe(-1);
    expect(v.notes[0]).toMatch(/reversed/);
  });
  it("warns, without changing anything, when the score is about as good as chance", () => {
    const v = checkScore("score", [0.1, 0.9, 0.5, 0.2, 0.6, 0.4], [1, 1, 0, 0, 0, 0] as (0 | 1)[]);
    expect(v.sign).toBe(1);
    expect(v.notes[0]).toMatch(/chance/);
  });
  it("refuses a constant score", () => {
    expect(() => checkScore("score", [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], fraud)).toThrow(/never varies/);
  });
});

describe("on import", () => {
  const csv = (rows: string[]) => {
    const [h, ...r] = rows.map((l) => l.split(","));
    return { header: h, rows: r, name: "t.csv" };
  };
  const map = { time: 0, amount: 1, score: 2, fraud: 3 };
  it("reverses an inverted score before the data is built, and reports it", () => {
    const t = csv(["time,amount,score,fraud", "2026-11-01T00:00:00Z,10,0.9,0", "2026-11-01T00:01:00Z,20,0.8,0", "2026-11-01T00:02:00Z,30,0.1,1", "2026-11-01T00:03:00Z,40,0.2,1"]);
    const r = buildDataset(t, map, "t.csv", "EUR");
    expect(r.notes.join(" ")).toMatch(/reversed/);
    expect(r.dataset.score.own).toEqual([-0.9, -0.8, -0.1, -0.2]);
    expect(r.dataset.probabilities.own).toBe(false);
  });
  it("keeps a good score exactly as given", () => {
    const t = csv(["time,amount,score,fraud", "2026-11-01T00:00:00Z,10,0.1,0", "2026-11-01T00:01:00Z,20,0.2,0", "2026-11-01T00:02:00Z,30,0.9,1", "2026-11-01T00:03:00Z,40,0.8,1"]);
    const r = buildDataset(t, map, "t.csv", "EUR");
    expect(r.notes).toEqual([]);
    expect(r.dataset.score.own).toEqual([0.1, 0.2, 0.9, 0.8]);
    expect(r.dataset.probabilities.own).toBe(true);
  });
});
