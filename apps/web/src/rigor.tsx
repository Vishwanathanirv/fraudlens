import { driftReport, type Reference } from "@fraudlens/core";
import { useEffect, useMemo, useState } from "react";
import type { BrowserModel } from "./engine/gbdtScorer";
import type { StreamEvent } from "./engine/stream";
import { pct } from "./ui";

type Result = { id: string; label: string; trainRows: number; trueFraud: number; knownFraud: number; testRows: number; testFraud: number; rocAuc: number; prAuc: number; prAucLow: number; prAucHigh: number; recallAt1PctFpr: number };
type Audit = {
  synthetic: boolean;
  source: string;
  assumption: { reportDelayMeanDays: number; note: string };
  setup: { seed: number; days: number; warmDays: number; trainDay: number; testDays: [number, number]; negativeSampleRate: number; bootstraps: number };
  results: Result[];
};

let pending: Promise<Audit> | null = null;
const loadAudit = () =>
  (pending ??= fetch("/models/audit_v1.json")
    .then((r) => {
      if (!r.ok) throw new Error(`The audit didn't load (HTTP ${r.status}).`);
      return r.json() as Promise<Audit>;
    })
    .catch((e: Error) => {
      pending = null;
      throw e;
    }));

/** The same trees judged under different rules about what the past is allowed to show. */
export function RigorModule() {
  const [a, setA] = useState<Audit | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadAudit().then(setA, (e: Error) => setError(e.message));
  }, []);
  if (error) return <p className="text-lost">{error}</p>;
  if (!a) return <p className="text-smoke">Loading the audit.</p>;
  const random = a.results.find((r) => r.id === "random")!;
  const honest = a.results.find((r) => r.id === "oot-q14")!;
  const noQ = a.results.find((r) => r.id === "oot-q0")!;
  const oracle = a.results.find((r) => r.id === "oot-oracle")!;
  const overlap = random.prAucLow <= honest.prAucHigh && honest.prAucLow <= random.prAucHigh;
  const verdict = random.prAuc > honest.prAucHigh ? "The random split flatters the model." : overlap ? "The intervals overlap: here the random split does not flatter the model, and the delay costs little." : "The random split reads lower than the honest figure.";
  return (
    <div>
      <p className="max-w-2xl text-[17px] leading-[1.8]">
        Random split reads <span className="figure">{random.prAuc.toFixed(3)}</span>. Out of time, with the labels that exist on the day of training and a 14-day quarantine: <span className="figure">{honest.prAuc.toFixed(3)}</span>. Without the quarantine:{" "}
        <span className="figure">{noQ.prAuc.toFixed(3)}</span>. With every label known: <span className="figure">{oracle.prAuc.toFixed(3)}</span>. {verdict}
      </p>
      <div className="mt-10 overflow-x-auto">
        <table className="w-full min-w-[40rem] text-[15px]">
          <thead>
            <tr className="eyebrow text-left">
              <th className="pb-3 font-normal">Protocol</th>
              <th className="pb-3 font-normal">PR-AUC, 95% interval</th>
              <th className="pb-3 text-right font-normal">ROC-AUC</th>
              <th className="pb-3 text-right font-normal">Fraud caught at 1% false alarms</th>
              <th className="pb-3 text-right font-normal">Fraud labels known</th>
            </tr>
          </thead>
          <tbody>
            {a.results.map((r) => (
              <tr key={r.id} className={`border-t border-rule-soft ${r.id === "oot-q14" ? "text-bone" : "text-ash"}`}>
                <td className="py-3 pr-4">{r.label}</td>
                <td className="py-3 pr-4">
                  <span className="figure">{r.prAuc.toFixed(3)}</span> <span className="figure text-[13px] text-smoke">{r.prAucLow.toFixed(3)} to {r.prAucHigh.toFixed(3)}</span>
                  <span className="relative mt-2 block h-[3px] bg-rule-soft" aria-hidden>
                    <span className="absolute inset-y-0 left-0" style={{ width: `${r.prAuc * 100}%`, background: r.id === "random" ? "var(--declined)" : "var(--stopped)" }} />
                    <span className="absolute -top-[2px] h-[7px] w-px bg-bone" style={{ left: `${r.prAucLow * 100}%` }} />
                    <span className="absolute -top-[2px] h-[7px] w-px bg-bone" style={{ left: `${r.prAucHigh * 100}%` }} />
                  </span>
                </td>
                <td className="figure py-3 text-right">{r.rocAuc.toFixed(3)}</td>
                <td className="figure py-3 text-right">{pct(r.recallAt1PctFpr, 1)}</td>
                <td className="figure py-3 text-right">
                  {r.knownFraud.toLocaleString("en")} <span className="text-smoke">of {r.trueFraud.toLocaleString("en")}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-8 max-w-2xl text-[13px] leading-relaxed text-smoke">
        Simulated INR card traffic, {a.setup.days} days. Trained on day {a.setup.trainDay}, scored on days {a.setup.testDays[0]} to {a.setup.testDays[1]} (a 14-day gap, the time a model takes to ship); the random split scores a random 15% of all days. Fraud is reported after a delay averaging {a.assumption.reportDelayMeanDays} days: an
        assumption, since the generator records no report dates. "As known" treats fraud not yet reported as genuine, as a training job would. Intervals are {a.setup.bootstraps} bootstrap resamples of the test payments. One simulated history, one seed.
      </p>
    </div>
  );
}

const BAR_MAX = 0.4;

/** Population stability index of the live window against what the model trained on. */
export function DriftGauges({ events, model, historyDays }: { events: StreamEvent[]; model: BrowserModel; historyDays: number }) {
  const rows = useMemo(() => {
    const window = events.slice(0, 500).map((e) => e.x);
    return driftReport(model.reference as Record<string, Reference>, model.features, window, historyDays);
  }, [events, model, historyDays]);
  if (events.length < 200) {
    return (
      <div className="mt-10">
        <p className="eyebrow">Drift</p>
        <p className="mt-3 text-[14px] text-smoke">Needs 200 payments: {events.length} so far.</p>
      </div>
    );
  }
  const top = rows.slice(0, 6);
  return (
    <div className="mt-10">
      <p className="eyebrow">Drift, last {Math.min(500, events.length)} payments against training</p>
      <ul className="mt-3 max-w-xl space-y-2">
        {top.map((r) => {
          const v = r.psi ?? 0;
          const tone = r.level === "expected" ? "var(--smoke)" : v >= 0.25 ? "var(--lost)" : v >= 0.1 ? "var(--declined)" : "var(--stopped)";
          return (
            <li key={r.feature} className="grid grid-cols-[minmax(0,12rem)_1fr_3.5rem] items-center gap-3 text-[14px]" title={r.why}>
              <span className="truncate text-ash">{model.labels[r.feature] ?? r.feature}</span>
              <span className="relative h-[3px] bg-rule-soft" aria-hidden>
                <span className="absolute inset-y-0 left-0" style={{ width: `${Math.min(1, v / BAR_MAX) * 100}%`, background: tone }} />
                <span className="absolute -top-[2px] h-[7px] w-px bg-rule" style={{ left: `${(0.1 / BAR_MAX) * 100}%` }} />
                <span className="absolute -top-[2px] h-[7px] w-px bg-rule" style={{ left: `${(0.25 / BAR_MAX) * 100}%` }} />
              </span>
              <span className="figure text-right text-[13px]" style={{ color: tone }}>
                {r.psi === null ? "n/a" : v.toFixed(2)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 max-w-xl text-[13px] text-smoke">
        Population stability index: under 0.10 steady, 0.10 to 0.25 moving, over 0.25 shifted. Grey rows follow the clock or the short history here, and are expected.
      </p>
    </div>
  );
}
