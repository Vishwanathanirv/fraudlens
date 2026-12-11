import { describe, expect, it } from "vitest";
import { scoresBelow } from "../src/engine/policy";

/** What the page computed before: a filter, a comparator sort, a slice. */
const before = (sc: number[], top: number, keep: number) => [...sc].filter((v) => v < top).sort((a, b) => b - a).slice(0, keep);

describe("scoresBelow", () => {
  const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  it("gives exactly what the filter, sort and slice gave, on random scores with ties", () => {
    const r = rng(7);
    for (const n of [0, 1, 2, 10, 500, 20_000]) {
      const sc = Array.from({ length: n }, () => Math.round(r() * 300) / 300);
      for (const top of [-1, 0, 0.1, 0.5, 0.999, 1, 2, Infinity]) for (const keep of [0, 1, 50, 1000]) expect(scoresBelow(sc, top, keep)).toEqual(before(sc, top, keep));
    }
  });
  it("is strict: a score equal to top is not below it", () => {
    expect(scoresBelow([0.1, 0.5, 0.5, 0.9], 0.5, 10)).toEqual([0.1]);
  });
  it("handles negative scores and keeps duplicates", () => {
    expect(scoresBelow([-3, -3, 2, -1, 0], 1, 10)).toEqual([0, -1, -3, -3]);
  });
  it("does not change its input", () => {
    const sc = [3, 1, 2];
    scoresBelow(sc, 10, 2);
    expect(sc).toEqual([3, 1, 2]);
  });
});
