import { useEffect, useMemo, useState } from "react";
import { byEffect, explain, loadModel, score, timeBatches, type BrowserModel, type Explanation } from "./engine/gbdtScorer";
import { moneyFormat, rateBetween, type Rates } from "./engine/money";
import type { Ring } from "@fraudlens/core";
import { buildStream, clock, type Stream, type StreamEvent } from "./engine/stream";
import { AttackReport, ChaosBar, Evasions, Incidents, SpikeStrip } from "./chaos";
import { DriftGauges } from "./rigor";
import { Inline, MoneyCtx, pct, useMoney, useNear, type Money } from "./ui";

const KEEP = 1500;
const ZONE: Record<StreamEvent["res"]["zone"], [string, string]> = {
  approve: ["text-ash", "Approve"],
  review: ["text-declined", "Review"],
  block: ["text-lost", "Block"],
};

type Timing = { score: { median: number; worst: number }; shap: { median: number; worst: number } };

/** Payments scored one by one in the browser: cascade, exact TreeSHAP, retries that change nothing. */
export function LiveModule({ rates, view }: { rates: Rates | null; view: string }) {
  const [model, setModel] = useState<BrowserModel | null>(null);
  const [stream, setStream] = useState<Stream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [rate, setRate] = useState(8);
  const [only, setOnly] = useState<"all" | "flagged">("flagged");
  const [pick, setPick] = useState<StreamEvent | null>(null);
  const [counts, setCounts] = useState({ n: 0, gate: 0 });
  const [timing, setTiming] = useState<Timing | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const [rings, setRings] = useState<Ring[]>([]);
  const [injected, setInjected] = useState<string | null>(null);
  const [, bump] = useState(0);

  const [wait, near] = useNear<HTMLDivElement>();
  useEffect(() => {
    if (!near) return;
    let alive = true;
    loadModel()
      .then((m) => {
        if (!alive) return;
        setModel(m);
        // Building a week of history takes a moment: let the page paint first.
        setTimeout(() => {
          if (!alive) return;
          const s = buildStream(m);
          const sample = s.sample();
          const t = {
            score: timeBatches(() => {
              for (let i = 0; i < 100; i++) score(m, sample[i % sample.length].x, sample[i % sample.length].amount);
            }),
            shap: timeBatches(() => {
              for (let i = 0; i < 10; i++) explain(m, sample[i].x, sample[i].tx);
            }, 12),
          };
          setTiming({ score: { median: t.score.median / 100, worst: t.score.worst / 100 }, shap: { median: t.shap.median / 10, worst: t.shap.worst / 10 } });
          setStream(s);
        }, 30);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [near]);

  useEffect(() => {
    if (!running || !stream) return;
    const id = setInterval(() => {
      const batch: StreamEvent[] = [];
      for (let i = 0; i < Math.max(1, Math.round(rate / 4)); i++) {
        const e = stream.next();
        if (!e) {
          setRunning(false);
          break;
        }
        batch.push(e);
      }
      if (!batch.length) return;
      setCounts((c) => ({ n: c.n + batch.length, gate: c.gate + batch.filter((e) => e.res.stage === "gate").length }));
      setEvents((prev) => [...batch.reverse(), ...prev].slice(0, KEEP));
      setRings(stream.rings().slice(0, 3));
    }, 250);
    return () => clearInterval(id);
  }, [running, stream, rate]);

  const shown = useMemo(() => (only === "flagged" ? events.filter((e) => e.res.zone !== "approve") : events), [events, only]);
  const current = pick ?? shown[0] ?? null;
  const k = rateBetween(rates, "INR", view);
  const money = useMemo<Money>(() => ({ view, k, fmt: moneyFormat(view) }), [view, k]);

  if (error) return <p className="text-lost">{error}</p>;
  if (!model || !stream)
    return (
      <div ref={wait}>
        <p className="text-smoke">{near ? "Loading the model and a week of card history." : "Loads when it scrolls into view."}</p>
      </div>
    );
  const s = model.stats;
  return (
    <MoneyCtx.Provider value={money}>
      <div className="grid gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[15px]">
            <button className="link" onClick={() => setRunning((r) => !r)}>
              {running ? "Pause" : events.length ? "Resume" : "Start the stream"}
            </button>
            <span className="text-ash">
              <Inline value={rate} min={2} max={40} step={2} onChange={setRate} label="payments per second" /> per second
            </span>
            <span role="tablist" aria-label="Which payments" className="flex gap-4">
              {(
                [
                  ["flagged", "Flagged"],
                  ["all", "All"],
                ] as const
              ).map(([v, t]) => (
                <button key={v} role="tab" aria-selected={only === v} onClick={() => setOnly(v)} className={`pb-1 ${only === v ? "border-b border-bone text-bone" : "text-smoke hover:text-ash"}`}>
                  {t}
                </button>
              ))}
            </span>
          </div>
          <div className="mt-6 text-[15px]">
            <button
              className="link"
              onClick={() => {
                setRate(24);
                const r = stream.inject("card_testing");
                setInjected(`${r.count} payments added`);
                setRunning(true);
              }}
            >
              Play a card-testing surge
            </button>
          </div>
          {timing && <SpikeStrip events={events} scoreMicros={timing.score.median} />}
          <ChaosBar
            last={injected}
            onInject={(k) => {
              const r = stream.inject(k);
              setInjected(`${r.count} payments added`);
              setRunning(true);
            }}
          />
          <table className="mt-6 w-full text-[15px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-3 font-normal">At</th>
                <th className="pb-3 font-normal">Card</th>
                <th className="pb-3 text-right font-normal">Amount</th>
                <th className="pb-3 text-right font-normal">Risk</th>
                <th className="pb-3 pl-6 font-normal">Decision</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 14).map((e) => {
                const [tone, text] = ZONE[e.res.zone];
                return (
                  <tr key={e.tx.id} className={`queue-row cursor-pointer border-t border-rule-soft ${current?.tx.id === e.tx.id ? "bg-ground-2" : ""}`} onClick={() => setPick(e)} aria-selected={current?.tx.id === e.tx.id}>
                    <td className="figure py-2.5 text-ash">{clock(e.tx.ts)}</td>
                    <td className="figure py-2.5 text-ash">{e.tx.cardId.replace("card_", "")}</td>
                    <td className="figure py-2.5 text-right">{money.fmt(e.tx.amount * k, 2)}</td>
                    <td className="figure py-2.5 text-right text-ash">{pct(e.res.p, e.res.p < 0.1 ? 1 : 0)}</td>
                    <td className={`py-2.5 pl-6 ${tone}`}>{text}</td>
                  </tr>
                );
              })}
              {!shown.length && (
                <tr>
                  <td colSpan={5} className="border-t border-rule-soft py-6 text-smoke">
                    {events.length ? "Nothing flagged yet." : "No payments yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="figure mt-6 text-[13px] text-smoke">
            {counts.n.toLocaleString("en")} scored · {counts.n ? pct(counts.gate / counts.n, 0) : "0%"} cleared by the first {s.gate.trees} trees · {stream.duplicates()} retries ignored
          </p>
          {rings.length > 0 && (
            <div className="mt-10">
              <p className="eyebrow">Rings, last six hours</p>
              <ul className="mt-3 space-y-2 text-[15px]">
                {rings.map((r) => (
                  <li key={r.id} className="figure text-[14px] text-ash">
                    <span className={r.risk >= 0.5 ? "text-lost" : "text-declined"}>{pct(r.risk, 0)}</span> · {r.cards} cards on {r.devices.length === 1 ? "one device" : `${r.devices.length} devices`} · {r.transactions} payments · {pct(r.flaggedShare, 0)} flagged
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div>
          {current ? (
            <Detail
              key={current.tx.id}
              model={model}
              stream={stream}
              e={current}
              why={current.why ?? stream.explainEvent(current)}
              retry={retry === current.tx.id}
              onPin={() => setPick(current)}
              onRetry={() => {
                setPick(current);
                stream.resend(current.tx.id);
                setRetry(current.tx.id);
                bump((n) => n + 1);
              }}
            />
          ) : (
            <p className="text-smoke">Start the stream, then pick a payment.</p>
          )}
        </div>
      </div>

      <div className="max-w-3xl">
        <AttackReport events={events} />
        <Incidents events={events} model={model} stream={stream} />
        <DriftGauges events={events} model={model} historyDays={8} />
      </div>

      <dl className="mt-16 grid gap-x-12 gap-y-8 border-t border-rule pt-10 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Model">
          {s.trees.kept} of {s.trees.full} trees
          <Note>
            {(s.bytes.raw / 1024).toFixed(0)} KB, {(s.bytes.gzip / 1024).toFixed(0)} KB compressed
          </Note>
        </Fact>
        <Fact label="Held-out PR-AUC">
          {s.test.kept.prAuc.toFixed(3)}
          <Note>
            full model {s.test.full.prAuc.toFixed(3)} · fresh seed {s.fresh.prAuc.toFixed(3)}
          </Note>
        </Fact>
        <Fact label="Gate misses">
          {pct(Math.max(s.gate.test.missed, s.gate.fresh.missed, s.gate.fresh2.missed), 2)} of fraud money, worst of three
          <Note>
            test {pct(s.gate.test.missed, 2)}, two fresh seeds {pct(s.gate.fresh.missed, 2)} and {pct(s.gate.fresh2.missed, 2)}; bound 0.10%. The amount cap was chosen on the first fresh seed, the second was not looked at until then. Clears {pct(s.gate.fresh.skipRate, 0)}. Payments of {moneyFormatInr(s.gate.amountCap)} or more always go to the full model
          </Note>
        </Fact>
        <Fact label="Speed here">
          {timing ? `${timing.score.median.toFixed(1)} µs` : "…"} a score
          <Note>{timing ? `${timing.shap.median.toFixed(0)} µs with TreeSHAP; slowest batch ${timing.shap.worst.toFixed(0)} µs` : "measuring"}</Note>
        </Fact>
      </dl>
      <p className="mt-8 max-w-2xl text-[13px] text-smoke">
        Simulated card traffic in rupees, made by this repository's generator. Not real payments. Scores are from trees trained on the same generator; the held-out figures use days the model never saw.
      </p>
    </MoneyCtx.Provider>
  );
}

const moneyFormatInr = (v: number) => moneyFormat("INR")(v);

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-3 text-[1.25rem] leading-snug">{children}</dd>
    </div>
  );
}
const Note = ({ children }: { children: React.ReactNode }) => <span className="mt-2 block text-[14px] text-ash">{children}</span>;

function Detail({ model, stream, e, why, retry, onRetry, onPin }: { model: BrowserModel; stream: Stream; e: StreamEvent; why: Explanation; retry: boolean; onRetry: () => void; onPin: () => void }) {
  const m = useMoney();
  const [tone, text] = ZONE[e.res.zone];
  const rows = byEffect(why, 8);
  const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.phi)));
  return (
    <div>
      <p className="eyebrow">Payment</p>
      <p className="mt-3 font-serif text-[2rem] leading-tight">
        <span className={tone}>{text}</span> at {pct(e.res.p, e.res.p < 0.1 ? 1 : 0)}
      </p>
      <p className="figure mt-2 text-[14px] text-ash">
        {m.fmt(e.tx.amount * m.k, 2)} · {e.tx.category.replace("_", " ")} · {e.tx.channel} · {e.res.stage === "gate" ? `first ${model.gate.trees} trees were enough` : "full model"}
      </p>
      {(e.res.zone !== "approve" || e.rule) && (why.reasons.length > 0 || e.rule) && (
        <ul className="mt-6 space-y-1.5 text-[15px]">
          {(e.rule ? [e.rule, ...why.reasons] : why.reasons).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      <ul className="mt-8 max-w-xl space-y-2">
        {rows.map((r) => (
          <li key={r.feature} className="grid grid-cols-[minmax(0,11.5rem)_1fr_3.5rem] items-center gap-3 text-[14px]">
            <span className="truncate text-ash" title={r.label}>
              {r.label}
            </span>
            <span className="relative h-[3px] bg-rule-soft" aria-hidden>
              <span className="absolute inset-y-0 left-1/2 w-px bg-rule" />
              <span className="absolute -top-[2px] h-[7px]" style={{ left: r.phi > 0 ? "50%" : `${50 - (Math.abs(r.phi) / max) * 50}%`, width: `${(Math.abs(r.phi) / max) * 50}%`, background: r.phi > 0 ? "var(--lost)" : "var(--stopped)" }} />
            </span>
            <span className="figure text-right text-[13px]" style={{ color: r.phi > 0 ? "var(--lost)" : "var(--stopped)" }}>
              {r.phi > 0 ? "+" : "−"}
              {Math.abs(r.phi).toFixed(2)}
            </span>
          </li>
        ))}
      </ul>
      <p className="figure mt-4 text-[13px] text-smoke">
        TreeSHAP, log-odds: {why.base.toFixed(2)} typical, {why.margin.toFixed(2)} here. The effects add up exactly.
      </p>
      <Around e={e} />
      {e.res.zone !== "approve" && <Evasions model={model} stream={stream} e={e} onPin={onPin} />}
      <div className="mt-8 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[15px]">
        <button className="link" onClick={onRetry}>
          Send it again
        </button>
        {retry && <span className="text-ash">Same answer returned. Card history unchanged.</span>}
      </div>
    </div>
  );
}

const gap = (s: number | null) => (s === null ? "first payment" : s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`);

/** What the sliding windows held just before this payment. */
function Around({ e }: { e: StreamEvent }) {
  const g = e.signals;
  const m = useMoney();
  const rows: [string, string][] = [
    ["Card, 15 min · 1 h · 24 h", `${g.n15m} · ${g.n1h} · ${g.n24h} payments`],
    ["Spent today vs usual", g.spendRatio === null ? "no history" : `${m.fmt(g.sum24h * m.k)} · ${g.spendRatio.toFixed(1)}×`],
    ["Previous payment", g.speedKmh !== null && g.speedKmh > 300 ? `${gap(g.secondsSincePrev)}, ${Math.round(g.speedKmh).toLocaleString("en")} km/h away` : gap(g.secondsSincePrev)],
    ["Cards on this device, 24 h", String(g.deviceOtherCards24h + 1)],
    ["Devices on this card, 7 d", String(g.cardDevices7d)],
    ["Platform pace", `${g.surge.toFixed(1)}× its day`],
    ["Card pace vs its own", g.n1h === 0 ? "none in the last hour" : g.surge > 1.05 ? `${g.velocityRatio.toFixed(1)}×, ${g.velocityRatioNormalised.toFixed(1)}× after the platform's pace` : `${g.velocityRatio.toFixed(1)}×`],
  ];
  return (
    <dl className="mt-8 max-w-xl text-[14px]">
      <dt className="eyebrow">Around this payment</dt>
      {rows.map(([k, v]) => (
        <dd key={k} className="mt-2 grid grid-cols-[minmax(0,11.5rem)_1fr] gap-3 border-t border-rule-soft pt-2">
          <span className="text-ash">{k}</span>
          <span className="figure">{v}</span>
        </dd>
      ))}
    </dl>
  );
}
