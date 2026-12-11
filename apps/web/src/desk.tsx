import { useEffect, useMemo, useRef, useState } from "react";
import { ORDERS, buildQueue, committee, calibrateConformal, counterfactuals, coverage, evidence, evidenceText, order, record, replay, shadowRun, topK, type Case, type Conformal, type FlightRecord, type FourZone, type QueueOrder, type Replay, type Shadow, type Verdict } from "./engine/analystDesk";
import { DEFAULT_LIMITS4, DEFAULT_ROUTER_COSTS, buildLedger, fromBp, optimise, type Cuts, type Outcome4, type RouteSettings } from "./engine/evPolicyOptimizer";
import { encodeCase, toCase } from "./engine/caseLink";
import { explain, loadModel, type BrowserModel } from "./engine/gbdtScorer";
import { actionFor, step, summary, type Action, type Mark } from "./engine/triage";
import { moneyFormat, rateBetween, type Rates } from "./engine/money";
import { buildLedgerRows, buildStream, clock, type StreamEvent } from "./engine/stream";
import { Choice, Inline, MoneyCtx, pct, useMoney, type Money } from "./ui";

type Built = { model: BrowserModel; events: StreamEvent[]; cases: Case[]; conformal: Conformal; cov: ReturnType<typeof coverage>; cuts: Cuts; challengerFrom: "your router settings" | "the router's best within its limits" };

const SET: Record<Verdict, [string, string]> = {
  fraud: ["text-lost", "Sure: fraud"],
  genuine: ["text-ash", "Sure: genuine"],
  either: ["text-declined", "Unsure"],
  neither: ["text-smoke", "Outside both"],
};
const ZONES: Record<StreamEvent["res"]["zone"], [string, string]> = { approve: ["text-ash", "Approve"], review: ["text-declined", "Review"], block: ["text-lost", "Block"] };
const ZONE4: Record<FourZone, string> = { approve: "Approve", stepUp: "Step-up", review: "Review", block: "Block" };
const per10k = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en"));

function download(name: string, mime: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The work after the flag: which cases to open, how sure the model is, the case file, and a challenger policy. */
export function DeskModule({ rates, view, route }: { rates: Rates | null; view: string; route: RouteSettings | null }) {
  const [built, setBuilt] = useState<Built | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [by, setBy] = useState<QueueOrder>("exposure");
  const [k, setK] = useState(25);
  const [pick, setPick] = useState<Case | null>(null);
  const [near, setNear] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const acts = useRef<Acts | null>(null);
  const list = useRef<HTMLTableSectionElement>(null);
  // What the analyst decided, by payment. It lasts until the page is closed and is never sent anywhere.
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [help, setHelp] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const kk = rateBetween(rates, "INR", view);
  const money = useMemo<Money>(() => ({ view, k: kk, fmt: moneyFormat(view) }), [view, kk]);

  // Scoring a day takes a second or two of the main thread: wait until the section is close.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return setNear(true);
    const io = new IntersectionObserver(([hit]) => hit.isIntersecting && setNear(true), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let alive = true;
    loadModel()
      .then((model) => {
        // The work is a second or two of scoring; give the page a frame to paint first.
        setTimeout(() => {
          if (!alive) return;
          try {
            const calRows = buildLedgerRows(model, { seed: 7 });
            const testRows = buildLedgerRows(model, { seed: 9 });
            const conformal = calibrateConformal(calRows, 0.1);
            const cov = coverage(conformal, testRows);
            const stream = buildStream(model, { seed: 2026, customers: 1500, warmDays: 8, liveDays: 1 });
            const events: StreamEvent[] = [];
            for (let e = stream.next(); e; e = stream.next()) events.push(e);
            const cuts: Cuts = route ? { t1: fromBp(route.t1), t2: fromBp(route.t2), t3: fromBp(route.t3) } : optimise(buildLedger(calRows), DEFAULT_ROUTER_COSTS, DEFAULT_LIMITS4).cuts;
            const cases = buildQueue(model, events, conformal);
            setBuilt({ model, events, cases, conformal, cov, cuts, challengerFrom: route ? "your router settings" : "the router's best within its limits" });
          } catch (e) {
            if (alive) setError((e as Error).message);
          }
        }, 30);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // The challenger is set once per page load; changing router settings later re-runs it on the next visit.
  }, [near]);

  const queue = useMemo(() => (built ? order(built.cases, by) : []), [built, by]);
  const rows = queue.slice(0, 12);
  const at = Math.max(0, rows.findIndex((c) => c.event.tx.id === (pick ?? queue[0])?.event.tx.id));

  // Keys act only while the Desk is on screen, so a J or K read anywhere else on the page does nothing here.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([hit]) => setOnScreen(hit.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, [built]);
  useEffect(() => {
    if (!onScreen || rows.length === 0) return;
    const go = (i: number) => {
      const c = rows[i];
      if (!c) return;
      setPick(c);
      list.current?.querySelectorAll<HTMLElement>("tr")[i]?.focus({ preventScroll: false });
    };
    const mark = (zone: Mark | null) => {
      const id = rows[at]?.event.tx.id;
      if (!id) return;
      setMarks((m) => {
        const next = { ...m };
        if (zone) next[id] = zone;
        else delete next[id];
        return next;
      });
      if (zone && at < rows.length - 1) go(at + 1);
    };
    const onKey = (ev: KeyboardEvent) => {
      const inList = !!list.current && list.current.contains(document.activeElement);
      const a: Action | null = actionFor(ev, ev.target as HTMLElement | null, inList);
      if (!a) return;
      ev.preventDefault();
      if (a === "next") go(step(at, rows.length, 1));
      else if (a === "prev") go(step(at, rows.length, -1));
      else if (a === "approve" || a === "review" || a === "block") mark(a);
      else if (a === "clear") mark(null);
      else if (a === "link") acts.current?.link();
      else if (a === "file") acts.current?.file();
      else if (a === "help") setHelp((h) => !h);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onScreen, rows, at]);
  const compare = useMemo(() => (built ? ORDERS.map(([o, name]) => ({ o, name, ...topK(built.cases, o, k) })) : []), [built, k]);
  const shadow = useMemo(() => (built ? shadowRun(built.model, built.events, built.model.thresholds, built.cuts, route?.costs ?? DEFAULT_ROUTER_COSTS) : null), [built, route?.costs]);

  if (error) return <p className="text-lost">{error}</p>;
  if (!built || !shadow) return <div ref={box}><p className="text-smoke">{near ? "Scoring a simulated day." : "Scrolls into view, then scores a simulated day."}</p></div>;
  const shown = pick ?? queue[0] ?? null;
  const tally = summary(rows.map((c) => ({ model: c.event.res.zone, mark: marks[c.event.tx.id], fraud: c.event.tx.isFraud })));
  const fraudInQueue = built.cases.filter((c) => c.event.tx.isFraud).length;
  const best = [...compare].sort((a, b) => b.fraudMoney - a.fraudMoney)[0];

  return (
    <MoneyCtx.Provider value={money}>
      <div ref={box}>
      <p className="max-w-2xl text-[17px] leading-[1.8]">
        <span className="figure">{built.cases.length}</span> of <span className="figure">{built.events.length.toLocaleString("en")}</span> payments went to a person, <span className="figure">{fraudInQueue}</span> of them fraud. With time for{" "}
        <Inline value={k} min={5} max={60} step={5} onChange={setK} label="Cases an analyst can open" /> cases, the order decides what is found:
      </p>

      <div className="mt-8 overflow-x-auto">
        <table className="w-full min-w-[30rem] text-[15px]">
          <thead>
            <tr className="eyebrow text-left">
              <th className="pb-3 font-normal">Open first</th>
              <th className="pb-3 text-right font-normal">Fraud found</th>
              <th className="pb-3 text-right font-normal">Fraud money found</th>
            </tr>
          </thead>
          <tbody>
            {compare.map((c) => (
              <tr key={c.o} className={`border-t border-rule-soft ${c.o === by ? "text-bone" : "text-ash"}`}>
                <td className="py-2.5">{c.name}</td>
                <td className="figure py-2.5 text-right">
                  {c.fraud} <span className="text-smoke">of {c.opened}</span>
                </td>
                <td className="figure py-2.5 text-right">
                  {money.fmt(c.fraudMoney * money.k)} {c.o === best.o && <span className="text-stopped">most</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 max-w-2xl text-[13px] text-smoke">
        Exposure is amount × risk. Disagreement is the gap between the two halves of the ensemble (even and odd trees), each scored alone. Ordering by disagreement favours cases the model is torn on, not cases most likely to be fraud.
      </p>

      <div className="mt-14 grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div>
          <p className="text-[15px]">
            Queue ordered by <Choice value={by} options={ORDERS} onChange={setBy} label="Queue order" />
          </p>
          <p className="figure mt-3 text-[13px] text-smoke" aria-label="Keyboard shortcuts">
            J K move · A approve · R review · B block · C link · E file ·{" "}
            <button className="link" onClick={() => setHelp((h) => !h)} aria-expanded={help}>
              ? help
            </button>
          </p>
          {help && (
            <dl className="mt-3 max-w-md space-y-1 text-[13px] text-ash">
              {[
                ["J, K, or the arrow keys", "Next and previous case. The arrows work once a row has focus."],
                ["A, R, B", "Mark the open case approve, review or block, then move on."],
                ["U", "Clear the mark on the open case."],
                ["C", "Copy a link to the open case."],
                ["E", "Download the open case file."],
              ].map(([k, v]) => (
                <div key={k} className="grid grid-cols-[9rem_1fr] gap-3 border-t border-rule-soft pt-1.5">
                  <dt className="figure">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
              <p className="pt-2 text-smoke">Keys work while this section is on screen, never inside a field, and never with Ctrl, Cmd or Alt held. Marks stay on this page and are not sent anywhere.</p>
            </dl>
          )}
          <table className="mt-5 w-full text-[14px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-3 font-normal">Time</th>
                <th className="pb-3 text-right font-normal">Amount</th>
                <th className="pb-3 text-right font-normal">Risk</th>
                <th className="pb-3 pl-5 font-normal">Model</th>
                <th className="pb-3 pl-5 font-normal">You</th>
              </tr>
            </thead>
            <tbody ref={list}>
              {rows.map((c) => {
                const [tone, text] = SET[c.set];
                const mine = marks[c.event.tx.id];
                return (
                  <tr key={c.event.tx.id} tabIndex={0} className={`queue-row cursor-pointer border-t border-rule-soft outline-none focus-visible:bg-ground-2 ${shown?.event.tx.id === c.event.tx.id ? "bg-ground-2" : ""}`} onClick={() => setPick(c)} aria-selected={shown?.event.tx.id === c.event.tx.id}>
                    <td className="figure py-2.5 text-ash">{clock(c.event.tx.ts)}</td>
                    <td className="figure py-2.5 text-right">{money.fmt(c.event.tx.amount * money.k, 2)}</td>
                    <td className="figure py-2.5 text-right text-ash">{pct(c.event.res.p, c.event.res.p < 0.1 ? 1 : 0)}</td>
                    <td className={`py-2.5 pl-5 ${tone}`}>{text}</td>
                    <td className={`py-2.5 pl-5 ${mine ? ZONES[mine][0] : "text-smoke"}`}>{mine ? ZONES[mine][1] : "·"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {tally.n > 0 && (
            <p className="mt-4 max-w-md text-[14px] text-ash" aria-live="polite">
              You marked <span className="figure text-bone">{tally.n}</span>: <span className="figure text-bone">{tally.agree}</span> the same as the model. Of the <span className="figure text-bone">{tally.stopped}</span> you stopped, <span className="figure text-bone">{tally.stoppedFraud}</span> were fraud; of the approved, <span className="figure text-bone">{tally.approvedFraud}</span> were. Fraud here is the simulator's own label.
            </p>
          )}
          <p className="mt-4 text-[13px] text-smoke">
            {built.conformal.qFraud === Infinity && <span className="text-declined">Too few fraud cases to calibrate: every payment is called unsure. </span>}
            Conformal, 90%: calibrated on one simulated history, checked on another. It covered {pct(built.cov.fraud)} of the fraud ({built.cov.fraudRows.toLocaleString("en")} payments) and {pct(built.cov.genuine)} of the genuine, and was sure about {pct(built.cov.sure, 0)} of all payments.
          </p>
        </div>
        {shown && <CaseFile key={shown.event.tx.id} c={shown} built={built} acts={acts} />}
      </div>

      <ShadowPanel s={shadow} cuts={built.cuts} from={built.challengerFrom} />
      </div>
    </MoneyCtx.Provider>
  );
}

type Acts = { link: () => void; file: () => void };

function CaseFile({ c, built, acts }: { c: Case; built: Built; acts: React.MutableRefObject<Acts | null> }) {
  const m = useMoney();
  const e = c.event;
  const why = useMemo(() => explain(built.model, e.x, e.tx), [built.model, e]);
  const cfs = useMemo(() => counterfactuals(built.model, e.x, e.tx.amount, 4), [built.model, e]);
  const rec = useMemo<FlightRecord>(() => record(built.model, e), [built.model, e]);
  const halves = useMemo(() => committee(built.model, e.x), [built.model, e]);
  const [again, setAgain] = useState<Replay | null>(null);
  // After "Copy a link": null until used, "copied", or the link itself when the browser refused the clipboard.
  const [linked, setLinked] = useState<string | null>(null);
  const [tone, text] = ZONES[e.res.zone];
  const [setTone, setText] = SET[c.set];
  const pack = () => evidence(built.model, e, why, built.events);
  const copyLink = () => {
    const url = `${location.origin}${location.pathname}#case=${encodeCase(toCase({ tx: e.tx, res: e.res, rule: e.rule ?? null, set: c.set, why, model: built.model.version }))}`;
    navigator.clipboard.writeText(url).then(
      () => setLinked("copied"),
      () => setLinked(url),
    );
  };
  const saveFile = () => download(`case-${e.tx.id}.json`, "application/json", JSON.stringify(pack(), null, 2));
  // The latest versions of these, for the keys to call.
  useEffect(() => {
    acts.current = { link: copyLink, file: saveFile };
    return () => {
      acts.current = null;
    };
  });
  return (
    <div>
      <p className="eyebrow">Case</p>
      <p className="mt-3 font-serif text-[2rem] leading-tight">
        <span className={tone}>{text}</span> at {pct(e.res.p, e.res.p < 0.1 ? 1 : 0)}
      </p>
      <p className="figure mt-2 text-[14px] text-ash">
        {m.fmt(e.tx.amount * m.k, 2)} · {e.tx.category.replace("_", " ")} · {e.tx.channel} · {clock(e.tx.ts)}
      </p>
      <p className="mt-4 text-[15px]">
        <span className={setTone}>{setText}</span>
        <span className="text-ash">: the ensemble's two halves read {pct(halves.pa, 1)} and {pct(halves.pb, 1)}.</span>
      </p>
      {(why.reasons.length > 0 || e.rule) && (
        <ul className="mt-5 space-y-1.5 text-[15px]">
          {(e.rule ? [e.rule, ...why.reasons] : why.reasons).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      <div className="mt-8 max-w-xl text-[14px]">
        <p className="eyebrow">What would have to differ</p>
        {cfs.length === 0 ? (
          <p className="mt-2 text-ash">No single feature, moved alone, would clear this payment.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {cfs.map((f) => (
              <li key={f.feature} className="grid grid-cols-[minmax(0,12rem)_1fr] gap-3 border-t border-rule-soft pt-1.5">
                <span className="text-ash">{f.label}</span>
                <span className="figure">
                  {f.from.toFixed(2)} → {f.to.toFixed(2)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[13px] text-smoke">One feature at a time, to the nearest value from training that the full model would approve. It shows what the decision rests on, not what a fraudster could change.</p>
      </div>
      <div className="mt-8 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[15px]">
        <button className="link" onClick={saveFile}>
          Case file, JSON
        </button>
        <button className="link" onClick={() => download(`case-${e.tx.id}.txt`, "text/plain", evidenceText(pack()))}>
          Case file, text
        </button>
      </div>
      <div className="mt-6 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[15px]">
        <button className="link" onClick={() => setAgain(replay(built.model, rec))}>
          Replay this decision
        </button>
        <button className="link" onClick={() => download(`record-${e.tx.id}.json`, "application/json", JSON.stringify(rec, null, 2))}>
          Flight record
        </button>
        <button className="link" onClick={copyLink}>
          Copy a link to this case
        </button>
        {linked === "copied" && <span className="text-ash">Copied. The link holds this simulated case and nothing else.</span>}
      </div>
      {linked && linked !== "copied" && <input readOnly aria-label="Link to this case" value={linked} onFocus={(ev) => ev.currentTarget.select()} className="figure mt-3 w-full max-w-xl border border-rule-soft bg-transparent px-3 py-2 text-[13px] text-ash" />}
      {again && <p className={`mt-3 text-[14px] ${again.same ? "text-stopped" : "text-lost"}`}>{again.why}</p>}
    </div>
  );
}

function ShadowPanel({ s, cuts, from }: { s: Shadow; cuts: Cuts; from: string }) {
  const m = useMoney();
  const Row = ({ name, o, strong }: { name: string; o: Outcome4; strong?: boolean }) => (
    <tr className={`border-t border-rule-soft ${strong ? "text-bone" : "text-ash"}`}>
      <td className="py-2.5">{name}</td>
      <td className="figure py-2.5 text-right">{m.fmt(o.profit * m.k)}</td>
      <td className="figure py-2.5 text-right">{per10k(o.chargebackBps)}</td>
      <td className="figure py-2.5 text-right">{pct(o.approval, 2)}</td>
      <td className="figure py-2.5 text-right">{Math.round(o.reviews).toLocaleString("en")}</td>
      <td className="figure py-2.5 text-right">{Math.round(o.stepUps).toLocaleString("en")}</td>
    </tr>
  );
  return (
    <div className="mt-20">
      <p className="eyebrow">Shadow router</p>
      <p className="mt-4 max-w-2xl text-[17px] leading-[1.8]">
        A four-zone policy from {from} ran beside the live two lines over the same <span className="figure">{s.payments.toLocaleString("en")}</span> payments. They sent <span className="figure">{s.differ.toLocaleString("en")}</span> of them somewhere different. Nothing was changed for any customer.
      </p>
      <div className="mt-8 overflow-x-auto">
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
            <Row name="Live: the model's two lines" o={s.incumbent} />
            <Row name="Shadow: four zones" o={s.challenger} strong />
          </tbody>
        </table>
      </div>
      {s.moves.length > 0 && (
        <ul className="figure mt-6 max-w-xl space-y-1 text-[14px] text-ash">
          {s.moves.slice(0, 4).map((mv) => (
            <li key={`${mv.from}>${mv.to}`}>
              {ZONE4[mv.from]} → {ZONE4[mv.to]}: {mv.payments.toLocaleString("en")} payments, {mv.fraud} fraud
            </li>
          ))}
        </ul>
      )}
      <p className="mt-6 max-w-2xl text-[13px] text-smoke">
        Cutoffs {pct(cuts.t1, 2)}, {pct(cuts.t2, 2)}, {pct(cuts.t3, 1)}. Priced as in Router, with the same assumed step-up and review behaviour, on one simulated day of 1,500 cards: one day is a small sample, and fraud here is the generator's own label.
      </p>
    </div>
  );
}
