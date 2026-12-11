import { describe, expect, it } from "vitest";
import { guessMapping } from "../src/engine/mapping";

describe("column guessing beyond exact names", () => {
  it("finds amount_inr, and rail as the channel, in the stress workbook's header", () => {
    const m = guessMapping(["payment_id", "timestamp", "amount_inr", "is_fraud", "rail", "city"]);
    expect(m).toMatchObject({ id: 0, time: 1, amount: 2, fraud: 3, channel: 4 });
    expect(m.score).toBeUndefined();
  });
  it("finds a version-suffixed score and a currency-suffixed amount", () => {
    expect(guessMapping(["when_datetime", "gross_inr", "risk_score_v2", "chargeback_flag"])).toMatchObject({ time: 0, amount: 1, score: 2, fraud: 3 });
  });
  it("exact names still win, and a column is never used twice", () => {
    const m = guessMapping(["amount", "amount_usd", "fraud_score", "is_fraud"]);
    expect(m).toMatchObject({ amount: 0, score: 2, fraud: 3 });
    expect(Object.values(m).length).toBe(new Set(Object.values(m)).size);
  });
  it("does not take a word that only looks like one", () => {
    const m = guessMapping(["discount", "datestamp", "scoreboard", "refund"]);
    expect(m.amount).toBeUndefined();
    expect(m.time).toBeUndefined();
    expect(m.score).toBeUndefined();
    expect(m.fraud).toBeUndefined();
  });
});
