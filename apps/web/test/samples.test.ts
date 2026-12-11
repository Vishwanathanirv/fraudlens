import { describe, expect, it } from "vitest";
import { calibration } from "../src/engine/calibration";
import { readDecisions, withoutBlocked } from "../src/engine/current";
import { buildDataset, guessMapping } from "../src/engine/mapping";
import { rankAuc } from "../src/engine/scoreCheck";
import { SAMPLES, sampleTable, type SampleId } from "../src/engine/samples";

const open = (id: SampleId) => {
  const t = sampleTable(id);
  return buildDataset(t, guessMapping(t.header), `${id}.csv`, "INR");
};

describe("synthetic sample files", () => {
  it("are the same every time", () => {
    for (const s of SAMPLES) expect(sampleTable(s.id)).toEqual(sampleTable(s.id));
  });
  it("open through the same path as a file of your own, with nothing skipped and nothing to warn about", () => {
    for (const s of SAMPLES) {
      const r = open(s.id);
      expect(r.dataset.t).toHaveLength(3000);
      expect(r.skipped).toBe(0);
      expect(r.notes).toEqual([]);
      expect(r.dataset.timeKind).toBe("epoch");
      expect(r.dataset.probabilities.own).toBe(true);
      expect(r.dataset.currency).toBe("INR");
      expect(r.dataset.t.every((v, i, a) => i === 0 || a[i - 1] <= v)).toBe(true);
    }
  });
  it("have the fraud rates they are described with", () => {
    const rate = (id: SampleId) => open(id).dataset.fraud.reduce<number>((a, b) => a + b, 0) / 3000;
    expect(rate("checkout")).toBeGreaterThan(0.004);
    expect(rate("checkout")).toBeLessThan(0.03);
    expect(rate("digital")).toBeGreaterThan(0.035);
    expect(rate("digital")).toBeLessThan(0.1);
  });
  it("carry a score that ranks fraud well but not perfectly", () => {
    for (const s of SAMPLES) {
      const { dataset: d } = open(s.id);
      const auc = rankAuc(d.score.own, d.fraud);
      expect(auc).toBeGreaterThan(0.85);
      expect(auc).toBeLessThan(1);
    }
  });
  it("have a decision column the baseline can read", () => {
    for (const s of SAMPLES) {
      const read = readDecisions(open(s.id).dataset.cats.decision)!;
      expect(read.blocked).toBeGreaterThan(0);
      expect(read.reviewed).toBeGreaterThan(0);
      expect(read.unread).toEqual([]);
    }
  });
  it("have scores that mean what they say: calibrated by construction", () => {
    for (const s of SAMPLES) {
      const c = calibration(open(s.id).dataset, "own")!;
      if (s.id !== "blocked") expect(c.ece).toBeLessThan(0.01);
      expect(Math.abs(c.overall.predicted - c.overall.observed)).toBeLessThan(0.01);
    }
  });
  it("leaving out what the old policy blocked pulls the blocked-labels file back towards the diagonal", () => {
    const d = open("blocked").dataset;
    const before = calibration(d, "own")!;
    const after = calibration(withoutBlocked(d, readDecisions(d.cats.decision)!), "own")!;
    expect(after.ece).toBeLessThan(before.ece);
    expect(after.brier).toBeLessThan(before.brier);
    // the top band of the full file claims over 90% fraud but sees under a third; with the blocked payments out the average is honest again
    expect(before.bands[before.bands.length - 1].predicted).toBeGreaterThan(0.9);
    expect(before.bands[before.bands.length - 1].observed).toBeLessThan(0.34);
    expect(Math.abs(after.overall.predicted - after.overall.observed)).toBeLessThan(0.003);
  });
  it("the blocked-labels file records far less fraud among declined payments than the checkout file", () => {
    const share = (id: SampleId) => {
      const d = open(id).dataset;
      const read = readDecisions(d.cats.decision)!;
      let n = 0;
      let f = 0;
      d.fraud.forEach((v, i) => {
        if (read.band[i] === "block") {
          n++;
          f += v;
        }
      });
      return f / n;
    };
    expect(share("checkout")).toBeGreaterThan(0.6);
    expect(share("blocked")).toBeLessThan(0.25);
  });
});
