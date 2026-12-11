/**
 * Checks a score column against its own fraud labels before anything is priced.
 * Every section assumes a higher score means riskier; a file where it is the other way round
 * (a trust score, a "safe" probability) would price every policy backwards and look plausible.
 */

/** Area under the ROC curve by ranks, ties counted half. NaN when one class is missing. */
export function rankAuc(score: readonly number[], fraud: readonly (0 | 1)[]): number {
  const n = score.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => score[a] - score[b]);
  let pos = 0;
  let rankSum = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && score[order[j + 1]] === score[order[i]]) j++;
    const mid = (i + j) / 2 + 1; // average 1-based rank of the tie group
    for (let k = i; k <= j; k++) if (fraud[order[k]]) {
      pos++;
      rankSum += mid;
    }
    i = j + 1;
  }
  const neg = n - pos;
  if (!pos || !neg) return NaN;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

export type ScoreVerdict = {
  /** Multiply the score by this to make higher mean riskier: 1 or -1. */
  sign: 1 | -1;
  auc: number;
  notes: string[];
};

/** Throws for a score that carries no information; otherwise says whether to reverse it, and what to tell the user. */
export function checkScore(label: string, score: readonly number[], fraud: readonly (0 | 1)[]): ScoreVerdict {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of score) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === hi) throw new Error(`Every payment has the same ${label} (${lo}). A score that never varies cannot rank anything; choose another column.`);
  const auc = rankAuc(score, fraud);
  const notes: string[] = [];
  let sign: 1 | -1 = 1;
  if (Number.isFinite(auc)) {
    if (auc < 0.35) {
      sign = -1;
      notes.push(`Lower ${label} values were riskier here (ranking quality ${auc.toFixed(2)}), so the score was reversed. If that is wrong, reverse it back by choosing the column again after negating it.`);
    } else if (auc < 0.55) {
      notes.push(`The ${label} ranks fraud barely better than chance (${auc.toFixed(2)} where 0.5 is chance). Check that the right column is mapped.`);
    }
  }
  return { sign, auc, notes };
}
