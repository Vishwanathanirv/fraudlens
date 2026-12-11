/**
 * Sliding-window state for a payment stream, in memory: per-card velocity over 15 minutes to
 * 7 days, spend against the card's own baseline, impossible-travel speed, how many cards share a
 * device and how many devices share a card, and the whole platform's arrival rate, so one
 * customer's burst can be read against a day when everybody is shopping (a sale, a festival).
 *
 * Signals describe the moment before a payment is recorded. Recording the same id twice does
 * nothing, so a network retry cannot inflate a velocity count.
 *
 * State is bounded: about once an hour of stream time, everything older than the longest window plus
 * a day's margin is dropped (idle cards, devices, merchants, near-cap counters, and payment ids, so a
 * retry more than eight days late would count again). Signals for payments inside the windows do not
 * change when state is dropped.
 */
import { haversineKm } from "@fraudlens/core";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The longest window is 7 days; a day more is kept for payments that arrive slightly out of order. */
const KEEP = 8 * DAY;

/** The amount a payment must stay under to avoid a report, in rupees, and the band just below it that structuring uses. */
export const REPORTING_CAP = 50_000;
export const NEAR_CAP_BAND = 0.06;
export const inBand = (amount: number) => amount < REPORTING_CAP && amount >= REPORTING_CAP * (1 - NEAR_CAP_BAND);

export type Event = { id: string; ts: number; cardId: string; deviceId: string; amount: number; lat: number; lon: number; merchantId?: string };

export type Signals = {
  n15m: number;
  n1h: number;
  n6h: number;
  n24h: number;
  n7d: number;
  sum1h: number;
  sum24h: number;
  /** Average daily spend over the card's last 7 days, 0 for a new card. */
  dailyBaseline: number;
  /** Today's spend against that baseline; null when the card has no history. */
  spendRatio: number | null;
  secondsSincePrev: number | null;
  /** Implied travel speed since the previous payment, km/h; null when there is none or no time passed. */
  speedKmh: number | null;
  /** Other cards seen on this device in the last 24 hours. */
  deviceOtherCards24h: number;
  /** Distinct devices this card used in the last 7 days, counting the current one. */
  cardDevices7d: number;
  /** Payments in the band just under the reporting cap, counting this one: the most from one device or one merchant in 24 hours. */
  nearCap24h: number;
  /** Platform arrivals over the last 5 minutes against its own 24-hour pace; 1 is normal. */
  surge: number;
  /** Distinct other cards that paid this merchant in the last 10 minutes. */
  merchantCards10m: number;
  /** That count against the merchant's own 24-hour pace of distinct cards per 10 minutes; 1 is normal. */
  merchantBurst: number;
  /** Card payments in the last hour against its own hourly pace. */
  velocityRatio: number;
  /** The same ratio divided by the surge when the platform is busy, so a sale does not read as a burst. */
  velocityRatioNormalised: number;
};

type Ring = { ts: number[]; head: number };

function prune(r: Ring, cutoff: number) {
  while (r.head < r.ts.length && r.ts[r.head] < cutoff) r.head++;
  if (r.head > 512 && r.head > r.ts.length / 2) {
    r.ts = r.ts.slice(r.head);
    r.head = 0;
  }
}

/** Index of the first element at or after `t` in the live part of a sorted array. */
function firstAtOrAfter(a: number[], from: number, t: number) {
  let lo = from;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type CardState = { ev: Event[]; head: number };

export class SlidingWindowStore {
  private cards = new Map<string, CardState>();
  private devices = new Map<string, Map<string, number>>();
  private platform: Ring = { ts: [], head: 0 };
  private seen = new Map<string, number>();
  private lastSweep = 0;
  private near = new Map<string, number[]>();
  private merchants = new Map<string, { ts: number[]; card: string[]; head: number }>();
  /** Latest timestamp recorded, so signals for an out-of-order payment still read forwards. */
  private clock = 0;

  /** @param options `sweep: false` keeps everything forever, which tests use as the reference. */
  constructor(private options: { sweep?: boolean } = {}) {}

  /** Whether this payment id was already recorded. */
  has(id: string) {
    return this.seen.has(id);
  }

  /** Payment ids currently remembered. */
  get size() {
    return this.seen.size;
  }

  /** How much is held, by kind. */
  held() {
    let near = 0;
    for (const a of this.near.values()) near += a.length;
    return { ids: this.seen.size, cards: this.cards.size, devices: this.devices.size, near, merchants: this.merchants.size, platform: this.platform.ts.length - this.platform.head };
  }

  /** Drops what no window can read any more. */
  private sweep() {
    const cutoff = this.clock - KEEP;
    this.lastSweep = this.clock;
    for (const [id, ts] of this.seen) if (ts < cutoff) this.seen.delete(id);
    for (const [id, c] of this.cards) if (c.ev[c.ev.length - 1].ts < cutoff) this.cards.delete(id);
    for (const [id, d] of this.devices) {
      for (const [card, ts] of d) if (ts < cutoff) d.delete(card);
      if (!d.size) this.devices.delete(id);
    }
    for (const [key, ts] of this.near) {
      const keep = ts.filter((t) => t >= cutoff);
      if (keep.length) this.near.set(key, keep);
      else this.near.delete(key);
    }
    for (const [id, m] of this.merchants) if (m.ts[m.ts.length - 1] < cutoff) this.merchants.delete(id);
  }

  /** Records a payment. Returns false, changing nothing, if its id was recorded before. */
  record(e: Event): boolean {
    if (this.seen.has(e.id)) return false;
    this.seen.set(e.id, e.ts);
    this.clock = Math.max(this.clock, e.ts);
    if (this.options.sweep !== false && this.clock - this.lastSweep >= HOUR) this.sweep();
    let c = this.cards.get(e.cardId);
    if (!c) this.cards.set(e.cardId, (c = { ev: [], head: 0 }));
    c.ev.push(e);
    while (c.head < c.ev.length && c.ev[c.head].ts < e.ts - 7 * DAY) c.head++;
    if (c.head > 64 && c.head > c.ev.length / 2) {
      c.ev = c.ev.slice(c.head);
      c.head = 0;
    }
    let d = this.devices.get(e.deviceId);
    if (!d) this.devices.set(e.deviceId, (d = new Map()));
    d.set(e.cardId, e.ts);
    if (inBand(e.amount)) for (const key of this.nearKeys(e)) (this.near.get(key) ?? this.near.set(key, []).get(key)!).push(e.ts);
    if (e.merchantId) {
      let m = this.merchants.get(e.merchantId);
      if (!m) this.merchants.set(e.merchantId, (m = { ts: [], card: [], head: 0 }));
      m.ts.push(e.ts);
      m.card.push(e.cardId);
      while (m.head < m.ts.length && m.ts[m.head] < e.ts - DAY) m.head++;
      if (m.head > 256 && m.head > m.ts.length / 2) {
        m.ts = m.ts.slice(m.head);
        m.card = m.card.slice(m.head);
        m.head = 0;
      }
    }
    this.platform.ts.push(e.ts);
    prune(this.platform, e.ts - DAY);
    return true;
  }

  /** The signals for a payment about to be scored, from everything recorded before it. */
  signals(e: Event): Signals {
    const now = e.ts;
    const c = this.cards.get(e.cardId);
    let n15m = 0;
    let n1h = 0;
    let n6h = 0;
    let n24h = 0;
    let n7d = 0;
    let sum1h = 0;
    let sum24h = 0;
    let sum7d = 0;
    let prev: Event | null = null;
    const devices7d = new Set<string>([e.deviceId]);
    if (c) {
      for (let i = c.head; i < c.ev.length; i++) {
        const p = c.ev[i];
        const age = now - p.ts;
        if (age < 0 || age > 7 * DAY) continue;
        n7d++;
        sum7d += p.amount;
        devices7d.add(p.deviceId);
        if (age <= DAY) {
          n24h++;
          sum24h += p.amount;
        }
        if (age <= 6 * HOUR) n6h++;
        if (age <= HOUR) {
          n1h++;
          sum1h += p.amount;
        }
        if (age <= 15 * MIN) n15m++;
        if (!prev || p.ts >= prev.ts) prev = p;
      }
    }
    const dailyBaseline = n7d ? sum7d / 7 : 0;
    const seconds = prev ? (now - prev.ts) / 1000 : null;
    const speedKmh = prev && seconds && seconds > 0 ? haversineKm(prev.lat, prev.lon, e.lat, e.lon) / (seconds / 3600) : null;
    let others = 0;
    const d = this.devices.get(e.deviceId);
    if (d) for (const [card, ts] of d) if (card !== e.cardId && now - ts <= DAY && now - ts >= 0) others++;

    const { cards10m, burst } = this.merchantSurge(e);
    const surge = this.surge(now);
    const hourly = Math.max(n7d / (7 * 24), 0.25);
    const velocityRatio = n1h / hourly;
    return {
      n15m,
      n1h,
      n6h,
      n24h,
      n7d,
      sum1h,
      sum24h,
      dailyBaseline,
      spendRatio: dailyBaseline > 0 ? sum24h / dailyBaseline : null,
      secondsSincePrev: seconds,
      speedKmh,
      deviceOtherCards24h: others,
      cardDevices7d: devices7d.size,
      nearCap24h: this.nearCount(e),
      surge,
      merchantCards10m: cards10m,
      merchantBurst: burst,
      velocityRatio,
      velocityRatioNormalised: velocityRatio / Math.max(1, surge),
    };
  }

  private nearKeys(e: Event) {
    return e.merchantId ? [`d:${e.deviceId}`, `m:${e.merchantId}`] : [`d:${e.deviceId}`];
  }

  private nearCount(e: Event): number {
    if (!inBand(e.amount)) return 0;
    let most = 0;
    for (const key of this.nearKeys(e)) {
      const n = (this.near.get(key) ?? []).filter((t) => e.ts - t <= DAY && e.ts - t >= 0).length;
      most = Math.max(most, n);
    }
    return most + 1;
  }

  private merchantSurge(e: Event): { cards10m: number; burst: number } {
    const m = e.merchantId ? this.merchants.get(e.merchantId) : undefined;
    if (!m) return { cards10m: 0, burst: 1 };
    const recent = new Set<string>();
    for (let i = m.head; i < m.ts.length; i++) {
      const age = e.ts - m.ts[i];
      if (age >= 0 && age <= 10 * MIN && m.card[i] !== e.cardId) recent.add(m.card[i]);
    }
    const span = Math.min(DAY, Math.max(HOUR, m.ts.length - m.head ? e.ts - m.ts[m.head] : HOUR)) / (10 * MIN);
    const pace = Math.max(0.05, (m.ts.length - m.head) / span);
    return { cards10m: recent.size, burst: recent.size / pace };
  }

  /** Platform arrivals in the last 5 minutes, per minute, over the last 24 hours' per-minute pace. */
  surge(now: number): number {
    const a = this.platform.ts;
    const live = a.length - this.platform.head;
    if (live < 50) return 1;
    const start = firstAtOrAfter(a, this.platform.head, now - 5 * MIN);
    const recent = a.length - start;
    const span = Math.min(DAY, Math.max(HOUR, now - a[this.platform.head])) / MIN;
    const pace = live / span;
    return pace > 0 ? recent / 5 / pace : 1;
  }
}
