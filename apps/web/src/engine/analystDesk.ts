/**
 * What an analyst needs once a payment is flagged: how sure the model is (split conformal), which
 * cases to open first, what the case file says, a record that replays to the same decision, and a
 * challenger policy running beside the live one.
 */
import { calibrate } from "@fraudlens/core";
import { buildLedger, evaluate, type Cuts, type Outcome4, type RouterCosts } from "./evPolicyOptimizer";
import { applyRules, ruleSignals, type RuleSignals } from "./decisionRules";
import { partialMargin, score, type BrowserModel, type Scored, type Zone } from "./gbdtScorer";
import type { StreamEvent } from "./stream";

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/* ---------- split conformal, class by class ---------- */

export type Conformal = { alpha: number; qFraud: number; qGenuine: number; nFraud: number; nGenuine: number };
export type Verdict = "fraud" | "genuine" | "either" | "neither";

/** The k-th smallest score with k = ceil((n+1)(1-alpha)): the finite-sample conformal quantile. */
function quantile(scores: number[], alpha: number): number {
  const n = scores.length;
  const k = Math.ceil((n + 1) * (1 - alpha));
  if (n === 0 || k > n) return Infinity;
  return [...scores].sort((a, b) => a - b)[k - 1];
}

/**
 * Class-conditional, because fraud is rare and one pooled quantile would be set almost entirely by
 * genuine payments. Nonconformity of a label is one minus the probability the model gave it.
 */
export function calibrateConformal(rows: readonly { p: number; fraud: 0 | 1 }[], alpha: number): Conformal {
  const f = rows.filter((r) => r.fraud).map((r) => 1 - r.p);
  const g = rows.filter((r) => !r.fraud).map((r) => r.p);
  return { alpha, qFraud: quantile(f, alpha), qGenuine: quantile(g, alpha), nFraud: f.length, nGenuine: g.length };
}

export function predictionSet(c: Conformal, p: number): Verdict {
  const fraud = 1 - p <= c.qFraud;
  const genuine = p <= c.qGenuine;
  return fraud && genuine ? "either" : fraud ? "fraud" : genuine ? "genuine" : "neither";
}

/** Share of each true class whose prediction set contains the truth, and how often the model was sure. */
export function coverage(c: Conformal, rows: readonly { p: number; fraud: 0 | 1 }[]) {
  let f = 0;
  let nf = 0;
  let g = 0;
  let ng = 0;
  let sure = 0;
  for (const r of rows) {
    const v = predictionSet(c, r.p);
    const hasFraud = v === "fraud" || v === "either";
    const hasGenuine = v === "genuine" || v === "either";
    if (r.fraud) {
      nf++;
      if (hasFraud) f++;
    } else {
      ng++;
      if (hasGenuine) g++;
    }
    if (v === "fraud" || v === "genuine") sure++;
  }
  return { fraud: nf ? f / nf : 1, genuine: ng ? g / ng : 1, fraudRows: nf, genuineRows: ng, sure: rows.length ? sure / rows.length : 1 };
}

/* ---------- committee disagreement ---------- */

/** The ensemble split into its even and odd trees: two smaller models that should agree. */
export function committee(m: BrowserModel, x: ArrayLike<number>): { pa: number; pb: number; gap: number } {
  let a = 0;
  let b = 0;
  for (let i = 0; i < m.gbdt.trees.length; i++) {
    const v = partialMargin(m.gbdt, x, i, i + 1);
    if (i % 2) b += v;
    else a += v;
  }
  const pa = calibrate(m.calibrator, sigmoid(m.gbdt.base + 2 * a));
  const pb = calibrate(m.calibrator, sigmoid(m.gbdt.base + 2 * b));
  return { pa, pb, gap: Math.abs(pa - pb) };
}

/* ---------- review queue ---------- */

export type QueueOrder = "exposure_disagreement" | "exposure" | "probability" | "arrival";
export const ORDERS: readonly (readonly [QueueOrder, string])[] = [
  ["exposure_disagreement", "Exposure × disagreement"],
  ["exposure", "Exposure"],
  ["probability", "Probability"],
  ["arrival", "Arrival"],
];

export type Case = { event: StreamEvent; exposure: number; gap: number; priority: number; set: Verdict };

export function buildQueue(model: BrowserModel, events: StreamEvent[], c: Conformal): Case[] {
  return events
    .filter((e) => e.res.zone !== "approve")
    .map((event) => {
      const exposure = event.tx.amount * event.res.p;
      const { gap } = committee(model, event.x);
      return { event, exposure, gap, priority: exposure * gap, set: predictionSet(c, event.res.p) };
    });
}

export function order(cases: Case[], by: QueueOrder): Case[] {
  const key: Record<QueueOrder, (c: Case) => number> = {
    exposure_disagreement: (c) => c.priority,
    exposure: (c) => c.exposure,
    probability: (c) => c.event.res.p,
    arrival: (c) => -c.event.tx.ts,
  };
  return [...cases].sort((a, b) => key[by](b) - key[by](a) || a.event.tx.ts - b.event.tx.ts);
}

/** What the first `k` cases hold: how many are fraud, and how much fraud money (INR). */
export function topK(cases: Case[], by: QueueOrder, k: number) {
  const top = order(cases, by).slice(0, k);
  const fraud = top.filter((c) => c.event.tx.isFraud);
  return { opened: top.length, fraud: fraud.length, fraudMoney: fraud.reduce((a, c) => a + c.event.tx.amount, 0) };
}

/* ---------- what would have to differ ---------- */

export type Counterfactual = { feature: string; label: string; from: number; to: number };

/**
 * For each feature alone, the nearest value from its training distribution at which the full model
 * would approve. A pointer to the evidence the decision rests on, in feature space: it does not say
 * a fraudster could change that feature in practice.
 */
export function counterfactuals(m: BrowserModel, x: ArrayLike<number>, amount: number, max = 5): Counterfactual[] {
  const out: (Counterfactual & { span: number })[] = [];
  m.features.forEach((feature, i) => {
    const ref = m.reference[feature];
    if (!ref) return;
    const edges = ref.edges;
    if (edges.length < 2) return;
    const cands = new Set<number>([edges[0] - 1, ...edges, edges[edges.length - 1] + 1]);
    for (let j = 1; j < edges.length; j++) cands.add((edges[j - 1] + edges[j]) / 2);
    const span = Math.max(1e-9, edges[edges.length - 1] - edges[0]);
    const v = Array.from(x);
    let best: { to: number; d: number } | null = null;
    for (const to of cands) {
      v[i] = to;
      if (score(m, v, amount, false).zone !== "approve") continue;
      const d = Math.abs(to - x[i]);
      if (!best || d < best.d) best = { to, d };
    }
    if (best && best.d > 0) out.push({ feature, label: m.labels[feature] ?? feature, from: x[i], to: best.to, span: best.d / span });
  });
  return out.sort((a, b) => a.span - b.span).slice(0, max).map(({ span: _s, ...rest }) => rest);
}

/* ---------- flight recorder ---------- */

export type FlightRecord = {
  v: 1;
  id: string;
  ts: number;
  amount: number;
  /** The exact inputs the model saw. */
  x: number[];
  model: { version: string; trees: number; gateTrees: number; gateMargin: number; amountCap: number; review: number; block: number };
  stage: "gate" | "full";
  margin: number;
  p: number;
  zone: Zone;
  rule?: string;
  /** What the adjusting rules read, so a rule's effect replays too. */
  signals: RuleSignals;
};

export function record(m: BrowserModel, e: StreamEvent): FlightRecord {
  return {
    v: 1,
    id: e.tx.id,
    ts: e.tx.ts,
    amount: e.tx.amount,
    x: e.x,
    model: { version: m.version, trees: m.gbdt.trees.length, gateTrees: m.gate.trees, gateMargin: m.gate.margin, amountCap: m.gate.amountCap, review: m.thresholds.review, block: m.thresholds.block },
    stage: e.res.stage,
    margin: e.res.margin,
    p: e.res.p,
    zone: e.res.zone,
    rule: e.rule,
    signals: ruleSignals(e.signals),
  };
}

export type Replay = { same: boolean; why: string; now: Scored };

/** Re-runs a recorded decision from its recorded inputs and says whether it comes out the same. */
export function replay(m: BrowserModel, r: FlightRecord): Replay {
  const now = applyRules(m, r.x, r.amount, score(m, r.x, r.amount), r.signals).res;
  if (m.version !== r.model.version || m.gbdt.trees.length !== r.model.trees) return { same: false, why: "The model has changed since this was recorded.", now };
  if (Math.abs(now.margin - r.margin) > 1e-9) return { same: false, why: `The score moved from ${r.margin.toFixed(6)} to ${now.margin.toFixed(6)}.`, now };
  if (now.zone !== r.zone) return { same: false, why: `The decision moved from ${r.zone} to ${now.zone}.`, now };
  return { same: true, why: "Same score, same decision, from the recorded inputs.", now };
}

/** The last `capacity` decisions, oldest dropped first. */
export class FlightRecorder {
  private items: FlightRecord[] = [];
  private index = new Map<string, FlightRecord>();
  constructor(readonly capacity = 5000) {}
  push(r: FlightRecord) {
    if (this.index.has(r.id)) return;
    this.items.push(r);
    this.index.set(r.id, r);
    if (this.items.length > this.capacity) this.index.delete(this.items.shift()!.id);
  }
  get(id: string) {
    return this.index.get(id);
  }
  get size() {
    return this.items.length;
  }
  all() {
    return [...this.items];
  }
}

/* ---------- case file ---------- */

export type Evidence = {
  kind: "case file";
  synthetic: true;
  currency: "INR";
  payment: { id: string; time: string; amount: number; category: string; channel: string; merchant: string; card: string; device: string; country: string };
  decision: { zone: Zone; probability: number; stage: string; rule?: string; model: string; thresholds: { review: number; block: number } };
  reasons: string[];
  drivers: { feature: string; value: number; effect: number }[];
  around: { cardPayments24h: number; cardDevices7d: number; cardsOnDevice24h: number; speedKmh: number | null; spendRatio: number | null };
  cardHistory: { time: string; amount: number; category: string; device: string }[];
  deviceHistory: { time: string; amount: number; card: string }[];
  note: string;
};

const iso = (ts: number) => new Date(ts).toISOString();

export function evidence(m: BrowserModel, e: StreamEvent, why: { drivers: { feature: string; phi: number; value: number }[]; reasons: string[] }, all: StreamEvent[]): Evidence {
  const t = e.tx;
  const before = all.filter((o) => o.tx.ts < t.ts);
  return {
    kind: "case file",
    synthetic: true,
    currency: "INR",
    payment: { id: t.id, time: iso(t.ts), amount: t.amount, category: t.category, channel: t.channel, merchant: t.merchantId, card: t.cardId, device: t.deviceId, country: t.country },
    decision: { zone: e.res.zone, probability: e.res.p, stage: e.res.stage, rule: e.rule, model: m.version, thresholds: m.thresholds },
    reasons: e.rule ? [e.rule, ...why.reasons] : why.reasons,
    drivers: [...why.drivers].sort((a, b) => Math.abs(b.phi) - Math.abs(a.phi)).slice(0, 8).map((d) => ({ feature: d.feature, value: d.value, effect: d.phi })),
    around: { cardPayments24h: e.signals.n24h, cardDevices7d: e.signals.cardDevices7d, cardsOnDevice24h: e.signals.deviceOtherCards24h + 1, speedKmh: e.signals.speedKmh, spendRatio: e.signals.spendRatio },
    cardHistory: before.filter((o) => o.tx.cardId === t.cardId).slice(-10).map((o) => ({ time: iso(o.tx.ts), amount: o.tx.amount, category: o.tx.category, device: o.tx.deviceId })),
    deviceHistory: before.filter((o) => o.tx.deviceId === t.deviceId && o.tx.cardId !== t.cardId).slice(-10).map((o) => ({ time: iso(o.tx.ts), amount: o.tx.amount, card: o.tx.cardId })),
    note: "Simulated payment from the FraudLens generator. Effects are TreeSHAP values in log-odds; they add up to the model's score.",
  };
}

export function evidenceText(ev: Evidence): string {
  const p = ev.payment;
  const lines = [
    `CASE FILE ${p.id}`,
    `${ev.note}`,
    "",
    `Payment   ${p.time}  INR ${p.amount.toFixed(2)}  ${p.category}  ${p.channel}`,
    `Card      ${p.card}   Device ${p.device}   Merchant ${p.merchant}`,
    `Decision  ${ev.decision.zone} at ${(ev.decision.probability * 100).toFixed(1)}% (${ev.decision.stage}), model ${ev.decision.model}`,
    "",
    "Reasons",
    ...ev.reasons.map((r) => `  - ${r}`),
    "",
    "Strongest effects (log-odds)",
    ...ev.drivers.map((d) => `  ${d.effect >= 0 ? "+" : "-"}${Math.abs(d.effect).toFixed(2)}  ${d.feature} = ${d.value.toFixed(3)}`),
    "",
    `Card history (${ev.cardHistory.length} earlier payments)`,
    ...ev.cardHistory.map((h) => `  ${h.time}  INR ${h.amount.toFixed(2)}  ${h.category}  ${h.device}`),
    `Other cards on this device (${ev.deviceHistory.length} earlier payments)`,
    ...ev.deviceHistory.map((h) => `  ${h.time}  INR ${h.amount.toFixed(2)}  ${h.card}`),
  ];
  return lines.join("\n");
}

/* ---------- shadow router ---------- */

export type FourZone = "approve" | "stepUp" | "review" | "block";
export const zone4 = (p: number, c: Cuts): FourZone => (p >= c.t3 ? "block" : p >= c.t2 ? "review" : p >= c.t1 ? "stepUp" : "approve");

export type Shadow = {
  payments: number;
  incumbent: Outcome4;
  challenger: Outcome4;
  differ: number;
  /** Payments the two policies send to different places, by (incumbent → challenger). */
  moves: { from: FourZone; to: FourZone; payments: number; fraud: number }[];
};

/**
 * The live two-line policy and a four-zone challenger, both run over the same payments. Every
 * payment is priced on the full model: a payment the gatekeeper cleared carries only a partial
 * score, which overstates its risk against low cutoffs and would flood the step-up zone.
 */
export function shadowRun(model: BrowserModel, events: StreamEvent[], live: { review: number; block: number }, challenger: Cuts, costs: RouterCosts): Shadow {
  const risk = events.map((e) => (e.res.stage === "full" ? e.res.p : score(model, e.x, e.tx.amount, false).p));
  const rows = events.map((e, i) => ({ p: risk[i], amount: e.tx.amount, fraud: (e.tx.isFraud ? 1 : 0) as 0 | 1 }));
  const L = buildLedger(rows);
  const liveCuts: Cuts = { t1: live.review, t2: live.review, t3: live.block };
  const tally = new Map<string, { from: FourZone; to: FourZone; payments: number; fraud: number }>();
  let differ = 0;
  for (const [i, e] of events.entries()) {
    const from = zone4(risk[i], liveCuts);
    const to = zone4(risk[i], challenger);
    if (from === to) continue;
    differ++;
    const k = `${from}>${to}`;
    const t = tally.get(k) ?? { from, to, payments: 0, fraud: 0 };
    t.payments++;
    if (e.tx.isFraud) t.fraud++;
    tally.set(k, t);
  }
  return { payments: events.length, incumbent: evaluate(L, liveCuts, costs), challenger: evaluate(L, challenger, costs), differ, moves: [...tally.values()].sort((a, b) => b.payments - a.payments) };
}
