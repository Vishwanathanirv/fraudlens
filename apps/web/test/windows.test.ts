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
