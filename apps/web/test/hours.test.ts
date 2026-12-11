import { describe, expect, it } from "vitest";
import type { Dataset } from "../src/engine/dataset";
import { nextOpen, runQueue, shiftShare, type Staffing } from "../src/engine/policy";

const DAY = 86400;
const H = (hh: number, mm = 0) => hh * 3600 + mm * 60;
const day0 = 20_000 * DAY; // an arbitrary UTC midnight

describe("shift windows", () => {
  const nine5 = { from: 9, to: 17, offset: 0 };
  it("leaves times inside the shift alone and moves the rest to the next opening", () => {
    expect(nextOpen(day0 + H(10), nine5)).toBe(day0 + H(10));
    expect(nextOpen(day0 + H(17), nine5)).toBe(day0 + DAY + H(9)); // closing time is already closed
    expect(nextOpen(day0 + H(3), nine5)).toBe(day0 + H(9));
    expect(nextOpen(day0 + H(23), nine5)).toBe(day0 + DAY + H(9));
  });
  it("handles a shift that crosses midnight", () => {
    const night = { from: 22, to: 6, offset: 0 };
    expect(nextOpen(day0 + H(23), night)).toBe(day0 + H(23));
    expect(nextOpen(day0 + H(3), night)).toBe(day0 + H(3));
    expect(nextOpen(day0 + H(12), night)).toBe(day0 + H(22));
  });
  it("reads the hours in the chosen zone", () => {
    const india = { from: 9, to: 17, offset: 5.5 };
    // 03:00 UTC is 08:30 in India, half an hour before opening
    expect(nextOpen(day0 + H(3), india)).toBe(day0 + H(3, 30));
    // 04:00 UTC is 09:30 there: open
    expect(nextOpen(day0 + H(4), india)).toBe(day0 + H(4));
    // and a negative offset
    expect(nextOpen(day0 + H(12), { from: 9, to: 17, offset: -5 })).toBe(day0 + H(14));
  });
  it("treats equal hours or no hours as around the clock", () => {
    expect(nextOpen(day0 + H(3), { from: 5, to: 5, offset: 0 })).toBe(day0 + H(3));
    expect(nextOpen(day0 + H(3), undefined)).toBe(day0 + H(3));
    expect(shiftShare(undefined)).toBe(1);
    expect(shiftShare({ from: 9, to: 17, offset: 0 })).toBeCloseTo(8 / 24, 12);
    expect(shiftShare({ from: 22, to: 6, offset: 0 })).toBeCloseTo(8 / 24, 12);
  });
});

describe("a review queue with working hours", () => {
  const d = (times: number[]): Dataset => ({ kind: "own", name: "x", currency: "EUR", timeKind: "epoch", t: times, amount: times.map(() => 100), fraud: times.map(() => 1 as const), models: ["m"], modelNames: { m: "m" }, score: { m: times.map(() => 0.9) }, probabilities: { m: true }, cats: {}, why: {}, features: [] });
  const base: Staffing = { analysts: 1, minutesPerReview: 10, timeoutMinutes: 1e6, order: "oldest" };
  it("holds a night-time review until the shift opens, and counts the wait", () => {
    const data = d([day0 + H(2)]);
    const q = runQueue(data, [0], { ...base, hours: { from: 9, to: 17, offset: 0 } }, data.score.m);
    expect(q.reviewed.size).toBe(1);
    expect(q.waits[0]).toBe(7 * 60); // 02:00 to 09:00, in minutes
    const around = runQueue(data, [0], base, data.score.m);
    expect(around.waits[0]).toBe(0);
  });
  it("lets a short timeout expire a review that arrives after closing", () => {
    const data = d([day0 + H(18)]);
    const q = runQueue(data, [0], { ...base, timeoutMinutes: 120, hours: { from: 9, to: 17, offset: 0 } }, data.score.m);
    expect(q.expired.size).toBe(1);
    expect(q.reviewed.size).toBe(0);
  });
  it("works through a morning backlog at the service rate", () => {
    const data = d([day0 + H(1), day0 + H(2), day0 + H(3)]);
    const q = runQueue(data, [0, 1, 2], { ...base, hours: { from: 9, to: 17, offset: 0 } }, data.score.m);
    // started 09:00, 09:10, 09:20: waits 8h, 7h10, 6h20
    expect(q.waits).toEqual([480, 430, 380]);
  });
  it("reports busy time against the hours the team is on shift", () => {
    const data = d([day0 + H(9), day0 + H(10)]);
    const q = runQueue(data, [0, 1], { ...base, hours: { from: 9, to: 17, offset: 0 } }, data.score.m);
    expect(q.busyShare).toBeLessThanOrEqual(1);
    expect(q.busyShare).toBeGreaterThan(0);
  });
});
