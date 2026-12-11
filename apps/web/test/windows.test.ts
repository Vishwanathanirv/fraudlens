import { describe, expect, it } from "vitest";
import { SlidingWindowStore, type Event } from "../src/engine/slidingWindowStore";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 6, 10, 9, 0, 0);
let n = 0;
const ev = (o: Partial<Event> & { ts: number }): Event => ({ id: `e${n++}`, cardId: "c1", deviceId: "d1", amount: 100, lat: 12.97, lon: 77.59, ...o });

describe("velocity windows", () => {
  it("counts each horizon from what came before, not the payment itself", () => {
    const s = new SlidingWindowStore();
    s.record(ev({ ts: T0 - 10 * DAY }));
    s.record(ev({ ts: T0 - 3 * DAY, amount: 300 }));
    s.record(ev({ ts: T0 - 5 * HOUR, amount: 50 }));
    s.record(ev({ ts: T0 - 40 * MIN, amount: 20 }));
    s.record(ev({ ts: T0 - 10 * MIN, amount: 10 }));
    const g = s.signals(ev({ ts: T0 }));
    expect([g.n15m, g.n1h, g.n6h, g.n24h, g.n7d]).toEqual([1, 2, 3, 3, 4]);
    expect(g.sum1h).toBe(30);
    expect(g.sum24h).toBe(80);
    expect(g.dailyBaseline).toBeCloseTo(380 / 7, 9);
    expect(g.spendRatio).toBeCloseTo(80 / (380 / 7), 9);
    expect(g.secondsSincePrev).toBe(600);
  });
  it("has no baseline for a new card", () => {
    const g = new SlidingWindowStore().signals(ev({ ts: T0 }));
    expect(g.spendRatio).toBeNull();
    expect(g.secondsSincePrev).toBeNull();
    expect(g.speedKmh).toBeNull();
    expect(g.cardDevices7d).toBe(1);
  });
  it("reads impossible travel as speed", () => {
    const s = new SlidingWindowStore();
    s.record(ev({ ts: T0 - 30 * MIN, lat: 28.61, lon: 77.2 })); // Delhi
    const g = s.signals(ev({ ts: T0, lat: 12.97, lon: 77.59 })); // Bengaluru, about 1,750 km
    expect(g.speedKmh).toBeGreaterThan(3000);
    expect(g.speedKmh).toBeLessThan(4000);
  });
});

describe("rings", () => {
  it("counts other cards on a device within a day, and devices on a card within a week", () => {
    const s = new SlidingWindowStore();
    s.record(ev({ ts: T0 - 2 * HOUR, cardId: "c2", deviceId: "d1" }));
    s.record(ev({ ts: T0 - 3 * HOUR, cardId: "c3", deviceId: "d1" }));
    s.record(ev({ ts: T0 - 2 * DAY, cardId: "c4", deviceId: "d1" }));
    s.record(ev({ ts: T0 - 2 * DAY, cardId: "c1", deviceId: "d9" }));
    s.record(ev({ ts: T0 - 1 * DAY, cardId: "c1", deviceId: "d8" }));
    const g = s.signals(ev({ ts: T0, cardId: "c1", deviceId: "d1" }));
    expect(g.deviceOtherCards24h).toBe(2);
    expect(g.cardDevices7d).toBe(3);
  });
});

describe("retries", () => {
  it("recording an id twice changes nothing", () => {
    const s = new SlidingWindowStore();
    const e = ev({ ts: T0 - 5 * MIN });
    expect(s.record(e)).toBe(true);
    const before = s.signals(ev({ ts: T0 }));
    expect(s.record(e)).toBe(false);
    expect(s.has(e.id)).toBe(true);
    expect(s.size).toBe(1);
    expect(s.signals(ev({ ts: T0 }))).toEqual(before);
  });
});

describe("platform pace", () => {
  it("is 1 with too little traffic to judge", () => {
    const s = new SlidingWindowStore();
    for (let i = 0; i < 10; i++) s.record(ev({ ts: T0 - i * MIN, cardId: `x${i}` }));
    expect(s.surge(T0)).toBe(1);
  });
  it("rises when the last five minutes are busier than the day, and discounts a card's burst", () => {
    const s = new SlidingWindowStore();
    // One payment a minute for 24 hours, from many cards, then 10 a minute for five minutes.
    for (let i = 24 * 60; i > 5; i--) s.record(ev({ ts: T0 - i * MIN, cardId: `a${i}` }));
    for (let i = 0; i < 50; i++) s.record(ev({ ts: T0 - 5 * MIN + i * 6000, cardId: `b${i}` }));
    const surge = s.surge(T0);
    expect(surge).toBeGreaterThan(8);
    expect(surge).toBeLessThan(12);
    // A card that paid 6 times in the last hour, in the middle of that rush.
    for (let i = 0; i < 6; i++) s.record(ev({ ts: T0 - 50 * MIN + i * 6 * MIN, cardId: "burst" }));
    const g = s.signals(ev({ ts: T0, cardId: "burst" }));
    expect(g.velocityRatioNormalised).toBeCloseTo(g.velocityRatio / g.surge, 9);
    expect(g.velocityRatioNormalised).toBeLessThan(g.velocityRatio / 5);
  });
});

describe("merchant surge", () => {
  const at = (n: number, card: string, ts: number, merchantId = "m1"): Event => ({ id: `s${n}`, ts, cardId: card, deviceId: `d${card}`, amount: 1000, lat: 12.9, lon: 77.6, merchantId });
  it("counts the other distinct cards in ten minutes, against the merchant's own pace", () => {
    const w = new SlidingWindowStore();
    const t0 = Date.UTC(2026, 0, 1);
    // A quiet merchant: one card an hour for 10 hours.
    for (let i = 0; i < 10; i++) w.record(at(i, `c${i}`, t0 + i * 3_600_000));
    const quiet = w.signals(at(99, "cx", t0 + 10 * 3_600_000));
    expect(quiet.merchantCards10m).toBe(0);
    // Then 30 different cards in five minutes.
    const t1 = t0 + 10 * 3_600_000;
    for (let i = 0; i < 30; i++) w.record(at(100 + i, `b${i}`, t1 + i * 10_000));
    const burst = w.signals(at(200, "cz", t1 + 31 * 10_000));
    expect(burst.merchantCards10m).toBe(30);
    expect(burst.merchantBurst).toBeGreaterThan(8);
    // The same card paying again is not another card, and another merchant is not affected.
    expect(w.signals(at(201, "b3", t1 + 31 * 10_000)).merchantCards10m).toBe(29);
    expect(w.signals(at(202, "cz", t1 + 31 * 10_000, "m2")).merchantCards10m).toBe(0);
  });
  it("ignores a payment recorded twice", () => {
    const w = new SlidingWindowStore();
    const t0 = Date.UTC(2026, 0, 1);
    w.record(at(1, "a", t0));
    w.record(at(1, "a", t0));
    w.record(at(2, "b", t0 + 1000));
    expect(w.signals(at(3, "z", t0 + 2000)).merchantCards10m).toBe(2);
  });
});

describe("bounded state", () => {
  const T = Date.UTC(2026, 10, 1);
  const E = (i: number, ts: number, cardId: string, deviceId = `dev-${cardId}`, merchantId = `m${i % 5}`, amount = 1000) => ({ id: `e${i}`, ts, cardId, deviceId, amount, lat: 12.97, lon: 77.59, merchantId });

  it("holds a bounded amount through thirty days of stream time, and never loses a window's worth", () => {
    const s = new SlidingWindowStore();
    let i = 0;
    for (let day = 0; day < 30; day++)
      for (let c = 0; c < 200; c++) s.record(E(i++, T + day * DAY_MS + c * 60_000, `card-${day}-${c}`, `dev-${day}-${c}`, `m-${day}-${c % 7}`, 49_000));
    const h = s.held();
    // one day of cards, plus the eight-day margin: nowhere near the 6,000 recorded
    expect(h.cards).toBeLessThanOrEqual(200 * 10);
    expect(h.ids).toBeLessThanOrEqual(200 * 10);
    expect(h.devices).toBeLessThanOrEqual(200 * 10);
    expect(h.near).toBeLessThanOrEqual(200 * 10 * 2);
    expect(h.merchants).toBeLessThanOrEqual(7 * 10);
  });

  it("gives exactly the same signals as a store that never drops anything", () => {
    const keep = new SlidingWindowStore({ sweep: false });
    const swept = new SlidingWindowStore();
    const events = [];
    let i = 0;
    for (let day = 0; day < 25; day++)
      for (let k = 0; k < 120; k++) {
        const c = (day * 7 + k) % 40;
        events.push(E(i++, T + day * DAY_MS + k * 11 * 60_000, `c${c}`, `d${c % 9}`, `m${k % 4}`, k % 17 === 0 ? 49_000 : 300 + k));
      }
    let compared = 0;
    for (const e of events) {
      const a = keep.signals(e);
      const b = swept.signals(e);
      expect(b).toEqual(a);
      compared++;
      keep.record(e);
      swept.record(e);
    }
    expect(compared).toBe(events.length);
    // and the swept store really is smaller
    expect(swept.held().ids).toBeLessThan(keep.held().ids);
  });

  it("still ignores a retry inside the margin, and counts a retry after eight days as new", () => {
    const s = new SlidingWindowStore();
    const first = E(0, T, "a");
    expect(s.record(first)).toBe(true);
    s.record(E(1, T + 2 * DAY_MS, "b"));
    expect(s.record(first)).toBe(false);
    s.record(E(2, T + 9 * DAY_MS, "c"));
    s.record(E(3, T + 9 * DAY_MS + 2 * 3_600_000, "d"));
    expect(s.has("e0")).toBe(false);
  });
});

const DAY_MS = 86_400_000;
