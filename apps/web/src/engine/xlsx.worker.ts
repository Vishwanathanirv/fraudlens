/// <reference lib="webworker" />
// Reads a spreadsheet off the main thread, so a large sheet does not freeze the page.
import { xlsxToTable } from "./xlsx";

self.onmessage = (e: MessageEvent<ArrayBuffer>) => {
  xlsxToTable(e.data).then(
    (table) => self.postMessage({ ok: true, table }),
    (err: Error) => self.postMessage({ ok: false, error: err.message }),
  );
};
