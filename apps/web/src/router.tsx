import { useEffect, useMemo, useState } from "react";
import { DEFAULT_LIMITS4, DEFAULT_ROUTER_COSTS, approveAll, buildLedger, evaluate, fromBp, optimise, toBp, type Cuts, type Ledger, type Optimum, type Outcome4, type Row as LedgerRow, type RouteSettings, type RouterCosts } from "./engine/evPolicyOptimizer";
import { loadModel } from "./engine/gbdtScorer";
import { moneyFormat, niceStep, rateBetween, type Rates } from "./engine/money";
import { buildLedgerRows } from "./engine/stream";
import { Inline, MoneyCtx, pct, useMoney, useNear, type Money } from "./ui";

const bpText = (bp: number) => `${(bp / 100).toFixed(2)}%`;
const per10k = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en"));

type Built = { L: Ledger; n: number; fraud: number; model: { thresholds: { review: number; block: number } } };

/** A file's own payments, priced as four zones: probabilities, amounts and labels, in the file's currency. */
export type Source = { rows: readonly LedgerRow[]; currency: string; lines: { review: number; block: number } };

/**
 * The four-zone router. Alone, it prices a simulated history the model never saw. Given a `source`, it
 * prices that file instead, with the costs in the file's currency and its own two lines as the comparison.
 */
export function RouterModule({ rates, view, route: routeIn, setRoute: setRouteIn, source }: { rates: Rates | null; view: string; route?: RouteSettings | null; setRoute?: (r: RouteSettings) => void; source?: Source }) {
  const [built, setBuilt] = useState<Built | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opt, setOpt] = useState<Optimum | null>(null);
  const [busy, setBusy] = useState(false);
  // On a file, the settings stay on the page: the link carries the simulated router's own.
  const [localRoute, setLocalRoute] = useState<RouteSettings | null>(null);
  const route = source ? localRoute : routeIn ?? null;
  const setRoute = source ? setLocalRoute : setRouteIn!;
  const currency = source?.currency ?? "INR";
  const k = rateBetween(rates, currency, view);
  // The default costs are written in rupees; on a file they are converted to its currency.
  const defaults = useMemo<RouterCosts>(() => {
    const c = rateBetween(rates, "INR", currency);
    return source ? { ...DEFAULT_ROUTER_COSTS, review: DEFAULT_ROUTER_COSTS.review * c, stepUp: DEFAULT_ROUTER_COSTS.stepUp * c } : DEFAULT_ROUTER_COSTS;
  }, [rates, currency, source]);
  const money = useMemo<Money>(() => ({ view, k, fmt: moneyFormat(view) }), [view, k]);

  const [wait, near] = useNear<HTMLDivElement>();
  useEffect(() => {
    if (!near) return;
    let alive = true;
    if (source) {
      const id = setTimeout(() => alive && setBuilt({ L: buildLedger(source.rows), n: source.rows.length, fraud: source.rows.reduce((a, r) => a + r.fraud, 0), model: { thresholds: source.lines } }), 30);
      return () => {
        alive = false;
        clearTimeout(id);
      };
    }
    loadModel()
      .then((model) => {
        setTimeout(() => {
          if (!alive) return;
          const rows = buildLedgerRows(model);
          setBuilt({ L: buildLedger(rows), n: rows.length, fraud: rows.reduce((a, r) => a + r.fraud, 0), model });
        }, 30);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [near, source]);

  const costs = route?.costs ?? defaults;
  const limits = useMemo(() => ({ maxBps: route?.maxBps ?? DEFAULT_LIMITS4.maxBps, minApproval: route?.minApproval ?? DEFAULT_LIMITS4.minApproval }), [route?.maxBps, route?.minApproval]);

  // The search is exact and takes a moment, so it waits for the settings to settle.
  useEffect(() => {
    if (!built) return;
    setBusy(true);
    const id = setTimeout(() => {
      setOpt(optimise(built.L, costs, limits));
      setBusy(false);
    }, 350);
    return () => clearTimeout(id);
  }, [built, costs, limits]);

  const cuts: Cuts | null = route ? { t1: fromBp(route.t1), t2: fromBp(route.t2), t3: fromBp(route.t3) } : opt?.cuts ?? null;
  const o = useMemo(() => (built && cuts ? evaluate(built.L, cuts, costs) : null), [built, cuts, costs]);
  const base = useMemo(() => (built ? approveAll(built.L, costs) : null), [built, costs]);
  const model = useMemo(() => (built ? evaluate(built.L, { t1: built.model.thresholds.review, t2: built.model.thresholds.review, t3: built.model.thresholds.block }, costs) : null), [built, costs]);

  if (error) return <p className="text-lost">{error}</p>;
  if (!built || !cuts || !o || !base || !model)
    return (
      <div ref={wait}>
        <p className="text-smoke">{near ? (source ? "Pricing your payments." : "Pricing four days of payments.") : "Prices the payments when it scrolls into view."}</p>
      </div>
    );

  const set = (patch: Partial<RouteSettings>) => setRoute({ t1: toBp(cuts.t1), t2: toBp(cuts.t2), t3: toBp(cuts.t3), maxBps: limits.maxBps, minApproval: limits.minApproval, costs, ...patch });
  const setCut = (which: "t1" | "t2" | "t3", bp: number) => {
    const v = [toBp(cuts.t1), toBp(cuts.t2), toBp(cuts.t3)];
    v[which === "t1" ? 0 : which === "t2" ? 1 : 2] = bp;
    for (let i = 1; i < 3; i++) v[i] = Math.max(v[i], v[i - 1]);
    if (which !== "t3") v[2] = Math.max(v[2], v[1]);
    set({ t1: v[0], t2: v[1], t3: v[2] });
  };
  const setCost = (patch: Partial<RouterCosts>) => set({ costs: { ...costs, ...patch } });
  const bp = { t1: toBp(cuts.t1), t2: toBp(cuts.t2), t3: toBp(cuts.t3) };
  const ok = o.chargebackBps <= limits.maxBps && o.approval >= limits.minApproval;
  const optimal = opt?.outcome ?? null;

  return (
    <MoneyCtx.Provider value={money}>
      <div className="max-w-3xl space-y-4 text-[17px] leading-[1.9]">
        <p>
          Approve below <Inline value={bp.t1} display={bpText(bp.t1)} min={0} max={10000} step={5} onChange={(v) => setCut("t1", v)} label="Approve below" />. Ask for a step-up up to{" "}
          <Inline value={bp.t2} display={bpText(bp.t2)} min={0} max={10000} step={5} onChange={(v) => setCut("t2", v)} label="Step-up up to" />. Send to a review up to{" "}
          <Inline value={bp.t3} display={bpText(bp.t3)} min={0} max={10000} step={5} onChange={(v) => setCut("t3", v)} label="Review up to" />. Block everything above.
        </p>
        <p>
          Keep chargebacks under <Inline value={limits.maxBps} display={`${limits.maxBps}`} min={1} max={500} step={1} onChange={(v) => set({ maxBps: v })} label="Chargebacks per ten thousand" /> in every ten thousand payments, and approve at
          least <Inline value={Math.round(limits.minApproval * 100)} display={`${Math.round(limits.minApproval * 100)}%`} min={50} max={100} step={1} onChange={(v) => set({ minApproval: v / 100 })} label="Genuine approval" /> of the genuine ones.{" "}
          <button className="link" disabled={!opt || busy} onClick={() => opt && setRoute({ t1: toBp(opt.cuts.t1), t2: toBp(opt.cuts.t2), t3: toBp(opt.cuts.t3), maxBps: limits.maxBps, minApproval: limits.minApproval, costs })}>
            {busy ? "Searching" : "Auto-optimise"}
          </button>
        </p>
        <p>
          A review costs <Inline value={costs.review} display={money.fmt(costs.review * k)} min={0} max={5000} step={10} onChange={(v) => setCost({ review: v })} label="Cost of a review" />. A step-up costs{" "}
          <Inline value={costs.stepUp} display={money.fmt(costs.stepUp * k, 2)} min={0} max={200} step={1} onChange={(v) => setCost({ stepUp: v })} label="Cost of a step-up" />, and{" "}
          <Inline value={Math.round(costs.dropoff * 100)} display={`${Math.round(costs.dropoff * 100)}%`} min={0} max={80} step={1} onChange={(v) => setCost({ dropoff: v / 100 })} label="Customers who give up at a step-up" /> of genuine customers give up. A sale keeps{" "}
          <Inline value={Math.round(costs.margin * 100)} display={`${Math.round(costs.margin * 100)}%`} min={1} max={60} step={1} onChange={(v) => setCost({ margin: v / 100 })} label="Profit share of a sale" /> as profit.
        </p>
      </div>

      <p className={`figure mt-6 text-[14px] ${ok ? "text-stopped" : "text-declined"}`}>
        {ok ? "Inside both limits." : o.chargebackBps > limits.maxBps ? `Chargebacks ${per10k(o.chargebackBps)} in 10,000: over the limit.` : `Approval ${pct(o.approval)}: under the limit.`}{" "}
        {opt && !opt.feasible && <span className="text-ash">No policy on the grid meets both; the closest has the fewest chargebacks.</span>}
      </p>

      <table className="mt-10 w-full max-w-3xl text-[15px]">
        <thead>
          <tr className="eyebrow text-left">
            <th className="pb-3 font-normal">Zone</th>
            <th className="pb-3 text-right font-normal">Payments</th>
            <th className="pb-3 text-right font-normal">Share</th>
            <th className="pb-3 text-right font-normal">Fraud inside</th>
            <th className="pb-3 text-right font-normal">Fraud money</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ["approve", "Approve"],
              ["stepUp", "Step-up"],
              ["review", "Review"],
              ["block", "Block"],
            ] as const
          ).map(([z, name]) => (
            <tr key={z} className="border-t border-rule-soft">
              <td className="py-2.5">{name}</td>
              <td className="figure py-2.5 text-right">{o.zones[z].payments.toLocaleString("en")}</td>
              <td className="figure py-2.5 text-right text-ash">{pct(o.zones[z].payments / built.n, o.zones[z].payments / built.n < 0.1 ? 1 : 0)}</td>
              <td className="figure py-2.5 text-right">{o.zones[z].fraud.toLocaleString("en")}</td>
              <td className="figure py-2.5 text-right text-ash">{money.fmt(o.zones[z].fraudAmount * k)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-12 overflow-x-auto">
      <table className="w-full min-w-[34rem] text-[15px]">
        <thead>
          <tr className="eyebrow text-left">
            <th className="pb-3 font-normal">Policy</th>
            <th className="pb-3 text-right font-normal">Profit</th>
            <th className="pb-3 text-right font-normal">Chargebacks per 10,000</th>
            <th className="pb-3 text-right font-normal">Genuine approved</th>
            <th className="pb-3 text-right font-normal">Reviews</th>
            <th className="pb-3 text-right font-normal">Step-ups</th>
          </tr>
        </thead>
        <tbody>
          <Row name="Approve everything" o={base} />
          <Row name={source ? "Your two lines" : "The model's two lines"} o={model} />
          <Row name="Yours" o={o} strong />
          {optimal && <Row name={busy ? "Best within the limits…" : opt?.feasible ? "Best within the limits" : "Fewest chargebacks"} o={optimal} />}
        </tbody>
      </table>
      </div>

      {opt && <Frontier opt={opt} here={o} cap={limits.maxBps} />}

      <p className="mt-8 max-w-2xl text-[13px] text-smoke">
        {source ? <>{built.n.toLocaleString("en")} payments from this file, {built.fraud.toLocaleString("en")} of them fraud, in {currency}. Fraud is the file's own label.</> : <>{built.n.toLocaleString("en")} simulated card payments in rupees over four days, {built.fraud.toLocaleString("en")} of them fraud, from a different generator seed than the one the model learned from.</>} Priced in expectation. Assumed, not measured: a step-up lets{" "}
        {Math.round(costs.leak * 100)}% of fraud through; a review catches {Math.round(costs.reviewCatch * 100)}% of fraud and wrongly declines {Math.round(costs.reviewWrong * 100)}% of genuine payments. Chargebacks count fraud that got through, per ten thousand completed payments.
      </p>
    </MoneyCtx.Provider>
  );
}

function Row({ name, o, strong }: { name: string; o: Outcome4; strong?: boolean }) {
  const m = useMoney();
  return (
    <tr className={`border-t border-rule-soft ${strong ? "text-bone" : "text-ash"}`}>
      <td className="py-2.5">{name}</td>
      <td className="figure py-2.5 text-right">{m.fmt(o.profit * m.k)}</td>
      <td className="figure py-2.5 text-right">{per10k(o.chargebackBps)}</td>
      <td className="figure py-2.5 text-right">{pct(o.approval, 2)}</td>
      <td className="figure py-2.5 text-right">{Math.round(o.reviews).toLocaleString("en")}</td>
      <td className="figure py-2.5 text-right">{Math.round(o.stepUps).toLocaleString("en")}</td>
    </tr>
  );
}

/** Profit against chargeback rate over every policy tried: the most that can be earned at each rate. */
function Frontier({ opt, here, cap }: { opt: Optimum; here: Outcome4; cap: number }) {
  const m = useMoney();
  const W = 640;
  const H = 260;
  const pad = { l: 76, r: 14, t: 14, b: 40 };
  const pts = opt.frontier.filter((p) => p.bps <= Math.max(60, cap * 3));
  if (pts.length < 2) return null;
  const raw = Math.max(...pts.map((p) => p.bps), here.chargebackBps, cap);
  const stepX = niceStep(raw / 5);
  const xMax = Math.ceil(raw / stepX) * stepX;
  const ys = pts.map((p) => p.profit * m.k).concat(here.profit * m.k);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys) * 1.04;
  const x = (v: number) => pad.l + (v / xMax) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - ((v - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
  const yt = [yMin, (yMin + yMax) / 2, yMax];
  const xt = Array.from({ length: Math.round(xMax / stepX) + 1 }, (_, i) => i * stepX);
  return (
    <figure className="mt-12 max-w-2xl">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Most profit available at each chargeback rate">
        {yt.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--rule-soft)" />
            <text x={pad.l - 10} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
              {m.fmt(t)}
            </text>
          </g>
        ))}
        {xt.map((t) => (
          <text key={t} x={x(t)} y={H - pad.b + 20} textAnchor="middle" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
            {t.toFixed(0)}
          </text>
        ))}
        <text x={W - pad.r} y={H - 4} textAnchor="end" fontSize="11" fill="var(--smoke)" fontFamily="var(--mono)">
          chargebacks per 10,000
        </text>
        <line x1={x(cap)} x2={x(cap)} y1={pad.t} y2={H - pad.b} stroke="var(--declined)" strokeDasharray="3 4" />
        <polyline fill="none" stroke="var(--stopped)" strokeWidth={2} points={pts.map((p) => `${x(p.bps)},${y(p.profit * m.k)}`).join(" ")} />
        <circle cx={x(here.chargebackBps)} cy={y(here.profit * m.k)} r={4.5} fill="var(--bone)" />
      </svg>
      <figcaption className="mt-3 text-[13px] text-ash">The most profit any policy can earn at each chargeback rate. Dashed: your limit. White dot: your policy.</figcaption>
    </figure>
  );
}
