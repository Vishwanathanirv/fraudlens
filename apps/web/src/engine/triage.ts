/** Keyboard triage for the review queue: which key does what, and when it must keep out of the way. */

export type Action = "next" | "prev" | "approve" | "review" | "block" | "clear" | "link" | "file" | "help";

export type KeyLike = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; repeat?: boolean };
export type Target = { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null; closest?: (s: string) => unknown } | null;

/** Places where a letter is meant for the page, not for us: fields, and anything editable. */
export function typing(t: Target): boolean {
  if (!t) return false;
  const tag = (t.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (t.isContentEditable) return true;
  const ce = t.getAttribute?.("contenteditable");
  if (ce !== null && ce !== undefined && ce !== "false") return true;
  return !!t.closest?.("[contenteditable]:not([contenteditable=false])");
}

const KEYS: Record<string, Action> = { j: "next", k: "prev", a: "approve", r: "review", b: "block", u: "clear", c: "link", e: "file", "?": "help" };

/**
 * The action for a key press, or null if it is not ours. Ctrl, Cmd and Alt always pass through, so browser and
 * system shortcuts keep working; so do held-down repeats of anything that changes a mark. Arrow keys are returned only
 * when `arrows` says focus is inside the list, because elsewhere they scroll the page.
 */
export function actionFor(e: KeyLike, target: Target, arrows: boolean): Action | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (typing(target)) return null;
  if (arrows && e.key === "ArrowDown") return "next";
  if (arrows && e.key === "ArrowUp") return "prev";
  const a = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!a) return null;
  if (e.repeat && a !== "next" && a !== "prev") return null;
  return a;
}

/** The index after a step, kept inside the list. */
export const step = (i: number, n: number, dir: 1 | -1): number => (n <= 0 ? 0 : Math.min(n - 1, Math.max(0, i + dir)));

export type Mark = "approve" | "review" | "block";
export type Marked = { zone: Mark; fraud: boolean };

/** How the analyst's marks compare with the model's, and with the simulator's own labels. */
export function summary(rows: { model: Mark; mark: Mark | undefined; fraud: boolean }[]) {
  let n = 0;
  let agree = 0;
  let stopped = 0;
  let stoppedFraud = 0;
  let approvedFraud = 0;
  for (const r of rows) {
    if (!r.mark) continue;
    n++;
    if (r.mark === r.model) agree++;
    if (r.mark === "approve") {
      if (r.fraud) approvedFraud++;
    } else {
      stopped++;
      if (r.fraud) stoppedFraud++;
    }
  }
  return { n, agree, stopped, stoppedFraud, approvedFraud };
}
