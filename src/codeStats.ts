// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// How much evidence a code carries, and the orders you can put codes in. Every
// list of codes in the app (transcript sidebar, Codebook, Assist Definitions,
// Draft-definitions picker) reads the same because they all come through here —
// and the first three share one ui.codeSort setting on top of it.
import { norm } from "./contract/segments";
import type { Segment, State } from "./state/store";

export interface CodeStat { segs: number; pids: number }

// accepted segments only — a candidate or rejected coding is not evidence the
// researcher has stood behind, and the counts are read as "what I have coded"
export function codeStats(
  segments: Segment[],
  transcripts: Record<string, unknown>,
): Record<string, CodeStat> {
  const pidSets: Record<string, Set<string>> = Object.create(null);
  const out: Record<string, CodeStat> = Object.create(null);
  for (const s of segments) {
    if (s.status !== "accepted" || !Object.hasOwn(transcripts, s.pid)) continue;
    (out[s.code] ??= { segs: 0, pids: 0 }).segs++;
    (pidSets[s.code] ??= new Set()).add(s.pid);
  }
  for (const c in out) out[c].pids = pidSets[c].size;
  return out;
}

// labels name the ORDER, not just the key — "Excerpts" alone didn't say most-first
export const SORTS = [
  { id: "name", label: "A–Z" },
  { id: "excerpts", label: "Most excerpts" },
  { id: "transcripts", label: "Most transcripts" },
] as const;
export type SortBy = (typeof SORTS)[number]["id"];

// Count sorts run high → low (the point is "what have I coded most"), and fall
// back to the name so equal counts keep a stable, readable order rather than
// whatever order the segments happened to arrive in.
export function sortCodes(names: string[], stats: Record<string, CodeStat>, by: SortBy): string[] {
  const n = (c: string) => stats[c] ?? { segs: 0, pids: 0 };
  return [...names].sort((a, b) => {
    if (by === "excerpts" && n(a).segs !== n(b).segs) return n(b).segs - n(a).segs;
    if (by === "transcripts" && n(a).pids !== n(b).pids) return n(b).pids - n(a).pids;
    return a.localeCompare(b);
  });
}

/** Codes from `anchor` to `code`, either way round, in the order they are shown. */
export const codeRange = (shown: string[], anchor: string, code: string): string[] => {
  const [lo, hi] = [shown.indexOf(anchor), shown.indexOf(code)].sort((a, b) => a - b);
  return shown.slice(lo, hi + 1);
};

type Coded = Pick<State, "codebook" | "segments">;
/** The names these codes go by now: a rename keeps the codebook entry, a merge
    moves the excerpts. A name that can't be followed (a deleted code) stays, so
    undoing the delete finds it still chosen. */
export function followCodes(names: string[], was: Coded, now: Coded): string[] {
  return names.map((name) => {
    if (Object.hasOwn(now.codebook, name) || !Object.hasOwn(was.codebook, name)) return name;
    const codes = Object.keys(now.codebook);
    const same = codes.find((c) => now.codebook[c] === was.codebook[name]);
    if (same) return same;
    const sids = new Set(was.segments.filter((s) => norm(s.code) === norm(name)).map((s) => s.sid));
    const moved = now.segments.find((s) => sids.has(s.sid));
    return (moved && codes.find((c) => norm(c) === norm(moved.code))) ?? name;
  });
}

export type AskOff = { pids: string[]; codes: string[] };
type Scoped = Coded & Pick<State, "transcripts">;
/** What you left out of a question stays left out under its new name. Only a
    rename: what is merged into a code that is in, is in. */
export function followOff(off: AskOff, was: Scoped, now: Scoped): AskOff {
  const pids = off.pids.map((p) => {
    if (Object.hasOwn(now.transcripts, p) || !Object.hasOwn(was.transcripts, p)) return p;
    // a rename keeps the transcript itself, and its codings
    const sids = new Set(was.segments.filter((s) => s.pid === p).map((s) => s.sid));
    return Object.keys(now.transcripts).find((x) => now.transcripts[x] === was.transcripts[p])
      ?? now.segments.find((s) => sids.has(s.sid))?.pid ?? p;
  });
  const codes = followCodes(off.codes, was, now)
    .map((c, i) => (c !== off.codes[i] && Object.hasOwn(was.codebook, c) ? off.codes[i] : c));
  return { pids, codes };
}
