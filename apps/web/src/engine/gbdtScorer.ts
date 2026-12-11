/**
 * The browser-side scorer: the exported tree ensemble, a two-stage cascade and exact TreeSHAP.
 * The trees come from scripts/export-browser-model.ts and are traversed by the same code the API
 * uses (packages/core), so training and the browser cannot disagree.
 */
import { calibrate, explainGbdt, expectedMargin, reasonFor, type Calibrator, type FeatureName, type GbdtModel, type Transaction } from "@fraudlens/core";

export type Zone = "approve" | "review" | "block";
export type Stage = "gate" | "full";

export type BrowserModel = {
  version: string;
  synthetic: boolean;
  source: string;
  features: string[];
  labels: Record<string, string>;
  gbdt: GbdtModel;
  calibrator: Calibrator;
  thresholds: { review: number; block: number };
  gate: { trees: number; margin: number; amountCap: number };
  /** Training distribution of each feature, for drift gauges. */
  reference: Record<string, { edges: number[]; fractions: number[] }>;
  stats: ModelStats;
};

type Exposure = { skipRate: number; missed: number };
export type ModelStats = {
  trees: { full: number; kept: number };
  quantisation: { maxMarginDelta: number; scoresMoved: number };
  validation: { prAucFull: number; prAucKept: number; prTolerance: number };
  test: { full: { rocAuc: number; prAuc: number }; kept: { rocAuc: number; prAuc: number } };
  gate: { trees: number; amountCap: number; missedExposureLimit: number; valid: Exposure; test: Exposure; fresh: Exposure; fresh2: Exposure };
  fresh: { rocAuc: number; prAuc: number; rows: number; fraud: number };
  rows: { valid: number; test: number; testFraud: number };
  bytes: { raw: number; gzip: number };
};

let pending: Promise<BrowserModel> | null = null;
export function loadModel(): Promise<BrowserModel> {
  // A failed load is forgotten, so the next visit to a section tries again instead of failing until reload.
  pending ??= fetch("/models/gbdt_v1.json")
    .then((r) => {
      if (!r.ok) throw new Error(`The model didn't load (HTTP ${r.status}).`);
      return r.json() as Promise<BrowserModel>;
    })
    .catch((e: Error) => {
      pending = null;
      throw e;
    });
  return pending;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Sum of leaf values for trees [from, to). */
export function partialMargin(m: GbdtModel, x: ArrayLike<number>, from: number, to: number): number {
  let z = 0;
  for (let k = from; k < to; k++) {
    const t = m.trees[k];
    let i = 0;
    while (t.feature[i] >= 0) i = x[t.feature[i]] <= t.threshold[i] ? t.left[i] : t.right[i];
    z += t.value[i];
  }
  return z;
}

export const zoneOf = (p: number, th: { review: number; block: number }): Zone => (p >= th.block ? "block" : p >= th.review ? "review" : "approve");

export type Scored = { p: number; margin: number; stage: Stage; zone: Zone };

/**
 * Stage 1 runs the first trees. A payment under the gate cutoff, and under the amount cap, is
 * approved there; everything else gets the full ensemble. `cascade: false` always runs the full one.
 */
export function score(m: BrowserModel, x: ArrayLike<number>, amount: number, cascade = true): Scored {
  const g = m.gate;
  const head = m.gbdt.base + partialMargin(m.gbdt, x, 0, g.trees);
  if (cascade && head < g.margin && amount < g.amountCap) {
    const p = calibrate(m.calibrator, sigmoid(head));
    return { p, margin: head, stage: "gate", zone: "approve" };
  }
  const z = head + partialMargin(m.gbdt, x, g.trees, m.gbdt.trees.length);
  const p = calibrate(m.calibrator, sigmoid(z));
  return { p, margin: z, stage: "full", zone: zoneOf(p, m.thresholds) };
}

export type Driver = { feature: string; label: string; value: number; phi: number; text: string };
export type Explanation = {
  /** Expected margin over the training data: the waterfall starts here. */
  base: number;
  margin: number;
  drivers: Driver[];
  /** The three strongest risk-raising drivers, as sentences. */
  reasons: string[];
};

/** Exact TreeSHAP in log-odds. The drivers plus `base` add up to `margin`. */
export function explain(m: BrowserModel, x: ArrayLike<number>, tx: Transaction): Explanation {
  const phi = explainGbdt(m.gbdt, x);
  const drivers = m.features
    .map((feature, i) => ({ feature, label: m.labels[feature] ?? feature, value: x[i], phi: phi[i], text: reasonFor(feature as FeatureName, x[i], tx) }))
    .sort((a, b) => b.phi - a.phi);
  const margin = expectedMargin(m.gbdt) + phi.reduce((a, b) => a + b, 0);
  return { base: expectedMargin(m.gbdt), margin, drivers, reasons: drivers.filter((d) => d.phi > 0.15).slice(0, 3).map((d) => d.text) };
}

/** Largest effects first, in either direction, for a waterfall. */
export const byEffect = (e: Explanation, n: number) => [...e.drivers].sort((a, b) => Math.abs(b.phi) - Math.abs(a.phi)).slice(0, n);

/** Mean microseconds per call, in batches, because browsers blur single sub-millisecond timings. */
export function timeBatches(run: () => void, batches = 20): { median: number; worst: number } {
  const per: number[] = [];
  for (let b = 0; b < batches; b++) {
    const t0 = performance.now();
    run();
    per.push((performance.now() - t0) * 1000);
  }
  per.sort((a, b) => a - b);
  return { median: per[Math.floor(per.length / 2)], worst: per[per.length - 1] };
}
