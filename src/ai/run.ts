// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// One AI run, as the researcher has to be told about it afterwards. A run is a
// plan of N requests; each is never sent, in flight, or done. How it ended is
// one of three things — done, stopped, failed — and a done run that landed
// nothing is told apart by WHY, because "nothing found", "all answers were
// unusable" and "all of it was already decided" send you to three different
// places. The receipt is built from this, so it cannot round a stopped run off
// to "the rest was not sent" while a request was still on the wire.

import type { Line } from "../state/store";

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
  /** billed: what the request in flight cost is known, and in the tally */
  | { kind: "stopped"; billed?: boolean }
  | { kind: "failed"; at: number; error: string; billed?: boolean };

/** The run ended on a request that had left the device and never reported
    what it cost: the receipt's total leaves that request out, and says so. */
export const costUnknown = (statuses: ReqStatus[], end: RunEnd | null): boolean =>
  !!end && end.kind !== "done" && !end.billed && statuses.includes("inflight");

/** The receipt's cost, with what the total cannot include: the request that
    just failed or was stopped, and any such request of an earlier attempt
    (`earlier`), which a Try again that then succeeds must not make forgotten. */
export function costWords(statuses: ReqStatus[], end: RunEnd, earlier = 0): { label: string; left: string } {
  const now = costUnknown(statuses, end);
  const was = earlier ? `${earlier === 1 ? "an earlier attempt" : `${earlier} earlier attempts`} that may have been billed` : "";
  return {
    label: now ? "Cost so far" : "Cost",
    left: [now && `the request that ${end.kind === "failed" ? "failed" : "was stopped"}`, was].filter(Boolean).join(", or "),
  };
}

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
      : `Requests ${spanWords(idx)}` + (label ? ` (${[...new Set(idx.map(label))].join(", ")})` : "");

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
    out.push(`${reqs(done, total, label)} finished: ${landed === 0 ? `no ${noun[1]}.`
      : `${landed} ${landed === 1 ? noun[0] : noun[1]}, kept.`}`);
  }
  if (inflight.length) {
    const billed = end.kind !== "done" && end.billed;
    out.push(end.kind === "stopped"
      ? `${reqs(inflight, total, label)} was already sent when you stopped. OpenAI ${billed ? "billed it" : "may bill it"}. Its answer was ignored.`
      : `${reqs(inflight, total, label)} was sent before it failed. OpenAI ${billed ? "billed it" : "may bill it"}.`);
  }
  if (never.length) {
    out.push(`${reqs(never, total, label)} ${never.length === 1 ? "was" : "were"} not sent.`);
  }
  return out;
}

/** The dialog's one status line while a run is out: what it is doing, that
    the request has LEFT (and when), and what has landed so far. "Waiting…"
    alone did not say whether anything had been sent at all. Spoken politely,
    once per request — not a ticking counter; the clock is beside it, outside
    the live region. `doing` is the feature's verb ("Scanning"), `sentAt` when
    the request in flight left, `label` what request i covers ("P02"). */
export function progressLine(statuses: ReqStatus[], landed: number, noun: [string, string],
  { doing, sentAt, label }: { doing?: string; sentAt?: string; label?: (i: number) => string } = {}): string {
  const n = statuses.length;
  const k = statuses.indexOf("inflight");
  const at = sentAt && k >= 0 ? ` at ${clock(sentAt)}` : "";
  const head = doing ? `${doing}. ` : "";
  // nothing lands before a single request's answer, so there is no tally to give
  if (n === 1) return `${head}${k >= 0 ? `Sent${at}, waiting for OpenAI.` : "Sending to OpenAI."}`;
  const i = k < 0 ? Math.max(0, indicesWhere(statuses, "done").length - 1) : k;
  const where = `Request ${i + 1} of ${n}${label && i >= 0 ? ` (${label(i)})` : ""}${k >= 0 ? ` sent${at}` : ""}`;
  return `${head}${where}. ${landed} ${landed === 1 ? noun[0] : noun[1]} so far.`;
}
/** "14:02", in the reader's own clock */
export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Try again resends only what never completed, and only for the inputs that
    were approved: a gate whose inputs changed since is a different request, and
    goes back to its preview for a fresh approval. */
export function retryPlan(statuses: ReqStatus[], approved: string, now: string): number[] | null {
  if (approved !== now) return null;
  const left = statuses.flatMap((s, i) => (s === "done" ? [] : [i]));
  return left.length ? left : null;
}

/** A frozen plan's items as they read NOW, for a run's fingerprint. A gate
    whose live list shrinks as the run lands freezes its chunks at Send, and
    Try again resends those: an item edited since (a name taken out of a line)
    must change the fingerprint, so the run goes back through the gate rather
    than out with the old text. `show` is what of an item the request sends.
    Every item now under a key answers for it: two lines that share an id (a
    hand-edited file) cannot hide an edit to one behind the other. */
export function planNow<T>(plan: T[][], now: T[], key: (x: T) => unknown, show: (x: T) => unknown): unknown[][] {
  const at = new Map<unknown, unknown[]>();
  for (const x of now) { const k = key(x); at.set(k, [...(at.get(k) ?? []), show(x)]); }
  return plan.map((c) => c.map((x) => at.get(key(x)) ?? null));
}

/** A transcript's runs of one feature, as the choose lists say them: the last
    attempt with how it ended, and — when that one did not finish — the last
    run that did. A stopped run never reads as "run". Rows are grouped into
    runs by runId; a row from before run ids is a run of its own. */
export function runReadout(rows: readonly { at: string; outcome?: string; runId?: string }[],
  day: (iso: string) => string): string {
  if (!rows.length) return "not run yet";
  const runs = new Map<string, { at: string; ended: "done" | "stopped" | "failed" | "interrupted" }>();
  rows.forEach((r, i) => {
    const k = r.runId ?? `row${i}`;
    const was = runs.get(k);
    const ended = r.outcome === "aborted" ? "stopped" : r.outcome === "failed" ? "failed"
      : r.outcome === "interrupted" ? "interrupted" : "done";
    // a run that stopped or failed on any request did not finish; a later
    // Try again under the same id that completes it, did
    runs.set(k, { at: r.at, ended: !was || ended !== "done" ? ended
      : was.ended === "done" ? "done" : (was.at <= r.at ? "done" : was.ended) });
  });
  const all = [...runs.values()].sort((a, b) => a.at.localeCompare(b.at));
  const last = all.at(-1)!;
  if (last.ended === "done") return `last run ${day(last.at)}`;
  const done = all.filter((r) => r.ended === "done").at(-1);
  return `last run ${day(last.at)} (${last.ended})` + (done ? `, last finished ${day(done.at)}` : "");
}

/** The log rows of one of the two whole-codebook grouping runs. Both logged as
    "group" until 2026-12-25, so such a row counts for Sort into areas only when
    the areas on the map came from it; naming one area ("areas" too, but over the
    codes picked) counts for neither. */
export function groupingRows<T extends { task: string; pid: string; runId?: string }>(
  log: readonly T[], kind: "group" | "areas", areas: readonly { runId?: string }[]): T[] {
  const laid = new Set(areas.map((a) => a.runId));
  return log.filter((c) => c.pid === "(codebook)" && kind === (
    c.task === "group" && c.runId && laid.has(c.runId) ? "areas" : c.task));
}

/** What the map's "Where does this belong" writes as its log row's `pid`. */
export const wherePid = (codes: number) => `(where: ${codes} codes)`;
/** Consolidate's own log rows. "Where does this belong" logs the same task
    with its own `pid` since 2026-12-25; before that it wrote the one Consolidate
    for chosen codes writes, so an older row of it still counts here. */
export const consolidateRows = <T extends { task: string; pid: string }>(log: readonly T[]): T[] =>
  log.filter((c) => c.task === "reconcile" && !c.pid.startsWith("(where:"));

export type LineJob = { pid: string; lines: Line[] };

function briefFor(briefs: Record<string, string>, pid: string) {
  return Object.hasOwn(briefs, pid) ? briefs[pid] : briefs[""] ?? "";
}

export function transcriptJobs(pids: string[], read: (pid: string) => Line[],
  briefs: Record<string, string> = {}, excluded = new Set<string>()) {
  return pids.map((pid) => ({
    pid, brief: briefFor(briefs, pid),
    lines: excluded.size ? read(pid).filter((l) => !excluded.has(l.speaker.trim())) : read(pid),
  }));
}

export function windowJobs(sources: LineJob[], pack: (lines: Line[]) => Line[][],
  selection?: { pid: string | null; lines: Set<number> }, context?: Set<string>) {
  return sources.flatMap(({ pid, lines }) => {
    const ids = selection?.pid === pid ? selection.lines : null;
    const omitted = ids ? new Set(lines.filter((l) => !ids.has(l.id)).map((l) => l.id)) : undefined;
    return pack(ids ? lines.filter((l) => ids.has(l.id)) : lines)
      .filter((chunk) => !context || chunk.some((l) => !context.has(l.speaker.trim())))
      .map((chunk) => ({ pid, lines: chunk, omitted }));
  });
}

export function speakerCounts(sources: LineJob[]) {
  const counts = new Map<string, number>();
  for (const { lines } of sources) for (const l of lines) {
    const name = l.speaker.trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts];
}

export function jobFingerprint<T extends { pid: string }>(jobs: T[], settings: unknown, inputs: (job: T) => unknown) {
  return JSON.stringify([settings, jobs.map((j) => [j.pid, inputs(j)])]);
}

// A run-only draft can hide a change to the saved brief between attempts.
export const lineInputs = (j: LineJob & { brief?: string }, saved?: Record<string, string>) =>
  [j.brief, saved && briefFor(saved, j.pid), j.lines.map((l) => [l.id, l.speaker, l.text])];

// Scan's live queue shrinks as flags land. Resolve the frozen IDs within
// their own transcript, including every occurrence of a duplicate ID.
export function scanFingerprint(jobs: LineJob[], read: (pid: string) => Line[], settings: unknown) {
  const byPid = new Map<string, Line[][]>();
  for (const { pid, lines } of jobs) {
    if (!byPid.has(pid)) byPid.set(pid, []);
    byPid.get(pid)!.push(lines);
  }
  return jobFingerprint([...byPid].map(([pid, chunks]) => ({ pid, chunks })), settings,
    ({ pid, chunks }) => planNow(chunks, read(pid), (l) => l.id, (l) => [l.speaker, l.text]));
}
