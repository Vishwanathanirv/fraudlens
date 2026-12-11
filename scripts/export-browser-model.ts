/**
 * Builds the browser model: prunes boosting rounds, quantises the trees, refits the calibrator,
 * chooses the stage-1 gatekeeper cutoff, and writes apps/web/public/models/gbdt_v1.json.
 * Every number in the file's `stats` block is measured here on the untouched validation and
 * test windows of the same simulated history the full model was trained on.
 *
 *   npx tsx scripts/export-browser-model.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
  FEATURES,
  FEATURE_LABELS,
  FeatureStore,
  PaymentSimulator,
  averagePrecision,
  calibrate,
  costOptimalThreshold,
  explainGbdt,
  fitPlatt,
  fullPrCurve,
  margin,
  rocAuc,
  toVector,
  type GbdtModel,
  type ModelBundle,
} from "../packages/core/src/index";

const OUT = "apps/web/public/models/gbdt_v1.json";
const PR_TOLERANCE = 0.003; // validation PR-AUC a pruned model may lose
const MISSED_EXPOSURE = 0.0005; // validation target; the 0.1% bound is checked on the test window
const REVIEW_COST = 500;
const GATE_AMOUNT_CAP = Number(process.env.GATE_CAP ?? 5_000); // at or above this the gatekeeper never short-circuits
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

const bundle = JSON.parse(readFileSync("models/model.json", "utf8")) as ModelBundle;
const { seed, days } = bundle.report.data;
const start = Date.UTC(2026, 0, 1);
const cut1 = start + days * 0.7 * 86_400_000;
const cut2 = start + days * 0.85 * 86_400_000;

console.log("· replaying the simulated history");
const sim = new PaymentSimulator({ seed, customers: 4000 });
const txs = sim.generate(days, start);
const store = new FeatureStore();
type Row = { x: number[]; y: number; amount: number };
const valid: Row[] = [];
const test: Row[] = [];
for (const t of txs) {
  const x = toVector(store.process(t));
  if (t.ts >= cut2) test.push({ x, y: t.isFraud ? 1 : 0, amount: t.amount });
  else if (t.ts >= cut1) valid.push({ x, y: t.isFraud ? 1 : 0, amount: t.amount });
}
if (valid.length !== bundle.report.data.valid || test.length !== bundle.report.data.test) throw new Error(`replay does not match the trained model: ${valid.length}/${test.length}`);
console.log(`· valid ${valid.length}, test ${test.length}`);

const full = bundle.gbdt;
const prefix = (m: GbdtModel, n: number): GbdtModel => ({ ...m, trees: m.trees.slice(0, n) });
const ys = (rows: Row[]) => rows.map((r) => r.y);
const marginsOf = (m: GbdtModel, rows: Row[]) => rows.map((r) => margin(m, r.x));
const pr = (m: number[], rows: Row[]) => averagePrecision(m, ys(rows));

// 1. Smallest prefix whose validation PR-AUC is within tolerance of the full ensemble.
const fullPrValid = pr(marginsOf(full, valid), valid);
let keep = full.trees.length;
for (let n = 20; n <= full.trees.length; n += 2) {
  if (pr(marginsOf(prefix(full, n), valid), valid) >= fullPrValid - PR_TOLERANCE) {
    keep = n;
    break;
  }
}
console.log(`· keeping ${keep} of ${full.trees.length} trees (validation PR-AUC full ${fullPrValid.toFixed(4)})`);

// 2. Quantise. Thresholds round up so a value equal to a split still goes left.
const ceil = (v: number, d: number) => Math.ceil(v * 10 ** d - 1e-9) / 10 ** d;
const rnd = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const pruned = prefix(full, keep);
const quantised: GbdtModel = {
  ...pruned,
  base: rnd(pruned.base, 5),
  gain: pruned.gain.map((g) => rnd(g, 3)),
  trees: pruned.trees.map((t) => ({
    feature: t.feature,
    threshold: t.threshold.map((v, i) => (t.feature[i] < 0 ? 0 : ceil(v, 5))),
    left: t.left,
    right: t.right,
    value: t.value.map((v) => rnd(v, 6)),
    cover: t.cover?.map((c) => Math.round(c)),
  })),
};
const mQuantV = marginsOf(quantised, valid);
const mPrunedT = marginsOf(pruned, test);
const mQuantT = marginsOf(quantised, test);
let maxDelta = 0;
for (let i = 0; i < mQuantT.length; i++) maxDelta = Math.max(maxDelta, Math.abs(mQuantT[i] - mPrunedT[i]));
let flipped = 0;
for (let i = 0; i < mQuantT.length; i++) if (Math.abs(mQuantT[i] - mPrunedT[i]) > 1e-3) flipped++;

// 3. Recalibrate on validation, then re-pick the thresholds exactly as training does.
const calibrator = fitPlatt(mQuantV.map(sigmoid), ys(valid));
const pV = mQuantV.map((m) => calibrate(calibrator, sigmoid(m)));
const pT = mQuantT.map((m) => calibrate(calibrator, sigmoid(m)));
const review = costOptimalThreshold(pV, ys(valid), valid.map((r) => r.amount), REVIEW_COST).threshold;
let block = 0.95;
for (const pt of fullPrCurve(pV, ys(valid))) if (pt.y >= 0.9 && pt.t < block && pt.t > review) block = pt.t;
const thresholds = { review: Math.min(review, 0.5), block: Math.max(block, Math.min(review, 0.5) + 0.05) };

// 4. Stage-1 gatekeeper: the first GATE_TREES trees. Skip stage 2 only below a margin cutoff
//    chosen so that the fraud money the full model would flag, but the gate skips, stays tiny.
const GATE_TREES = Math.max(4, Math.floor(keep / 3));
const gateModel = prefix(quantised, GATE_TREES);
const gV = marginsOf(gateModel, valid);
const gT = marginsOf(gateModel, test);
const exposure = (g: number[], p: number[], rows: Row[], cutoff: number) => {
  let missed = 0;
  let total = 0;
  let skipped = 0;
  rows.forEach((r, i) => {
    if (r.y) total += r.amount;
    if (g[i] < cutoff && r.amount < GATE_AMOUNT_CAP) {
      skipped++;
      if (r.y && p[i] >= thresholds.review) missed += r.amount;
    }
  });
  return { skipRate: skipped / rows.length, missed: total ? missed / total : 0 };
};
const sorted = [...gV].sort((a, b) => a - b);
let lo = 0;
let hi = sorted.length - 1;
while (lo < hi) {
  const mid = (lo + hi + 1) >> 1;
  if (exposure(gV, pV, valid, sorted[mid]).missed <= MISSED_EXPOSURE) lo = mid;
  else hi = mid - 1;
}
const gateCutoff = Math.floor(sorted[lo] * 1e4) / 1e4;
const gateValid = exposure(gV, pV, valid, gateCutoff);
const gateTest = exposure(gT, pT, test, gateCutoff);

// 4b. Histories nobody trained on: other seeds, so different customers and merchants. The first was used to
// choose the amount cap; the second was not looked at until the cap was fixed, and is the independent check.
const freshSet = (offset: number): Row[] => {
  const rows: Row[] = [];
  const fs0 = Date.UTC(2026, 6, 1);
  const fsim = new PaymentSimulator({ seed: seed + offset, customers: 4000 });
  const fstore = new FeatureStore();
  for (const t of fsim.generate(45, fs0)) {
    const x = toVector(fstore.process(t));
    if (t.ts >= fs0 + 14 * 86_400_000) rows.push({ x, y: t.isFraud ? 1 : 0, amount: t.amount });
  }
  return rows;
};
const fresh = freshSet(1);
const fresh2 = freshSet(2);
const mF = marginsOf(quantised, fresh);
const pF = mF.map((m) => calibrate(calibrator, sigmoid(m)));
const gateFresh = exposure(marginsOf(gateModel, fresh), pF, fresh, gateCutoff);
const pF2 = marginsOf(quantised, fresh2).map((m) => calibrate(calibrator, sigmoid(m)));
const gateFresh2 = exposure(marginsOf(gateModel, fresh2), pF2, fresh2, gateCutoff);
const freshQuality = { rocAuc: rocAuc(pF, ys(fresh)), prAuc: averagePrecision(pF, ys(fresh)), rows: fresh.length, fraud: ys(fresh).reduce((a, b) => a + b, 0) };

// 5. Test-window quality, size and speed.
const yT = ys(test);
const fullTest = bundle.report.models.gbdt;
const prunedTest = { rocAuc: rocAuc(pT, yT), prAuc: averagePrecision(pT, yT) };
const sample = test.slice(0, 2000);
const time = (fn: (x: number[]) => unknown) => {
  const t0 = performance.now();
  for (const r of sample) fn(r.x);
  return ((performance.now() - t0) / sample.length) * 1000;
};
time((x) => margin(quantised, x));
const scoreUs = time((x) => margin(quantised, x));
const shapUs = time((x) => explainGbdt(quantised, x));

const artifact = {
  version: `${bundle.version}-browser`,
  synthetic: true,
  source: "Simulated INR card traffic from the repository's own generator, not real payments.",
  features: FEATURES,
  labels: FEATURE_LABELS,
  gbdt: quantised,
  calibrator: { a: rnd(calibrator.a, 5), b: rnd(calibrator.b, 5) },
  thresholds: { review: rnd(thresholds.review, 5), block: rnd(thresholds.block, 5) },
  gate: { trees: GATE_TREES, margin: gateCutoff, amountCap: GATE_AMOUNT_CAP },
  // Training distribution of every feature, for live drift gauges (population stability index).
  reference: Object.fromEntries(Object.entries(bundle.reference).map(([f, r]) => [f, { edges: r.edges.map((v) => rnd(v, 5)), fractions: r.fractions.map((v) => rnd(v, 5)) }])),
  stats: {
    trees: { full: full.trees.length, kept: keep },
    quantisation: { maxMarginDelta: maxDelta, scoresMoved: flipped },
    validation: { prAucFull: fullPrValid, prAucKept: pr(mQuantV, valid), prTolerance: PR_TOLERANCE },
    test: { full: { rocAuc: fullTest.rocAuc, prAuc: fullTest.prAuc }, kept: prunedTest },
    gate: { trees: GATE_TREES, amountCap: GATE_AMOUNT_CAP, missedExposureLimit: MISSED_EXPOSURE, valid: gateValid, test: gateTest, fresh: gateFresh, fresh2: gateFresh2 },
    fresh: freshQuality,
    microseconds: { score: scoreUs, scoreWithShap: shapUs },
    rows: { valid: valid.length, test: test.length, testFraud: yT.reduce((a, b) => a + b, 0) },
  },
};
const json = JSON.stringify(artifact);
(artifact.stats as Record<string, unknown>).bytes = { raw: Buffer.byteLength(json), gzip: gzipSync(json).length };
mkdirSync("apps/web/public/models", { recursive: true });
const final = JSON.stringify(artifact);
writeFileSync(OUT, final);
console.log(JSON.stringify(artifact.stats, null, 2));
console.log(`· wrote ${OUT}: ${(Buffer.byteLength(final) / 1024).toFixed(0)} KB raw, ${(gzipSync(final).length / 1024).toFixed(0)} KB gzip`);
