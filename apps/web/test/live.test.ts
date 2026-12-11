import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { byEffect, explain, score, zoneOf, type BrowserModel } from "../src/engine/gbdtScorer";
import { buildStream } from "../src/engine/stream";

const model = JSON.parse(readFileSync(new URL("../public/models/gbdt_v1.json", import.meta.url), "utf8")) as BrowserModel;
const small = { customers: 250, warmDays: 4, liveDays: 1 };

describe("the exported model", () => {
  it("is labelled synthetic, small, and ordered", () => {
    expect(model.synthetic).toBe(true);
    expect(JSON.stringify(model).length).toBeLessThan(300 * 1024);
    expect(model.gbdt.trees.length).toBe(model.stats.trees.kept);
    expect(model.thresholds.review).toBeLessThan(model.thresholds.block);
    expect(model.gate.trees).toBeLessThan(model.gbdt.trees.length);
    expect(model.gbdt.trees.every((t) => Array.isArray(t.cover))).toBe(true);
  });
  it("loses little to pruning on days it never saw", () => {
    const s = model.stats;
    expect(s.test.full.prAuc - s.test.kept.prAuc).toBeLessThan(0.01);
    expect(s.quantisation.scoresMoved).toBeLessThan(s.rows.test * 0.001);
  });
});

describe("scoring", () => {
  const stream = buildStream(model, small);
  const rows = stream.sample().slice(0, 150);

  it("explains exactly: typical margin plus every effect is the margin", () => {
    for (const r of rows.slice(0, 40)) {
      const full = score(model, r.x, r.amount, false);
      const e = explain(model, r.x, r.tx);
      expect(e.margin).toBeCloseTo(full.margin, 6);
      expect(e.base + e.drivers.reduce((a, d) => a + d.phi, 0)).toBeCloseTo(full.margin, 6);
    }
  });
  it("only the cascade clears at the gate, and never a large payment", () => {
    let gated = 0;
    for (const r of rows) {
      expect(score(model, r.x, r.amount, false).stage).toBe("full");
      const c = score(model, r.x, r.amount);
      if (c.stage === "gate") {
        gated++;
        expect(c.zone).toBe("approve");
        expect(r.amount).toBeLessThan(model.gate.amountCap);
      }
      expect(score(model, r.x, model.gate.amountCap + 1).stage).toBe("full");
    }
    expect(gated).toBeGreaterThan(rows.length * 0.5);
  });
  it("agrees with the full model on the zone for what the gate lets through", () => {
    for (const r of rows) {
      const c = score(model, r.x, r.amount);
      if (c.stage === "full") expect(c.zone).toBe(zoneOf(score(model, r.x, r.amount, false).p, model.thresholds));
    }
  });
  it("lists the largest effects first", () => {
    const r = rows[0];
    const e = explain(model, r.x, r.tx);
    const top = byEffect(e, 5).map((d) => Math.abs(d.phi));
    expect([...top].sort((a, b) => b - a)).toEqual(top);
  });
});

describe("the stream", () => {
  it("is repeatable and a retry changes nothing", () => {
    const a = buildStream(model, small);
    const b = buildStream(model, small);
    const seenA = [];
    const seenB = [];
    for (let i = 0; i < 200; i++) {
      const ea = a.next();
      const eb = b.next();
      if (!ea || !eb) break;
      seenA.push(ea);
      seenB.push(eb);
      if (i % 7 === 0) {
        const again = a.resend(ea.tx.id);
        expect(again?.event).toBe(ea);
      }
    }
    expect(seenA.length).toBeGreaterThan(50);
    expect(seenA.map((e) => e.res.p)).toEqual(seenB.map((e) => e.res.p));
    expect(a.duplicates()).toBeGreaterThan(0);
    expect(b.duplicates()).toBe(0);
  });
  it("explains every flagged payment when it is scored", () => {
    const s = buildStream(model, { ...small, customers: 400 });
    let flagged = 0;
    for (let e = s.next(); e; e = s.next()) {
      if (e.res.zone !== "approve") {
        flagged++;
        expect(e.why).toBeTruthy();
      }
    }
    expect(flagged).toBeGreaterThan(0);
  });
});

describe("gatekeeper bound", () => {
  it("misses under 0.1% of fraud money on every window it was measured on", () => {
    const g = model.stats.gate;
    for (const w of [g.valid, g.test, g.fresh, g.fresh2]) expect(w.missed).toBeLessThan(0.001);
    expect(g.amountCap).toBe(model.gate.amountCap);
  });
});
