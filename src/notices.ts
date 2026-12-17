// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Observations worklist, derived from the scan's marks. One function for the
// list and for the Assist menu's count, so the badge can never promise a row the
// panel does not show (it used to count marks a line edit had already retired).
import { linesOf, type LineFlags, type Segment, type Line } from "./state/store";
import { hashLine, spanLens, SUBST_LENS } from "./ai/flag";
import type { Lang } from "./lineText";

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
  model?: string; at?: string;
}

/** Every live mark across `pids`, in pid + line order, hashed against the
    reading. Substitutions are left out: they are Contextualize's worklist. */
export function collectNotices(
  pids: readonly string[], transcripts: Record<string, { lines: Line[] }>,
  aiFlags: Record<string, LineFlags>, segments: readonly Segment[], lang: Lang,
): Notice[] {
  const out: Notice[] = [];
  for (const pid of pids) {
    if (!transcripts[pid]) continue;
    // the reading language, like the transcript: a mark is hashed against the
    // text it was made on, so asking in the other reading showed an empty
    // panel for marks that were on screen a tab away
    for (const l of linesOf(transcripts, lang, pid)) {
      const f = aiFlags[`${pid}:${l.id}`];
      if (!f || !f.spans.length || f.hash !== hashLine(l.text)) continue;
      for (const sp of f.spans) {
        const lens = spanLens(sp);
        if (lens === SUBST_LENS) continue;
        const repair = lens === "transcription";
        const cover = repair ? undefined
          : segments.find((sg) => sg.pid === pid && sg.status !== "rejected" && sg.start <= l.id && l.id <= sg.end);
        out.push({ pid, id: l.id, speaker: l.speaker, text: l.text, quote: sp.quote, reason: sp.reason, lens,
          codedAs: cover?.code ?? null, ...(repair && sp.fix ? { fix: sp.fix } : {}),
          ...(sp.model ? { model: sp.model } : {}), ...(sp.at ? { at: sp.at } : {}) });
      }
    }
  }
  return out;
}
