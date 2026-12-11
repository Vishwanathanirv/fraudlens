import { CAT_FIELDS, CAT_LABEL, type CatField, type Dataset } from "./dataset";
import { nextOpen, shiftShare, type Costs, type Outcome, type Staffing } from "./policy";

export type Dimension = { id: "amount" | "quartile" | "hour" | "weekday" | "shift" | CatField; label: string };

/**
 * What the file can be broken down by. Amount in fixed bands, and in four balanced quartiles so a skewed file never has
 * an empty band; hour; weekday against weekend and, when the team has set hours, on shift against off shift (both need real
 * dates); then every descriptive column that was mapped.
 */
export function dimensions(d: Dataset, hours?: Staffing["hours"]): Dimension[] {
  const dated = d.timeKind === "epoch";
  return [
    { id: "amount", label: "Amount" },
    { id: "quartile", label: "Amount quartile" },
    { id: "hour", label: "Hour" },
    ...(dated ? [{ id: "weekday" as const, label: "Weekday" }] : []),
    ...(dated && hours && shiftShare(hours) < 1 ? [{ id: "shift" as const, label: "Team hours" }] : []),
    ...CAT_FIELDS.filter((f) => d.cats[f]).map((f) => ({ id: f, label: CAT_LABEL[f] })),
  ];
}

/** Edges of four groups of equal size by amount: each edge is the smallest amount of the group above it. */
export function quartileEdges(amounts: readonly number[]): number[] {
  const s = [...amounts].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return [0, q(0.25), q(0.5), q(0.75), Infinity];
}

/** Amount bands, as edges in the data's currency. */
export const AMOUNT_EDGES = [0, 10, 50, 200, 1000, 5000, Infinity];

export type Segment = {
  key: string;
  /** For amount bands: the band's edges, so labels can be shown in any currency. */
  range?: [number, number];
  payments: number;
  amount: number;
  fraud: number;
  fraudAmt: number;
  /** Fraud stopped by the current policy, by value. */
  stoppedAmt: number;
  /** Genuine payments blocked by the current policy. */
  falseDeclines: number;
  reviews: number;
  /** Genuine payments in the segment, and fraud the policy let through, by value. */
  genuine: number;
  lostAmt: number;
  /** What the genuine payments it declined were worth, and the reviews done in it (fraud and genuine). */
  declinedAmt: number;
  reviewsDone: number;
};

const blank = (key: string, range?: [number, number]): Segment => ({ key, range, payments: 0, amount: 0, fraud: 0, fraudAmt: 0, stoppedAmt: 0, falseDeclines: 0, reviews: 0, genuine: 0, lostAmt: 0, declinedAmt: 0, reviewsDone: 0 });

/** What the policy saved in this segment against approving everything: fraud stopped, less the reviews and declines it cost. */
export const netSaved = (s: Segment, c: Costs): number => s.fraudAmt * c.fraudMultiple - (s.lostAmt * c.fraudMultiple + s.reviewsDone * c.reviewCost + s.declinedAmt * c.declineShare);

/** Hour of day. The public data counts seconds from its first payment, which the benchmark treats as midnight. */
export const hourOf = (d: Dataset, s: number) => (d.timeKind === "elapsed" ? Math.floor(s / 3600) % 24 : new Date(s * 1000).getUTCHours());

export function segment(d: Dataset, dim: Dimension["id"], o: Outcome, limit = 30, hours?: Staffing["hours"]): Segment[] {
  const by = new Map<string, Segment>();
  const edges = dim === "quartile" ? quartileEdges(d.amount) : null;
  const keyOf = (i: number): { key: string; range?: [number, number] } => {
    if (edges) {
      const a = d.amount[i];
      let k = 0;
      while (k < 3 && a >= edges[k + 1]) k++;
      return { key: String(k), range: [edges[k], edges[k + 1]] };
    }
    if (dim === "weekday") {
      const day = new Date(d.t[i] * 1000).getUTCDay();
      return { key: day === 0 || day === 6 ? "Weekend" : "Weekdays" };
    }
    if (dim === "shift") return { key: nextOpen(d.t[i], hours) === d.t[i] ? "On shift" : "Off shift" };
    if (dim === "amount") {
      const a = d.amount[i];
      const k = AMOUNT_EDGES.findIndex((e, j) => a >= e && a < AMOUNT_EDGES[j + 1]);
      return { key: String(k), range: [AMOUNT_EDGES[k], AMOUNT_EDGES[k + 1]] };
    }
    if (dim === "hour") return { key: String(hourOf(d, d.t[i])).padStart(2, "0") };
    // The other dimensions were answered above; this is a descriptive column.
    if (dim === "quartile") return { key: "0" };
    return { key: d.cats[dim]![i] };
  };
  for (let i = 0; i < d.t.length; i++) {
    const { key, range } = keyOf(i);
    let s = by.get(key);
    if (!s) {
      s = blank(key, range);
      by.set(key, s);
    }
    s.payments++;
    s.amount += d.amount[i];
    if (o.band[i] === "review") {
      s.reviews++;
      if (o.queue.reviewed.has(i)) s.reviewsDone++;
    }
    if (d.fraud[i]) {
      s.fraud++;
      s.fraudAmt += d.amount[i];
      if (o.stopped[i]) s.stoppedAmt += d.amount[i];
      else s.lostAmt += d.amount[i];
    } else {
      s.genuine++;
      if (o.band[i] === "block") {
        s.falseDeclines++;
        s.declinedAmt += d.amount[i];
      }
    }
  }
  const list = [...by.values()];
  if (dim === "amount" || dim === "quartile" || dim === "hour") return list.sort((a, b) => Number(a.key) - Number(b.key));
  if (dim === "weekday" || dim === "shift") return list.sort((a, b) => (a.key === "Weekdays" || a.key === "On shift" ? -1 : b.key === "Weekdays" || b.key === "On shift" ? 1 : 0));
  // Categorical: the segments with the most fraud first, the long tail folded into one row.
  list.sort((a, b) => b.fraudAmt - a.fraudAmt || b.payments - a.payments);
  if (list.length <= limit) return list;
  const rest = list.slice(limit - 1).reduce<Segment>(
    (r, s) => ({
      ...r,
      payments: r.payments + s.payments,
      amount: r.amount + s.amount,
      fraud: r.fraud + s.fraud,
      fraudAmt: r.fraudAmt + s.fraudAmt,
      stoppedAmt: r.stoppedAmt + s.stoppedAmt,
      falseDeclines: r.falseDeclines + s.falseDeclines,
      reviews: r.reviews + s.reviews,
      genuine: r.genuine + s.genuine,
      lostAmt: r.lostAmt + s.lostAmt,
      declinedAmt: r.declinedAmt + s.declinedAmt,
      reviewsDone: r.reviewsDone + s.reviewsDone,
    }),
    blank(`${list.length - limit + 1} others`),
  );
  return [...list.slice(0, limit - 1), rest];
}
