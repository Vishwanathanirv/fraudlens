import { readFileSync } from "node:fs";
import { PaymentSimulator, Rng, haversineKm } from "@fraudlens/core";
import { describe, expect, it } from "vitest";
import { tally } from "../src/chaos";
import { ATTACKS, SMURF_CAP, attackOf, makeAttack, type AttackKind } from "../src/engine/chaosAttackInjector";
import { fuzz } from "../src/engine/chaosFuzzer";
import type { BrowserModel } from "../src/engine/gbdtScorer";
import { dbscan, incidents } from "../src/engine/shapClusterer";
import { SlidingWindowStore, type Event } from "../src/engine/slidingWindowStore";
import { buildStream, type StreamEvent } from "../src/engine/stream";

const model = JSON.parse(readFileSync(new URL("../public/models/gbdt_v1.json", import.meta.url), "utf8")) as BrowserModel;
const AT = Date.UTC(2026, 6, 3, 10, 0, 0);
const world = (seed = 3) => {
  const sim = new PaymentSimulator({ seed, customers: 300 });
  return { customers: sim.customers, merchants: sim.merchants, rng: new Rng(seed) };
};
const small = { customers: 400, warmDays: 4, liveDays: 1 };

describe("injected attacks", () => {
  it("are repeatable, time-ordered, uniquely named and parse back to their kind", () => {
    for (const [kind] of ATTACKS) {
      const a = makeAttack(kind, world(), AT, 7);
      const b = makeAttack(kind, world(), AT, 7);
      expect(a).toEqual(b);
      expect(a.length).toBeGreaterThan(5);
      expect(new Set(a.map((t) => t.id)).size).toBe(a.length);
      for (let i = 1; i < a.length; i++) expect(a[i].ts).toBeGreaterThanOrEqual(a[i - 1].ts);
      for (const t of a) expect(attackOf(t.id)).toEqual({ serial: 7, kind });
    }
  });
  it("card testing probes many cards from one device with tiny charges", () => {
    const a = makeAttack("card_testing", world(), AT, 1);
    const probes = a.filter((t) => t.amount <= 120);
    expect(new Set(probes.map((t) => t.cardId)).size).toBe(12);
    expect(new Set(probes.map((t) => t.deviceId)).size).toBe(1);
    expect(a.every((t) => t.isFraud)).toBe(true);
  });
  it("smurfing stays just under the cap, across cards, from two devices to one beneficiary", () => {
    const a = makeAttack("smurfing", world(), AT, 1);
    expect(a.every((t) => t.amount >= 47_000 && t.amount < SMURF_CAP)).toBe(true);
    expect(new Set(a.map((t) => t.cardId)).size).toBe(8);
    expect(new Set(a.map((t) => t.deviceId)).size).toBe(2);
    expect(new Set(a.map((t) => t.merchantId)).size).toBe(1);
  });
  it("travel pairs a payment at home with one over 1,000 km away within 90 minutes", () => {
    const a = makeAttack("travel", world(), AT, 1);
    const byCard = new Map<string, typeof a>();
    for (const t of a) byCard.set(t.cardId, [...(byCard.get(t.cardId) ?? []), t]);
    expect(byCard.size).toBe(5);
    for (const [, [home, away]] of byCard) {
      expect(home.isFraud).toBe(false);
      expect(away.isFraud).toBe(true);
      expect(haversineKm(home.lat, home.lon, away.lat, away.lon)).toBeGreaterThan(900);
      expect(away.ts - home.ts).toBeLessThanOrEqual(90 * 60_000);
    }
  });
  it("a flash sale is genuine, at one merchant, within four minutes", () => {
    const a = makeAttack("flash_sale", world(), AT, 1);
    expect(a).toHaveLength(260);
    expect(a.every((t) => !t.isFraud)).toBe(true);
    expect(new Set(a.map((t) => t.merchantId)).size).toBe(1);
    expect(a[a.length - 1].ts - a[0].ts).toBeLessThanOrEqual(4 * 60_000);
  });
});

describe("structuring watch", () => {
  const ev = (o: Partial<Event> & { ts: number }): Event => ({ id: `s${Math.random()}`, cardId: "c", deviceId: "d", merchantId: "m", amount: 49_000, lat: 0, lon: 0, ...o });
  it("counts payments just under the cap from one device or merchant, this one included", () => {
    const s = new SlidingWindowStore();
    s.record(ev({ ts: AT - 3_600_000, cardId: "a" }));
    s.record(ev({ ts: AT - 1_800_000, cardId: "b", deviceId: "other" })); // same merchant, other device
    s.record(ev({ ts: AT - 1_000, cardId: "c", merchantId: "z", deviceId: "zz" })); // unrelated
    expect(s.signals(ev({ ts: AT, cardId: "e" })).nearCap24h).toBe(3);
  });
  it("ignores ordinary amounts, amounts over the cap, and anything older than a day", () => {
    const s = new SlidingWindowStore();
    s.record(ev({ ts: AT - 25 * 3_600_000 }));
    s.record(ev({ ts: AT - 1000, amount: 20_000 }));
    s.record(ev({ ts: AT - 2000, amount: 52_000 }));
    expect(s.signals(ev({ ts: AT })).nearCap24h).toBe(1);
    expect(s.signals(ev({ ts: AT, amount: 30_000 })).nearCap24h).toBe(0);
  });
});

describe("in the stream", () => {
  const drain = (s: ReturnType<typeof buildStream>, into: StreamEvent[] = []) => {
    for (let e = s.next(); e; e = s.next()) into.push(e);
    return into;
  };
  it("an injected attack arrives in time order alongside ordinary traffic", () => {
    const s = buildStream(model, small);
    const before = s.remaining();
    const warm: StreamEvent[] = [];
    for (let i = 0; i < 50; i++) warm.push(s.next()!);
    const r = s.inject("card_testing");
    expect(s.remaining()).toBe(before - 50 + r.count);
    const rest = drain(s);
    for (let i = 1; i < rest.length; i++) expect(rest[i].tx.ts).toBeGreaterThanOrEqual(rest[i - 1].tx.ts);
    expect(rest.filter((e) => attackOf(e.tx.id)?.serial === r.serial)).toHaveLength(r.count);
  });
  it("catches card testing, takeover and impossible travel, and does not hold back the whole flash sale", () => {
    const s = buildStream(model, small);
    for (let i = 0; i < 200; i++) s.next();
    const added = (["card_testing", "takeover", "travel", "flash_sale"] as AttackKind[]).map((k) => s.inject(k));
    const t = tally(drain(s));
    const of = (k: AttackKind) => t.find((x) => x.serial === added.find((a) => a.kind === k)!.serial)!;
    expect(of("card_testing").flagged / of("card_testing").n).toBeGreaterThan(0.8);
    expect(of("takeover").flagged / of("takeover").n).toBeGreaterThan(0.7);
    expect(of("travel").flagged).toBeGreaterThanOrEqual(3);
    // Genuine buyers: some are held, most are not. The lab shows the cost, so pin that it is not total.
    expect(of("flash_sale").flagged / of("flash_sale").n).toBeLessThan(0.6);
  });
  it("smurfing is flagged by the structuring rule, and the rule never fires on ordinary traffic", () => {
    const s = buildStream(model, small);
    for (let i = 0; i < 200; i++) s.next();
    const r = s.inject("smurfing");
    const all = drain(s);
    const mine = all.filter((e) => attackOf(e.tx.id)?.serial === r.serial);
    expect(mine.filter((e) => e.res.zone !== "approve").length / mine.length).toBeGreaterThan(0.6);
    expect(mine.some((e) => e.rule)).toBe(true);
    expect(all.filter((e) => !attackOf(e.tx.id) && e.rule)).toHaveLength(0);
  });
  it("probing changes nothing about what happens next", () => {
    const a = buildStream(model, small);
    const b = buildStream(model, small);
    const seenA: number[] = [];
    const seenB: number[] = [];
    for (let i = 0; i < 150; i++) {
      const ea = a.next()!;
      const eb = b.next()!;
      seenA.push(ea.res.p);
      seenB.push(eb.res.p);
      if (i % 10 === 0) fuzz(model, (tx) => a.probe(tx), ea.tx);
    }
    expect(seenA).toEqual(seenB);
  });
});

describe("the fuzzer", () => {
  it("reports only variants that really pass, most money first", () => {
    const s = buildStream(model, small);
    for (let i = 0; i < 200; i++) s.next();
    s.inject("takeover");
    let strike: StreamEvent | null = null;
    for (let e = s.next(); e && !strike; e = s.next()) if (attackOf(e.tx.id) && e.res.zone !== "approve") strike = e;
    expect(strike).toBeTruthy();
    const f = fuzz(model, (tx) => s.probe(tx), strike!.tx);
    expect(f.tried).toBeGreaterThan(100);
    for (const v of f.evasions) expect(s.probe({ ...strike!.tx, id: "fuzz", amount: v.amount, ts: strike!.tx.ts + v.delayMin * 60_000, deviceId: v.device === "new" ? "fuzz_new_device" : strike!.tx.deviceId }).zone).toBe("approve");
    for (let i = 1; i < f.evasions.length; i++) expect(f.evasions[i].amount).toBeLessThanOrEqual(f.evasions[i - 1].amount);
    expect(f.best).toEqual(f.evasions[0] ?? null);
  });
});

describe("incident clustering", () => {
  it("separates two campaigns and leaves a stray alone", () => {
    const g = (base: number[], j: number) => base.map((v, i) => v + ((i * 7 + j * 3) % 5) * 0.01);
    const a = Array.from({ length: 6 }, (_, j) => g([1, 0.2, 0, 0, 0], j));
    const b = Array.from({ length: 6 }, (_, j) => g([0, 0, 1, 0.3, 0], j));
    const label = dbscan([...a, ...b, [0, 0, 0, 0, 1]], 0.15, 4);
    expect(new Set(label.slice(0, 6)).size).toBe(1);
    expect(new Set(label.slice(6, 12)).size).toBe(1);
    expect(label[0]).not.toBe(label[6]);
    expect(label[12]).toBe(-1);
  });
  it("summarises a real attack as an incident with its money and drivers", () => {
    const s = buildStream(model, small);
    for (let i = 0; i < 100; i++) s.next();
    s.inject("card_testing");
    const evs = drain2(s);
    const inc = incidents(evs, model);
    expect(inc.length).toBeGreaterThan(0);
    expect(inc[0].size).toBeGreaterThanOrEqual(4);
    expect(inc[0].drivers).toHaveLength(2);
    expect(inc[0].money).toBeGreaterThan(0);
  });
});

function drain2(s: ReturnType<typeof buildStream>) {
  const out: StreamEvent[] = [];
  for (let e = s.next(); e; e = s.next()) out.push(e);
  return out;
}

describe("sale release", () => {
  const dayWith = (release: boolean, kinds: AttackKind[]) => {
    const s = buildStream(model, { seed: 2026, customers: 1500, warmDays: 8, liveDays: 1, releaseSales: release });
    const out: StreamEvent[] = [];
    for (let i = 0; i < 700; i++) out.push(s.next()!);
    for (const k of kinds) s.inject(k);
    for (let e = s.next(); e; e = s.next()) out.push(e);
    return out;
  };
  const sale = (evs: StreamEvent[]) => evs.filter((e) => attackOf(e.tx.id)?.kind === "flash_sale");
  const all: AttackKind[] = ["card_testing", "takeover", "travel", "smurfing", "flash_sale"];

  it("holds fewer genuine buyers in a sale, and says why for each one it lets through", () => {
    const off = sale(dayWith(false, all)).filter((e) => e.res.zone !== "approve").length;
    const on = sale(dayWith(true, all));
    const held = on.filter((e) => e.res.zone !== "approve").length;
    expect(held).toBeLessThan(off);
    const released = on.filter((e) => e.rule?.startsWith("Sale at this merchant"));
    expect(released.length).toBe(off - held);
    for (const e of released) {
      expect(e.res.zone).toBe("approve");
      expect(e.signals.merchantCards10m).toBeGreaterThanOrEqual(25);
      expect(e.signals.cardDevices7d).toBe(1);
      expect(e.signals.deviceOtherCards24h).toBe(0);
    }
  });
  it("never lets fraud through that it would otherwise have held", () => {
    const heldFraud = (evs: StreamEvent[]) => evs.filter((e) => e.tx.isFraud && e.res.zone !== "approve").map((e) => e.tx.id);
    expect(heldFraud(dayWith(true, all))).toEqual(heldFraud(dayWith(false, all)));
  });
  it("does nothing on an ordinary day", () => {
    const a = dayWith(false, []).map((e) => `${e.tx.id}:${e.res.zone}`);
    const b = dayWith(true, []).map((e) => `${e.tx.id}:${e.res.zone}`);
    expect(b).toEqual(a);
  });
});
