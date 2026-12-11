/**
 * Red-team fuzzer: takes a payment the model flagged and asks how little has to change for the
 * same card to be approved. It varies the amount (including just under the gatekeeper's cap), how
 * long the attacker waits, and whether a fresh device is used, and scores every variant against the
 * live state without recording any of them. A hit is a blind spot to harden, not a result to hide.
 */
import type { LabeledTransaction } from "@fraudlens/core";
import type { BrowserModel, Scored } from "./gbdtScorer";

export type Evasion = { amount: number; delayMin: number; device: "same" | "new"; p: number };
export type FuzzResult = { tried: number; evasions: Evasion[]; best: Evasion | null };

const FACTORS = [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.85, 0.95, 1];
const DELAYS = [0, 2, 10, 30, 60, 180];

export function fuzz(model: BrowserModel, probe: (tx: LabeledTransaction) => Scored, base: LabeledTransaction): FuzzResult {
  const amounts = new Set<number>(FACTORS.map((f) => Math.max(1, Math.round(base.amount * f))));
  amounts.add(model.gate.amountCap - 1);
  amounts.add(49_999);
  let tried = 0;
  const evasions: Evasion[] = [];
  for (const amount of amounts) {
    for (const delayMin of DELAYS) {
      for (const device of ["same", "new"] as const) {
        const r = probe({ ...base, id: "fuzz", amount, ts: base.ts + delayMin * 60_000, deviceId: device === "new" ? "fuzz_new_device" : base.deviceId });
        tried++;
        if (r.zone === "approve") evasions.push({ amount, delayMin, device, p: r.p });
      }
    }
  }
  evasions.sort((a, b) => b.amount - a.amount || a.delayMin - b.delayMin);
  return { tried, evasions, best: evasions[0] ?? null };
}
