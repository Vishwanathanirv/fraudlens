import { useState } from "react";
import type { SharedCase as Case } from "./engine/caseLink";
import { remainder } from "./engine/caseLink";
import { canShow, currencyList, moneyFormat, rateBetween, type Rates } from "./engine/money";
import { pct } from "./ui";

const ZONE = { approve: ["text-ash", "Approve"], review: ["text-declined", "Review"], block: ["text-lost", "Block"] } as const;
const SET = {
  fraud: ["text-lost", "The model is sure it is fraud"],
  genuine: ["text-stopped", "The model is sure it is genuine"],
  either: ["text-declined", "The model cannot tell, fraud and genuine both fit"],
  neither: ["text-declined", "Unlike anything it calibrated on"],
} as const;

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

/** A case opened from a link: the decision and its waterfall, with no data loaded. */
export function SharedCasePage({ c, rates, onClose }: { c: Case; rates: Rates | null; onClose: () => void }) {
  const [view, setView] = useState("INR");
  const shown = canShow(rates, view, "INR") ? view : "INR";
  const k = rateBetween(rates, "INR", shown);
  const fmt = moneyFormat(shown);
  const [tone, text] = ZONE[c.z];
  const [setTone, setText] = SET[c.s];
  const rest = remainder(c);
  const rows = [...c.d.map((d) => ({ key: d.f, label: d.l, phi: d.e })), ...(Math.abs(rest) >= 0.0005 ? [{ key: "rest", label: "Everything else", phi: rest }] : [])];
  const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.phi)));
  return (
    <div>
      <header className="sticky top-0 z-30 border-b border-rule-soft bg-[color-mix(in_oklab,var(--ground)_92%,transparent)] backdrop-blur">
        <div className="mx-auto flex max-w-[72rem] flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3 sm:px-10">
          <span className="font-serif text-[1.45rem] leading-none tracking-[-0.01em]">FraudLens</span>
          <span className="text-[14px] text-smoke">Shared case · simulated payment</span>
          <span className="ml-auto flex flex-wrap items-center gap-x-6 gap-y-1 text-[14px] text-smoke">
            <label>
              Currency{" "}
              <select className="inline-select text-bone" value={shown} onChange={(e) => setView(e.target.value)} aria-label="Currency">
                {currencyList(rates, "INR").map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <button className="link" onClick={onClose}>
              Close shared case
            </button>
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-[72rem] px-6 pb-32 pt-20 sm:px-10 md:pt-28">
        <p className="eyebrow">Case {c.id}</p>
        <p className="mt-4 font-serif text-[clamp(2rem,4vw,3rem)] leading-tight">
          <span className={tone}>{text}</span> at {pct(c.p, c.p < 0.1 ? 1 : 0)}
        </p>
        <p className="figure mt-3 text-[15px] text-ash">
          {fmt(c.a * k, 2)} · {c.cat.replace("_", " ")} · {c.ch} · {when(c.t)} · {c.stage === "gate" ? "cleared by the first trees" : "full model"}
        </p>
        <p className="mt-5 text-[15px]">
          <span className={setTone}>{setText}</span>
        </p>
        {c.reasons.length > 0 && (
          <ul className="mt-6 space-y-1.5 text-[15px]">
            {c.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        <ul className="mt-10 max-w-xl space-y-2" aria-label="Effects on the score, in log-odds">
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[minmax(0,11.5rem)_1fr_3.5rem] items-center gap-3 text-[14px]">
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
        <p className="figure mt-4 max-w-xl text-[13px] text-smoke">
          TreeSHAP, log-odds: {c.base.toFixed(2)} typical, {c.m.toFixed(2)} here. The effects add up exactly.
        </p>
        <p className="mt-12 max-w-xl text-[13px] text-smoke">
          A simulated payment from the FraudLens generator, model {c.model}. Everything on this page was in the link; nothing was loaded or sent. Amounts are in INR
          {rates && shown !== "INR" ? `, converted at the ${rates.source} rate of ${rates.date}` : ""}.
        </p>
      </main>
    </div>
  );
}
