// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Observations worklist, derived from the scan's marks. One function for the
// list and for the Assist menu's count, so the badge can never promise a row the
// panel does not show (it used to count marks a line edit had already retired).
import { linesOf, type LineFlags, type Segment, type Line } from "./state/store";
import { facing, hashLine, spanLens, SUBST_LENS } from "./ai/flag";
import type { Lang } from "./lineText";
import { byPid, firstCover } from "./segIndex";

// One AI observation, resolved against the current text (a stale hash means the line
// was edited since the scan — those don't appear) and against your segments (an
// instance is "coded" once any non-rejected segment covers its line).
export interface Notice {
  pid: string; id: number; speaker: string; text: string;
  quote: string; reason: string; lens: string;
  /** null for a transcription error: coding the line does not settle a misheard word */
  codedAs: string | null;
  /** a transcription error's replacement; absent when the model was unsure,
      and on scans made before the field existed */
  fix?: string;
  /** the mark's provenance */
  model?: string; at?: string; runId?: string;
}

/** Every live mark across `pids`, in pid + line order, hashed against the
    reading. Substitutions are left out: they are Contextualize's worklist. */
export function collectNotices(
  pids: readonly string[], transcripts: Record<string, { lines: Line[] }>,
  aiFlags: Record<string, LineFlags>, segments: readonly Segment[], lang: Lang,
): Notice[] {
  const out: Notice[] = [];
  // the covering segments, bucketed once: each observation used to search
  // every segment in the study, and a verdict anywhere re-ran it
  const live = byPid(segments, (sg) => sg.status !== "rejected");
  for (const pid of pids) {
    if (!transcripts[pid]) continue;
    // indexed on this transcript's first observation, not up front: a plain
    // find per observation was still quadratic within one long transcript
    let cover: ((id: number) => Segment | undefined) | undefined;
    // the reading language, like the transcript: a mark is hashed against the
    // text it was made on, so asking in the other reading showed an empty
    // panel for marks that were on screen a tab away
    const lines = linesOf(transcripts, lang, pid);
    for (const l of lines) {
      const f = facing(aiFlags[`${pid}:${l.id}`], l.text);
      if (!f || !f.spans.length || f.hash !== hashLine(l.text)) continue;
      for (const sp of f.spans) {
        const lens = spanLens(sp);
        if (lens === SUBST_LENS) continue;
        const repair = lens === "transcription";
        if (!repair) cover ??= firstCover(live.get(pid) ?? [], lines.map((x) => x.id));
        const covering = repair ? undefined : cover!(l.id);
        out.push({ pid, id: l.id, speaker: l.speaker, text: l.text, quote: sp.quote, reason: sp.reason, lens,
          codedAs: covering?.code ?? null, ...(repair && sp.fix ? { fix: sp.fix } : {}),
          ...(sp.model ? { model: sp.model } : {}), ...(sp.at ? { at: sp.at } : {}),
          ...(sp.runId ? { runId: sp.runId } : {}) });
      }
    }
  }
  return out;
}
