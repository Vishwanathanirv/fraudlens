import { describe, expect, it } from "vitest";
import { caseToken, decodeCase, encodeCase, remainder, toCase, type CaseInput } from "../src/engine/caseLink";

const input: CaseInput = {
  tx: { id: "tx-0042", ts: 1_761_000_000_000, amount: 48900.456, category: "electronics", channel: "web" },
  res: { p: 0.912345678, margin: 2.34567, zone: "block", stage: "full" },
  rule: null,
  set: "fraud",
  why: {
    base: -4.12345,
    margin: 2.34567,
    reasons: ["Amount is far above this card's usual", "New device"],
    drivers: [
      { feature: "logAmount", label: "Amount", value: 10.797, phi: 3.1234 },
      { feature: "newDevice", label: "New device", value: 1, phi: 2.0017 },
      { feature: "hour", label: "Hour of day", value: 3, phi: 0.4 },
      { feature: "tiny", label: "Tiny", value: 0, phi: -0.0004 },
    ],
  },
  model: "gbdt-v1",
};

describe("round trip", () => {
  it("rounds numbers and comes back exactly as packed", () => {
    const c = toCase(input);
    expect(c.a).toBe(48900.46);
    expect(c.p).toBe(0.9123);
    expect(c.m).toBe(2.346);
    expect(c.base).toBe(-4.123);
    expect(decodeCase(encodeCase(c))).toEqual(c);
  });
  it("keeps only the strongest effects, by size", () => {
    const c = toCase(input, 2);
    expect(c.d.map((d) => d.f)).toEqual(["logAmount", "newDevice"]);
  });
  it("makes the waterfall add up exactly: base + effects + the rest = margin", () => {
    const c = decodeCase(encodeCase(toCase(input, 2)))!;
    expect(c.base + c.d.reduce((s, d) => s + d.e, 0) + remainder(c)).toBeCloseTo(c.m, 12);
  });
  it("is short enough for a link and uses only url-safe characters", () => {
    const t = encodeCase(toCase(input));
    expect(t.length).toBeLessThan(1500);
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it("carries text with non-ASCII characters intact", () => {
    const c = toCase({ ...input, why: { ...input.why, reasons: ["Amount ₹48,900 is high"] } });
    expect(decodeCase(encodeCase(c))!.reasons).toEqual(["Amount ₹48,900 is high"]);
  });
});

describe("a link is untrusted input", () => {
  const ok = toCase(input);
  const pack = (o: unknown) => encodeCase(o as never);
  it("refuses damage, other versions and junk without throwing", () => {
    for (const bad of ["", "!!!", "abc", "e30", encodeCase(ok).slice(0, 40), "A".repeat(7000), pack({ ...ok, v: 2 }), pack(null), pack([1, 2])]) expect(decodeCase(bad)).toBeNull();
  });
  it("refuses out-of-range or wrong-typed fields", () => {
    for (const patch of [{ p: 1.5 }, { p: "0.5" }, { a: -1 }, { m: 1e9 }, { z: "allow" }, { s: "maybe" }, { stage: "x" }, { id: 7 }, { t: -5 }, { reasons: "a" }, { d: [{ f: "x", l: "x", x: 1 }] }, { id: "a".repeat(41) }])
      expect(decodeCase(pack({ ...ok, ...patch }))).toBeNull();
  });
  it("refuses too many reasons or effects, and control characters", () => {
    expect(decodeCase(pack({ ...ok, reasons: Array(7).fill("a") }))).toBeNull();
    expect(decodeCase(pack({ ...ok, d: Array(13).fill(ok.d[0]) }))).toBeNull();
    expect(decodeCase(pack({ ...ok, id: "a\u0000b" }))).toBeNull();
  });
  it("keeps markup as plain text: it is a string like any other and is escaped when drawn", () => {
    const c = decodeCase(pack({ ...ok, reasons: ["<img src=x onerror=alert(1)>"] }))!;
    expect(c.reasons[0]).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("finding it in the address", () => {
  it("reads case from a hash and ignores a hash without one", () => {
    expect(caseToken("#case=abc_-9&cur=INR")).toBe("abc_-9");
    expect(caseToken("#cur=INR")).toBeNull();
    expect(caseToken("")).toBeNull();
  });
});
