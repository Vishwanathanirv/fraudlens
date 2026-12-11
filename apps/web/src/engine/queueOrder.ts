/**
 * Which review queue order finds the most fraud when an analyst can only open the first few cases.
 * Measured on the file's own reviewed payments and their labels, not simulated: for each order, how
 * many of the first K are fraud and how much fraud money they hold.
 *
 * It ranks the reviewed payments as one list, as if the team opened them in that order. It does not
 * model the clock; Staffing does that.
 */
export type OrderKey = "score" | "amount" | "score_amount" | "arrival";

export const ORDER_LABEL: Record<OrderKey, string> = {
  score: "Score",
  amount: "Amount",
  score_amount: "Score × amount",
  arrival: "Arrival",
};

export type OrderResult = { key: OrderKey; fraud: number; fraudMoney: number };

type Cols = { t: ArrayLike<number>; amount: ArrayLike<number>; fraud: ArrayLike<number> };

/** `score_amount` multiplies score by amount, which only means something when the score is a probability. */
export function queueOrders(d: Cols, score: ArrayLike<number>, idx: number[], k: number, isProbability: boolean): { opened: number; total: number; results: OrderResult[] } {
  const opened = Math.max(0, Math.min(k, idx.length));
  const keys: OrderKey[] = isProbability ? ["score", "amount", "score_amount", "arrival"] : ["score", "amount", "arrival"];
  const by: Record<OrderKey, (i: number) => number> = {
    score: (i) => score[i],
    amount: (i) => d.amount[i],
    score_amount: (i) => score[i] * d.amount[i],
    arrival: (i) => -d.t[i],
  };
  const results = keys.map((key) => {
    // Ties break by arrival so the answer never depends on the sort's stability.
    const top = [...idx].sort((a, b) => by[key](b) - by[key](a) || d.t[a] - d.t[b] || a - b).slice(0, opened);
    let fraud = 0;
    let fraudMoney = 0;
    for (const i of top) if (d.fraud[i]) {
      fraud++;
      fraudMoney += d.amount[i];
    }
    return { key, fraud, fraudMoney };
  });
  return { opened, total: idx.reduce((n, i) => n + (d.fraud[i] ? 1 : 0), 0), results };
}
