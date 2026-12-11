/**
 * Does the headline number survive honest evaluation? Trains the same gradient-boosted trees under
 * different evaluation protocols on one simulated 90-day history. The four out-of-time protocols are
 * scored on the same later days (70 to 90), so between them the only thing that changes is how the
 * model was allowed to see the past; the random split is scored on a random 15% of all days, as a
 * notebook would, and is the one row that is not on the same payments.
 *
 *   random split          rows shuffled; a typical notebook number
 *   out-of-time, oracle   train on the past with every label final (not possible in production)
 *   out-of-time, as known train on the past with the labels that exist on the day of training:
 *                         fraud not yet reported looks genuine
 *   ... with quarantine   the same, but payments younger than q days are left out of training
 *
 * Fraud report delay is an assumption (exponential, mean 6 days), written into the output.
 *
 *   npx tsx scripts/audit-oot.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_GBDT, FeatureStore, PaymentSimulator, Rng, averagePrecision, predictGbdt, recallAtFpr, rocAuc, toVector, trainGbdt } from "../packages/core/src/index";

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);
const SEED = 42;
const WARM = 7;
const CUT = 56; // the day the model is trained
const TEST: [number, number] = [70, 90]; // deployed after a 14-day gap, scored on these days
const DELAY_MEAN_DAYS = 6;
const NEG_RATE = 0.3;
const BOOT = 100;

console.log("· simulating 90 days");
const sim = new PaymentSimulator({ seed: SEED, customers: 4000 });
const txs = sim.generate(90, START);
const store = new FeatureStore();
const delayRng = new Rng(99);
type Row = { day: number; x: number[]; y: 0 | 1; reportDay: number };
const rows: Row[] = txs.map((t) => {
  const day = (t.ts - START) / DAY;
  return { day, x: toVector(store.process(t)), y: t.isFraud ? 1 : 0, reportDay: t.isFraud ? day + delayRng.exp(1 / DELAY_MEAN_DAYS) : Infinity };
});
const usable = rows.filter((r) => r.day >= WARM);
console.log(`· ${usable.length} payments, ${usable.filter((r) => r.y).length} fraud`);

const sample = (rs: Row[], seed: number, label: (r: Row) => 0 | 1) => {
  const g = new Rng(seed);
  return rs.filter((r) => label(r) === 1 || g.next() < NEG_RATE);
};

type Result = { id: string; label: string; trainRows: number; trueFraud: number; knownFraud: number; testRows: number; testFraud: number; rocAuc: number; prAuc: number; prAucLow: number; prAucHigh: number; recallAt1PctFpr: number };

function evaluate(id: string, label: string, train: Row[], valid: Row[], trainLabel: (r: Row) => 0 | 1, test: Row[]): Result {
  const tr = sample(train, 11, trainLabel);
  const va = sample(valid, 12, trainLabel);
  console.log(`· ${id}: training on ${tr.length} rows`);
  const { model } = trainGbdt(tr.map((r) => r.x), tr.map(trainLabel), DEFAULT_GBDT, { X: va.map((r) => r.x), y: va.map(trainLabel) });
  const s = test.map((r) => predictGbdt(model, r.x));
  const y = test.map((r) => r.y);
  const boots: number[] = [];
  const g = new Rng(5);
  for (let b = 0; b < BOOT; b++) {
    const idx = Array.from({ length: test.length }, () => g.int(0, test.length - 1));
    boots.push(averagePrecision(idx.map((i) => s[i]), idx.map((i) => y[i])));
  }
  boots.sort((a, b) => a - b);
  return {
    id,
    label,
    trainRows: tr.length,
    trueFraud: train.filter((r) => r.y).length,
    knownFraud: train.filter((r) => trainLabel(r)).length,
    testRows: test.length,
    testFraud: y.reduce((a: number, b) => a + b, 0),
    rocAuc: rocAuc(s, y),
    prAuc: averagePrecision(s, y),
    prAucLow: boots[Math.floor(BOOT * 0.025)],
    prAucHigh: boots[Math.floor(BOOT * 0.975)],
    recallAt1PctFpr: recallAtFpr(s, y, 0.01),
  };
}

const finalLabel = (r: Row) => r.y;
const knownAtCut = (r: Row): 0 | 1 => (r.y && r.reportDay <= CUT ? 1 : 0);
const results: Result[] = [];
const futureTest = usable.filter((r) => r.day >= TEST[0] && r.day < TEST[1]);

// Random split over every day, final labels.
{
  const g = new Rng(3);
  const tr: Row[] = [];
  const va: Row[] = [];
  const te: Row[] = [];
  for (const r of usable) {
    const u = g.next();
    (u < 0.7 ? tr : u < 0.85 ? va : te).push(r);
  }
  results.push(evaluate("random", "Random split, final labels", tr, va, finalLabel, te));
}
// Out-of-time, oracle labels.
{
  const past = usable.filter((r) => r.day < CUT);
  results.push(evaluate("oot-oracle", "Out of time, every label final", past.filter((r) => r.day < CUT - 7), past.filter((r) => r.day >= CUT - 7), finalLabel, futureTest));
}
// Out-of-time, labels as known on the training day, with growing quarantine.
for (const q of [0, 7, 14, 21]) {
  const past = usable.filter((r) => r.day < CUT - q);
  const label = q === 0 ? "Out of time, labels as known, no quarantine" : `Out of time, labels as known, ${q}-day quarantine`;
  results.push(evaluate(`oot-q${q}`, label, past.filter((r) => r.day < CUT - q - 7), past.filter((r) => r.day >= CUT - q - 7), knownAtCut, futureTest));
}

const out = {
  synthetic: true,
  source: "Simulated INR card traffic from the repository's own generator, not real payments.",
  assumption: { reportDelayMeanDays: DELAY_MEAN_DAYS, note: "Fraud is reported after an exponentially distributed delay; the generator has no report dates of its own." },
  setup: { seed: SEED, days: 90, warmDays: WARM, trainDay: CUT, testDays: TEST, negativeSampleRate: NEG_RATE, bootstraps: BOOT },
  results,
};
mkdirSync("apps/web/public/models", { recursive: true });
writeFileSync("apps/web/public/models/audit_v1.json", JSON.stringify(out, null, 1));
console.table(results.map((r) => ({ protocol: r.id, train: r.trainRows, "fraud true/known": `${r.trueFraud}/${r.knownFraud}`, test: r.testRows, "ROC-AUC": r.rocAuc.toFixed(4), "PR-AUC": r.prAuc.toFixed(4), "PR 95%": `${r.prAucLow.toFixed(3)}–${r.prAucHigh.toFixed(3)}`, "recall@1%FPR": r.recallAt1PctFpr.toFixed(3) })));
