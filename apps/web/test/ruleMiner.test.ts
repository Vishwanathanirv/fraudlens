import { readFileSync } from "node:fs";
import type { LabeledTransaction } from "@fraudlens/core";
import { describe, expect, it } from "vitest";
import type { BrowserModel } from "../src/engine/gbdtScorer";
import { evaluate, matches, mine, textOf, verdict, type Cond, type Mined } from "../src/engine/ruleMiner";
import { incidents } from "../src/engine/shapClusterer";
import { buildStream, type StreamEvent } from "../src/engine/stream";

const model = JSON.parse(readFileSync(new URL("../public/models/gbdt_v1.json", import.meta.url), "utf8")) as BrowserModel;
const small = { customers: 400, warmDays: 4, liveDays: 1 };

/** A payment with two features, and nothing else the miner reads. */
const ev = (seq: number, x: [number, number], fraud: boolean, zone: "approve" | "review" | "block" = "approve"): StreamEvent =>
  ({ seq, tx: { id: `t${seq}`, isFraud: fraud } as LabeledTransaction, x, res: { zone }, features: {}, signals: {} }) as unknown as StreamEvent;

describe("matches and evaluate, by hand", () => {
  const rule = { conds: [{ f: 0, name: "a", label: "A", op: ">=", v: 5 }, { f: 1, name: "b", label: "B", op: "<=", v: 2 }] as Cond[] };
  it("needs every condition, with the edge values included", () => {
    expect(matches(rule, [5, 2])).toBe(true);
    expect(matches(rule, [4.99, 2])).toBe(false);
    expect(matches(rule, [9, 2.01])).toBe(false);
  });
  it("an empty rule matches nothing", () => {
    expect(matches({ conds: [] }, [1, 1])).toBe(false);
  });
  it("counts matched, fraud, genuine, and what the model had approved", () => {
    const e = [
      ev(0, [6, 1], true, "approve"), // matched, fraud, added
      ev(1, [7, 0], true, "block"), // matched, fraud, already flagged
      ev(2, [8, 2], false, "approve"), // matched, genuine, added
      ev(3, [8, 2], false, "review"), // matched, genuine, already flagged
      ev(4, [1, 1], true, "approve"), // not matched
    ];
    expect(evaluate(e, rule)).toEqual({ payments: 5, matched: 4, fraud: 2, genuine: 2, addedFraud: 1, addedGenuine: 1, already: 2 });
  });
  it("writes the rule in words", () => {
    expect(textOf(rule.conds)).toBe("A >= 5 and B <= 2");
  });
});

describe("mine, on built data", () => {
  // Incident payments sit at feature 0 >= 8; the rest are spread below. Feature 1 is noise.
  const build = (n: number) => {
    const events: StreamEvent[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < n; i++) {
      const member = i % 7 === 0;
      const e = ev(i, [member ? 8 + (i % 7) * 0.1 : (i % 40) * 0.15, (i * 37) % 11], member);
      events.push(e);
      if (member) ids.add(e.tx.id);
    }
    return { events, ids };
  };
  it("finds the cut that separates the incident, and it holds on payments held back", () => {
    const { events, ids } = build(400);
    const m = mine(events, ids, ["a", "b"], { a: "A", b: "B" });
    expect(m.rule).not.toBeNull();
    expect(m.rule!.conds[0].name).toBe("a");
    expect(m.rule!.conds[0].op).toBe(">=");
    expect(m.test).not.toBeNull();
    // Of every five payments in order, positions 0 to 2 build the rule and 3 to 4 are held back: 240 and 160.
    expect(m.trainSize).toBe(240);
    expect(m.test!.payments).toBe(160);
    // Counted by hand: incident payments are the multiples of 7 below 400, and held back when i % 5 is 3 or 4.
    let held = 0;
    for (let i = 0; i < 400; i += 7) if (i % 5 >= 3) held++;
    expect(held).toBeGreaterThan(10);
    expect(m.test!.fraud).toBe(held);
    expect(m.test!.genuine).toBe(0);
  });
  it("builds on one set of payments and judges on another, with no payment in both", () => {
    const { events, ids } = build(400);
    const m = mine(events, ids, ["a", "b"], {});
    expect(m.train.payments + m.test!.payments).toBe(400);
  });
  it("merges the same cut made twice into the tighter one", () => {
    // Fraud sits in a narrow band of feature 0; the best single cuts are one on each side.
    const events = Array.from({ length: 300 }, (_, i) => ev(i, [i % 10 === 0 ? 5 + (i % 3) * 0.01 : (i % 90) / 10, 0], i % 10 === 0));
    const ids = new Set(events.filter((e) => e.tx.isFraud).map((e) => e.tx.id));
    const m = mine(events, ids, ["a", "b"], {});
    const seen = new Set<string>();
    for (const c of m.rule?.conds ?? []) {
      const key = `${c.f}${c.op}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });
  it("says so, rather than inventing a rule, when there is nothing to separate", () => {
    const events = Array.from({ length: 100 }, (_, i) => ev(i, [1, 1], i < 10));
    const m = mine(events, new Set(events.slice(0, 10).map((e) => e.tx.id)), ["a", "b"], {});
    expect(m.rule).toBeNull();
    expect(m.reason).toMatch(/No cut point/);
  });
  it("refuses an incident that is too small to describe", () => {
    const { events } = build(100);
    const m = mine(events, new Set(["t0", "t5"]), ["a", "b"], {});
    expect(m.rule).toBeNull();
    expect(m.reason).toMatch(/Too few/);
  });
  it("holds nothing back when there are too few payments to split, and says it was not tried", () => {
    const { events, ids } = build(60);
    const m = mine(events, ids, ["a", "b"], {});
    expect(m.test).toBeNull();
    expect(m.trainSize).toBe(60);
  });
  it("uses at most three conditions and is repeatable", () => {
    const { events, ids } = build(400);
    const a = mine(events, ids, ["a", "b"], {});
    const b = mine(events, ids, ["a", "b"], {});
    expect(a).toEqual(b);
    expect(a.rule!.conds.length).toBeLessThanOrEqual(3);
  });
});

describe("verdict", () => {
  const e = (o: Partial<Mined["train"]>) => ({ payments: 100, matched: 10, fraud: 5, genuine: 5, addedFraud: 0, addedGenuine: 0, already: 10, ...o });
  const rule = { conds: [], text: "x" };
  const m = (train: Mined["train"], test: Mined["test"] = null): Mined => ({ rule, train, test, trainSize: 100 });
  it("says there is nothing added when the model already flags it all", () => {
    expect(verdict(m(e({})))).toMatch(/already flags everything/);
  });
  it("says it matched nothing when it did", () => {
    expect(verdict(m(e({ matched: 0, fraud: 0, genuine: 0, already: 0 })))).toBe("It matched nothing here.");
  });
  it("warns when it adds more genuine payments than fraud", () => {
    expect(verdict(m(e({ addedFraud: 1, addedGenuine: 10 })))).toBe("It would send 10 more genuine payments to review and catch 1 more fraud.");
  });
  it("states what it adds otherwise, with the singular right", () => {
    expect(verdict(m(e({ addedFraud: 7, addedGenuine: 1 })))).toBe("It would add 7 fraud and 1 genuine payment to review.");
  });
  it("judges on the held-back part when there is one", () => {
    expect(verdict(m(e({ addedFraud: 9, addedGenuine: 0 }), e({})))).toMatch(/already flags/);
  });
  it("has nothing to say when there is no rule", () => {
    expect(verdict({ rule: null, train: e({}), test: null, trainSize: 0 })).toBeNull();
  });
});

describe("applied to a stream", () => {
  const drain = (s: ReturnType<typeof buildStream>) => {
    const out: StreamEvent[] = [];
    for (let e = s.next(); e; e = s.next()) out.push(e);
    return out;
  };
  const attack = () => {
    const s = buildStream(model, small);
    for (let i = 0; i < 100; i++) s.next();
    s.inject("card_testing");
    return drain(s);
  };
  it("mines a rule from a real incident and tries it on payments it was not built from", () => {
    const evs = attack();
    const inc = incidents(evs, model)[0];
    expect(inc).toBeTruthy();
    const m = mine(evs, new Set(inc.ids), model.features, model.labels);
    expect(m.rule).not.toBeNull();
    expect(m.rule!.text.length).toBeGreaterThan(0);
    expect(m.train.matched).toBeGreaterThan(0);
  });
  it("never lets a payment through and never overrides a block: it only adds reviews", () => {
    const base = attack();
    const inc = incidents(base, model)[0];
    const m = mine(base, new Set(inc.ids), model.features, model.labels);
    const run = (on: boolean) => {
      const s = buildStream(model, small);
      if (on) s.setMined([m.rule!]);
      for (let i = 0; i < 100; i++) s.next();
      s.inject("card_testing");
      return drain(s);
    };
    const off = run(false);
    const on = run(true);
    expect(on.length).toBe(off.length);
    for (let i = 0; i < off.length; i++) {
      const rank = { approve: 0, review: 1, block: 2 } as const;
      expect(rank[on[i].res.zone]).toBeGreaterThanOrEqual(rank[off[i].res.zone]);
      if (off[i].res.zone === "block") expect(on[i].res.zone).toBe("block");
      if (on[i].res.zone !== off[i].res.zone) {
        expect(off[i].res.zone).toBe("approve");
        expect(on[i].res.zone).toBe("review");
        expect(on[i].rule).toMatch(/^Mined rule: /);
        expect(matches(m.rule!, on[i].x)).toBe(true);
      }
    }
  });
  it("stops applying when the list is emptied", () => {
    const s = buildStream(model, small);
    s.setMined([{ conds: [{ f: 0, name: "x", label: "X", op: ">=", v: -1e9 }], text: "everything" }]);
    s.setMined([]);
    const evs = [];
    for (let i = 0; i < 200; i++) {
      const e = s.next();
      if (e) evs.push(e);
    }
    expect(evs.some((e) => e.rule?.startsWith("Mined rule"))).toBe(false);
  });
});
