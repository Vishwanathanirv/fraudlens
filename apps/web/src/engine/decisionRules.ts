/**
 * The two rules that adjust the model's answer, in one place so the live stream and a replay of a
 * recorded decision cannot disagree about them:
 *   sale release  a review during a genuine surge at one merchant, with nothing else unusual about
 *                 the card, is let through;
 *   structuring   three or more payments just under the reporting cap from one device or merchant
 *                 in a day are sent to review even if the model approved them.
 */
import { score, type BrowserModel, type Scored } from "./gbdtScorer";
import { REPORTING_CAP, type Signals } from "./slidingWindowStore";

/** A merchant sale: this many other cards in ten minutes, at this many times the merchant's own pace, and a card with at most this many other payments this hour. */
export const SALE = { cards: 25, burst: 8, hourly: 1 } as const;

/** The signals the rules read, kept with a recorded decision so it can be replayed. */
export type RuleSignals = Pick<Signals, "merchantCards10m" | "merchantBurst" | "n7d" | "n1h" | "cardDevices7d" | "deviceOtherCards24h" | "speedKmh" | "nearCap24h">;

export const ruleSignals = (g: Signals): RuleSignals => ({
  merchantCards10m: g.merchantCards10m,
  merchantBurst: g.merchantBurst,
  n7d: g.n7d,
  n1h: g.n1h,
  cardDevices7d: g.cardDevices7d,
  deviceOtherCards24h: g.deviceOtherCards24h,
  speedKmh: g.speedKmh,
  nearCap24h: g.nearCap24h,
});

export function applyRules(model: BrowserModel, x: ArrayLike<number>, amount: number, first: Scored, g: RuleSignals, releaseSales = true): { res: Scored; rule?: string } {
  let res = first;
  let rule: string | undefined;
  if (releaseSales && res.zone === "review" && g.merchantCards10m >= SALE.cards && g.merchantBurst >= SALE.burst && g.n7d > 0 && g.n1h <= SALE.hourly && g.cardDevices7d === 1 && g.deviceOtherCards24h === 0 && (g.speedKmh === null || g.speedKmh < 300)) {
    res = { ...res, zone: "approve" };
    rule = `Sale at this merchant: ${g.merchantCards10m} other cards in 10 minutes, and this card is known, on its usual device, and quiet`;
  }
  if (g.nearCap24h >= 3 && res.zone === "approve") {
    res = score(model, x, amount, false);
    res = { ...res, zone: res.zone === "approve" ? "review" : res.zone };
    rule = `${g.nearCap24h} payments just under ${REPORTING_CAP.toLocaleString("en-IN")} from one device or merchant in a day`;
  }
  return { res, rule };
}
