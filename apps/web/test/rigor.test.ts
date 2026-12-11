import { readFileSync } from "node:fs";
import { driftReport, type Reference } from "@fraudlens/core";
import { describe, expect, it } from "vitest";
import type { BrowserModel } from "../src/engine/gbdtScorer";
import { buildStream, type StreamEvent } from "../src/engine/stream";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/models/${f}`, import.meta.url), "utf8"));
const model = read("gbdt_v1.json") as BrowserModel;
const audit = read("audit_v1.json") as {
  synthetic: boolean;
  assumption: { reportDelayMeanDays: number };
  results: { id: string; trainRows: number; trueFraud: number; knownFraud: number; testRows: number; testFraud: number; rocAuc: number; prAuc: number; prAucLow: number; prAucHigh: number; recallAt1PctFpr: number }[];
};

describe("the evaluation audit", () => {
  it("is labelled synthetic and states its delay assumption", () => {
    expect(audit.synthetic).toBe(true);
    expect(audit.assumption.reportDelayMeanDays).toBeGreaterThan(0);
  });
  it("has every protocol, with sane numbers and an interval around each estimate", () => {
    expect(audit.results.map((r) => r.id)).toEqual(["random", "oot-oracle", "oot-q0", "oot-q7", "oot-q14", "oot-q21"]);
    for (const r of audit.results) {
      for (const v of [r.rocAuc, r.prAuc, r.recallAt1PctFpr]) {
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(r.prAucLow).toBeLessThanOrEqual(r.prAucHigh);
      expect(r.prAuc).toBeGreaterThanOrEqual(r.prAucLow - 0.02);
      expect(r.prAuc).toBeLessThanOrEqual(r.prAucHigh + 0.02);
      expect(r.knownFraud).toBeLessThanOrEqual(r.trueFraud);
    }
  });
  it("hides fraud from training exactly when labels are 'as known', and not otherwise", () => {
    const by = Object.fromEntries(audit.results.map((r) => [r.id, r]));
    expect(by.random.knownFraud).toBe(by.random.trueFraud);
    expect(by["oot-oracle"].knownFraud).toBe(by["oot-oracle"].trueFraud);
    expect(by["oot-q0"].knownFraud).toBeLessThan(by["oot-q0"].trueFraud);
    // A longer quarantine leaves a larger share of the remaining fraud labelled.
    const share = (id: string) => by[id].knownFraud / by[id].trueFraud;
    expect(share("oot-q7")).toBeGreaterThan(share("oot-q0"));
    expect(share("oot-q14")).toBeGreaterThan(share("oot-q7"));
    expect(share("oot-q21")).toBeGreaterThan(share("oot-q14"));
    // The out-of-time protocols all score the same later days.
    expect(new Set(audit.results.filter((r) => r.id !== "random").map((r) => r.testRows)).size).toBe(1);
  });
});

describe("drift gauges", () => {
  const ref = model.reference as Record<string, Reference>;
  const window = (evs: StreamEvent[]) => evs.slice(0, 500).map((e) => e.x);
  const collect = (s: ReturnType<typeof buildStream>, n: number) => {
    const out: StreamEvent[] = [];
    for (let i = 0; i < n; i++) out.push(s.next()!);
    return out.reverse();
  };
  it("carry a reference for every feature", () => {
    for (const f of model.features) expect(ref[f].fractions.length).toBe(ref[f].edges.length + 1);
  });
  it("read ordinary traffic as steady or expected, and a botnet as real drift", () => {
    const s = buildStream(model, { customers: 900, warmDays: 6, liveDays: 1 });
    const calm = driftReport(ref, model.features, window(collect(s, 400)), 6);
    expect(calm.filter((r) => r.level === "significant")).toHaveLength(0);
    for (let i = 0; i < 3; i++) s.inject("card_testing");
    const hit = collect(s, 250);
    const rows = driftReport(ref, model.features, window(hit), 6);
    expect(rows.some((r) => r.level === "significant")).toBe(true);
    expect(rows[0].level).not.toBe("expected");
  });
});
