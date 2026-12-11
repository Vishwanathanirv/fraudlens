/**
 * Does the score rank fraud as well later in the file as it did earlier? The file is cut into
 * consecutive windows by time, each window gets a ranking quality (ROC AUC) with a 95% interval
 * (Hanley and McNeil), and the first and last windows are compared: a change counts only when their
 * intervals do not overlap. A single number per window would make noise look like decay.
 */
import type { Dataset } from "./dataset";
import { rankAuc } from "./scoreCheck";

export type Window = { from: number; to: number; payments: number; fraud: number; auc: number; lo: number; hi: number };
export type Stability = { windows: Window[]; verdict: "steady" | "fell" | "rose"; first: Window; last: Window };

/** Standard error of an AUC from its value and the class sizes. */
export function aucSe(auc: number, pos: number, neg: number): number {
  const q1 = auc / (2 - auc);
  const q2 = (2 * auc * auc) / (1 + auc);
  const v = (auc * (1 - auc) + (pos - 1) * (q1 - auc * auc) + (neg - 1) * (q2 - auc * auc)) / (pos * neg);
  return Math.sqrt(Math.max(0, v));
}

const MIN_FRAUD = 10;

/** Windows with at least ten fraud cases each, up to six; null when the file cannot support two. */
export function stability(d: Dataset, model: string): Stability | null {
  const n = d.t.length;
  const fraudTotal = d.fraud.reduce<number>((a, b) => a + b, 0);
  const k = Math.min(6, Math.floor(fraudTotal / MIN_FRAUD));
  if (k < 2 || n - fraudTotal < MIN_FRAUD) return null;
  // The file is already in time order. Windows hold equal numbers of fraud cases so each estimate is equally firm.
  const cuts: number[] = [0];
  let seen = 0;
  for (let i = 0; i < n && cuts.length < k; i++) {
    if (d.fraud[i]) seen++;
    if (seen >= (cuts.length * fraudTotal) / k && d.fraud[i]) cuts.push(i + 1);
  }
  cuts.push(n);
  const windows: Window[] = [];
  for (let w = 0; w + 1 < cuts.length; w++) {
    const s = d.score[model].slice(cuts[w], cuts[w + 1]);
    const f = d.fraud.slice(cuts[w], cuts[w + 1]);
    const pos = f.reduce<number>((a, b) => a + b, 0);
    const neg = f.length - pos;
    const auc = rankAuc(s, f);
    if (!Number.isFinite(auc) || pos < 2 || neg < 2) continue;
    const se = aucSe(auc, pos, neg);
    windows.push({ from: d.t[cuts[w]], to: d.t[cuts[w + 1] - 1], payments: f.length, fraud: pos, auc, lo: Math.max(0, auc - 1.96 * se), hi: Math.min(1, auc + 1.96 * se) });
  }
  if (windows.length < 2) return null;
  const first = windows[0];
  const last = windows[windows.length - 1];
  const verdict = last.hi < first.lo ? "fell" : last.lo > first.hi ? "rose" : "steady";
  return { windows, verdict, first, last };
}
