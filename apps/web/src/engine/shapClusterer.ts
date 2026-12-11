/**
 * Groups flagged payments by what the model blamed, not by who paid: cosine distance between
 * their TreeSHAP vectors, then density clustering. A campaign shows up as a cluster even when it
 * uses many cards, devices and amounts. Each cluster is summarised in numbers a person can check.
 */
import type { BrowserModel } from "./gbdtScorer";
import type { StreamEvent } from "./stream";

export type Incident = {
  size: number;
  ids: string[];
  money: number;
  blocked: number;
  drivers: { label: string; phi: number }[];
  category: string;
  devices: number;
  first: number;
  last: number;
};

const cosine = (a: number[], b: number[]) => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? 1 - d / Math.sqrt(na * nb) : 1;
};

/** DBSCAN over any vectors; returns cluster index per row, -1 for noise. */
export function dbscan(v: number[][], eps: number, minPts: number): number[] {
  const n = v.length;
  const label = new Array<number>(n).fill(-2);
  const near = (i: number) => {
    const out: number[] = [];
    for (let j = 0; j < n; j++) if (cosine(v[i], v[j]) <= eps) out.push(j);
    return out;
  };
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] !== -2) continue;
    const seeds = near(i);
    if (seeds.length < minPts) {
      label[i] = -1;
      continue;
    }
    label[i] = c;
    for (let k = 0; k < seeds.length; k++) {
      const j = seeds[k];
      if (label[j] === -1) label[j] = c;
      if (label[j] !== -2) continue;
      label[j] = c;
      const more = near(j);
      if (more.length >= minPts) seeds.push(...more);
    }
    c++;
  }
  return label;
}

export function incidents(events: StreamEvent[], model: BrowserModel, opts: { eps?: number; minPts?: number; max?: number } = {}): Incident[] {
  const { eps = 0.25, minPts = 4, max = 300 } = opts;
  const flagged = events.filter((e) => e.why && e.res.zone !== "approve").slice(0, max);
  const index = new Map(model.features.map((f, i) => [f, i]));
  const vecs = flagged.map((e) => {
    const v = new Array<number>(model.features.length).fill(0);
    for (const d of e.why!.drivers) v[index.get(d.feature)!] = d.phi;
    return v;
  });
  const label = dbscan(vecs, eps, minPts);
  const out: Incident[] = [];
  for (let c = 0; c <= Math.max(-1, ...label); c++) {
    const at = flagged.map((_, i) => i).filter((i) => label[i] === c);
    if (!at.length) continue;
    const rows = at.map((i) => flagged[i]);
    const mean = model.features.map((_, f) => at.reduce((a, i) => a + vecs[i][f], 0) / at.length);
    const cats = new Map<string, number>();
    for (const r of rows) cats.set(r.tx.category, (cats.get(r.tx.category) ?? 0) + 1);
    out.push({
      size: rows.length,
      ids: rows.map((r) => r.tx.id),
      money: rows.reduce((a, r) => a + r.tx.amount, 0),
      blocked: rows.filter((r) => r.res.zone === "block").length,
      drivers: mean
        .map((phi, f) => ({ label: model.labels[model.features[f]] ?? model.features[f], phi }))
        .sort((a, b) => b.phi - a.phi)
        .slice(0, 2),
      category: [...cats.entries()].sort((a, b) => b[1] - a[1])[0][0],
      devices: new Set(rows.map((r) => r.tx.deviceId)).size,
      first: Math.min(...rows.map((r) => r.tx.ts)),
      last: Math.max(...rows.map((r) => r.tx.ts)),
    });
  }
  return out.sort((a, b) => b.money - a.money);
}
