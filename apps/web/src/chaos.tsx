import { useDeferredValue, useMemo, useState } from "react";
import { ATTACKS, attackOf, type AttackKind } from "./engine/chaosAttackInjector";
import { fuzz, type FuzzResult } from "./engine/chaosFuzzer";
import type { BrowserModel } from "./engine/gbdtScorer";
import { mine, verdict, type Evaluation, type Mined, type MinedRule } from "./engine/ruleMiner";
import { incidents } from "./engine/shapClusterer";
import type { Stream, StreamEvent } from "./engine/stream";
import { pct, useMoney } from "./ui";

const NAME = Object.fromEntries(ATTACKS) as Record<AttackKind, string>;

/** One-click synthetic attacks, placed into the stream from the current moment. */
export function ChaosBar({ onInject, last }: { onInject: (k: AttackKind) => void; last: string | null }) {
  return (
    <div className="mt-6 flex flex-wrap items-baseline gap-x-5 gap-y-2 text-[15px]">
      <span className="eyebrow">Inject</span>
      {ATTACKS.map(([k, label]) => (
        <button key={k} className="link" onClick={() => onInject(k)}>
          {label}
        </button>
      ))}
      {last && <span className="figure text-[13px] text-smoke">{last}</span>}
    </div>
  );
}

/** The newest card-testing surge as it unfolds: what was stopped and what got through, with the scoring time per payment. */
export function SpikeStrip({ events, scoreMicros }: { events: StreamEvent[]; scoreMicros: number }) {
  const m = useMoney();
  const row = useMemo(() => tally(events).find((r) => r.kind === "card_testing") ?? null, [events]);
  if (!row) return null;
  return (
    <p className="figure mt-4 text-[14px] text-ash" role="status" aria-label="Card-testing surge, so far">
      Card-testing surge, simulated: {row.n} payments, {row.flagged} flagged, {m.fmt(row.stopped * m.k)} stopped,{" "}
      <span className={row.through > 0 ? "text-lost" : ""}>{m.fmt(row.through * m.k)} got through</span>. Each payment scored in {scoreMicros < 10 ? scoreMicros.toFixed(1) : Math.round(scoreMicros)} µs on this device.
    </p>
  );
}

type Tally = { serial: number; kind: AttackKind; n: number; flagged: number; blocked: number; first: number; through: number; stopped: number; byRule: number; released: number };

export function tally(events: StreamEvent[]): Tally[] {
  const by = new Map<number, StreamEvent[]>();
  for (const e of events) {
    const a = attackOf(e.tx.id);
    if (a) (by.get(a.serial) ?? by.set(a.serial, []).get(a.serial)!).push(e);
  }
  return [...by.entries()]
    .map(([serial, list]) => {
      const mine = [...list].sort((a, b) => a.seq - b.seq);
      const first = mine.findIndex((e) => e.res.zone !== "approve");
      return {
        serial,
        kind: attackOf(mine[0].tx.id)!.kind,
        n: mine.length,
        flagged: mine.filter((e) => e.res.zone !== "approve").length,
        blocked: mine.filter((e) => e.res.zone === "block").length,
        first,
        through: mine.filter((e) => e.tx.isFraud && e.res.zone === "approve").reduce((a, e) => a + e.tx.amount, 0),
        stopped: mine.filter((e) => e.tx.isFraud && e.res.zone !== "approve").reduce((a, e) => a + e.tx.amount, 0),
        byRule: mine.filter((e) => e.rule && e.res.zone !== "approve").length,
        released: mine.filter((e) => e.rule && e.res.zone === "approve").length,
      };
    })
    .sort((a, b) => b.serial - a.serial);
}

/** What each injected attack did: caught, blocked, and the money that got through. */
export function AttackReport({ events }: { events: StreamEvent[] }) {
  const m = useMoney();
  const rows = useMemo(() => tally(events).slice(0, 6), [events]);
  if (!rows.length) return null;
  return (
    <div className="mt-10 overflow-x-auto">
      <table className="w-full min-w-[30rem] text-[15px]">
        <thead>
          <tr className="eyebrow text-left">
            <th className="pb-3 font-normal">Attack</th>
            <th className="pb-3 text-right font-normal">Payments</th>
            <th className="pb-3 text-right font-normal">Flagged</th>
            <th className="pb-3 text-right font-normal">Blocked</th>
            <th className="pb-3 text-right font-normal">Got through</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const sale = r.kind === "flash_sale";
            return (
              <tr key={r.serial} className="border-t border-rule-soft">
                <td className="py-2.5">
                  {NAME[r.kind]}
                  {r.byRule > 0 && <span className="ml-2 text-[13px] text-smoke">{r.byRule} by rule</span>}
                  {r.released > 0 && <span className="ml-2 text-[13px] text-smoke">{r.released} released as a sale</span>}
                </td>
                <td className="figure py-2.5 text-right">{r.n}</td>
                <td className={`figure py-2.5 text-right ${sale && r.flagged ? "text-declined" : ""}`}>
                  {r.flagged} <span className="text-smoke">{pct(r.flagged / r.n, 0)}</span>
                </td>
                <td className="figure py-2.5 text-right">{r.blocked}</td>
                <td className={`figure py-2.5 text-right ${!sale && r.through > 0 ? "text-lost" : "text-ash"}`}>{sale ? "genuine buyers" : m.fmt(r.through * m.k)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.some((r) => r.kind === "flash_sale") && <p className="mt-3 max-w-xl text-[13px] text-smoke">A flash sale is genuine: every payment flagged there is a customer wrongly held.</p>}
    </div>
  );
}

/** Flagged payments grouped by what the model blamed, so one campaign reads as one incident. */
export function Incidents({ events, model, stream }: { events: StreamEvent[]; model: BrowserModel; stream: Stream | null }) {
  const m = useMoney();
  // Clustering is the heaviest thing on the page: let the table keep up first.
  const settled = useDeferredValue(events);
  const list = useMemo(() => incidents(settled, model).slice(0, 3), [settled, model]);
  // What was mined for each incident, and which of those rules the stream is now applying.
  const [mined, setMined] = useState<Record<string, Mined>>({});
  const [applied, setApplied] = useState<Record<string, MinedRule>>({});
  const toggle = (key: string, rule: MinedRule | null) => {
    const next = { ...applied };
    if (rule) next[key] = rule;
    else delete next[key];
    setApplied(next);
    stream?.setMined(Object.values(next));
  };
  if (!list.length) return null;
  return (
    <div className="mt-10">
      <p className="eyebrow">Incidents, by what the model blamed</p>
      <ul className="mt-3 space-y-3 text-[14px]">
        {list.map((i) => (
          <li key={i.ids[0]}>
            <span className="figure text-ash">
              {i.size} payments · {m.fmt(i.money * m.k)} · {i.blocked} blocked · {i.devices} {i.devices === 1 ? "device" : "devices"}
            </span>
            <br />
            <span className="text-ash">
              {i.drivers.map((d) => d.label.toLowerCase()).join(" and ")}, mostly {i.category.replace("_", " ")}
            </span>
            <MineRule
              mined={mined[i.ids[0]]}
              applied={!!applied[i.ids[0]]}
              onMine={() => setMined((x) => ({ ...x, [i.ids[0]]: mine(settled, new Set(i.ids), model.features, model.labels) }))}
              onApply={(on) => toggle(i.ids[0], on ? (mined[i.ids[0]]?.rule ?? null) : null)}
              canApply={!!stream}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

const cells = (e: Evaluation): string[] => [e.matched, e.fraud, e.genuine, e.addedFraud, e.addedGenuine].map((v) => v.toLocaleString("en"));

/** A rule read off an incident, how it did on payments it was not built from, and a switch to apply it to the stream. */
function MineRule({ mined, applied, onMine, onApply, canApply }: { mined: Mined | undefined; applied: boolean; onMine: () => void; onApply: (on: boolean) => void; canApply: boolean }) {
  return (
    <div className="mt-2">
      {!mined && (
        <button className="link" onClick={onMine}>
          Mine a rule from this incident
        </button>
      )}
      {mined && !mined.rule && <p className="text-[13px] text-smoke">{mined.reason}</p>}
      {mined?.rule && (
        <div className="max-w-2xl">
          <p className="figure text-bone">{mined.rule.text}</p>
          <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[26rem] text-[13px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-2 font-normal"> </th>
                <th className="pb-2 text-right font-normal">Matched</th>
                <th className="pb-2 text-right font-normal">Fraud</th>
                <th className="pb-2 text-right font-normal">Genuine</th>
                <th className="pb-2 text-right font-normal">Fraud added</th>
                <th className="pb-2 text-right font-normal">Genuine added</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-rule-soft text-ash">
                <td className="py-2">Built on {mined.trainSize.toLocaleString("en")}</td>
                {cells(mined.train).map((c, k) => (
                  <td key={k} className="figure py-2 text-right">
                    {c}
                  </td>
                ))}
              </tr>
              {mined.test && (
                <tr className="border-t border-rule-soft text-bone">
                  <td className="py-2">Tried on {mined.test.payments.toLocaleString("en")} held back</td>
                  {cells(mined.test).map((c, k) => (
                    <td key={k} className="figure py-2 text-right">
                      {c}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
          </div>
          <p className="mt-2 text-[13px] text-smoke">
            {mined.test ? "Two of every five payments were held back, so the second row is payments the rule was not built from. It shows the rule describes this incident, not that the pattern will return. " : "Too few payments to hold some back, so this is how it fits the ones it was built from. "}
            Added means the model had approved it. Fraud is the simulator's own label.
          </p>
          {verdict(mined) && <p className="mt-2 text-[14px] text-ash">{verdict(mined)}</p>}
          {canApply && (
            <p className="mt-2 text-[14px]">
              <button className="link" onClick={() => onApply(!applied)} aria-pressed={applied}>
                {applied ? "Stop applying it to this stream" : "Apply it to this stream"}
              </button>
              <span className="ml-3 text-[13px] text-smoke">{applied ? "New payments that match and were approved now go to review." : "From then on, a matching payment the model approves goes to review. It never lets one through."}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Asks how little the attacker must change for this payment to pass. */
export function Evasions({ model, stream, e, onPin }: { model: BrowserModel; stream: Stream; e: StreamEvent; onPin: () => void }) {
  const m = useMoney();
  const [res, setRes] = useState<FuzzResult | null>(null);
  return (
    <div className="mt-8 text-[15px]">
      <button className="link" onClick={() => {
          // Without a pick the panel follows the newest payment; probing this one keeps it on screen.
          onPin();
          setRes(fuzz(model, (tx) => stream.probe(tx), e.tx));
        }}>
        Probe for evasions
      </button>
      {res && (
        <div className="mt-3 max-w-xl text-[14px]">
          <p className="figure text-ash">
            {res.tried} variants tried, {res.evasions.length} pass
          </p>
          {res.evasions.length === 0 ? (
            <p className="mt-1 text-stopped">Every variant stayed flagged.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {res.evasions.slice(0, 4).map((v) => (
                <li key={`${v.amount}-${v.delayMin}-${v.device}`} className="figure text-lost">
                  {m.fmt(v.amount * m.k, 2)}, {v.delayMin ? `after ${v.delayMin} min` : "at once"}, {v.device === "new" ? "from a new device" : "same device"} · {pct(v.p, 1)}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[13px] text-smoke">Hypothetical payments scored against today's card history. Nothing is recorded.</p>
        </div>
      )}
    </div>
  );
}
