/// <reference lib="webworker" />
// Reads and builds a large file off the main thread. The table stays in this worker, so the page holds only the
// finished dataset; every ten thousand rows it says how far it has got.
import { parseTable, type Table } from "./csv";
import { buildDataset, type Mapping } from "./mapping";

export type In =
  | { kind: "parse"; text: string }
  | { kind: "table"; table: Table }
  | { kind: "build"; map: Mapping; name: string; currency: string; dateOrder: "auto" | "dmy" | "mdy" };

export type Out =
  | { kind: "progress"; phase: "parsing" | "building"; done: number; total: number }
  | { kind: "parsed"; header: string[]; preview: string[][]; rows: number }
  | { kind: "built"; result: ReturnType<typeof buildDataset> }
  | { kind: "error"; error: string };

let table: Table | null = null;
const send = (m: Out) => self.postMessage(m);
const PREVIEW = 5;

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.kind === "parse") {
      table = parseTable(m.text, (done, total) => send({ kind: "progress", phase: "parsing", done, total }));
    } else if (m.kind === "table") {
      table = m.table;
    } else {
      if (!table) throw new Error("There is no file open.");
      send({ kind: "built", result: buildDataset(table, m.map, m.name, m.currency, { dateOrder: m.dateOrder, onProgress: (done, total) => send({ kind: "progress", phase: "building", done, total }) }) });
      return;
    }
    send({ kind: "parsed", header: table.header, preview: table.rows.slice(0, PREVIEW), rows: table.rows.length });
  } catch (err) {
    send({ kind: "error", error: (err as Error).message });
  }
};
