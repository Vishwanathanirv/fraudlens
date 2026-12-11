import { describe, expect, it } from "vitest";
import { calibration } from "../src/engine/calibration";
import type { Dataset } from "../src/engine/dataset";

const d = (scores: number[], fraud: (0 | 1)[]): Dataset => ({ kind: "own", name: "x", currency: "EUR", timeKind: "epoch", t: scores.map((_, i) => i), amount: scores.map(() => 1), fraud, models: ["m"], modelNames: { m: "m" }, score: { m: scores }, probabilities: { m: true }, cats: {}, why: {}, features: [] });

describe("Brier score", () => {
  it("is the mean squared gap, by hand: 10 fraud and 40 genuine all scored 0.2 gives (10*0.64 + 40*0.04)/50", () => {
    const f = Array.from({ length: 50 }, (_, i) => (i < 10 ? 1 : 0)) as (0 | 1)[];
    expect(calibration(d(f.map(() => 0.2), f), "m")!.brier).toBeCloseTo(0.16, 12);
  });
  it("is 0 for a score that is always right", () => {
    const f = Array.from({ length: 50 }, (_, i) => (i % 2) as 0 | 1);
    expect(calibration(d(f.map((v) => v), f), "m")!.brier).toBe(0);
  });
  it("leaves out scores that are not probabilities", () => {
    const x = d(Array(50).fill(0.2), Array(50).fill(0));
    x.probabilities.m = false;
    expect(calibration(x, "m")).toBeNull();
  });
});
