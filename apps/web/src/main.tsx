import { StrictMode, useDeferredValue, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/instrument-serif/400.css";
import "@fontsource-variable/hanken-grotesk";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css";
import bench from "../../../docs/benchmark.json";
import { LineChart, PaymentsChart, timeLabel } from "./charts";
import { decodeRules, encodeRules } from "./engine/backtest";
import { loadPublic, subset, totals, type Dataset } from "./engine/dataset";
import { maturity, matureCut } from "./engine/maturity";
import { DEFAULT_LIMITS, monitor as monitorOf, type Limits } from "./engine/monitor";
import { compiles, forceOf, scoreField, type Rule } from "./engine/rules";
import { decisionRecord } from "./engine/record";
import { policyExport } from "./engine/policyExport";
import { annotatedCsv } from "./engine/annotate";
import { summaryReport } from "./engine/summaryReport";
import { memoHtml } from "./engine/memo";
import { drift as driftOf } from "./engine/drift";
import { stability as stabilityOf } from "./engine/stability";
import { CalibrationModule, CompareModule, DriftModule, MaturityModule, MonitorModule, RulesModule } from "./operations";
import { canShow, currencyList, loadRates, moneyFormat, niceStep, rateBetween, type Rates } from "./engine/money";
import { cheapest, scoresBelow, DEFAULT_COSTS, DEFAULT_STAFFING, evaluate, type Costs, type Outcome, type Staffing, type Thresholds } from "./engine/policy";
import { dimensions, netSaved, segment, type Dimension } from "./engine/segments";
import { gains, marginal, regret, type Step } from "./engine/regret";
import { SharedCasePage } from "./sharedCase";
import { isBig } from "./engine/limits";
import { caseToken, decodeCase, type SharedCase } from "./engine/caseLink";
import { changes, delta, figures, pin, valid, type Settings as PolicySettings, type Snapshot } from "./engine/snapshot";
import { Import } from "./import";
import { LiveModule } from "./live";
import { RouterModule, type Source } from "./router";
import { RigorModule } from "./rigor";
import { ORDER_LABEL, queueOrders } from "./engine/queueOrder";
import { currentOf, currentOutcome, readDecisions, withoutBlocked } from "./engine/current";
import { loadModel } from "./engine/gbdtScorer";
import { DeskModule } from "./desk";
import { DEFAULT_LIMITS4, DEFAULT_ROUTER_COSTS, type RouteSettings } from "./engine/evPolicyOptimizer";
import { Amount, Choice, Count, Inline, MoneyCtx, pct, Section, Stat, useMoney, type Money } from "./ui";

// Load every font subset up front (currency signs and accented letters live in the extended ones),
// so opening a file never triggers a request and the privacy count stays at zero.
const GLYPHS = "€£¥₹₩₺₱₪฿₫zł ąćęłńśźż čřšž őű ğış";
for (const font of ['16px "Instrument Serif"', '16px "Hanken Grotesk Variable"', '16px "IBM Plex Mono"', '500 16px "IBM Plex Mono"']) void document.fonts.load(font, GLYPHS);

/* ───────────── settings in the address, so a view can be shared (never the data itself) */

type Settings = { costs: Costs; staffing: Staffing; view: string; rules: Rule[]; limits: Limits; mature: boolean; route: RouteSettings | null; censor: boolean; current: Thresholds | null };
const LIMIT_KEYS: [keyof Limits, string][] = [
  ["visaRatio", "vr"],
  ["visaCount", "vc"],
  ["ecmRatio", "er"],
  ["ecmCount", "ec"],
  ["hecmRatio", "hr"],
  ["hecmCount", "hc"],
];
function readHash(): Partial<Settings> {
  const p = new URLSearchParams(location.hash.slice(1));
  // Empty or negative values in a link fall back to the defaults.
  const n = (k: string) => {
    const v = p.get(k);
    return v !== null && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined;
  };
  const out: Partial<Settings> = {};
  if (n("a") !== undefined || n("min") !== undefined || n("to") !== undefined || p.get("o"))
    out.staffing = { analysts: n("a") ?? DEFAULT_STAFFING.analysts, minutesPerReview: n("min") ?? DEFAULT_STAFFING.minutesPerReview, timeoutMinutes: n("to") ?? DEFAULT_STAFFING.timeoutMinutes, order: p.get("o") === "oldest" ? "oldest" : "risk" };
  if (n("fm") !== undefined || n("rc") !== undefined || n("dc") !== undefined) out.costs = { fraudMultiple: n("fm") ?? DEFAULT_COSTS.fraudMultiple, reviewCost: n("rc") ?? DEFAULT_COSTS.reviewCost, declineShare: (n("dc") ?? DEFAULT_COSTS.declineShare * 100) / 100 };
  // Working hours: from and to are hours of the day; sz is the zone's offset from UTC in half hours, plus 24 so it is never negative.
  if (n("sf") !== undefined && n("st") !== undefined && n("sf")! < 24 && n("st")! < 24) {
    const hours = { from: Math.floor(n("sf")!), to: Math.floor(n("st")!), offset: Math.min(14, Math.max(-12, ((n("sz") ?? 24) - 24) / 2)) };
    out.staffing = { ...(out.staffing ?? DEFAULT_STAFFING), hours };
  }
  const cur = p.get("cur")?.toUpperCase();
  if (cur && /^[A-Z]{3}$/.test(cur)) out.view = cur;
  const rules = decodeRules(p.get("r"));
  if (rules) out.rules = rules;
  if (LIMIT_KEYS.some(([, k]) => n(k) !== undefined)) out.limits = Object.fromEntries(LIMIT_KEYS.map(([f, k]) => [f, n(k) === undefined ? DEFAULT_LIMITS[f] : f.endsWith("Ratio") ? n(k)! / 100 : n(k)!])) as Limits;
  if (p.get("mat") === "1") out.mature = true;
  if (p.get("cn") === "1") out.censor = true;
  if (n("cb") !== undefined && n("cr") !== undefined) out.current = { block: n("cb")!, review: Math.min(n("cr")!, n("cb")!) };
  // The router's link keys: cutoffs in basis points of probability, limits, and the costs it lets you set.
  if (n("t3") !== undefined) {
    const d = DEFAULT_ROUTER_COSTS;
    const t3 = n("t3")!;
    const t2 = Math.min(n("t2") ?? t3, t3);
    out.route = { t1: Math.min(n("t1") ?? t2, t2), t2, t3, maxBps: n("mb") ?? DEFAULT_LIMITS4.maxBps, minApproval: (n("ap") ?? DEFAULT_LIMITS4.minApproval * 100) / 100, costs: { ...d, review: n("rv") ?? d.review, stepUp: n("ss") ?? d.stepUp, dropoff: (n("sd") ?? d.dropoff * 100) / 100, margin: (n("mg") ?? d.margin * 100) / 100 } };
  }
  return out;
}
function writeHash(s: Settings) {
  const p = new URLSearchParams({ a: String(s.staffing.analysts), min: String(s.staffing.minutesPerReview), to: String(s.staffing.timeoutMinutes), o: s.staffing.order, fm: String(s.costs.fraudMultiple), rc: String(+s.costs.reviewCost.toFixed(4)), dc: String(+(s.costs.declineShare * 100).toFixed(2)), cur: s.view });
  if (s.rules.some((r) => r.x.trim())) p.set("r", encodeRules(s.rules));
  for (const [f, k] of LIMIT_KEYS) if (s.limits[f] !== DEFAULT_LIMITS[f]) p.set(k, String(f.endsWith("Ratio") ? +(s.limits[f] * 100).toFixed(2) : s.limits[f]));
  if (s.staffing.hours && s.staffing.hours.from !== s.staffing.hours.to) {
    p.set("sf", String(s.staffing.hours.from));
    p.set("st", String(s.staffing.hours.to));
    p.set("sz", String(Math.round(s.staffing.hours.offset * 2 + 24)));
  }
  if (s.mature) p.set("mat", "1");
  if (s.censor) p.set("cn", "1");
  if (s.current && Number.isFinite(s.current.block) && Number.isFinite(s.current.review)) {
    p.set("cb", String(+s.current.block.toFixed(6)));
    p.set("cr", String(+s.current.review.toFixed(6)));
  }
  if (s.route) {
    const r = s.route;
    p.set("t1", String(r.t1));
    p.set("t2", String(r.t2));
    p.set("t3", String(r.t3));
    p.set("mb", String(r.maxBps));
    p.set("ap", String(+(r.minApproval * 100).toFixed(2)));
    p.set("rv", String(+r.costs.review.toFixed(2)));
    p.set("ss", String(+r.costs.stepUp.toFixed(2)));
    p.set("sd", String(+(r.costs.dropoff * 100).toFixed(2)));
    p.set("mg", String(+(r.costs.margin * 100).toFixed(2)));
  }
  history.replaceState(null, "", `#${p}`);
}

/* ───────────── thresholds */

const fmtScore = (v: number, prob: boolean) => (!Number.isFinite(v) ? "off" : prob ? `${(v * 100).toFixed(v < 0.001 ? 3 : v < 0.1 ? 1 : 0)}%` : v.toFixed(Math.abs(v) < 10 ? 2 : 0));

function ScoreInline({ value, prob, range, onChange, label }: { value: number; prob: boolean; range: [number, number]; onChange: (v: number) => void; label: string }) {
  const [lo, hi] = range;
  const step = (v: number, dir: 1 | -1) => {
    if (!Number.isFinite(v)) return dir < 0 ? (prob ? 1 : hi) : v;
    if (prob) {
      const s = v < 0.05 || (v === 0.05 && dir < 0) ? 0.001 : 0.01;
      const next = Math.round((v + dir * s) * 1000) / 1000;
      return next > 1 ? Infinity : Math.max(0, next);
    }
    const next = v + (dir * (hi - lo)) / 100;
    return next > hi ? Infinity : Math.max(lo, next);
  };
  return (
    <span className="inline-num" role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(step(value, -1))} disabled={value <= (prob ? 0 : lo)} aria-label={`Lower: ${label}`}>
        −
      </button>
      <span className="[font-variant-numeric:tabular-nums]" aria-live="polite">
        {fmtScore(value, prob)}
      </span>
      <button type="button" onClick={() => onChange(step(value, 1))} disabled={!Number.isFinite(value)} aria-label={`Higher: ${label}`}>
        +
      </button>
    </span>
  );
}

function ThresholdsModule({ d, model, th, setTh, costs, setCosts, staffing, o, force }: { d: Dataset; model: string; th: Thresholds; setTh: (t: Thresholds) => void; costs: Costs; setCosts: (c: Costs) => void; staffing: Staffing; o: Outcome; force?: Uint8Array }) {
  const m = useMoney();
  const prob = d.probabilities[model];
  const sc = d.score[model];
  const range = useMemo<[number, number]>(() => [sc.reduce((a, b) => (b < a ? b : a), Infinity), sc.reduce((a, b) => (b > a ? b : a), -Infinity)], [sc]);
  const spanMin = Math.max(1, (d.t[d.t.length - 1] - d.t[0]) / 60);
  const capacity = Math.floor((staffing.analysts * spanMin) / Math.max(1, staffing.minutesPerReview));
  // Total cost as the review line moves: with every review done, and with the team you have.
  const curve = useMemo(() => {
    const top = Number.isFinite(th.block) ? th.block : range[1] + 1;
    const below = scoresBelow(sc, top, Math.max(50, Math.floor(sc.length * 0.05)));
    const picks = Array.from({ length: 15 }, (_, j) => below[Math.min(below.length - 1, Math.max(0, Math.floor(Math.pow(below.length, j / 14)) - 1))]).filter((v) => v !== undefined);
    const points = [...new Set([top, ...picks, th.review])].sort((a, b) => b - a);
    const ample: Staffing = { ...staffing, analysts: 10_000, timeoutMinutes: 1e9 };
    return {
      points,
      xs: points.map((p) => fmtScore(p, prob)),
      ideal: points.map((r) => evaluate(d, model, { block: th.block, review: r }, costs, ample, force).cost.total),
      team: points.map((r) => evaluate(d, model, { block: th.block, review: r }, costs, staffing, force).cost.total),
    };
  }, [d, model, th.block, th.review, costs, staffing, sc, range, prob, force]);
  const mark = Math.max(0, curve.points.indexOf(th.review));
  const costStep = niceStep(m.k);
  const band = (b: "block" | "review" | "approve") => {
    let n = 0;
    let fraudAmt = 0;
    let genuine = 0;
    for (let i = 0; i < d.t.length; i++) {
      if (o.band[i] !== b) continue;
      n++;
      if (d.fraud[i]) fraudAmt += d.amount[i];
      else genuine++;
    }
    return { n, fraudAmt, genuine };
  };
  const bands = [["Block", band("block")], ["Review", band("review")], ["Approve", band("approve")]] as const;
  return (
    <div className="space-y-14">
      <p className="max-w-3xl font-serif text-[clamp(1.5rem,2.6vw,2rem)] leading-snug">
        Block at <ScoreInline value={th.block} prob={prob} range={range} label="block line" onChange={(v) => setTh({ block: v, review: Math.min(th.review, v) })} />, review from{" "}
        <ScoreInline value={th.review} prob={prob} range={range} label="review line" onChange={(v) => setTh({ block: th.block, review: Math.min(v, th.block) })} />.
      </p>
      <div className="flex flex-wrap gap-x-8 gap-y-3 text-[15px]">
        <button className="link" onClick={() => setTh(cheapest(d, model, costs))}>
          Cheapest
        </button>
        <button className="link" onClick={() => setTh(cheapest(d, model, costs, capacity))}>
          Cheapest the team can handle ({capacity.toLocaleString("en")} reviews)
        </button>
      </div>
      <p className="prose-note text-[16px]">
        Fraud let through costs <Inline value={costs.fraudMultiple} display={`${costs.fraudMultiple.toFixed(1)}×`} min={1} max={10} step={0.5} label="fraud cost multiple" onChange={(v) => setCosts({ ...costs, fraudMultiple: v })} /> its amount. A review costs{" "}
        <Inline value={costs.reviewCost * m.k} display={m.fmt(costs.reviewCost * m.k, 2)} min={0} max={costStep * 200} step={costStep} label="review cost" onChange={(v) => setCosts({ ...costs, reviewCost: v / m.k })} />. A declined genuine payment costs{" "}
        <Inline value={Math.round(costs.declineShare * 100)} display={`${Math.round(costs.declineShare * 100)}%`} min={0} max={100} step={5} label="false decline cost" onChange={(v) => setCosts({ ...costs, declineShare: v / 100 })} /> of its amount.
      </p>
      <div className="space-y-12">
        <LineChart
          xs={curve.xs}
          mark={mark}
          xLabel="review from"
          label="Total cost as the review line moves"
          series={[
            { id: "team", label: "With your team", tone: "var(--bone)", strong: true, values: curve.team },
            { id: "ideal", label: "If every review were done", tone: "var(--smoke)", values: curve.ideal },
          ]}
        />
        <table className="w-full max-w-2xl text-[15px]">
          <thead>
            <tr className="eyebrow text-left">
              <th className="pb-3 font-normal">Band</th>
              <th className="pb-3 text-right font-normal">Payments</th>
              <th className="pb-3 text-right font-normal">Fraud</th>
              <th className="pb-3 text-right font-normal">Genuine</th>
            </tr>
          </thead>
          <tbody>
            {bands.map(([b, x]) => (
              <tr key={b} className="border-t border-rule-soft">
                <td className="py-3 text-ash">{b}</td>
                <td className="figure py-3 text-right">{x.n.toLocaleString("en")}</td>
                <td className="figure py-3 text-right">{m.fmt(x.fraudAmt * m.k)}</td>
                <td className="figure py-3 text-right text-ash">{x.genuine.toLocaleString("en")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ───────────── staffing */

function StaffingModule({ d, model, th, costs, staffing, setStaffing, o, force }: { d: Dataset; model: string; th: Thresholds; costs: Costs; staffing: Staffing; setStaffing: (s: Staffing) => void; o: Outcome; force?: Uint8Array }) {
  const m = useMoney();
  const curve = useMemo(() => Array.from({ length: 13 }, (_, n) => evaluate(d, model, th, costs, { ...staffing, analysts: n }, force).cost.total), [d, model, th, costs, staffing, force]);
  const best = curve.reduce((b, v, i) => (v < curve[b] - 0.005 ? i : b), 0);
  const waits = [...o.queue.waits].sort((a, b) => a - b);
  const q = (p: number) => (waits.length ? waits[Math.min(waits.length - 1, Math.floor(p * waits.length))] : 0);
  const set = <K extends keyof Staffing>(k: K, v: Staffing[K]) => setStaffing({ ...staffing, [k]: v });
  const next = staffing.analysts < 12 ? curve[staffing.analysts] - curve[staffing.analysts + 1] : null;
  return (
    <div className="space-y-14">
      <p className="max-w-3xl font-serif text-[clamp(1.5rem,2.6vw,2rem)] leading-snug">
        <Inline value={staffing.analysts} min={0} max={12} label="analysts" onChange={(v) => set("analysts", v)} /> {staffing.analysts === 1 ? "analyst" : "analysts"}, <Inline value={staffing.minutesPerReview} min={1} max={60} label="minutes per review" onChange={(v) => set("minutesPerReview", v)} /> minutes a review, approve unreviewed after{" "}
        <Inline value={staffing.timeoutMinutes} min={5} max={1440} step={5} label="timeout in minutes" onChange={(v) => set("timeoutMinutes", v)} /> minutes, taking the{" "}
        <Choice
          value={staffing.order}
          label="queue order"
          onChange={(v) => set("order", v)}
          options={[
            ["risk", "riskiest"],
            ["oldest", "oldest"],
          ]}
        />{" "}
        first.
      </p>
      {d.timeKind === "epoch" ? (
        <p className="max-w-3xl text-[15px] leading-[1.7] text-ash">
          The team works{" "}
          <Choice
            value={staffing.hours && staffing.hours.from !== staffing.hours.to ? "set" : "all"}
            label="working hours"
            onChange={(v) => set("hours", v === "all" ? undefined : { from: 9, to: 17, offset: staffing.hours?.offset ?? 0 })}
            options={[
              ["all", "around the clock"],
              ["set", "set hours"],
            ]}
          />
          {staffing.hours && staffing.hours.from !== staffing.hours.to && (
            <>
              , every day, from <Inline value={staffing.hours.from} min={0} max={23} label="shift start hour" display={`${String(staffing.hours.from).padStart(2, "0")}:00`} onChange={(v) => set("hours", { ...staffing.hours!, from: v })} /> to{" "}
              <Inline value={staffing.hours.to} min={0} max={23} label="shift end hour" display={`${String(staffing.hours.to).padStart(2, "0")}:00`} onChange={(v) => set("hours", { ...staffing.hours!, to: v })} />, in{" "}
              <Inline value={staffing.hours.offset} min={-12} max={14} step={0.5} label="zone, hours from UTC" display={`UTC${staffing.hours.offset >= 0 ? "+" : "−"}${Math.abs(staffing.hours.offset)}`} onChange={(v) => set("hours", { ...staffing.hours!, offset: v })} />. A review that arrives after closing waits for the next opening, and times out if that is later than the limit above. Weekends are worked like any day.
            </>
          )}
        </p>
      ) : (
        <p className="max-w-3xl text-[14px] text-smoke">This file's times are elapsed seconds, not dates, so working hours cannot be set.</p>
      )}
      <dl className="grid gap-y-10 sm:grid-cols-4 sm:gap-x-10">
        <Stat label="Reviewed in time" note={`of ${o.counts.review.toLocaleString("en")}`}>
          <Count v={o.counts.reviewed} />
        </Stat>
        <Stat
          label="Timed out"
          tone={o.counts.expired ? "text-lost" : ""}
          note={
            <>
              <Amount v={o.fraud.inExpiredAmt} /> fraud in them
            </>
          }
        >
          <Count v={o.counts.expired} />
        </Stat>
        <Stat label="Wait, median · 90th" note="minutes">
          <span className="figure">
            {q(0.5).toFixed(0)} · {q(0.9).toFixed(0)}
          </span>
        </Stat>
        <Stat label="Team busy">
          <span className="figure">{pct(o.queue.busyShare, 0)}</span>
        </Stat>
      </dl>
      <div className="grid gap-12 md:grid-cols-[1fr_20rem] md:gap-16">
        <LineChart xs={curve.map((_, i) => String(i))} mark={staffing.analysts} xLabel="analysts" label="Total cost by team size" series={[{ id: "cost", label: "Total cost", tone: "var(--bone)", strong: true, values: curve }]} />
        <div className="prose-note space-y-4 text-[15px]">
          <p>
            Lowest total cost: <strong>{best}</strong> {best === 1 ? "analyst" : "analysts"}.
          </p>
          {next !== null && (
            <p>
              One more analyst: <strong>{m.fmt(Math.abs(next) * m.k)}</strong> {next > 0 ? "saved" : next < 0 ? "lost" : "either way"}.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────── segments */

function SegmentsModule({ d, o, model, costs, hours }: { d: Dataset; o: Outcome; model: string; costs: Costs; hours?: Staffing["hours"] }) {
  const m = useMoney();
  const dims = dimensions(d, hours);
  const [picked, setDim] = useState<Dimension["id"]>("amount");
  // A tab that is no longer offered (hours switched off, a new file) falls back to amount.
  const dim = dims.some((x) => x.id === picked) ? picked : "amount";
  const rows = useMemo(() => segment(d, dim, o, 30, hours), [d, dim, o, hours]);
  const totalFraud = rows.reduce((n, r) => n + r.fraudAmt, 0) || 1;
  const label = (r: (typeof rows)[number]) => {
    if ((dim === "amount" || dim === "quartile") && r.range) return Number.isFinite(r.range[1]) ? `${m.fmt(r.range[0] * m.k)}–${m.fmt(r.range[1] * m.k)}` : `${m.fmt(r.range[0] * m.k)}+`;
    if (dim === "hour") return `${r.key}:00`;
    return r.key;
  };
  return (
    <div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-[15px]" role="tablist" aria-label="Break down by">
        {dims.map((x) => (
          <button key={x.id} role="tab" aria-selected={dim === x.id} onClick={() => setDim(x.id)} className={`pb-1 ${dim === x.id ? "border-b border-bone text-bone" : "text-smoke hover:text-ash"}`}>
            {x.label}
          </button>
        ))}
      </div>
      <div className="mt-8 overflow-x-auto">
        <table className="w-full min-w-[36rem] text-[15px]">
          <thead>
            <tr className="eyebrow text-left">
              <th className="pb-3 font-normal">{dims.find((x) => x.id === dim)?.label}</th>
              <th className="pb-3 text-right font-normal">Payments</th>
              <th className="pb-3 text-right font-normal">Fraud rate</th>
              <th className="pb-3 pl-6 font-normal">Fraud</th>
              <th className="pb-3 text-right font-normal">Stopped</th>
              <th className="pb-3 text-right font-normal">Genuine declined</th>
              <th className="pb-3 text-right font-normal">Saved</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t border-rule-soft">
                <td className="py-3 text-ash">{label(r)}</td>
                <td className="figure py-3 text-right">{r.payments.toLocaleString("en")}</td>
                <td className="figure py-3 text-right">{r.payments ? pct(r.fraud / r.payments, 2) : "—"}</td>
                <td className="py-3 pl-6">
                  <span className="inline-flex w-full items-center gap-3">
                    <span className="h-[3px] flex-1 bg-rule-soft">
                      <span className="block h-[3px] bg-lost" style={{ width: `${(r.fraudAmt / totalFraud) * 100}%` }} />
                    </span>
                    <span className="figure w-16 text-right text-[13px] text-ash">{m.fmt(r.fraudAmt * m.k)}</span>
                  </span>
                </td>
                <td className="figure py-3 text-right text-stopped">{r.fraudAmt ? pct(r.stoppedAmt / r.fraudAmt, 0) : "—"}</td>
                <td className="figure py-3 text-right text-ash">
                  {r.falseDeclines.toLocaleString("en")} · {r.genuine ? pct(r.falseDeclines / r.genuine, r.falseDeclines / r.genuine < 0.01 ? 2 : 1) : "—"}
                </td>
                <td className={`figure py-3 text-right ${netSaved(r, costs) < 0 ? "text-lost" : "text-bone"}`}>{m.fmt(netSaved(r, costs) * m.k)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dim === "hour" && <p className="mt-6 text-[13px] text-smoke">{d.timeKind === "elapsed" ? "Hours from the start of the capture." : "UTC."}</p>}
      {dim === "quartile" && <p className="mt-6 text-[13px] text-smoke">Four groups of nearly equal size, cut by amount, so a skewed file never has an empty band. Payments with exactly the same amount stay together, so the groups can differ a little.</p>}
      {dim === "weekday" && <p className="mt-6 text-[13px] text-smoke">Saturday and Sunday, UTC.</p>}
      {dim === "shift" && <p className="mt-6 text-[13px] text-smoke">By the team hours set under Staffing. Fraud that lands off shift can only be reviewed once the team is back.</p>}
      <p className="mt-6 max-w-2xl text-[13px] text-smoke">Saved: fraud stopped, less the fraud let through, the reviews done and the genuine payments declined, each at the costs set above. Genuine declined: how many, and their share of the genuine payments here.</p>
      <Lift d={d} model={model} />
    </div>
  );
}

/** Where the fraud sits when payments are ranked by score: how much of it the top few tenths hold. */
function Lift({ d, model }: { d: Dataset; model: string }) {
  const g = useMemo(() => gains(d, model), [d, model]);
  if (!g) return null;
  const W = 440;
  const H = 320;
  const pad = { l: 48, r: 14, t: 14, b: 40 };
  const x = (v: number) => pad.l + v * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - v * (H - pad.t - pad.b);
  const n = d.t.length;
  const pts = [[0, 0], ...g.deciles.map((c) => [c.cumPayments / n, c.gain])];
  const top = g.deciles[0];
  return (
    <div className="mt-20 border-t border-rule pt-14">
      <p className="max-w-3xl font-serif text-[clamp(1.4rem,2.4vw,1.9rem)] leading-snug">
        The top tenth of scores holds {pct(top.gain, 0)} of the fraud: <span className="text-stopped">{g.liftTop.toFixed(1)} times</span> what picking at random would find.
      </p>
      <figure className="mt-10 max-w-md">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Share of fraud found against share of payments, ranked by score">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--rule-soft)" />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
                {Math.round(t * 100)}%
              </text>
              <text x={x(t)} y={H - pad.b + 18} textAnchor="middle" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
                {Math.round(t * 100)}%
              </text>
            </g>
          ))}
          <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="var(--smoke)" strokeDasharray="4 5" />
          <polyline fill="none" stroke="var(--stopped)" strokeWidth={2} points={pts.map(([a, b]) => `${x(a)},${y(b)}`).join(" ")} />
          {pts.slice(1).map(([a, b], i) => (
            <circle key={i} cx={x(a)} cy={y(b)} r={3} fill="var(--bone)" />
          ))}
          <text x={W - pad.r} y={H - 6} textAnchor="end" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
            payments, riskiest first
          </text>
          <text x={pad.l + 8} y={pad.t + 14} fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
            fraud found
          </text>
        </svg>
        <figcaption className="mt-3 text-[13px] text-ash">Ten equal groups by score. The dashed line is random: ten percent of payments finds ten percent of the fraud.</figcaption>
      </figure>
    </div>
  );
}

/** A pinned policy A against the live one, B: what moved, and what it did to the money. */
function Compare({ o, snap, live, pinNow, restore, swap, clear }: { o: Outcome; snap: Snapshot | null; live: PolicySettings; pinNow: () => void; restore: (s: PolicySettings) => void; swap: () => void; clear: () => void }) {
  const m = useMoney();
  const rows = useMemo(() => (snap ? delta(snap.figures, figures(o)) : []), [snap, o]);
  const moved = useMemo(() => (snap ? changes(snap.settings, live) : []), [snap, live]);
  const same = snap !== null && rows.every((r) => r.delta === 0) && moved.length === 0;
  const fmt = (v: number, money: boolean) => (money ? m.fmt(Math.abs(v) * m.k) : Math.abs(v).toLocaleString("en"));
  const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
  const tone = (good: boolean | null, v: number) => (v === 0 || good === null ? "text-ash" : (v > 0) === good ? "text-stopped" : "text-declined");
  return (
    <div className="mt-24 border-t border-rule pt-16" id="compare">
      <p className="eyebrow">Compare</p>
      <h3 className="mt-4 max-w-[26ch] font-serif text-[clamp(1.5rem,2.8vw,2.1rem)] leading-[1.08]">{snap ? "Policy A against what is on screen now." : "Pin this policy, then change it."}</h3>
      <div className="mt-8 flex flex-wrap gap-x-8 gap-y-3 text-[15px]">
        <button className="link" onClick={pinNow}>
          {snap ? "Pin the current policy as A instead" : "Pin the current policy as A"}
        </button>
        {snap && (
          <>
            <button className="link" onClick={swap}>
              Swap A and current
            </button>
            <button className="link" onClick={() => restore(snap.settings)} disabled={same}>
              Restore A
            </button>
            <button className="link" onClick={clear}>
              Unpin
            </button>
          </>
        )}
      </div>
      {snap ? (
        <div className="mt-10 max-w-3xl">
          <p className="text-[14px] text-ash">{moved.length ? `Changed since A: ${moved.join("; ")}.` : "Nothing has changed since A was pinned."}</p>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[30rem] text-[15px]">
              <thead>
                <tr className="eyebrow text-left">
                  <th className="pb-3 font-normal"> </th>
                  <th className="pb-3 text-right font-normal">A, pinned</th>
                  <th className="pb-3 text-right font-normal">B, now</th>
                  <th className="pb-3 text-right font-normal">B minus A</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-rule-soft">
                    <td className="py-3 text-ash">{r.label}</td>
                    <td className="figure py-3 text-right text-ash">{fmt(r.a, r.money)}</td>
                    <td className="figure py-3 text-right">{fmt(r.b, r.money)}</td>
                    <td className={`figure py-3 text-right ${tone(r.goodUp, r.delta)}`}>{r.delta === 0 ? "0" : `${sign(r.delta)}${fmt(r.delta, r.money)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-6 text-[13px] text-smoke">A is a copy of the settings and the figures at the moment it was pinned, on this data. It is dropped if another file is opened or the data is cut differently, so these numbers never mix two sets of payments. Green is better for you, red worse; reviews sent have no side.</p>
        </div>
      ) : (
        <p className="mt-8 max-w-2xl text-[14px] text-smoke">A copy of the lines, costs, team, rules and results is kept on this page only, until you unpin it or open other data.</p>
      )}
    </div>
  );
}

/** What the policy gets right and wrong, in payments and money, and what a small move of the block line would change. */
function Regret({ d, model, th, costs, staffing, o, force }: { d: Dataset; model: string; th: Thresholds; costs: Costs; staffing: Staffing; o: Outcome; force?: Uint8Array }) {
  const m = useMoney();
  const r = useMemo(() => regret(d, o, costs), [d, o, costs]);
  const mg = useMemo(() => marginal(d, model, th, costs, staffing, o, force), [d, model, th, costs, staffing, o, force]);
  const prob = d.probabilities[model];
  const n = (v: number) => v.toLocaleString("en");
  const move = (s: Step | null, name: string) => {
    if (!s) return null;
    const lost = Math.abs(s.dFraudCost) < 0.005 ? null : s.dFraudCost < 0 ? `${m.fmt(-s.dFraudCost * m.k)} less lost` : `${m.fmt(s.dFraudCost * m.k)} more lost`;
    const fraud = s.dFraudStopped === 0 ? "no change in fraud stopped" : `${n(Math.abs(s.dFraudStopped))} ${s.dFraudStopped > 0 ? "more" : "fewer"} fraud stopped${lost ? ` (${lost})` : ""}`;
    const dc = Math.abs(s.dDeclineCost) < 0.005 ? null : s.dDeclineCost > 0 ? `${m.fmt(s.dDeclineCost * m.k)} more` : `${m.fmt(-s.dDeclineCost * m.k)} less`;
    const declines = s.dGenuineBlocked === 0 ? "no change in genuine declined" : `${n(Math.abs(s.dGenuineBlocked))} ${s.dGenuineBlocked > 0 ? "more" : "fewer"} genuine declined${dc ? ` (${dc})` : ""}`;
    const reviews = Math.abs(s.dReviewCost) < 0.005 ? "" : `; reviews ${s.dReviewCost > 0 ? "cost" : "save"} ${m.fmt(Math.abs(s.dReviewCost) * m.k)}`;
    const net = s.dTotal;
    return (
      <li key={name} className="leading-[1.8]">
        {name} to <span className="figure text-bone">{fmtScore(s.block, prob)}</span>: {fraud}; {declines}
        {reviews}.{" "}
        {Math.abs(net) < 0.005 * Math.max(1, o.cost.total) ? "About the same overall." : net < 0 ? <span className="text-stopped">{m.fmt(-net * m.k)} cheaper overall.</span> : <span className="text-declined">{m.fmt(net * m.k)} dearer overall.</span>}
      </li>
    );
  };
  const cell = (tone: string, title: string, big: string, note: React.ReactNode) => (
    <div className="border-t border-rule-soft py-6 pr-6">
      <p className="eyebrow">{title}</p>
      <p className={`mt-3 text-[1.5rem] leading-none ${tone}`}>{big}</p>
      <p className="mt-2 text-[14px] text-ash">{note}</p>
    </div>
  );
  return (
    <div className="mt-24 border-t border-rule pt-16" id="regret">
      <p className="eyebrow">Regret</p>
      <h3 className="mt-4 max-w-[26ch] font-serif text-[clamp(1.5rem,2.8vw,2.1rem)] leading-[1.08]">What the policy gets wrong, in money.</h3>
      <div className="mt-10 grid max-w-3xl gap-x-10 sm:grid-cols-2">
        {cell("text-stopped", "Fraud stopped", m.fmt(r.fraudStopped.saved * m.k), `${n(r.fraudStopped.payments)} payments, ${m.fmt(r.fraudStopped.amount * m.k)} of fraud`)}
        {cell("text-lost", "Fraud let through", m.fmt(r.fraudMissed.cost * m.k), `${n(r.fraudMissed.payments)} payments, ${m.fmt(r.fraudMissed.amount * m.k)} of fraud${r.fraudMissed.timedOutInReview ? `; ${n(r.fraudMissed.timedOutInReview)} of them in reviews that timed out` : ""}`)}
        {cell("text-declined", "Genuine customers stopped", m.fmt(r.genuineStopped.cost * m.k), `${n(r.genuineStopped.blocked)} declined (${m.fmt(r.genuineStopped.declineCost * m.k)}), ${n(r.genuineStopped.reviewed)} reviewed (${m.fmt(r.genuineStopped.reviewCost * m.k)})`)}
        {cell("text-bone", "Genuine customers passed", n(r.genuinePassed.payments), `${m.fmt(r.genuinePassed.amount * m.k)} of sales, no cost`)}
      </div>
      <p className="mt-4 max-w-3xl text-[13px] text-smoke">
        Fraud is valued at {costs.fraudMultiple}× its amount. Total cost is the fraud let through, {m.fmt(r.fraudMissed.cost * m.k)}, plus the genuine payments declined, {m.fmt(r.genuineStopped.declineCost * m.k)}, plus every review done, {m.fmt(r.reviewsCost * m.k)} ({n(r.reviewsDone)} reviews, on fraud and genuine alike): {m.fmt(o.cost.total * m.k)}.
      </p>
      {mg ? (
        <div className="mt-12 max-w-3xl">
          <p className="eyebrow">If the block line moved by {fmtScore(mg.delta, prob)}</p>
          <ul className="mt-4 space-y-3 text-[15px]">
            {move(mg.tighter, "Lower, blocking more,")}
            {move(mg.looser, "Higher, blocking less,")}
          </ul>
        </div>
      ) : (
        <p className="mt-10 max-w-3xl text-[14px] text-smoke">The block line is off, so there is nothing to move.</p>
      )}
    </div>
  );
}

/* ───────────── the cases the policy touched */

const FEATURE = (name: string) => (name === "log amount" ? "Amount" : name === "hour of day" ? "Time of day" : `Component ${name}`);

function Cases({ d, model, o }: { d: Dataset; model: string; o: Outcome }) {
  const m = useMoney();
  const [filter, setFilter] = useState<"all" | "fraud" | "genuine">("all");
  const [open, setOpen] = useState<number | null>(null);
  const [shown, setShown] = useState(20);
  const sc = d.score[model];
  const prob = d.probabilities[model];
  const rows = useMemo(() => {
    const list: number[] = [];
    for (let i = 0; i < d.t.length; i++) if (o.band[i] !== "approve" && (filter === "all" || (filter === "fraud") === Boolean(d.fraud[i]))) list.push(i);
    return list.sort((a, b) => sc[b] - sc[a]);
  }, [d, o, filter, sc]);
  const what = (i: number) => {
    if (o.band[i] === "block") return d.fraud[i] ? ["text-stopped", "Blocked · fraud"] : ["text-declined", "Blocked · genuine"];
    if (o.queue.expired.has(i)) return d.fraud[i] ? ["text-lost", "Timed out · fraud"] : ["text-ash", "Timed out · genuine"];
    return d.fraud[i] ? ["text-stopped", "Reviewed · fraud"] : ["text-ash", "Reviewed · genuine"];
  };
  const explainable = model === "gbdt" && d.kind === "public";
  const reviewed = useMemo(() => d.t.map((_, i) => i).filter((i) => o.band[i] === "review"), [d, o]);
  const [k, setK] = useState(20);
  const orders = useMemo(() => queueOrders(d, sc, reviewed, Math.min(k, Math.max(1, reviewed.length)), Boolean(prob)), [d, sc, reviewed, k, prob]);
  return (
    <div>
      {reviewed.length > 0 && (
        <div className="mb-14 max-w-3xl">
          <p className="text-[17px] leading-[1.8]">
            The policy sends <span className="figure">{reviewed.length.toLocaleString("en")}</span> payments to review, <span className="figure">{orders.total.toLocaleString("en")}</span> of them fraud. An analyst who can open only the first{" "}
            <Inline value={Math.min(k, reviewed.length)} min={1} max={reviewed.length} step={reviewed.length > 200 ? 10 : 1} onChange={setK} label="Cases an analyst can open" /> finds:
          </p>
          <table className="mt-6 w-full text-[15px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-3 font-normal">Open first by</th>
                <th className="pb-3 text-right font-normal">Fraud found</th>
                <th className="pb-3 text-right font-normal">Fraud money found</th>
              </tr>
            </thead>
            <tbody>
              {orders.results.map((r) => (
                <tr key={r.key} className="border-t border-rule-soft">
                  <td className="py-2.5">{ORDER_LABEL[r.key]}</td>
                  <td className="figure py-2.5 text-right">
                    {r.fraud} <span className="text-smoke">of {orders.opened}</span>
                  </td>
                  <td className="figure py-2.5 text-right">
                    {m.fmt(r.fraudMoney * m.k)}
                    {r.fraudMoney === Math.max(...orders.results.map((x) => x.fraudMoney)) && r.fraudMoney > 0 && <span className="ml-2 text-stopped">most</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-[13px] text-smoke">Measured on this file's own labels. The reviewed payments are ranked as one list; Staffing models the clock.</p>
        </div>
      )}
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[15px]" role="tablist" aria-label="Which cases">
        {(
          [
            ["all", "All"],
            ["fraud", "Fraud"],
            ["genuine", "Genuine"],
          ] as const
        ).map(([k, t]) => (
          <button
            key={k}
            role="tab"
            aria-selected={filter === k}
            onClick={() => {
              setFilter(k);
              setShown(20);
            }}
            className={`pb-1 ${filter === k ? "border-b border-bone text-bone" : "text-smoke hover:text-ash"}`}
          >
            {t}
          </button>
        ))}
        <span className="figure text-[13px] text-smoke">{rows.length.toLocaleString("en")}</span>
      </div>
      <table className="mt-6 w-full max-w-3xl text-[15px]">
        <thead>
          <tr className="eyebrow text-left">
            <th className="pb-3 font-normal">{d.id ? "Id" : "At"}</th>
            <th className="pb-3 text-right font-normal">Amount</th>
            <th className="pb-3 text-right font-normal">Score</th>
            <th className="pb-3 pl-6 font-normal">Outcome</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, shown).map((i) => {
            const [tone, text] = what(i);
            const why = explainable ? d.why[i] : undefined;
            const max = why ? Math.max(...why.map(([, v]) => Math.abs(v))) : 1;
            return [
              <tr key={i} className={`queue-row border-t border-rule-soft ${why ? "cursor-pointer" : ""}`} onClick={() => why && setOpen(open === i ? null : i)} aria-expanded={why ? open === i : undefined}>
                <td className="figure py-3 text-ash">{d.id ? d.id[i] : timeLabel(d, d.t[i])}</td>
                <td className="figure py-3 text-right">{m.fmt(d.amount[i] * m.k, 2)}</td>
                <td className="figure py-3 text-right text-ash">{prob ? pct(sc[i], sc[i] < 0.1 ? 1 : 0) : sc[i].toFixed(2)}</td>
                <td className={`py-3 pl-6 ${tone}`}>
                  {text}
                  {why && <span className="ml-2 text-smoke">{open === i ? "−" : "+"}</span>}
                </td>
              </tr>,
              open === i && why ? (
                <tr key={`${i}-why`}>
                  <td colSpan={4} className="pb-6 pt-1">
                    <ul className="max-w-xl space-y-1.5">
                      {why.map(([f, v]) => (
                        <li key={f} className="grid grid-cols-[9.5rem_1fr_4rem] items-center gap-3 text-[14px]">
                          <span className="text-ash">{FEATURE(d.features[f])}</span>
                          <span className="relative h-[3px] bg-rule-soft" aria-hidden>
                            <span className="absolute inset-y-0 left-1/2 w-px bg-rule" />
                            <span className="absolute -top-[2px] h-[7px]" style={{ left: v > 0 ? "50%" : `${50 - (Math.abs(v) / max) * 50}%`, width: `${(Math.abs(v) / max) * 50}%`, background: v > 0 ? "var(--lost)" : "var(--stopped)" }} />
                          </span>
                          <span className="figure text-right text-[13px]" style={{ color: v > 0 ? "var(--lost)" : "var(--stopped)" }}>
                            {v > 0 ? "+" : "−"}
                            {Math.abs(v).toFixed(2)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-3 text-[13px] text-smoke">TreeSHAP, log-odds. The public data names its fields only as anonymous components.</p>
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
      {shown < rows.length && (
        <button className="link mt-6 text-[15px]" onClick={() => setShown((s) => s + 40)}>
          {Math.min(40, rows.length - shown)} more
        </button>
      )}
    </div>
  );
}

/** A step-up zone between approve and review, priced on this file: only when the score is a probability. */
function StepUp({ d, model, th, rates, view }: { d: Dataset; model: string; th: Thresholds; rates: Rates | null; view: string }) {
  const prob = d.probabilities[model];
  const source = useMemo<Source | null>(() => {
    if (!prob) return null;
    const sc = d.score[model];
    return { rows: sc.map((p, i) => ({ p, amount: d.amount[i], fraud: d.fraud[i] })), currency: d.currency, lines: { review: th.review, block: th.block } };
    // The two lines are only the comparison row, so moving them above must not re-price everything.
  }, [d, model, prob]);
  return (
    <div className="mt-24 border-t border-rule pt-16" id="stepup">
      <p className="eyebrow">Step-up</p>
      <h3 className="mt-4 max-w-[26ch] font-serif text-[clamp(1.5rem,2.8vw,2.1rem)] leading-[1.08]">Ask before you decline.</h3>
      <div className="mt-10">
        {source ? (
          <RouterModule key={`${d.name}-${d.t.length}-${model}`} rates={rates} view={view} source={source} />
        ) : (
          <p className="max-w-2xl text-[15px] text-ash">A step-up zone needs a score between 0 and 1. This file's score is on another scale, so only block and review are priced.</p>
        )}
      </div>
    </div>
  );
}

/** The policy the team runs today against the one chosen below, priced the same way. */
function Baseline({ d, model, costs, staffing, o, lines, setLines, th, blocked, censor, setCensor }: { d: Dataset; model: string; costs: Costs; staffing: Staffing; o: Outcome; lines: Thresholds | null; setLines: (t: Thresholds | null) => void; th: Thresholds; blocked: number; censor: boolean; setCensor: (v: boolean) => void }) {
  const m = useMoney();
  const cur = useMemo(() => currentOf(d, lines), [d, lines]);
  const co = useMemo(() => (cur ? currentOutcome(d, model, cur, costs, staffing) : null), [d, model, cur, costs, staffing]);
  const prob = d.probabilities[model];
  const sc = d.score[model];
  const range = useMemo<[number, number]>(() => [sc.reduce((a, b) => (b < a ? b : a), Infinity), sc.reduce((a, b) => (b > a ? b : a), -Infinity)], [sc]);
  const read = cur?.kind === "column" ? cur.read : null;
  const diff = co ? co.cost.total - o.cost.total : 0;
  const same = co ? Math.abs(diff) < 0.005 * Math.max(1, co.cost.total) : false;
  return (
    <div className="mt-8 max-w-2xl text-[15px] leading-[1.7] text-ash">
      {co && cur ? (
        <p>
          Your current policy, {cur.kind === "column" ? (
            <>
              the file's own decisions ({read!.blocked.toLocaleString("en")} blocked, {read!.reviewed.toLocaleString("en")} to review)
            </>
          ) : (
            <>
              block at <ScoreInline value={cur.th.block} prob={prob} range={range} label="current block line" onChange={(v) => setLines({ block: v, review: Math.min(cur.th.review, v) })} />, review from{" "}
              <ScoreInline value={cur.th.review} prob={prob} range={range} label="current review line" onChange={(v) => setLines({ block: Math.max(cur.th.block, v), review: v })} />
            </>
          )}
          , costs <span className="figure text-bone">{m.fmt(co.cost.total * m.k)}</span>. The policy below costs <span className="figure text-bone">{m.fmt(o.cost.total * m.k)}</span>
          {same ? ": about the same." : diff > 0 ? <>: <span className="figure text-stopped">{m.fmt(diff * m.k)} less</span>.</> : <>: <span className="figure text-declined">{m.fmt(-diff * m.k)} more</span>.</>}
        </p>
      ) : (
        <p>
          <button className="link" onClick={() => setLines({ block: th.block, review: th.review })}>
            Compare with the policy you run today
          </button>
        </p>
      )}
      {(cur?.kind === "lines" || (cur?.kind === "column" && lines === null)) && (
        <p className="mt-2 text-[13px] text-smoke">
          {cur?.kind === "lines" ? (
            <>
              <button className="link" onClick={() => setLines(null)}>
                {readDecisions(d.cats.decision) || blocked > 0 ? "Use the file's own decisions instead" : "Remove"}
              </button>
            </>
          ) : (
            <>
              <button className="link" onClick={() => setLines({ block: th.block, review: th.review })}>
                Type in your lines instead
              </button>
              {read!.unread.length > 0 && <span className="ml-3">Not read as a decision: {read!.unread.join(", ")}.</span>}
            </>
          )}
        </p>
      )}
      {blocked > 0 && (
        <p className="mt-4 text-[13px] text-smoke">
          {censor ? (
            <>
              {blocked.toLocaleString("en")} payments your file blocked are left out, because a blocked payment never completes, so its fraud label is not evidence. Everything here describes the payments that went through.{" "}
              <button className="link" onClick={() => setCensor(false)}>
                Put them back
              </button>
            </>
          ) : (
            <>
              {blocked.toLocaleString("en")} payments in your file were blocked by your current policy. If fraud is recorded only for payments that went through,{" "}
              <button className="link" onClick={() => setCensor(true)}>
                leave them out
              </button>
              .
            </>
          )}
        </p>
      )}
    </div>
  );
}

/* ───────────── privacy, provable */

/** Network requests made after the visitor's file was opened, as the browser itself records them. */
function useRequestsSince(since: number | null) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const count = () => setN(performance.getEntriesByType("resource").filter((e) => e.startTime > since).length);
    count();
    const obs = new PerformanceObserver(count);
    obs.observe({ type: "resource", buffered: false });
    return () => obs.disconnect();
  }, [since]);
  return n;
}

/* ───────────── the page */

const NAV = [
  ["#overview", "Overview"],
  ["#thresholds", "Thresholds"],
  ["#staffing", "Staffing"],
  ["#segments", "Segments"],
  ["#cases", "Cases"],
  ["#rules", "Rules"],
  ["#labels", "Labels"],
  ["#disputes", "Disputes"],
  ["#calibration", "Calibration"],
  ["#models", "Models"],
  ["#drift", "Drift"],
  ["#data", "Your data"],
  ["#method", "Method"],
] as const;

/** These run on simulated traffic from the repository's generator, never on the visitor's file. */
const LAB = [
  ["#router", "Router"],
  ["#rigor", "Rigor"],
  ["#desk", "Desk"],
  ["#live", "Live"],
] as const;

function App() {
  const init = useMemo(readHash, []);
  // A case opened from a link replaces the workbench until it is closed. A link that does not decode says so and is dropped.
  const [shared, setShared] = useState<{ c: SharedCase | null } | null>(() => {
    const t = caseToken(location.hash);
    return t === null ? null : { c: decodeCase(t) };
  });
  const [pub, setPub] = useState<Dataset | null>(null);
  const [own, setOwn] = useState<{ d: Dataset; at: number; note: string | null } | null>(null);
  const [rates, setRates] = useState<Rates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState(init.view ?? "INR");
  const [model, setModel] = useState("gbdt");
  const [costs, setCosts] = useState<Costs>(init.costs ?? DEFAULT_COSTS);
  const [staffingRaw, setStaffing] = useState<Staffing>(init.staffing ?? DEFAULT_STAFFING);
  const [th, setTh] = useState<Thresholds | null>(null);
  const [ruleState, setRules] = useState<Rule[] | null>(init.rules ?? null);
  const [limits, setLimits] = useState<Limits>(init.limits ?? DEFAULT_LIMITS);
  const [mature, setMature] = useState(init.mature ?? false);
  const [route, setRoute] = useState<RouteSettings | null>(init.route ?? null);
  // The policy the team runs today, typed in; and whether to leave out what that policy blocked (its fraud was never observed).
  const [lines, setLines] = useState<Thresholds | null>(init.current ?? null);
  const [censor, setCensor] = useState(init.censor ?? false);
  // After a disputes join, the lines are re-tuned on the data shown (the mature part, if that is on).
  const [retune, setRetune] = useState(false);
  // The benchmark data is only fetched once there is a workbench to show: a shared case needs none of it.
  const wantData = shared === null;
  useEffect(() => {
    if (wantData && !pub) loadPublic().then(setPub, (e: Error) => setError(e.message));
  }, [wantData, pub]);
  useEffect(() => {
    loadRates().then(setRates, () => setRates(null));
  }, []);
  // A case link pasted into a tab that is already open.
  useEffect(() => {
    const onHash = () => {
      const t = caseToken(location.hash);
      if (t !== null) setShared({ c: decodeCase(t) });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const base = own?.d ?? pub;
  const mat = useMemo(() => (base ? maturity(base) : null), [base]);
  // With maturity on, every section judges only payments old enough for their reports to be in.
  const baseRead = useMemo(() => (base ? readDecisions(base.cats.decision) : null), [base]);
  const d = useMemo(() => {
    if (!base) return base;
    const cut = mature && mat?.ok ? matureCut(mat.m) : Infinity;
    if (censor && baseRead && baseRead.blocked > 0) return withoutBlocked(base, baseRead, cut);
    return cut === Infinity ? base : subset(base, (i) => base.t[i] <= cut);
  }, [base, mature, mat, censor, baseRead]);
  // Until a rule is written, one example shows the backtester working on whatever data is open.
  // Working hours read the clock, so they apply only where the file has real dates; the setting stays in the link.
  const staffing = useMemo<Staffing>(() => (d && d.timeKind !== "epoch" && staffingRaw.hours ? { ...staffingRaw, hours: undefined } : staffingRaw), [d, staffingRaw]);
  const rules = useMemo<Rule[]>(() => ruleState ?? (d ? [{ x: `amount >= 500 and ${scoreField(d.models[0])} >= 0.05`, a: "review", on: false }] : []), [ruleState, d]);
  // Typing in a rule that is in the policy recomputes every section, so that waits for a pause.
  const settledRules = useDeferredValue(rules);
  const force = useMemo(() => (d ? forceOf(d, settledRules) : undefined), [d, settledRules]);
  useEffect(() => {
    if (d && (!th || retune)) {
      setTh(cheapest(d, d.models.includes(model) ? model : d.models[0], costs));
      setRetune(false);
    }
  }, [d, th, model, costs, retune]);
  useEffect(() => {
    // While a shared case is open its link is the address; closing it hands the address back to the settings.
    if (shared) return;
    writeHash({ costs, staffing: staffingRaw, view, rules: ruleState ?? [], limits, mature, route, censor, current: lines });
  }, [shared, costs, staffingRaw, view, ruleState, limits, mature, route, censor, lines]);

  // A currency we can't convert to (no rates loaded, or an unknown code in a link) shows the original.
  const shown = d && !canShow(rates, view, d.currency) ? d.currency : view;
  const k = d ? rateBetween(rates, d.currency, shown) : 1;
  const money = useMemo<Money>(() => ({ view: shown, k, fmt: moneyFormat(shown) }), [shown, k]);
  const sum = useMemo(() => (d ? totals(d) : null), [d]);
  // On a very large file the sections below the fold build as they are scrolled to, not all at once on load.
  const big = !!d && isBig(d.t.length);
  const o = useMemo(() => (d && th ? evaluate(d, model, th, costs, staffing, force) : null), [d, th, model, costs, staffing, force]);
  const requests = useRequestsSince(own?.at ?? null);
  const live = d ? settledRules.filter((r) => r.on && compiles(d, r.x)).length : 0;

  const [copied, setCopied] = useState<"copied" | "saved" | null>(null);
  // A pinned policy to compare against. It belongs to the data it was pinned on and is dropped when that changes.
  const [snap, setSnap] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (snap && !valid(snap, d)) setSnap(null);
  }, [snap, d]);
  const copySummary = async () => {
    if (!d || !th || !o) return;
    const cur = currentOf(d, lines);
    const text = summaryReport({
      d,
      model,
      th,
      costs,
      staffing,
      rules: settledRules,
      o,
      current: cur ? { label: cur.kind === "column" ? "The file's own decisions" : "Your current lines", outcome: currentOutcome(d, model, cur, costs, staffing) } : null,
      mature,
      leftOutBlocked: censor && baseRead && baseRead.blocked > 0 ? baseRead.blocked : null,
      drift: driftOf(d, model, th, costs, staffing, force),
      stability: stabilityOf(d, model),
      at: new Date(),
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopied("copied");
    } catch {
      // Clipboard access can be refused; the same text downloads instead.
      const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `fraudlens-summary-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCopied("saved");
    }
    setTimeout(() => setCopied(null), 2500);
  };

  const saveMemo = () => {
    if (!d || !o) return;
    const html = memoHtml({ d, o, r: regret(d, o, costs), costs, staffing, monitor: monitorOf(d, o, { cnpValues: null }), view: shown, k, fmt: money.fmt, rate: rates ? { source: rates.source, date: rates.date } : null, at: new Date() });
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `fraudlens-risk-memo-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Set when new data has been opened; the page then goes to the overview once that data is on screen.
  const [arrive, setArrive] = useState(0);
  useLayoutEffect(() => {
    if (!arrive) return;
    // A glide up the page would pass every section on a very large file and build them all on the way; a jump does not.
    document.getElementById("overview")?.scrollIntoView({ behavior: d && isBig(d.t.length) ? "auto" : "smooth" });
  }, [arrive]); // d is read for its size at that moment; a change of d alone must not scroll the page
  const switchData = (next: Dataset | null, note: string | null = null) => {
    const target = next ?? pub!;
    const c = { ...costs, reviewCost: costs.reviewCost * rateBetween(rates, d?.currency ?? "EUR", target.currency) };
    setCosts(c);
    setModel(target.models[0]);
    setTh(cheapest(target, target.models[0], c));
    setOwn(next ? { d: next, at: performance.now(), note } : null);
    setView(target.currency);
    setMature(false);
    setCensor(false);
    setLines(null);
    setArrive(performance.now());
  };

  // Disputes joined onto the open file: same file, same privacy clock, new labels.
  const joinData = (next: Dataset, note: string) => {
    setOwn((prev) => (prev ? { ...prev, d: next, note } : prev));
    setRetune(true);
  };

  if (shared)
    return shared.c ? (
      <SharedCasePage
        c={shared.c}
        rates={rates}
        onClose={() => {
          history.replaceState(null, "", location.pathname + location.search);
          setShared(null);
        }}
      />
    ) : (
      <div role="alert" className="mx-auto max-w-xl px-6 py-32">
        <p className="font-serif text-[2rem] leading-tight">This case link is damaged.</p>
        <p className="mt-4 text-ash">It may have been cut short when it was copied. Ask for the link again.</p>
        <button
          className="link mt-8"
          onClick={() => {
            history.replaceState(null, "", location.pathname + location.search);
            setShared(null);
          }}
        >
          Open FraudLens
        </button>
      </div>
    );
  if (error)
    return (
      <div role="alert" className="mx-auto max-w-xl px-6 py-32">
        <p className="text-ash">{error}</p>
        <button type="button" className="mt-6 border-b border-rule text-bone hover:border-bone" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  if (!d || !sum || !o || !th) return <Skeleton />;

  const saved = o.baseline - o.cost.total;
  const span = sum.spanHours >= 48 ? `${(sum.spanHours / 24).toFixed(1)} days` : `${sum.spanHours.toFixed(1)} hours`;

  return (
    <MoneyCtx.Provider value={money}>
      <header className="sticky top-0 z-30 border-b border-rule-soft bg-[color-mix(in_oklab,var(--ground)_92%,transparent)] backdrop-blur">
        <div className="mx-auto flex max-w-[72rem] flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3 sm:px-10">
          <a href="#overview" className="font-serif text-[1.45rem] leading-none tracking-[-0.01em]">
            FraudLens
          </a>
          <span className="text-[14px] text-smoke">
            {d.kind === "own" ? d.name : "Public card data"} · {sum.payments.toLocaleString("en")} payments · {span}
          </span>
          {d.kind === "own" && <span className={`text-[13px] ${requests ? "text-lost" : "text-stopped"}`}>{requests.toLocaleString("en")} network requests since opening</span>}
          <span className="ml-auto flex flex-wrap items-center gap-x-6 gap-y-1 text-[14px] text-smoke">
            {d.models.length > 1 && (
              <label>
                Model{" "}
                <select
                  className="inline-select text-bone"
                  value={model}
                  aria-label="Model"
                  onChange={(e) => {
                    setModel(e.target.value);
                    setTh(cheapest(d, e.target.value, costs));
                  }}
                >
                  {d.models.map((id) => (
                    <option key={id} value={id}>
                      {d.modelNames[id]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Currency{" "}
              <select className="inline-select text-bone" value={shown} onChange={(e) => setView(e.target.value)} aria-label="Currency">
                {currencyList(rates, d.currency).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </span>
        </div>
      </header>

      <div className="mx-auto grid max-w-[72rem] gap-x-16 px-6 sm:px-10 lg:grid-cols-[8rem_1fr]">
        <nav className="sticky top-24 hidden h-fit space-y-2 pt-24 text-[14px] text-smoke lg:block" aria-label="Sections">
          {NAV.filter(([h]) => h !== "#models" || d.models.length > 1).map(([h, t]) => (
            <a key={h} href={h} className="block hover:text-bone">
              {t}
            </a>
          ))}
          <p className="eyebrow pt-6">Lab, simulated</p>
          {LAB.map(([h, t]) => (
            <a key={h} href={h} className="block hover:text-bone">
              {t}
            </a>
          ))}
        </nav>

        <main className="min-w-0">
          <section id="overview" className="arrive scroll-mt-20 pb-20 pt-20 md:pt-28">
            <p className="eyebrow">
              {d.kind === "public" ? "ULB / Worldline · real card payments · test window" : `Your file · ${d.currency}`}
              {mature && mat?.ok && ` · payments older than ${mat.m.matureAfter} days`}
              {live > 0 && ` · ${live} ${live === 1 ? "rule" : "rules"} in the policy`}
            </p>
            <h1 className="mt-6 max-w-[20ch] font-serif text-[clamp(2.2rem,5vw,4.2rem)] leading-[1.06] tracking-[-0.015em]">
              Stops <Amount v={o.fraud.stoppedAmt} className="text-stopped" serif /> of <Amount v={sum.fraudAmt} serif /> fraud. Saves <Amount v={saved} serif /> against no screening.
            </h1>
            {own?.note && <p className="mt-4 text-[14px] text-smoke">{own.note}</p>}
            <Baseline d={d} model={model} costs={costs} staffing={staffing} o={o} lines={lines} setLines={setLines} th={th} blocked={baseRead?.blocked ?? 0} censor={censor} setCensor={(v) => { setCensor(v); setRetune(true); }} />
            {shown !== d.currency && rates && (
              <p className="mt-4 text-[14px] text-smoke">
                Converted from {d.currency} at the ECB rate of {rates.date}.
              </p>
            )}
            <dl className="mt-16 grid gap-y-10 border-t border-rule pt-10 sm:grid-cols-4 sm:gap-x-10">
              <Stat label="Fraud lost" tone="text-lost" note={`${o.fraud.lost.toLocaleString("en")} payments`}>
                <Amount v={o.fraud.lostAmt} />
              </Stat>
              <Stat label="Genuine declined" tone="text-declined" note={<Amount v={o.genuine.blockedAmt} />}>
                <Count v={o.genuine.blocked} />
              </Stat>
              <Stat label="Reviews" note={`${o.counts.expired.toLocaleString("en")} timed out`}>
                <Count v={o.counts.reviewed} />
              </Stat>
              <Stat label="Total cost" note="fraud, reviews, declines">
                <Amount v={o.cost.total} />
              </Stat>
            </dl>
            <div className="mt-16">
              <PaymentsChart d={d} o={o} />
            </div>
            <button
              className="link mt-10 text-[15px]"
              onClick={() => {
                const text = decisionRecord({ d, model, th, costs, staffing, rules: settledRules, o, mature, link: location.href, at: new Date() });
                const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
                const a = document.createElement("a");
                a.href = url;
                a.download = `fraudlens-decision-${new Date().toISOString().slice(0, 10)}.txt`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download the decision record
            </button>
            <button
              className="link ml-8 mt-10 text-[15px]"
              onClick={() => {
                const data = policyExport({ d, model, th, costs, staffing, rules: settledRules, o, mature, at: new Date() });
                const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
                const a = document.createElement("a");
                a.href = url;
                a.download = `fraudlens-policy-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download the policy as JSON
            </button>
            <button
              className="link ml-8 mt-10 text-[15px]"
              onClick={() => {
                const url = URL.createObjectURL(new Blob([annotatedCsv(d, model, th, o)], { type: "text/csv" }));
                const a = document.createElement("a");
                a.href = url;
                a.download = `fraudlens-payments-${new Date().toISOString().slice(0, 10)}.csv`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download every payment with its action (CSV)
            </button>
            <button className="link ml-8 mt-10 text-[15px]" onClick={() => void copySummary()}>
              {copied === "copied" ? "Copied" : copied === "saved" ? "Saved as a file" : "Copy the audit summary (Markdown)"}
            </button>
            <button className="link ml-8 mt-10 text-[15px]" onClick={saveMemo}>
              Save the one-page risk memo (HTML)
            </button>
          </section>

          <Section id="thresholds" kicker="Thresholds" title="Where to draw the lines.">
            <ThresholdsModule d={d} model={model} th={th} setTh={setTh} costs={costs} setCosts={setCosts} staffing={staffing} o={o} force={force} />
            <Regret d={d} model={model} th={th} costs={costs} staffing={staffing} o={o} force={force} />
            <Compare
              o={o}
              snap={valid(snap, d) ? snap : null}
              live={{ model, th, costs, staffing: staffingRaw, rules: ruleState, route }}
              pinNow={() => setSnap(pin(d, { model, th, costs, staffing: staffingRaw, rules: ruleState, route }, o))}
              restore={(s: PolicySettings) => {
                setModel(s.model);
                setTh({ ...s.th });
                setCosts({ ...s.costs });
                setStaffing({ ...s.staffing });
                setRules(s.rules ? structuredClone(s.rules) : null);
                setRoute(s.route ? structuredClone(s.route) : null);
              }}
              swap={() => {
                if (!snap) return;
                const here: PolicySettings = { model, th, costs, staffing: staffingRaw, rules: ruleState, route };
                const there = snap.settings;
                // The current state becomes A, measured now on the same data; the old A becomes the live policy.
                setSnap(pin(d, here, o));
                setModel(there.model);
                setTh({ ...there.th });
                setCosts({ ...there.costs });
                setStaffing({ ...there.staffing });
                setRules(there.rules ? structuredClone(there.rules) : null);
                setRoute(there.route ? structuredClone(there.route) : null);
              }}
              clear={() => setSnap(null)}
            />
            <StepUp d={d} model={model} th={th} rates={rates} view={shown} />
          </Section>

          <Section id="staffing" kicker="Staffing" title="Can the team keep up?" lazy={big} scope={d}>
            <StaffingModule d={d} model={model} th={th} costs={costs} staffing={staffing} setStaffing={setStaffing} o={o} force={force} />
          </Section>

          <Section id="segments" kicker="Segments" title="Where the fraud is." lazy={big} scope={d}>
            <SegmentsModule d={d} o={o} model={model} costs={costs} hours={staffing.hours} />
          </Section>

          <Section id="cases" kicker="Cases" title="Everything the policy touched." lazy={big} scope={d}>
            <Cases d={d} model={model} o={o} />
          </Section>

          <Section id="rules" kicker="Rules" title="Test a rule on history first." lazy={big} scope={d}>
            <RulesModule d={d} model={model} th={th} costs={costs} staffing={staffing} rules={rules} setRules={setRules} />
          </Section>

          <Section id="labels" kicker="Labels" title="Recent fraud isn't reported yet." lazy={big} scope={d}>
            <MaturityModule base={base!} st={mat!} mature={mature} setMature={setMature} onJoin={joinData} />
          </Section>

          <Section id="disputes" kicker="Disputes" title="Against the card networks' limits." lazy={big} scope={d}>
            <MonitorModule key={`${d.name}:${d.kind}`} d={d} o={o} limits={limits} setLimits={setLimits} />
          </Section>

          <Section id="calibration" kicker="Calibration" title="Does the score mean what it says?" lazy={big} scope={d}>
            <CalibrationModule d={d} model={model} />
          </Section>

          <Section id="drift" kicker="Drift" title="Has anything moved?" lazy={big} scope={d}>
            <DriftModule d={d} model={model} th={th} costs={costs} staffing={staffing} force={force} />
          </Section>

          {d.models.length > 1 && (
            <Section id="models" kicker="Models" title="Champion and challenger." lazy={big} scope={d}>
              <CompareModule
                d={d}
                costs={costs}
                staffing={staffing}
                force={force}
                model={model}
                setModel={(m) => {
                  setModel(m);
                  setTh(cheapest(d, m, costs));
                }}
              />
            </Section>
          )}

          <Section id="data" kicker="Your data" title="Run it on your own transactions.">
            <Import current={d} rates={rates} onLoad={(next, note) => switchData(next, note)} onReset={() => switchData(null)} />
          </Section>

          <Section id="method" kicker="Method" title="How it's calculated.">
            <div className="grid gap-12 md:grid-cols-2 md:gap-16">
              <ul className="prose-note space-y-4 text-[15px]">
                <li>Block at or above the block line. Review between the lines. Approve below.</li>
                <li>Reviews queue as they arrive. Each analyst takes one at a time. A review not started before the timeout is approved.</li>
                <li>A reviewed fraud is stopped. A declined genuine payment costs the decline share of its amount.</li>
                <li>Cheapest: the lowest total cost over every pair of lines, with every review done. The capacity version caps reviews at what the team can handle. Found on the score alone; rules in the policy apply on top.</li>
                <li>A rule's effect: the whole policy run with and without it, queue included. Block rules win over review rules; neither lowers what the score decided.</li>
                <li>
                  Public data: {bench.dataset.rows.toLocaleString("en")} card payments, September 2013, {bench.dataset.licence}. Split by time; no model saw the last 20%, shown here. Calibration error {bench.calibration.eceAfter.toFixed(4)}.
                </li>
                {rates && (
                  <li>
                    Currency: {rates.source}, {rates.date}.
                  </li>
                )}
              </ul>
              <table className="w-full self-start text-[15px]">
                <thead>
                  <tr className="eyebrow text-left">
                    <th className="pb-3 font-normal">Public benchmark</th>
                    <th className="pb-3 text-right font-normal">PR-AUC</th>
                    <th className="pb-3 text-right font-normal">95% interval</th>
                  </tr>
                </thead>
                <tbody>
                  {bench.results.map((x) => (
                    <tr key={x.model} className="border-t border-rule-soft">
                      <td className="py-3 text-ash">{x.model.replace(" (FraudLens)", "")}</td>
                      <td className="figure py-3 text-right">{x.prAuc.toFixed(3)}</td>
                      <td className="figure py-3 text-right text-smoke">
                        {x.prAucCi[0].toFixed(3)}–{x.prAucCi[1].toFixed(3)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <div className="border-t border-rule pt-16" id="lab">
            <p className="eyebrow">Lab, simulated</p>
            <p className="mt-3 max-w-xl text-[15px] text-ash">The four sections below run on simulated rupee payments from the repository's generator. Your file is not used here.</p>
          </div>

          <Section id="router" kicker="Router" title="Four zones, one policy.">
            <RouterModule rates={rates} view={shown} route={route} setRoute={setRoute} />
          </Section>

          <Section id="rigor" kicker="Rigor" title="Would the number hold up?">
            <RigorModule />
          </Section>

          <Section id="desk" kicker="Desk" title="What an analyst does next.">
            <DeskModule rates={rates} view={shown} route={route} />
          </Section>

          <Section id="live" kicker="Live" title="Score a stream, payment by payment.">
            <LiveModule rates={rates} view={shown} />
          </Section>

          <footer className="border-t border-rule py-12 text-[13px] text-smoke">Payment data © ULB Machine Learning Group and Worldline (<a className="underline underline-offset-4 hover:text-ash" href={bench.dataset.home} rel="noreferrer">publisher</a>, <a className="underline underline-offset-4 hover:text-ash" href={bench.dataset.source} rel="noreferrer">file used</a>), {bench.dataset.licence}; derived data here under the same licence. Rates: European Central Bank. Code: MIT.</footer>
        </main>
      </div>
    </MoneyCtx.Provider>
  );
}

// The model is small. Fetching it now means a section that waits to scroll into view never makes a request after a file is opened.
void loadModel().catch(() => undefined);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/** The page's own outline while the data loads: header, headline figures, the payments plot. */
function Skeleton() {
  const bar = "animate-pulse rounded-sm bg-rule-soft";
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="border-b border-rule-soft">
        <div className="mx-auto flex max-w-[72rem] items-center gap-8 px-6 py-4 sm:px-10">
          <div className={bar + " h-6 w-28"} />
          <div className={bar + " h-4 w-56"} />
        </div>
      </div>
      <div className="mx-auto max-w-[72rem] px-6 pt-20 sm:px-10">
        <div className={bar + " h-10 w-3/4 max-w-xl"} />
        <div className="mt-12 grid grid-cols-2 gap-8 sm:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i}>
              <div className={bar + " h-3 w-20"} />
              <div className={bar + " mt-3 h-8 w-24"} />
            </div>
          ))}
        </div>
        <div className={bar + " mt-14 h-72 w-full"} />
      </div>
    </div>
  );
}
