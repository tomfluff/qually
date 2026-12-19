// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Lookups and scroll memory the excerpt lists share (the Codebook's excerpts,
// Assist's Suggest queue and Observations), which hold thousands of segments.
// `linesIn` and `firstCover` answer once per item, where the plain versions —
// filter the whole transcript, find in every segment — made those lists
// quadratic; `byPid` buckets once per segments change, so a lookup searches one
// transcript, not the study.
import type { VirtualizerHandle } from "virtua";
import { projectGeneration } from "./sessionReset";

/** The lines whose ids fall in [start, end]. Binary-searches the start, so it
    relies on ids being kept ascending (rehydrate sorts them). */
export function linesIn<T extends { id: number }>(lines: readonly T[], start: number, end: number): T[] {
  let lo = 0, hi = lines.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (lines[mid].id < start) lo = mid + 1; else hi = mid; }
  const out: T[] = [];
  for (let i = lo; i < lines.length && lines[i].id <= end; i++) out.push(lines[i]);
  return out;
}

/** Segments bucketed by transcript, each bucket in the input's order — so a
    `find` within one answers exactly what the same `find` over all did. */
export function byPid<S extends { pid: string }>(segments: readonly S[], keep: (s: S) => boolean = () => true): Map<string, S[]> {
  const out = new Map<string, S[]>();
  for (const s of segments) {
    if (!keep(s)) continue;
    const b = out.get(s.pid);
    b ? b.push(s) : out.set(s.pid, [s]);
  }
  return out;
}

/** For one transcript's segments: the segment covering a line, the FIRST in
    input order when several overlap — what `segs.find(covers(id))` returned,
    without searching per line. Walks the transcript's real lines (`ids`,
    ascending), never the integers between them: ids may be timestamps, and a
    span across a wide gap holds two lines, not eleven thousand. Each line is
    claimed once, by the first segment to reach it; the skip pointers jump over
    claimed runs, so the build is linear in lines and the lookup O(1). */
export function firstCover<S extends { start: number; end: number }>(
  segs: readonly S[], ids: readonly number[],
): (id: number) => S | undefined {
  const at = new Map<number, S>();
  const skip: number[] = []; // claimed position -> a position past it
  const free = (i: number) => {
    let r = i;
    while (skip[r] !== undefined) r = skip[r];
    while (i !== r) { const n = skip[i]; skip[i] = r; i = n; } // path compression
    return r;
  };
  for (const s of segs) {
    let lo = 0, hi = ids.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ids[mid] < s.start) lo = mid + 1; else hi = mid; }
    for (let i = free(lo); i < ids.length && ids[i] <= s.end; i = free(i)) { at.set(ids[i], s); skip[i] = i + 1; }
  }
  return (id) => at.get(id);
}

/** Where a virtualized list is parked: its first row on screen, by key, and how
    far into it. A row, not a scrollTop: a virtualized list's pixels mean a
    different row once heights are re-estimated on remount, or once rows above
    come or go while it is away. */
export type Parked = { key: string; index: number; offset: number };
type Scroller = Pick<VirtualizerHandle, "scrollOffset" | "findItemIndex" | "getItemOffset" | "scrollToIndex">;

export function park(v: Scroller | null, rows: readonly { key: string }[]): Parked | null {
  if (!v || !rows.length) return null;
  const index = v.findItemIndex(v.scrollOffset);
  const row = rows[index];
  return row ? { key: row.key, index, offset: v.scrollOffset - v.getItemOffset(index) } : null;
}

/** A list's way-out cleanup: park it, unless the project changed since the
    list was mounted (`born`: projectGeneration() then). A project switch
    clears the parked spot (onProjectSwap), and the list it remounts can render
    the next project's rows first, at the old offset: anything parked after the
    switch, by the old list, would open the next project at the old one's row. */
export function parkOnLeave(v: Scroller | null, rows: readonly { key: string }[], put: (at: Parked | null) => void, born: number) {
  return () => { if (projectGeneration() === born) put(park(v, rows)); };
}

/** Back to where `park` left the list: the same row, or — when that row is gone
    (coded, rejected, filtered) — the row that took its place, from its top. */
export function unpark(v: Scroller | null, rows: readonly { key: string }[], at: Parked | null) {
  if (!v || !at || !rows.length) return;
  const i = rows.findIndex((r) => r.key === at.key);
  if (i >= 0) v.scrollToIndex(i, { offset: at.offset });
  else v.scrollToIndex(Math.min(at.index, rows.length - 1));
}
