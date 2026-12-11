/**
 * Synthetic attacks for the live stream, built from the simulator's own customers and merchants
 * and labelled as what they are. Each attack is a batch of payments placed in time from `at`:
 *
 *   card testing   a botnet probes many cards with tiny charges, then strikes some of them
 *   takeover       taken-over accounts buy high-value goods from a device the card never used
 *   travel         a card paid in person at home, then far away within the hour
 *   smurfing       many cards pay one beneficiary in amounts just under a reporting cap
 *   flash sale     a burst of genuine buyers at one merchant (not an attack: it must not be flagged)
 */
import { KNOWN_CITIES, haversineKm, type Category, type LabeledTransaction, type PaymentSimulator, type Rng } from "@fraudlens/core";

export const ATTACKS = [
  ["card_testing", "Card-testing botnet"],
  ["takeover", "Account takeover"],
  ["travel", "Impossible travel"],
  ["smurfing", "Smurfing ring"],
  ["flash_sale", "Flash sale"],
] as const;
export type AttackKind = (typeof ATTACKS)[number][0];

import { REPORTING_CAP } from "./slidingWindowStore";

/** The reporting cap smurfing stays under, in rupees. */
export const SMURF_CAP = REPORTING_CAP;

type Customer = PaymentSimulator["customers"][number];
type Merchant = PaymentSimulator["merchants"][number];
export type World = { customers: Customer[]; merchants: Merchant[]; rng: Rng };

const MIN = 60_000;

/** Ids carry the attack: `x<serial>:<kind>:<n>`. */
export function attackOf(id: string): { serial: number; kind: AttackKind } | null {
  const m = /^x(\d+):([a-z_]+):\d+$/.exec(id);
  return m ? { serial: Number(m[1]), kind: m[2] as AttackKind } : null;
}

export function makeAttack(kind: AttackKind, w: World, at: number, serial: number): LabeledTransaction[] {
  const r = w.rng;
  let n = 0;
  const merchant = (category: Category, online = true) => {
    const pool = w.merchants.filter((m) => m.category === category && m.online === online);
    return pool.length ? r.pick(pool) : r.pick(w.merchants.filter((m) => m.category === category));
  };
  const victims = (k: number) => {
    const seen = new Set<string>();
    while (seen.size < Math.min(k, w.customers.length)) seen.add(r.pick(w.customers).id);
    return [...seen].map((id) => w.customers.find((c) => c.id === id)!);
  };
  const tx = (c: Customer, m: Merchant, ts: number, amount: number, o: Partial<LabeledTransaction> & { scenario: LabeledTransaction["scenario"]; isFraud: boolean }): LabeledTransaction => ({
    id: `x${serial}:${kind}:${n++}`,
    ts: Math.round(ts),
    cardId: c.id.replace("c_", "card_"),
    merchantId: m.id,
    category: m.category,
    amount: Math.max(1, Math.round(amount * 100) / 100),
    channel: "online",
    deviceId: c.devices[0],
    lat: c.home.lat + r.normal(0, 0.02),
    lon: c.home.lon + r.normal(0, 0.02),
    country: "IN",
    cardCreatedAt: c.createdAt,
    homeLat: c.home.lat,
    homeLon: c.home.lon,
    ...o,
  });
  const out: LabeledTransaction[] = [];

  if (kind === "card_testing") {
    const bot = `bot_${serial}`;
    victims(12).forEach((c, v) => {
      let t = at + v * 20_000;
      for (let i = r.int(3, 5); i > 0; i--) {
        out.push(tx(c, merchant("digital_goods"), t, r.int(10, 120), { scenario: "card_testing", isFraud: true, deviceId: bot }));
        t += r.int(25, 55) * 1000;
      }
      if (r.chance(0.6)) out.push(tx(c, merchant(r.pick(["gift_cards", "electronics"] as const)), t + r.int(5, 12) * MIN, r.int(9_000, 35_000), { scenario: "card_testing", isFraud: true, deviceId: bot }));
    });
  } else if (kind === "takeover") {
    victims(4).forEach((c, v) => {
      const device = `ato_${serial}_${v}`;
      let t = at + v * 90_000;
      for (let i = r.int(2, 3); i > 0; i--) {
        out.push(tx(c, merchant(r.pick(["crypto", "electronics", "gift_cards"] as const)), t, r.int(20_000, 70_000), { scenario: "account_takeover", isFraud: true, deviceId: device }));
        t += r.int(3, 9) * MIN;
      }
    });
  } else if (kind === "travel") {
    victims(5).forEach((c, v) => {
      const t0 = at + v * 45_000;
      const home = w.merchants.find((m) => m.city === c.city && !m.online) ?? w.merchants[0];
      out.push(tx(c, home, t0, r.int(300, 2500), { scenario: "legit", isFraud: false, channel: "pos", lat: home.lat, lon: home.lon }));
      const far = KNOWN_CITIES.filter((x) => haversineKm(c.home.lat, c.home.lon, x.lat, x.lon) > 1000);
      const city = r.pick(far);
      const m = merchant(r.pick(["electronics", "fashion", "travel"] as const), false);
      out.push(tx(c, m, t0 + r.int(25, 90) * MIN, r.int(8_000, 30_000), { scenario: "impossible_travel", isFraud: true, channel: "pos", deviceId: `clone_${serial}_${v}`, lat: city.lat + r.normal(0, 0.03), lon: city.lon + r.normal(0, 0.03) }));
    });
  } else if (kind === "smurfing") {
    const devices = [`smurf_${serial}_0`, `smurf_${serial}_1`];
    const beneficiary = merchant("crypto");
    victims(8).forEach((c, v) => {
      let t = at + v * 70_000;
      for (let i = r.int(3, 4); i > 0; i--) {
        out.push(tx(c, beneficiary, t, r.int(47_000, SMURF_CAP - 100), { scenario: "fraud_ring", isFraud: true, channel: "upi", deviceId: devices[v % 2] }));
        t += r.int(4, 9) * MIN;
      }
    });
  } else {
    const m = merchant("electronics");
    for (let i = 0; i < 260; i++) {
      const c = r.pick(w.customers);
      out.push(tx(c, m, at + r.next() * 4 * MIN, r.logNormal(9_000 * c.budget, 0.4), { scenario: "legit", isFraud: false }));
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}
