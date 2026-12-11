import type { Table } from "./csv";

/** Reads an .xlsx in a worker; the file's bytes are handed over, never copied or sent anywhere. */
export function xlsxInWorker(buf: ArrayBuffer): Promise<Table> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./xlsx.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ ok: boolean; table?: Table; error?: string }>) => {
      w.terminate();
      if (e.data.ok) resolve(e.data.table!);
      else reject(new Error(e.data.error));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "The file couldn't be read."));
    };
    w.postMessage(buf, [buf]);
  });
}
