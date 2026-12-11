import { useEffect, useRef, useState } from "react";
import type { Dataset } from "./engine/dataset";
import { xlsxInWorker } from "./engine/xlsxClient";
import { SAMPLES, sampleTable, type SampleId } from "./engine/samples";
import { currencyList, type Rates } from "./engine/money";
import { Ingest, type Progress } from "./engine/ingestClient";
import { SAMPLE_AT, SAMPLE_BYTES, estimateRows, judge, type Size } from "./engine/limits";
import { buildDataset, FIELD_LABEL, guessMapping, REQUIRED, TEMPLATE, type Field, type Mapping } from "./engine/mapping";

const OPTIONAL: Field[] = ["id", "reported", "score2", "merchant", "category", "country", "channel", "device", "network", "decision"];

/** Mappings are remembered per header layout, in this browser only. */
const memoKey = (header: string[]) => `fraudlens-map:${header.join("|").toLowerCase()}`;
function recall(header: string[]): Mapping | null {
  try {
    const raw = localStorage.getItem(memoKey(header));
    return raw ? (JSON.parse(raw) as Mapping) : null;
  } catch {
    return null;
  }
}
function remember(header: string[], m: Mapping) {
  try {
    localStorage.setItem(memoKey(header), JSON.stringify(m));
  } catch {
    /* storage unavailable: the mapping just isn't remembered */
  }
}

const PHASE = { parsing: "Reading rows", building: "Building the analysis" } as const;

/** How far a long job has got, with a way out. Nothing here waits on the page: the work is in a worker. */
function Working({ progress, onCancel }: { progress: Progress | null; onCancel: () => void }) {
  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  return (
    <div className="mx-auto mt-6 max-w-md text-left">
      <div role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} className="h-[3px] w-full bg-rule-soft">
        <div className="h-[3px] bg-bone transition-[width] duration-150" style={{ width: `${pct ?? 0}%` }} />
      </div>
      <p className="figure mt-3 flex justify-between text-[13px] text-ash" aria-live="polite">
        <span>{progress ? `${PHASE[progress.phase]}: ${progress.done.toLocaleString("en")} of ${progress.total.toLocaleString("en")}` : "Starting"}</span>
        <button className="link" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </div>
  );
}

export function Import({ current, rates, onLoad, onReset }: { current: Dataset; rates: Rates | null; onLoad: (d: Dataset, note: string | null) => void; onReset: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The worker holding the open file's table, how far it has got, and where the file stands against the size limits.
  const job = useRef<Ingest | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  useEffect(() => () => job.current?.close(), []);
  const [error, setError] = useState<string | null>(null);
  const [table, setTable] = useState<{ header: string[]; preview: string[][]; rows: number; name: string } | null>(null);
  const [map, setMap] = useState<Mapping>({});
  const [currency, setCurrency] = useState("INR");
  const [dateOrder, setDateOrder] = useState<"auto" | "dmy" | "mdy">("auto");
  const [over, setOver] = useState(false);

  const drop = () => {
    job.current?.close();
    job.current = null;
    setTable(null);
    setSize(null);
  };
  const stop = () => {
    job.current?.cancel();
    job.current = null;
    setBusy(null);
    setProgress(null);
    // Whatever was open went with the worker.
    setTable(null);
    setSize(null);
  };

  const open = async (f: File) => {
    setError(null);
    drop();
    if (/\.(xls|numbers)$/i.test(f.name)) {
      setError("Save the sheet as .xlsx or CSV first (File, Save as).");
      return;
    }
    const isXlsx = /\.xlsx$/i.test(f.name);
    // Before anything is read: the size, and for text files a row count guessed from the first 64 KB.
    const pieces = isXlsx ? [] : await Promise.all(SAMPLE_AT.map((at) => f.slice(Math.max(0, Math.min(f.size - SAMPLE_BYTES, Math.floor(f.size * at))), Math.floor(f.size * at) + SAMPLE_BYTES).text()));
    const early = judge(f.size, isXlsx ? null : estimateRows(pieces, f.size));
    if (early.level === "hard") {
      setError(early.message);
      return;
    }
    const run = new Ingest();
    job.current = run;
    run.onProgress = setProgress;
    try {
      setBusy(`Reading ${f.name}…`);
      const parsed = isXlsx ? await run.useTable(await xlsxInWorker(await f.arrayBuffer())) : await run.parse(await f.text());
      if (run.cancelled) return;
      const exact = judge(f.size, parsed.rows, true);
      if (exact.level === "hard") {
        run.close();
        job.current = null;
        setError(exact.message);
        return;
      }
      setSize(exact.level === "soft" ? exact : early.level === "soft" ? early : null);
      setMap(recall(parsed.header) ?? guessMapping(parsed.header));
      setTable({ ...parsed, name: f.name });
    } catch (e) {
      if (!run.cancelled) setError((e as Error).message);
    } finally {
      if (!run.cancelled) {
        setBusy(null);
        setProgress(null);
      }
    }
  };

  const analyse = async () => {
    const run = job.current;
    if (!table || !run) return;
    setError(null);
    try {
      setBusy("Reading your payments into the analysis…");
      const { dataset, skipped, notes } = await run.build(map, table.name, currency, dateOrder);
      if (run.cancelled) return;
      remember(table.header, map);
      onLoad(dataset, [skipped ? `${skipped.toLocaleString("en")} unreadable rows skipped.` : "", ...notes].filter(Boolean).join(" ") || null);
      run.close();
      job.current = null;
      setTable(null);
      setSize(null);
    } catch (e) {
      // A wrong mapping or an unreadable column: the file stays open so it can be fixed and tried again.
      if (!run.cancelled) setError((e as Error).message);
    } finally {
      if (!run.cancelled) {
        setBusy(null);
        setProgress(null);
      }
    }
  };

  const sample = (id: SampleId) => {
    const t = sampleTable(id);
    const s = SAMPLES.find((x) => x.id === id)!;
    const { dataset } = buildDataset(t, guessMapping(t.header), `${s.name} sample (synthetic)`, "INR");
    onLoad(dataset, `Synthetic file made in your browser from a fixed seed, not real payments. ${s.note}`);
  };

  const template = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "fraudlens-template.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const fieldRow = (f: Field, required: boolean) => {
    const c = map[f];
    const sample = table && c !== undefined ? table.preview.slice(0, 3).map((r) => r[c]).join(" · ") : "";
    return (
      <tr key={f} className="border-t border-rule-soft">
        <td className="py-2.5 pr-6 text-ash">
          {FIELD_LABEL[f]}
          {required && <span className="text-smoke"> *</span>}
        </td>
        <td className="py-2.5 pr-6">
          <select
            className="inline-select text-bone"
            value={c ?? ""}
            aria-label={`Column for ${FIELD_LABEL[f]}`}
            onChange={(e) => {
              const v = e.target.value === "" ? undefined : Number(e.target.value);
              setMap((m) => ({ ...m, [f]: v }));
            }}
          >
            <option value="">—</option>
            {table!.header.map((h, i) => (
              <option key={i} value={i}>
                {h || `column ${i + 1}`}
              </option>
            ))}
          </select>
        </td>
        <td className="figure max-w-[18rem] truncate py-2.5 text-[13px] text-smoke">{sample}</td>
      </tr>
    );
  };

  return (
    <div>
      {!table && (
        <div
          className={`border border-dashed px-6 py-14 text-center transition-colors ${over ? "border-bone bg-ground-2" : "border-rule"}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) void open(f);
          }}
        >
          <p className="font-serif text-[1.6rem] leading-snug">{busy ?? "Drop a CSV of scored, labelled transactions."}</p>
          {busy && <Working progress={progress} onCancel={stop} />}
          <div className="mt-6 flex flex-wrap justify-center gap-x-8 gap-y-3 text-[15px]">
            <button className="link" onClick={() => input.current?.click()}>
              Choose a file
            </button>
            <button className="link" onClick={template}>
              Template
            </button>
            {current.kind === "own" && (
              <button className="link" onClick={onReset}>
                Back to the public data
              </button>
            )}
          </div>
          <p className="mt-6 text-[14px] text-smoke">Read in this browser. Never uploaded.</p>
          <p className="mt-4 text-[14px] text-smoke">
            No file? Open a synthetic one:
            {SAMPLES.map((s) => (
              <button key={s.id} className="link ml-4" title={s.note} onClick={() => sample(s.id)}>
                {s.name}
              </button>
            ))}
          </p>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".csv,.tsv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="hidden"
        aria-label="Your transactions file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void open(f);
          e.target.value = "";
        }}
      />

      {table && (
        <div>
          <p className="text-ash">
            <span className="text-bone">{table.name}</span> · {table.rows.toLocaleString("en")} rows · {table.header.length} columns
          </p>
          <table className="mt-6 w-full max-w-3xl text-[15px]">
            <tbody>
              {REQUIRED.map((f) => fieldRow(f, true))}
              {OPTIONAL.map((f) => fieldRow(f, false))}
              <tr className="border-t border-rule-soft">
                <td className="py-2.5 pr-6 text-ash">Dates like 11/2/2026</td>
                <td className="py-2.5" colSpan={2}>
                  <select className="inline-select text-bone" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as "auto" | "dmy" | "mdy")} aria-label="Order of day and month in slash dates">
                    <option value="auto">work it out</option>
                    <option value="mdy">month first</option>
                    <option value="dmy">day first</option>
                  </select>
                </td>
              </tr>
              <tr className="border-t border-rule-soft">
                <td className="py-2.5 pr-6 text-ash">Currency</td>
                <td className="py-2.5" colSpan={2}>
                  <select className="inline-select text-bone" value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency of your amounts">
                    {currencyList(rates, "EUR").map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </td>
              </tr>
            </tbody>
          </table>
          <div className="mt-8 flex flex-wrap gap-x-8 gap-y-3 text-[15px]">
            <button className="rounded-full bg-bone px-5 py-2 font-medium text-ground hover:bg-ash" onClick={analyse}>
              Analyse
            </button>
            <button className="link" onClick={drop}>
              Cancel
            </button>
          </div>
          {busy && <Working progress={progress} onCancel={stop} />}
          {size?.message && (
            <p role="status" className="mt-6 max-w-2xl text-[14px] text-declined">
              {size.message}
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-6 max-w-xl text-[15px] text-lost">
          {error}
        </p>
      )}
    </div>
  );
}
