import type { Table } from "./csv";
import type { BuildResult, Mapping } from "./mapping";
import type { In, Out } from "./ingest.worker";

export type Progress = { phase: "parsing" | "building"; done: number; total: number };
export type Parsed = { header: string[]; preview: string[][]; rows: number };

/**
 * One file's worth of work in a worker. `cancel()` ends the worker, which frees everything it holds at once; a
 * cancelled call never resolves, so callers should check `cancelled` rather than wait.
 */
export class Ingest {
  private w: Worker | null = new Worker(new URL("./ingest.worker.ts", import.meta.url), { type: "module" });
  cancelled = false;
  onProgress: (p: Progress) => void = () => {};

  private ask<T extends Out["kind"]>(msg: In, want: T, transfer: Transferable[] = []): Promise<Extract<Out, { kind: T }>> {
    return new Promise((resolve, reject) => {
      const w = this.w;
      if (!w) return reject(new Error("Cancelled."));
      w.onmessage = (e: MessageEvent<Out>) => {
        const o = e.data;
        if (o.kind === "progress") return this.onProgress({ phase: o.phase, done: o.done, total: o.total });
        if (o.kind === "error") return reject(new Error(o.error));
        if (o.kind === want) resolve(o as Extract<Out, { kind: T }>);
      };
      w.onerror = (e) => reject(new Error(e.message || "The file couldn't be read."));
      w.postMessage(msg, transfer);
    });
  }

  parse(text: string): Promise<Parsed> {
    return this.ask({ kind: "parse", text }, "parsed");
  }
  /** A table made elsewhere, such as the .xlsx reader's. */
  useTable(table: Table): Promise<Parsed> {
    return this.ask({ kind: "table", table }, "parsed");
  }
  async build(map: Mapping, name: string, currency: string, dateOrder: "auto" | "dmy" | "mdy"): Promise<BuildResult> {
    return (await this.ask({ kind: "build", map, name, currency, dateOrder }, "built")).result;
  }
  cancel() {
    this.cancelled = true;
    this.w?.terminate();
    this.w = null;
  }
  /** Done with it: the dataset has been handed over. */
  close() {
    this.w?.terminate();
    this.w = null;
  }
}
