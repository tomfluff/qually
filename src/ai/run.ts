// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// One AI run, as the researcher has to be told about it afterwards. A run is a
// plan of N requests; each is never sent, in flight, or done. How it ended is
// one of three things — done, stopped, failed — and a done run that landed
// nothing is told apart by WHY, because "nothing found", "all answers were
// unusable" and "all of it was already decided" send you to three different
// places. The receipt is built from this, so it cannot round a stopped run off
// to "the rest was not sent" while a request was still on the wire.

export type ReqStatus = "never" | "inflight" | "done";

/** What a run landed. `skipped`: proposals dropped because the item was already
    decided (coded, rejected, renamed away) — not the model's fault. `unusable`:
    answers the guard could not use — named a line or a code that wasn't sent. */
export interface RunTally { landed: number; unusable: number; skipped: number; costUsd: number }
export const emptyTally = (): RunTally => ({ landed: 0, unusable: 0, skipped: 0, costUsd: 0 });
export const addTally = (a: RunTally, b: Partial<RunTally>): RunTally => ({
  landed: a.landed + (b.landed ?? 0), unusable: a.unusable + (b.unusable ?? 0),
  skipped: a.skipped + (b.skipped ?? 0), costUsd: a.costUsd + (b.costUsd ?? 0),
});

export type RunEnd =
  | { kind: "done" }
  | { kind: "stopped" }
  | { kind: "failed"; at: number; error: string };

/** The four ways a finished run can have landed nothing, plus "some". */
export type Yield = "landed" | "nothing-found" | "all-unusable" | "all-decided" | "mixed-nothing";
export function yieldOf(t: RunTally): Yield {
  if (t.landed > 0) return "landed";
  if (t.unusable > 0 && t.skipped === 0) return "all-unusable";
  if (t.skipped > 0 && t.unusable === 0) return "all-decided";
  if (t.skipped > 0 && t.unusable > 0) return "mixed-nothing";
  return "nothing-found";
}

/** 1-based request numbers as a reader says them: "1", "1 and 3", "2–4". */
export function spanWords(idx: number[]): string {
  const ns = [...new Set(idx)].sort((a, b) => a - b).map((i) => i + 1);
  const runs: string[] = [];
  for (let k = 0; k < ns.length;) {
    let j = k;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    runs.push(j === k ? `${ns[k]}` : j === k + 1 ? `${ns[k]} and ${ns[j]}` : `${ns[k]}–${ns[j]}`);
    k = j + 1;
  }
  if (runs.length <= 1) return runs.join("");
  return `${runs.slice(0, -1).join(", ")} and ${runs.at(-1)}`;
}

// `label`: what a request covers, where a number alone says little ("P02")
const reqs = (idx: number[], total: number, label?: (i: number) => string) =>
  total === 1 ? "The request"
    : idx.length === 1 ? `Request ${idx[0] + 1}${label ? ` (${label(idx[0])})` : ""}`
      : `Requests ${spanWords(idx)}`;

export const indicesWhere = (s: ReqStatus[], v: ReqStatus) =>
  s.flatMap((x, i) => (x === v ? [i] : []));

/** The sentences a Stopped or Failed receipt says about the requests, in order:
    what finished, what was on the wire, what never left. `landedWords` is the
    feature's own noun for what lands ("candidate coding(s)"). */
export function requestStory(statuses: ReqStatus[], end: RunEnd, landed: number, noun: [string, string],
  label?: (i: number) => string): string[] {
  const total = statuses.length;
  const done = indicesWhere(statuses, "done");
  const inflight = indicesWhere(statuses, "inflight");
  const never = indicesWhere(statuses, "never");
  const out: string[] = [];
  if (done.length) {
    out.push(`${reqs(done, total, label)} finished: ${landed === 0 ? `no ${noun[1]} landed.`
      : `${landed} ${landed === 1 ? noun[0] : noun[1]} landed and ${landed === 1 ? "is" : "are"} kept.`}`);
  }
  if (inflight.length) {
    out.push(end.kind === "stopped"
      ? `${reqs(inflight, total, label)} had left your device when you stopped; it may be billed, and its answer was ignored.`
      : `${reqs(inflight, total, label)} failed after it left your device; it may be billed.`);
  }
  if (never.length) {
    out.push(`${reqs(never, total, label)} ${never.length === 1 ? "was" : "were"} never sent.`);
  }
  return out;
}

/** The dialog's one status line while a run is out: where it is, and what has
    landed so far. Spoken politely, once per request — not a ticking counter. */
export function progressLine(statuses: ReqStatus[], landed: number, noun: [string, string]): string {
  const n = statuses.length;
  if (n === 1) return "Waiting for the answer…"; // nothing lands before it
  const k = statuses.indexOf("inflight");
  const where = `Request ${k < 0 ? indicesWhere(statuses, "done").length : k + 1} of ${n}`;
  return `${where} · ${landed} ${landed === 1 ? noun[0] : noun[1]} so far`;
}

/** Try again resends only what never completed, and only for the inputs that
    were approved: a gate whose inputs changed since is a different request, and
    goes back to its preview for a fresh approval. */
export function retryPlan(statuses: ReqStatus[], approved: string, now: string): number[] | null {
  if (approved !== now) return null;
  const left = statuses.flatMap((s, i) => (s === "done" ? [] : [i]));
  return left.length ? left : null;
}
