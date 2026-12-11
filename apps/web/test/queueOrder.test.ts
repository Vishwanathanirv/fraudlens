import { describe, expect, it } from "vitest";
import { queueOrders } from "../src/engine/queueOrder";

// Six reviewed payments: id, time, amount, score, fraud.
//   0: t1  amt  100  s .9  fraud      3: t4  amt   50  s .95 fraud
//   1: t2  amt 9000  s .2  fraud      4: t5  amt  800  s .1  genuine
//   2: t3  amt 5000  s .8  genuine    5: t6  amt  300  s .3  genuine
const d = { t: [1, 2, 3, 4, 5, 6], amount: [100, 9000, 5000, 50, 800, 300], fraud: [1, 1, 0, 1, 0, 0] };
const s = [0.9, 0.2, 0.8, 0.95, 0.1, 0.3];
const all = [0, 1, 2, 3, 4, 5];
const get = (r: ReturnType<typeof queueOrders>, k: string) => r.results.find((x) => x.key === k)!;

describe("queue orders on a file's own reviews", () => {
  it("counts fraud and fraud money in the first K by each order, by hand", () => {
    const r = queueOrders(d, s, all, 2, true);
    expect(r.opened).toBe(2);
    expect(r.total).toBe(3);
    // Score: .95 (fraud, 50) then .9 (fraud, 100).
    expect(get(r, "score")).toMatchObject({ fraud: 2, fraudMoney: 150 });
    // Amount: 9000 (fraud) then 5000 (genuine).
    expect(get(r, "amount")).toMatchObject({ fraud: 1, fraudMoney: 9000 });
    // Score x amount: 5000*.8=4000 (genuine), 9000*.2=1800 (fraud).
    expect(get(r, "score_amount")).toMatchObject({ fraud: 1, fraudMoney: 9000 });
    // Arrival: payments 0 and 1, both fraud.
    expect(get(r, "arrival")).toMatchObject({ fraud: 2, fraudMoney: 9100 });
  });
  it("opening everything finds every fraud, whatever the order", () => {
    const r = queueOrders(d, s, all, 99, true);
    expect(r.opened).toBe(6);
    for (const o of r.results) expect(o).toMatchObject({ fraud: 3, fraudMoney: 9150 });
  });
  it("leaves out score x amount when the score is not a probability", () => {
    expect(queueOrders(d, s, all, 3, false).results.map((x) => x.key)).toEqual(["score", "amount", "arrival"]);
  });
  it("only ranks the payments it is given, and handles none", () => {
    const some = queueOrders(d, s, [2, 4, 5], 2, true);
    expect(some.total).toBe(0);
    expect(get(some, "score").fraud).toBe(0);
    expect(queueOrders(d, s, [], 5, true)).toMatchObject({ opened: 0, total: 0 });
  });
  it("breaks ties by arrival, so equal scores give one answer", () => {
    const tie = { t: [3, 1, 2], amount: [10, 10, 10], fraud: [0, 1, 0] };
    expect(get(queueOrders(tie, [0.5, 0.5, 0.5], [0, 1, 2], 1, true), "score").fraud).toBe(1);
  });
});
