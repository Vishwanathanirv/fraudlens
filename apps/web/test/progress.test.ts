import { describe, expect, it } from "vitest";
import { PROGRESS_EVERY, parseTable } from "../src/engine/csv";
import { buildDataset, guessMapping } from "../src/engine/mapping";

function csv(n: number) {
  const out = ["id,time,amount,score,fraud"];
  for (let i = 0; i < n; i++) out.push(`p${i},${1_700_000_000 + i * 10},${10 + (i % 90)},${((i * 7) % 100) / 100},${i % 50 === 0 ? 1 : 0}`);
  return out.join("\n");
}

describe("progress while reading", () => {
  const text = csv(25_000);
  it("reports every ten thousand rows and ends at the total", () => {
    const seen: [number, number][] = [];
    const t = parseTable(text, (d, total) => seen.push([d, total]));
    expect(t.rows).toHaveLength(25_000);
    expect(PROGRESS_EVERY).toBe(10_000);
    expect(seen).toEqual([[10_000, 25_000], [20_000, 25_000], [25_000, 25_000]]);
  });
  it("gives the same table with or without a listener", () => {
    expect(parseTable(text, () => {})).toEqual(parseTable(text));
  });
  it("is silent for a small file apart from the final report", () => {
    const seen: number[] = [];
    parseTable(csv(50), (d) => seen.push(d));
    expect(seen).toEqual([50]);
  });
});

describe("progress while building", () => {
  const table = parseTable(csv(25_000));
  it("never goes backwards and finishes at the total", () => {
    const seen: number[] = [];
    buildDataset(table, guessMapping(table.header), "x", "INR", { onProgress: (d, total) => (expect(total).toBe(25_000), seen.push(d)) });
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(25_000);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen).toEqual([0, 10_000, 20_000, 25_000]);
  });
  it("builds the same dataset with or without a listener", () => {
    const m = guessMapping(table.header);
    expect(buildDataset(table, m, "x", "INR", { onProgress: () => {} }).dataset).toEqual(buildDataset(table, m, "x", "INR").dataset);
  });
});
