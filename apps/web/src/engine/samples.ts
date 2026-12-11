/**
 * Three synthetic files for trying the open-your-own-file path without having one. They are made
 * here, from a fixed seed, in rupees: not real payments, and the page says so when one is opened.
 */
import type { Table } from "./csv";

export type SampleId = "checkout" | "digital" | "blocked";

export const SAMPLES: { id: SampleId; name: string; note: string }[] = [
  { id: "checkout", name: "Checkout", note: "3,000 card payments over three days, about 1% fraud." },
  { id: "digital", name: "Digital goods", note: "3,000 payments for games, subscriptions and gift cards, about 6% fraud." },
  { id: "blocked", name: "Blocked labels", note: "Fraud recorded only where the old policy let the payment through." },
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `fraud` is the average score, which is also the fraud rate: the scores are calibrated by construction. */
const KINDS: Record<SampleId, { seed: number; fraud: number; categories: string[]; merchants: string[]; scale: number }> = {
  checkout: { seed: 11, fraud: 0.012, categories: ["grocery", "fashion", "electronics", "travel"], merchants: ["Northline Grocers", "Aster Travel", "Volt Electronics", "Loom Fashion", "Kettle Cafe"], scale: 1 },
  digital: { seed: 23, fraud: 0.06, categories: ["games", "subscriptions", "gift_cards"], merchants: ["Streamhaus", "Giftly", "Pixelcraft", "Playvault"], scale: 0.35 },
  blocked: { seed: 37, fraud: 0.025, categories: ["grocery", "electronics", "gift_cards", "travel"], merchants: ["Northline Grocers", "Volt Electronics", "Giftly", "Aster Travel"], scale: 1 },
};

const N = 3000;
const START = Date.UTC(2026, 10, 2);

export function sampleTable(id: SampleId): Table {
  const k = KINDS[id];
  const r = rng(k.seed);
  const header = ["id", "time", "amount", "score", "fraud", "merchant", "category", "channel", "decision"];
  const rows: string[][] = [];
  for (let i = 0; i < N; i++) {
    // Three days, busier in the evening.
    const day = Math.floor(r() * 3);
    const hour = Math.min(23, Math.floor(8 + (r() + r() + r()) * 5));
    const t = START + day * 86400_000 + (hour * 3600 + Math.floor(r() * 3600)) * 1000;
    // The score comes first and fraud is drawn with that probability, so a score of 20% really is fraud one time in five.
    // A payment at night is riskier, and says so in its score. Mean of r^k is 1 / (k + 1), set to the fraud rate.
    const k0 = 1 / k.fraud - 1;
    const score = Math.min(0.995, Math.pow(r(), k0) * (hour < 6 || hour > 21 ? 2 : 1));
    const fraud = r() < score ? 1 : 0;
    const base = Math.exp(5.5 + r() * 2.4 + (r() < 0.04 ? 1.6 : 0)) * k.scale;
    const amount = Math.max(20, Math.round((fraud ? base * 2.2 : base) * 100) / 100);
    const old = score >= 0.8 ? "Declined" : score >= 0.3 ? "Manual review" : "Approved";
    // In the blocked-labels file a declined payment never completes, so its fraud is rarely recorded.
    const seen = id === "blocked" && old === "Declined" ? (r() < 0.12 ? fraud : 0) : fraud;
    rows.push([
      `s${String(i + 1).padStart(5, "0")}`,
      new Date(t).toISOString().slice(0, 19).replace("T", " "),
      String(amount),
      score.toFixed(5),
      String(seen),
      k.merchants[Math.floor(r() * k.merchants.length)],
      k.categories[Math.floor(r() * k.categories.length)],
      r() < 0.82 ? "online" : "card_present",
      old,
    ]);
  }
  rows.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return { header, rows, delimiter: "," };
}
