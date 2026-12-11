/**
 * A single simulated case, packed into a link. Everything a reader needs to see the decision and its
 * TreeSHAP waterfall travels in the fragment, which a browser never sends to any server, so the link opens
 * with no data loaded. What comes back out of a link is untrusted: every field is checked and bounded, and it
 * is only ever shown as text.
 */
import type { Verdict } from "./analystDesk";

export type Zone = "approve" | "review" | "block";
export type CaseDriver = { f: string; l: string; x: number; e: number };
export type SharedCase = {
  v: 1;
  id: string;
  /** Epoch milliseconds. */
  t: number;
  /** Amount in INR, the simulator's currency. */
  a: number;
  cat: string;
  ch: string;
  /** Probability, margin and the model's base value (log-odds). */
  p: number;
  m: number;
  base: number;
  z: Zone;
  stage: "gate" | "full";
  /** The conformal prediction set. */
  s: Verdict;
  rule: string | null;
  reasons: string[];
  /** The strongest effects. Everything else is the remainder. */
  d: CaseDriver[];
  model: string;
};

// "+ 0" turns a rounded -0 into 0, which is what a link will say.
const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
const r4 = (v: number) => Math.round(v * 10000) / 10000 + 0;

export type CaseInput = {
  tx: { id: string; ts: number; amount: number; category: string; channel: string };
  res: { p: number; margin: number; zone: Zone; stage: "gate" | "full" };
  rule: string | null;
  set: Verdict;
  why: { base: number; margin: number; reasons: string[]; drivers: { feature: string; label: string; value: number; phi: number }[] };
  model: string;
};

export function toCase(i: CaseInput, keep = 8): SharedCase {
  const top = [...i.why.drivers].sort((a, b) => Math.abs(b.phi) - Math.abs(a.phi)).slice(0, keep);
  return {
    v: 1,
    id: i.tx.id,
    t: i.tx.ts,
    a: Math.round(i.tx.amount * 100) / 100,
    cat: i.tx.category,
    ch: i.tx.channel,
    p: r4(i.res.p),
    m: r3(i.res.margin),
    base: r3(i.why.base),
    z: i.res.zone,
    stage: i.res.stage,
    s: i.set,
    rule: i.rule,
    reasons: (i.rule ? [i.rule, ...i.why.reasons] : i.why.reasons).slice(0, 6),
    d: top.map((d) => ({ f: d.feature, l: d.label, x: r3(d.value), e: r3(d.phi) })),
    model: i.model,
  };
}

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export const encodeCase = (c: SharedCase): string => b64(JSON.stringify(c));

const ZONES = ["approve", "review", "block"];
const VERDICTS = ["fraud", "genuine", "either", "neither"];
const MAX_ENCODED = 6000;

const plain = (s: string) => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 32) return false;
  return true;
};
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max && plain(v) ? v : null);
const num = (v: unknown, lo = -1e9, hi = 1e9): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** The case in a link, or null if the link is damaged or not ours. Never throws. */
export function decodeCase(token: string): SharedCase | null {
  try {
    if (!token || token.length > MAX_ENCODED || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    const o = JSON.parse(unb64(token)) as Record<string, unknown>;
    if (!o || typeof o !== "object" || o.v !== 1) return null;
    const id = str(o.id, 40);
    const cat = str(o.cat, 40);
    const ch = str(o.ch, 40);
    const model = str(o.model, 40);
    const t = num(o.t, 0, 4102444800000);
    const a = num(o.a, 0, 1e9);
    const p = num(o.p, 0, 1);
    const m = num(o.m, -50, 50);
    const base = num(o.base, -50, 50);
    if (id === null || cat === null || ch === null || model === null || t === null || a === null || p === null || m === null || base === null) return null;
    if (!ZONES.includes(o.z as string) || !VERDICTS.includes(o.s as string) || (o.stage !== "gate" && o.stage !== "full")) return null;
    const rule = o.rule === null ? null : str(o.rule, 160);
    if (o.rule !== null && rule === null) return null;
    if (!Array.isArray(o.reasons) || o.reasons.length > 6 || !Array.isArray(o.d) || o.d.length > 12) return null;
    const reasons: string[] = [];
    for (const r of o.reasons) {
      const s = str(r, 200);
      if (s === null) return null;
      reasons.push(s);
    }
    const d: CaseDriver[] = [];
    for (const r of o.d as Record<string, unknown>[]) {
      if (!r || typeof r !== "object") return null;
      const f = str(r.f, 40);
      const l = str(r.l, 60);
      const x = num(r.x);
      const e = num(r.e, -50, 50);
      if (f === null || l === null || x === null || e === null) return null;
      d.push({ f, l, x, e });
    }
    return { v: 1, id, t, a, cat, ch, p, m, base, z: o.z as Zone, stage: o.stage, s: o.s as Verdict, rule, reasons, d, model };
  } catch {
    return null;
  }
}

/** What the strongest effects leave out, so base + effects + this is exactly the margin. */
export const remainder = (c: SharedCase): number => c.m - c.base - c.d.reduce((s, d) => s + d.e, 0);

/** The `case` value in a location hash, if there is one. */
export function caseToken(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get("case");
}
