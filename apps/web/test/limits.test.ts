import { describe, expect, it } from "vitest";
import { EARLY_MARGIN, SAMPLE_AT, HARD_BYTES, HARD_ROWS, SOFT_BYTES, SOFT_ROWS, estimateRows, isBig, judge, thinStep } from "../src/engine/limits";

const MB = 1024 * 1024;

describe("the tiers", () => {
  it("is ok below both soft limits", () => {
    expect(judge(5 * MB, 100_000)).toEqual({ level: "ok", message: null });
    expect(judge(SOFT_BYTES, SOFT_ROWS).level).toBe("ok");
  });
  it("is soft past either soft limit, and still counts every row", () => {
    expect(judge(SOFT_BYTES + 1, 10).level).toBe("soft");
    expect(judge(MB, SOFT_ROWS + 1).level).toBe("soft");
    expect(judge(MB, SOFT_ROWS + 1).message).toMatch(/Every total still counts every row/);
  });
  it("is hard past either hard limit, and says what to do", () => {
    expect(judge(HARD_BYTES + 1, 10).level).toBe("hard");
    expect(judge(MB, HARD_ROWS + 1, true).level).toBe("hard");
    expect(judge(MB, HARD_ROWS + 1, true).message).toMatch(/sample it or split it/);
    expect(judge(HARD_BYTES, HARD_ROWS, true).level).toBe("soft");
  });
  it("counts an exact row total strictly, and an estimate only past a clear overshoot", () => {
    expect(judge(MB, HARD_ROWS + 1, true).level).toBe("hard");
    expect(judge(MB, HARD_ROWS + 1, false).level).toBe("soft");
    expect(judge(MB, Math.floor(HARD_ROWS * EARLY_MARGIN), false).level).toBe("soft");
    expect(judge(MB, Math.ceil(HARD_ROWS * EARLY_MARGIN) + 1, false).level).toBe("hard");
  });
  it("says 'about' for an estimate and not for an exact count", () => {
    const over = Math.ceil(HARD_ROWS * EARLY_MARGIN) + 1000;
    expect(judge(MB, over, false).message).toContain("about 526,000");
    expect(judge(MB, HARD_ROWS + 1, true).message).not.toContain("about");
  });
  it("judges on size alone when the rows are unknown", () => {
    expect(judge(HARD_BYTES + 1, null).level).toBe("hard");
    expect(judge(MB, null).level).toBe("ok");
  });
});

describe("estimating rows from a sample", () => {
  const line = "p1,2026-01-01T00:00:00Z,12.50,0.1234,0\n";
  it("is close for a regular file", () => {
    const rows = 20_000;
    const body = "id,time,amount,score,fraud\n" + line.repeat(rows);
    const est = estimateRows([body.slice(0, 4096)], body.length)!;
    expect(Math.abs(est - rows) / rows).toBeLessThan(0.02);
  });
  it("counts bytes, not characters, so non-ASCII does not undercount", () => {
    const l = "p1,₹12,0.1,0\n";
    const body = "id,amount,score,fraud\n" + l.repeat(5000);
    const bytes = new TextEncoder().encode(body).length;
    const est = estimateRows([body.slice(0, 2048)], bytes)!;
    expect(Math.abs(est - 5000) / 5000).toBeLessThan(0.02);
  });
  it("is not fooled by ids and times that grow longer down the file", () => {
    const rows = 480_000;
    const line = (i: number) => `p${i},2026-01-01T00:00:00Z,12.50,0.1234,0`;
    const bytes = 28 + Array.from({ length: rows }, (_, i) => new TextEncoder().encode(line(i)).length + 1).reduce((a, b) => a + b, 0);
    // A piece of about 64 KB cut where a fraction of the way through the file begins: here, by row, since every row is one line.
    const cut = (at: number) => {
      const from = Math.min(rows - 1200, Math.floor(rows * at));
      return (at === 0 ? "id,time,amount,score,fraud\n" : "") + Array.from({ length: 1200 }, (_, i) => line(from + i)).join("\n");
    };
    const startOnly = estimateRows([cut(0)], bytes)!;
    const five = estimateRows(SAMPLE_AT.map(cut), bytes)!;
    expect(startOnly).toBeGreaterThan(rows * 1.05);
    expect(Math.abs(five - rows) / rows).toBeLessThan(0.015);
  });
  it("gives up on a sample with no whole line", () => {
    expect(estimateRows(["id,time"], 1e9)).toBeNull();
    expect(estimateRows([""], 10)).toBeNull();
    expect(estimateRows([], 10)).toBeNull();
  });
});

describe("thinning and when a file is big", () => {
  it("keeps everything under the cap and about the cap over it", () => {
    expect(thinStep(1000, 5000)).toBe(1);
    expect(thinStep(500_000, 60_000)).toBe(9);
    const kept = Math.ceil(500_000 / thinStep(500_000, 60_000));
    expect(kept).toBeLessThanOrEqual(60_000);
    expect(kept).toBeGreaterThan(50_000);
  });
  it("is big just past the soft row limit", () => {
    expect(isBig(SOFT_ROWS)).toBe(false);
    expect(isBig(SOFT_ROWS + 1)).toBe(true);
  });
});
