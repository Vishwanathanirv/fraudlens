/**
 * A synthetic payment stream scored in the browser. Traffic comes from the repository's own
 * generator (simulated INR cards, labelled as such on screen). The week before the stream warms
 * each card's history, so the first live payment already has velocity and baselines.
 */
import { FeatureStore, PaymentSimulator, RingDetector, Rng, toVector, type FeatureName, type LabeledTransaction, type Ring } from "@fraudlens/core";
import { explain, score, type BrowserModel, type Explanation, type Scored } from "./gbdtScorer";
import { REPORTING_CAP, SlidingWindowStore, type Signals } from "./slidingWindowStore";
import { makeAttack, type AttackKind } from "./chaosAttackInjector";

export type StreamEvent = {
  seq: number;
  tx: LabeledTransaction;
  x: number[];
  features: Record<FeatureName, number>;
  /** Window state just before this payment was recorded. */
  signals: Signals;
  res: Scored;
  /** A rule that moved the decision up from the model's, in words. */
  rule?: string;
  /** Present when the payment was flagged: explained at scoring time. */
  why?: Explanation;
};

export type Stream = {
  /** Scores the next payment and records it, or null when the day is over. */
  next(): StreamEvent | null;
  /** Re-sends a payment id: returns the first answer and leaves every window untouched. */
  resend(id: string): { event: StreamEvent; duplicate: true } | null;
  /** Explains any scored payment on demand. */
  explainEvent(e: StreamEvent): Explanation;
  /** Puts an attack into the stream from just after the current moment; returns what was added. */
  inject(kind: AttackKind): { serial: number; kind: AttackKind; count: number };
  /** Scores a hypothetical payment against the current state, recording nothing. */
  probe(tx: LabeledTransaction): Scored;
  /** Card and device rings active in the last six hours, riskiest first. */
  rings(): Ring[];
  readonly remaining: () => number;
  readonly duplicates: () => number;
  readonly sample: () => { x: number[]; amount: number; tx: LabeledTransaction }[];
};

const DAY = 86_400_000;

/** A merchant sale: this many other cards in ten minutes, at this many times the merchant's own pace. */
export const SALE = { cards: 25, burst: 8, hourly: 1 } as const;

export function buildStream(model: BrowserModel, opts: { seed?: number; customers?: number; warmDays?: number; liveDays?: number; releaseSales?: boolean } = {}): Stream {
  const { seed = 2026, customers = 1500, warmDays = 8, liveDays = 1, releaseSales = true } = opts;
  const start = Date.UTC(2026, 6, 1);
  const sim = new PaymentSimulator({ seed, customers });
  const all = sim.generate(warmDays + liveDays, start).sort((a, b) => a.ts - b.ts);
  const cut = start + warmDays * DAY;
  const store = new FeatureStore();
  const world = { customers: sim.customers, merchants: sim.merchants, rng: new Rng(seed + 99) };
  let serial = 0;
  const windows = new SlidingWindowStore();
  const detector = new RingDetector();
  const asEvent = (t: LabeledTransaction) => ({ id: t.id, ts: t.ts, cardId: t.cardId, deviceId: t.deviceId, amount: t.amount, lat: t.lat, lon: t.lon, merchantId: t.merchantId });
  const live: LabeledTransaction[] = [];
  for (const t of all) {
    if (t.ts < cut) {
      store.process(t);
      windows.record(asEvent(t));
    }
    else live.push(t);
  }
  // Feature vectors for timing only, taken before the stream moves the windows.
  const bench = live.slice(0, 600).map((tx) => ({ tx, x: toVector(store.compute(tx)), amount: tx.amount }));
  const seen = new Map<string, StreamEvent>();
  let at = 0;
  let dupes = 0;
  const explainEvent = (e: StreamEvent) => e.why ?? explain(model, e.x, e.tx);
  return {
    next() {
      const tx = live[at];
      if (!tx) return null;
      const cached = seen.get(tx.id);
      if (cached) {
        dupes++;
        at++;
        return cached;
      }
      const signals = windows.signals(asEvent(tx));
      const features = store.compute(tx);
      const x = toVector(features);
      let res = score(model, x, tx.amount);
      const event: StreamEvent = { seq: at, tx, x, features, signals, res };
      // Sale release: a review during a genuine surge at one merchant, with nothing else unusual about the card, is let through.
      if (releaseSales && res.zone === "review" && signals.merchantCards10m >= SALE.cards && signals.merchantBurst >= SALE.burst && signals.n7d > 0 && signals.n1h <= SALE.hourly && signals.cardDevices7d === 1 && signals.deviceOtherCards24h === 0 && (signals.speedKmh === null || signals.speedKmh < 300)) {
        res = { ...res, zone: "approve" };
        event.res = res;
        event.rule = `Sale at this merchant: ${signals.merchantCards10m} other cards in 10 minutes, and this card is known, on its usual device, with no other activity`;
      }
      // Structuring watch: three or more payments just under the reporting cap from one device or merchant in a day.
      if (signals.nearCap24h >= 3 && res.zone === "approve") {
        res = score(model, x, tx.amount, false);
        res = { ...res, zone: res.zone === "approve" ? "review" : res.zone };
        event.res = res;
        event.rule = `${signals.nearCap24h} payments just under ${REPORTING_CAP.toLocaleString("en-IN")} from one device or merchant in a day`;
      }
      if (res.zone !== "approve" || event.rule) event.why = explain(model, x, tx);
      store.update(tx);
      windows.record(asEvent(tx));
      detector.add({ txId: tx.id, ts: tx.ts, cardId: tx.cardId, deviceId: tx.deviceId, merchantId: tx.merchantId, amount: tx.amount, probability: res.p, decision: res.zone === "approve" ? "approve" : res.zone, isFraud: tx.isFraud });
      seen.set(tx.id, event);
      at++;
      return event;
    },
    resend(id) {
      const event = seen.get(id);
      if (!event) return null;
      dupes++;
      return { event, duplicate: true };
    },
    explainEvent,
    inject(kind) {
      const now = (live[Math.max(0, at - 1)] ?? live[0]).ts + 5_000;
      const batch = makeAttack(kind, world, now, ++serial);
      const rest = live.splice(at);
      live.push(...[...rest, ...batch].sort((x, y) => x.ts - y.ts));
      return { serial, kind, count: batch.length };
    },
    probe: (tx) => score(model, toVector(store.compute(tx)), tx.amount),
    rings: () => detector.rings(live[Math.max(0, at - 1)]?.ts ?? cut),
    remaining: () => live.length - at,
    duplicates: () => dupes,
    sample: () => bench,
  };
}

/** Time of day in India (the simulator's clock) as hh:mm:ss. */
export function clock(ts: number): string {
  const d = new Date(ts + 5.5 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/**
 * A scored history for pricing policies: days of simulated payments the model never trained on
 * (a different seed), each with its full-model calibrated risk, amount and true label.
 */
export function buildLedgerRows(model: BrowserModel, opts: { seed?: number; customers?: number; warmDays?: number; days?: number } = {}): { p: number; amount: number; fraud: 0 | 1 }[] {
  const { seed = 7, customers = 2500, warmDays = 7, days = 4 } = opts;
  const start = Date.UTC(2026, 8, 1);
  const sim = new PaymentSimulator({ seed, customers });
  const all = sim.generate(warmDays + days, start).sort((a, b) => a.ts - b.ts);
  const cut = start + warmDays * DAY;
  const store = new FeatureStore();
  const rows: { p: number; amount: number; fraud: 0 | 1 }[] = [];
  for (const t of all) {
    if (t.ts < cut) {
      store.process(t);
      continue;
    }
    const x = toVector(store.compute(t));
    rows.push({ p: score(model, x, t.amount, false).p, amount: t.amount, fraud: t.isFraud ? 1 : 0 });
    store.update(t);
  }
  return rows;
}
