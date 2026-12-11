/**
 * Turns an incident into a rule a person can read and a stream can apply. The conditions are cut points on the
 * model's own features, chosen one at a time to describe the incident's payments and nobody else's. The rule is
 * judged on payments it was not built from: of every five payments in order, three build it and two are held back.
 * An incident is one burst, so a split by time would leave the held-back part with none of it.
 */
import type { StreamEvent } from "./stream";

export type Cond = { f: number; name: string; label: string; op: ">=" | "<="; v: number };
export type MinedRule = { conds: Cond[]; text: string };

export type Evaluation = {
  payments: number;
  matched: number;
  fraud: number;
  genuine: number;
  /** Matched payments the model had approved: what the rule adds. */
  addedFraud: number;
  addedGenuine: number;
  /** Matched payments the model had already flagged. */
  already: number;
};

export type Mined = { rule: MinedRule | null; reason?: string; train: Evaluation; test: Evaluation | null; trainSize: number };

/** What the numbers say about the rule, in words, or null when they say nothing remarkable. Uses the held-back part when there is one. */
export function verdict(m: Mined): string | null {
  const e = m.test ?? m.train;
  if (!m.rule) return null;
  if (e.addedFraud === 0 && e.addedGenuine === 0) return e.matched === 0 ? "It matched nothing here." : "The model already flags everything it matches, so it adds nothing here.";
  if (e.addedGenuine > e.addedFraud) return `It would send ${e.addedGenuine.toLocaleString("en")} more genuine ${e.addedGenuine === 1 ? "payment" : "payments"} to review and catch ${e.addedFraud.toLocaleString("en")} more fraud.`;
  return `It would add ${e.addedFraud.toLocaleString("en")} fraud and ${e.addedGenuine.toLocaleString("en")} genuine ${e.addedGenuine === 1 ? "payment" : "payments"} to review.`;
}

export const MAX_CONDITIONS = 3;
/** Of every five payments in order, the first three build the rule and the last two are held back. */
const BUILD_OF_FIVE = 3;
const MIN_MEMBERS_TO_SPLIT = 8;
const MIN_HELD_BACK = 50;
const MIN_GAIN = 0.01;

const hit = (conds: Cond[], x: ArrayLike<number>) => {
  for (const c of conds) if (!(c.op === ">=" ? x[c.f] >= c.v : x[c.f] <= c.v)) return false;
  return true;
};
/** Whether a payment's features meet every condition. An empty list matches nothing. */
export const matches = (rule: Pick<MinedRule, "conds">, x: ArrayLike<number>): boolean => rule.conds.length > 0 && hit(rule.conds, x);

const num = (v: number) => (Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
export const textOf = (conds: Cond[]): string => conds.map((c) => `${c.label} ${c.op} ${num(c.v)}`).join(" and ");

export function evaluate(events: StreamEvent[], rule: Pick<MinedRule, "conds">): Evaluation {
  const o: Evaluation = { payments: events.length, matched: 0, fraud: 0, genuine: 0, addedFraud: 0, addedGenuine: 0, already: 0 };
  for (const e of events) {
    if (!matches(rule, e.x)) continue;
    o.matched++;
    const flagged = e.res.zone !== "approve";
    if (e.tx.isFraud) o.fraud++;
    else o.genuine++;
    if (flagged) o.already++;
    else if (e.tx.isFraud) o.addedFraud++;
    else o.addedGenuine++;
  }
  return o;
}

function quantiles(values: number[], n: number): number[] {
  const s = Float64Array.from(values).sort();
  const out = new Set<number>();
  for (let i = 1; i < n; i++) out.add(s[Math.min(s.length - 1, Math.floor((i / n) * s.length))]);
  return [...out];
}

const f1 = (tp: number, fp: number, fn: number) => (tp === 0 ? 0 : (2 * tp) / (2 * tp + fp + fn));

/**
 * Greedy: from "every payment", add the cut point that best separates the incident's payments from the rest (F1), until
 * three conditions or no gain. Earlier payments build the rule and later ones judge it, when there are enough of them.
 */
export function mine(events: StreamEvent[], ids: ReadonlySet<string>, features: string[], labels: Record<string, string>): Mined {
  const empty: Evaluation = { payments: 0, matched: 0, fraud: 0, genuine: 0, addedFraud: 0, addedGenuine: 0, already: 0 };
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const built = ordered.filter((_, i) => i % 5 < BUILD_OF_FIVE);
  const heldBack = ordered.filter((_, i) => i % 5 >= BUILD_OF_FIVE);
  const split = built.filter((e) => ids.has(e.tx.id)).length >= MIN_MEMBERS_TO_SPLIT && heldBack.filter((e) => ids.has(e.tx.id)).length >= 2 && heldBack.length >= MIN_HELD_BACK;
  const train = split ? built : ordered;
  const test = split ? heldBack : null;
  const y = train.map((e) => ids.has(e.tx.id));
  const members = y.filter(Boolean).length;
  if (members < 3) return { rule: null, reason: "Too few payments in this incident to describe.", train: empty, test: null, trainSize: train.length };

  let alive = train.map((_, i) => i);
  const conds: Cond[] = [];
  let best = 0;
  while (conds.length < MAX_CONDITIONS) {
    let pick: { c: Cond; score: number } | null = null;
    for (let f = 0; f < features.length; f++) {
      const vals = alive.map((i) => train[i].x[f]);
      for (const v of quantiles(vals, 24)) {
        for (const op of [">=", "<="] as const) {
          let tp = 0;
          let fp = 0;
          for (const i of alive) {
            const x = train[i].x[f];
            if (op === ">=" ? x >= v : x <= v) {
              if (y[i]) tp++;
              else fp++;
            }
          }
          // A cut that keeps every payment says nothing about this incident.
          if (tp + fp === alive.length) continue;
          const score = f1(tp, fp, members - tp);
          if (score > (pick?.score ?? best + MIN_GAIN)) pick = { c: { f, name: features[f], label: labels[features[f]] ?? features[f], op, v }, score };
        }
      }
    }
    if (!pick) break;
    // The same feature cut the same way twice is one condition: the later one is the tighter.
    const again = conds.findIndex((c) => c.f === pick!.c.f && c.op === pick!.c.op);
    if (again >= 0) conds.splice(again, 1);
    conds.push(pick.c);
    best = pick.score;
    alive = alive.filter((i) => hit([pick!.c], train[i].x));
  }
  if (!conds.length) return { rule: null, reason: "No cut point on any feature separates this incident from the rest.", train: empty, test: null, trainSize: train.length };
  const rule: MinedRule = { conds, text: textOf(conds) };
  return { rule, train: evaluate(train, rule), test: test ? evaluate(test, rule) : null, trainSize: train.length };
}
