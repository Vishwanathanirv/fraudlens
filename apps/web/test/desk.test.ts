import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FlightRecorder, buildQueue, calibrateConformal, committee, counterfactuals, coverage, evidence, evidenceText, order, predictionSet, record, replay, shadowRun, topK, zone4 } from "../src/engine/analystDesk";
import { DEFAULT_ROUTER_COSTS } from "../src/engine/evPolicyOptimizer";
import { explain, score, type BrowserModel } from "../src/engine/gbdtScorer";
import { buildLedgerRows, buildStream, type StreamEvent } from "../src/engine/stream";

const model = JSON.parse(readFileSync(new URL("../public/models/gbdt_v1.json", import.meta.url), "utf8")) as BrowserModel;

const day = (inject?: Parameters<ReturnType<typeof buildStream>["inject"]>[0][]) => {
  const s = buildStream(model, { customers: 700, warmDays: 6, liveDays: 1 });
  for (const k of inject ?? []) s.inject(k);
  const evs: StreamEvent[] = [];
  for (let e = s.next(); e; e = s.next()) evs.push(e);
  return { s, evs };
};

describe("split conformal", () => {
  it("uses the finite-sample quantile, by hand", () => {
    // Four fraud rows with p = .9 .8 .7 .6, so nonconformity .1 .2 .3 .4. alpha .25: k = ceil(5 * .75) = 4 -> .4.
    const rows = [0.9, 0.8, 0.7, 0.6].map((p) => ({ p, fraud: 1 as const }));
    expect(calibrateConformal(rows, 0.25).qFraud).toBeCloseTo(0.4, 12);
    // Too few rows for that confidence: the set is never allowed to exclude the label.
    expect(calibrateConformal(rows, 0.1).qFraud).toBe(Infinity);
  });
  it("calls a payment sure only outside the band between the classes", () => {
    const c = { alpha: 0.05, qFraud: 0.9, qGenuine: 0.3, nFraud: 100, nGenuine: 100 };
    expect(predictionSet(c, 0.02)).toBe("genuine"); // below the fraud band (p < .1), under the genuine bound
    expect(predictionSet(c, 0.2)).toBe("either");
    expect(predictionSet(c, 0.6)).toBe("fraud");
  });
  it("covers each true class at about the promised rate on payments it never saw", () => {
    const cal = buildLedgerRows(model, { seed: 7, customers: 1500, warmDays: 6, days: 4 });
    const test = buildLedgerRows(model, { seed: 9, customers: 1500, warmDays: 6, days: 4 });
    const c = calibrateConformal(cal, 0.1);
    const cov = coverage(c, test);
    expect(cov.fraudRows).toBeGreaterThan(50);
    expect(cov.fraud).toBeGreaterThan(0.8);
    expect(cov.genuine).toBeGreaterThan(0.88);
    expect(cov.sure).toBeGreaterThan(0.5);
  });
});

describe("review queue", () => {
  const { evs } = day();
  const c = calibrateConformal(buildLedgerRows(model, { seed: 7, customers: 1200, warmDays: 6, days: 3 }), 0.1);
  const cases = buildQueue(model, evs, c);
  it("holds exactly the payments the policy touched, with exposure = amount × risk", () => {
    expect(cases.length).toBe(evs.filter((e) => e.res.zone !== "approve").length);
    for (const k of cases.slice(0, 20)) expect(k.exposure).toBeCloseTo(k.event.tx.amount * k.event.res.p, 9);
  });
  it("committee halves are probabilities and disagree by a non-negative gap", () => {
    const { pa, pb, gap } = committee(model, evs[0].x);
    for (const v of [pa, pb]) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
    }
    expect(gap).toBeCloseTo(Math.abs(pa - pb), 12);
  });
  it("orders by the key it names and never loses a case", () => {
    for (const by of ["exposure_disagreement", "exposure", "probability", "arrival"] as const) expect(order(cases, by)).toHaveLength(cases.length);
    const byExp = order(cases, "exposure");
    for (let i = 1; i < byExp.length; i++) expect(byExp[i - 1].exposure).toBeGreaterThanOrEqual(byExp[i].exposure);
    const arrive = order(cases, "arrival");
    for (let i = 1; i < arrive.length; i++) expect(arrive[i - 1].event.tx.ts).toBeLessThanOrEqual(arrive[i].event.tx.ts);
  });
  it("counts fraud in the first k opened, and opening everything finds all flagged fraud", () => {
    const all = topK(cases, "exposure", cases.length);
    expect(all.fraud).toBe(cases.filter((k) => k.event.tx.isFraud).length);
    expect(topK(cases, "exposure", 0).fraud).toBe(0);
  });
});

describe("flight recorder", () => {
  it("replays every decision to the same score and zone, structuring rule included", () => {
    const { evs } = day(["smurfing", "card_testing", "takeover"]);
    expect(evs.some((e) => e.rule)).toBe(true);
    for (const e of evs) {
      const r = replay(model, record(model, e));
      expect(r.same, `${e.tx.id}: ${r.why}`).toBe(true);
    }
  });
  it("replays a payment the sale rule let through, and says so if its signals are altered", () => {
    const { evs } = day(["flash_sale"]);
    const released = evs.filter((e) => e.rule?.startsWith("Sale at this merchant"));
    expect(released.length).toBeGreaterThan(0);
    for (const e of released) {
      const rec = record(model, e);
      expect(replay(model, rec).same, e.tx.id).toBe(true);
      // Without the surge the same payment would have stayed in review.
      expect(replay(model, { ...rec, signals: { ...rec.signals, merchantCards10m: 0 } }).same).toBe(false);
    }
  });
  it("says so when the record or the model has been altered", () => {
    const { evs } = day();
    const e = evs.find((x) => x.res.stage === "full")!;
    const r = record(model, e);
    expect(replay(model, { ...r, margin: r.margin + 0.5 }).same).toBe(false);
    expect(replay(model, { ...r, zone: r.zone === "block" ? "approve" : "block" }).same).toBe(false);
    expect(replay(model, { ...r, model: { ...r.model, version: "other" } }).why).toMatch(/model has changed/);
  });
  it("keeps the last N and ignores a repeated id", () => {
    const { evs } = day();
    const fr = new FlightRecorder(50);
    for (const e of evs.slice(0, 200)) fr.push(record(model, e));
    fr.push(record(model, evs[199]));
    expect(fr.size).toBe(50);
    expect(fr.get(evs[0].tx.id)).toBeUndefined();
    expect(fr.get(evs[199].tx.id)?.id).toBe(evs[199].tx.id);
  });
});

describe("case file", () => {
  it("states the decision, the reasons and the earlier history, and is labelled simulated", () => {
    const { evs } = day(["takeover"]);
    const e = evs.filter((x) => x.res.zone !== "approve").at(-1)!;
    const ev = evidence(model, e, explain(model, e.x, e.tx), evs);
    expect(ev.synthetic).toBe(true);
    expect(ev.currency).toBe("INR");
    expect(ev.payment.id).toBe(e.tx.id);
    expect(ev.decision.zone).toBe(e.res.zone);
    expect(ev.drivers.length).toBeLessThanOrEqual(8);
    for (const h of ev.cardHistory) expect(Date.parse(h.time)).toBeLessThan(e.tx.ts);
    expect(evidenceText(ev)).toContain(`CASE FILE ${e.tx.id}`);
  });
});

describe("what would have to differ", () => {
  it("only offers changes that really make the full model approve", () => {
    const { evs } = day(["card_testing"]);
    const e = evs.find((x) => x.res.zone === "block")!;
    const cfs = counterfactuals(model, e.x, e.tx.amount, 10);
    for (const cf of cfs) {
      const v = Array.from(e.x);
      v[model.features.indexOf(cf.feature)] = cf.to;
      expect(score(model, v, e.tx.amount, false).zone).toBe("approve");
      expect(cf.to).not.toBe(cf.from);
    }
  });
});

describe("shadow router", () => {
  const { evs } = day(["smurfing", "takeover"]);
  const cuts = { t1: 0.05, t2: 0.3, t3: 0.8 };
  const sh = shadowRun(model, evs, model.thresholds, cuts, DEFAULT_ROUTER_COSTS);
  it("zones a payment by the cuts", () => {
    expect([0.01, 0.1, 0.5, 0.9].map((p) => zone4(p, cuts))).toEqual(["approve", "stepUp", "review", "block"]);
  });
  it("runs both policies over the same payments, and counts every disagreement once", () => {
    expect(sh.payments).toBe(evs.length);
    const z = (o: typeof sh.incumbent) => Object.values(o.zones).reduce((a, k) => a + k.payments, 0);
    expect(z(sh.incumbent)).toBe(evs.length);
    expect(z(sh.challenger)).toBe(evs.length);
    expect(sh.moves.reduce((a, m) => a + m.payments, 0)).toBe(sh.differ);
    expect(sh.incumbent.zones.stepUp.payments).toBe(0);
  });
  it("is the same policy as itself", () => {
    const same = shadowRun(model, evs, model.thresholds, { t1: model.thresholds.review, t2: model.thresholds.review, t3: model.thresholds.block }, DEFAULT_ROUTER_COSTS);
    expect(same.differ).toBe(0);
    expect(same.challenger.profit).toBeCloseTo(same.incumbent.profit, 6);
  });
});

describe("shadow router pricing", () => {
  it("prices gate-cleared payments on the full model, not their partial score", () => {
    const { evs } = day();
    const gated = evs.filter((e) => e.res.stage === "gate");
    expect(gated.length).toBeGreaterThan(100);
    // Under a first cutoff just above the full model's typical genuine risk, almost none should step up.
    const full = gated.map((e) => score(model, e.x, e.tx.amount, false).p).sort((a, b) => a - b);
    const t1 = full[Math.floor(full.length * 0.97)];
    const sh = shadowRun(model, evs, model.thresholds, { t1, t2: Math.max(t1, 0.2), t3: 0.9 }, DEFAULT_ROUTER_COSTS);
    expect(sh.challenger.zones.stepUp.payments / evs.length).toBeLessThan(0.1);
  });
});
