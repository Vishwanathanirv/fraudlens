/**
 * The policy a team runs today, as a baseline for the recommended one. Two ways to know it:
 *   the file's own decision column (what really happened to each payment), or
 *   two lines the user types in (block at, review from).
 * Either is priced exactly as the recommended policy is: same costs, same team, same review queue.
 *
 * A file with a decision column also tells us which payments were blocked. Their fraud is usually
 * never observed (a blocked payment never completes, so no chargeback arrives), so the labels there
 * are not evidence. `withoutBlocked` leaves them out.
 */
import { subset, type Dataset } from "./dataset";
import { evaluate, type Band, type Costs, type Outcome, type Staffing, type Thresholds } from "./policy";

const BLOCK = /block|declin|reject|den(y|ied)|refus|cancel|fail/i;
const REVIEW = /review|manual|challenge|step.?up|3ds|verif|hold|pending|investig|escalat/i;
const APPROVE = /approv|accept|allow|pass|success|complet|clear|\bok\b/i;

export type Decisions = { band: Band[]; blocked: number; reviewed: number; approved: number; unread: string[] };

/** A decision column read as block, review or approve. Null when it says nothing about blocking or review. */
export function readDecisions(values: readonly string[] | undefined): Decisions | null {
  if (!values || !values.length) return null;
  const band: Band[] = [];
  const unread = new Map<string, number>();
  let blocked = 0;
  let reviewed = 0;
  let approved = 0;
  for (const raw of values) {
    const v = raw.trim();
    if (BLOCK.test(v)) {
      band.push("block");
      blocked++;
    } else if (REVIEW.test(v)) {
      band.push("review");
      reviewed++;
    } else {
      band.push("approve");
      if (APPROVE.test(v)) approved++;
      else unread.set(v, (unread.get(v) ?? 0) + 1);
    }
  }
  if (blocked + reviewed === 0) return null;
  return { band, blocked, reviewed, approved, unread: [...unread.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v]) => v || "(empty)") };
}

export type Current = { kind: "column"; read: Decisions } | { kind: "lines"; th: Thresholds };

/** What the user's current policy is, if we can tell: typed lines first, then the file's decision column. */
export function currentOf(d: Dataset, lines: Thresholds | null): Current | null {
  if (lines) return { kind: "lines", th: lines };
  const read = readDecisions(d.cats.decision);
  return read ? { kind: "column", read } : null;
}

/** The current policy's outcome: the same pricing and the same review team as the recommended policy. */
export function currentOutcome(d: Dataset, model: string, c: Current, costs: Costs, staffing: Staffing): Outcome {
  if (c.kind === "lines") return evaluate(d, model, c.th, costs, staffing);
  // Every payment is approved by score; the file's own decision then lifts it to review or block.
  const rank: Record<Band, number> = { approve: 0, review: 1, block: 2 };
  const force = Uint8Array.from(c.read.band, (b) => rank[b]);
  return evaluate(d, model, { block: Infinity, review: Infinity }, costs, staffing, force);
}

/** The file with the payments its own policy blocked left out, because their fraud was never observed. `cut` also drops payments after that time. */
export function withoutBlocked(d: Dataset, read: Decisions, cut = Infinity): Dataset {
  return subset(d, (i) => d.t[i] <= cut && read.band[i] !== "block");
}
