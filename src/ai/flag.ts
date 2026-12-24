// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// AI scan: noticing, not coding.
//
// Every lens marks INSTANCES ("this is an emotional expression") and never proposes
// a code, theme, or interpretation — that part belongs to the researcher. Each lens
// maps to an established first-cycle coding method (Saldaña), which is what makes a
// pre-highlight pass defensible in a methods section. Transcription is the odd one
// out: it flags recogniser errors, feeding the double-click line editor.
import type { Line, LineFlags } from "../state/store";
import { callJson, estimateTokens, type Usage } from "./openai";
import type { Redaction } from "./redact";
import { packChunks, WINDOW_PACK, lineSize } from "./pack";

// The unit of work is still a window, never the corpus — what changed is that
// the window is measured in tokens rather than counted in lines, so a transcript
// of short utterances stops sending sixty requests that are 79% system prompt.
// There is no CHUNK constant any more: a count was the thing that was wrong.

// Cheap content hash (FNV-1a). Spans are stored against the hash of the line they
// were made on, so correcting a line silently invalidates them — no cache
// bookkeeping, and the AI can never point at text that no longer exists.
/** A line's record with the reading `text` belongs to in front. The record holds
    one reading and keeps the other's behind it (prevReading); everything that
    reads or writes marks asks through here, or the source's marks are gone from
    the page and the export the moment the translation is scanned. */
export function facing(f: LineFlags | undefined, text: string): LineFlags | undefined {
  if (!f?.prevReading || f.prevReading.hash !== hashLine(text)) return f;
  const { prevReading, ...behind } = f;
  return { ...prevReading, prevReading: behind };
}

export function hashLine(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// fix: transcription errors only — the exact replacement text, so the mark's
// popover can offer a one-click repair. Absent on other lenses and on scans
// made before the field existed (those get no Apply button until re-scanned).
export interface Flag { quote: string; reason: string; lens: string; fix?: string;
  /** who proposed this mark, and when ("AI · Luna · date"): per mark, since
      two runs by two models can mark the same line */
  model?: string; at?: string; runId?: string }

// Where a mark lying wholly inside a written span [from, to) of `was` sits in
// its replacement `fix`, or -1. Only words the replacement carries through at
// the SAME end count — a shared prefix or suffix ("slower" in "the first one
// was slower" → "[Paper] was slower") — because those are provably the same
// characters. Finding the quote anywhere in the fix is not: "it was it" →
// "[Paper] was it" carries the SECOND "it", and a mark on the first must not
// move onto it.
const carried = (was: string, fix: string, from: number, to: number) => {
  const head = to;                 // the mark and everything before it
  const tail = was.length - from;  // the mark and everything after it
  if (was.slice(0, head) === fix.slice(0, head)) return from;
  if (tail <= fix.length && was.slice(-tail) === fix.slice(-tail)) return fix.length - tail;
  return -1;
};

// Resolve before writing: a replacement can contain a later quote. Every mark
// is drawn at its quote's FIRST occurrence, so writing "[Digital map]" and then
// resolving "it" afresh landed it inside the new term. Positions are fixed once,
// against the text as it stood; a mark is kept only where its first occurrence
// still is the same words — moved by the writes before it, or carried through
// the replacement it sat inside — and dropped otherwise. Dropping is the safe
// direction: a missed mark is cheap, a misplaced one is a false quote.
export function applySpanFixes(before: string, spans: readonly Flag[], choose: (s: Flag) => boolean) {
  const located = spans.map((span) => {
    const at = before.indexOf(span.quote);
    return { span, at, end: at + span.quote.length, chosen: choose(span) && span.fix !== undefined };
  });
  const writes: typeof located = [];
  let text = "", cursor = 0;
  for (const hit of located.filter((h) => h.chosen && h.at >= 0).sort((a, b) => a.at - b.at)) {
    if (hit.at < cursor) continue; // overlapping marks keep the first, as the renderer does
    text += before.slice(cursor, hit.at) + hit.span.fix!; // literal text, including $-sequences
    cursor = hit.end;
    writes.push(hit);
  }
  text += before.slice(cursor);
  const kept = located.filter((hit) => {
    if (hit.chosen || hit.at < 0) return false;
    let shift = 0;
    for (const write of writes) {
      if (write.at < hit.end && hit.at < write.end) {
        const k = hit.at >= write.at && hit.end <= write.end
          ? carried(before.slice(write.at, write.end), write.span.fix!, hit.at - write.at, hit.end - write.at) : -1;
        return k >= 0 && text.indexOf(hit.span.quote) === write.at + shift + k;
      }
      if (write.end <= hit.at) shift += write.span.fix!.length - (write.end - write.at);
    }
    return text.indexOf(hit.span.quote) === hit.at + shift;
  }).map((hit) => hit.span);
  return { text, spans: kept, written: writes.length };
}

export interface Lens {
  id: string;
  label: string;   // checkbox + tooltip name
  method: string;  // the coding tradition it maps to (shown as the checkbox hint)
  color: string;   // notice underline; transcription keeps its amber error style
  instruction: string;
}

export const LENSES: Lens[] = [
  {
    id: "transcription", label: "Transcription errors", method: "feeds the line editor", color: "#e0a020",
    instruction: `Mark ONLY spans the speech recogniser probably got wrong: non-words and word salad ("two dance" for "too dense"); homophone confusions ("ticket marks" for "tick marks", "guest" for "guessed"); words implausible in context, especially domain terms; garbled proper nouns. Do NOT mark informal speech, filler, false starts, or grammatical errors — real speech is messy, and that is data. note = what's wrong, briefly. fix = the exact corrected text that should replace the quote (same casing and punctuation style as the surrounding line); leave fix empty if you cannot state the correction with confidence.`,
  },
  {
    id: "emotion", label: "Emotional expressions", method: "emotion coding", color: "#e0554f",
    instruction: `Mark expressed feelings — frustration, delight, anxiety, relief, embarrassment — whether named ("I was so annoyed") or performed ("ugh, this again"). note = the feeling, stated neutrally.`,
  },
  {
    id: "evaluation", label: "Likes & dislikes", method: "evaluation coding", color: "#3b82c4",
    instruction: `Mark evaluative judgments about the thing being studied — likes, dislikes, praise, complaints ("the legend was useless"). note = what is judged and the valence.`,
  },
  {
    id: "desire", label: "Desires & needs", method: "dramaturgical coding", color: "#8e6bc9",
    instruction: `Mark wishes, wants, needs, and imagined improvements concerning the thing being studied ("I wish it would just tell me"). note = what is wanted.`,
  },
  {
    id: "workaround", label: "Workarounds & strategies", method: "process coding", color: "#3fa860",
    instruction: `Mark described strategies or workarounds for coping with a problem ("so I zoom in and count the gridlines"). note = the strategy in a few words.`,
  },
  {
    id: "tension", label: "Tensions & contradictions", method: "versus coding", color: "#c98a2a",
    instruction: `Mark contradictions or ambivalence within the participant's own account ("it's great… but I never use it"). note = the two sides.`,
  },
  {
    id: "invivo", label: "Quotable phrasing", method: "in-vivo coding", color: "#2fa3a3",
    instruction: `Mark short, unusually vivid, metaphorical, or speaker-specific phrasings worth quoting verbatim — not routine emphasis, generic opinions, or common conversational phrases. note = why it stands out.`,
  },
];
// The contextualize run (ai/contextualize.ts) lands its proposals as marks under
// this lens: "the second one" → "[Beacon]", each with a `fix`. It is NOT in
// LENSES — the observation scan cannot be asked for it, it has its own gate —
// but every surface that draws a mark resolves its colour and label here.
export const SUBST_LENS = "substitute";
export const SUBST: Lens = {
  id: SUBST_LENS, label: "Substitution", method: "a bracketed term to write in", color: "#7c5cd6",
  instruction: "",
};
export const lensOf = (id: string) => LENSES.find((l) => l.id === id) ?? (id === SUBST_LENS ? SUBST : undefined);
// old persisted spans predate the lens field: they came from the transcription check
export const spanLens = (f: { lens?: string }) => f.lens ?? "transcription";
/** Can this replacement be written into a line? No newline, control or bidi
    override characters (bidi could make the Apply button's preview
    misrepresent the insertion), and no ballooning past any plausible
    rewrite of the quote. Shared with the contextualize sanitizer. */
export const lineSafe = (fix: string, quote: string) =>
  !/[\r\n\u0000-\u001f\u0085\u2028\u2029\u202a-\u202e]/.test(fix) && fix.length <= quote.length * 4 + 40;
/** A mark that is an EDIT to apply (transcription repair, substitution) rather
    than an observation to triage — substitutions are kept out of the
    Observations panel (transcription errors are listed there in their own
    group, never counted as coded), and both are retired by applyFix when the
    fix is written in. */
export const isRepair = (f: { lens?: string }) => spanLens(f) === "transcription" || spanLens(f) === SUBST_LENS;

const PREAMBLE = `You are scanning an automatic speech-recognition transcript of a research interview. Apply ONLY the scans listed below, marking instances for the researcher to review — you never create codes or themes and never summarise; each mark carries only the short note its scan asks for.

Each transcript line is three tab-separated fields: line_id<TAB>speaker<TAB>text.

Rules for every scan:
- Every line you were given is in scope, whoever speaks it — the researcher already chose which speakers to send.
- quote = the SHORTEST exact substring of the text field that carries the instance, copied character for character. Never quote the line id or the speaker field, and prefer a phrase over a whole line.
- Mark only what is clearly present. A transcript with few or no marks is a perfectly good answer.
- The same words may be marked under more than one scan when each scan independently applies.
- A disfluency is never an instance BY ITSELF: fillers (um, uh, er, hmm, "you know", "like"), false starts, stammers, and word repetitions are how people talk, not signal. A meaning-bearing interjection is different: "ugh, this again" plainly performs frustration and can be marked; a bare "Hmm" cannot.
- Text like [REDACTED_1] is a removed identifier. Never mark one, and never include one inside a quote — pick a shorter span without it.

Scans to apply:`;

export const buildSystem = (lensIds: string[]): string =>
  PREAMBLE + "\n" + LENSES.filter((l) => lensIds.includes(l.id))
    .map((l) => `\n[${l.id}] ${l.instruction}`).join("");

const schemaFor = (lensIds: string[]) => ({
  type: "object",
  properties: {
    flags: {
      type: "array",
      items: {
        type: "object",
        properties: {
          line_id: { type: "integer", description: "the id of the line the instance is in" },
          lens: { type: "string", enum: lensIds, description: "which scan this instance belongs to" },
          quote: { type: "string", description: "the exact substring, copied verbatim" },
          note: { type: "string", description: "the short note that scan asks for" },
          // strict json_schema mode forbids optional fields, so fix is always
          // present and "" outside the transcription scan
          fix: { type: "string", description: "transcription scan only: the exact corrected replacement for the quote; empty string for every other scan or when unsure" },
        },
        required: ["line_id", "lens", "quote", "note", "fix"],
        additionalProperties: false,
      },
    },
  },
  required: ["flags"],
  additionalProperties: false,
});

// `r` is the redaction the request will carry: packing raw text and sending
// redacted text is how a window lands at several times its measured size.
export const chunksOf = (lines: Line[], r?: Redaction): Line[][] =>
  packChunks(lines, (l) => lineSize(l, r), WINDOW_PACK);

// exactly what gets sent for one chunk — also what the preview shows the user.
// the speaker label is redacted too: transcripts often carry real names in that
// column, and a name the researcher listed must not leak just because it's a label.
export const renderChunk = (lines: Line[], r: Redaction): string =>
  lines.map((l) => `${l.id}\t${r.redact(l.speaker)}\t${r.redact(l.text)}`).join("\n");

export const estimateChunkTokens = (lines: Line[], r: Redaction, lensIds: string[]) =>
  estimateTokens(buildSystem(lensIds)) + estimateTokens(renderChunk(lines, r));

export async function scanChunk(opts: {
  key: string; model: string; lines: Line[]; lenses: string[]; redaction: Redaction; signal?: AbortSignal;
}): Promise<{ flags: Record<number, Flag[]>; dropped: number; droppedIds: Set<number>; usage: Usage }> {
  const { data, usage } = await callJson<{ flags: { line_id: number; lens: string; quote: string; note: string; fix?: string }[] }>({
    key: opts.key,
    model: opts.model,
    system: buildSystem(opts.lenses),
    user: renderChunk(opts.lines, opts.redaction),
    schemaName: "scan_instances",
    schema: schemaFor(opts.lenses),
    signal: opts.signal,
  });

  const byId = new Map(opts.lines.map((l) => [l.id, l]));
  const flags: Record<number, Flag[]> = {};
  // Four things below drop a mark, and every one of them used to drop it in
  // silence: a run where the model quoted text that is not in the transcript
  // reported "3 notices added" and looked like a quiet transcript rather than an
  // answer we could not use. Count them so the result can say so.
  let dropped = 0;
  // the lines an unusable answer was about, so the caller can leave just those
  // unscanned (an unknown line_id names no line: counted, but there is nothing to retry)
  const droppedIds = new Set<number>();
  const reply = data.flags ?? [];
  for (const f of reply) {
    const line = byId.get(f.line_id);
    if (!line) { dropped++; continue; }
    const drop = () => { dropped++; droppedIds.add(line.id); };
    if (!opts.lenses.includes(f.lens)) { drop(); continue; } // schema enum should prevent this; belt and braces
    // A mark ON a placeholder is meaningless — the model never saw the real term, so
    // it cannot judge it. Restoring one would highlight the participant's actual name.
    if (opts.redaction.hasPlaceholder(f.quote)) { drop(); continue; }
    // Otherwise map the quote back to the real text and DROP anything that isn't a
    // genuine substring — a hallucinated quote would highlight text that isn't there.
    const quote = opts.redaction.restore(f.quote);
    if (!quote || !line.text.includes(quote)) { drop(); continue; }
    // the fix rides only on transcription flags, restored through the same
    // redaction map; a fix that still contains a placeholder (or equals the
    // quote) is no fix at all. Lines are the data model's unit, so a fix must
    // stay a line-safe string: no newlines/control/bidi-override characters
    // (bidi could make the Apply button's preview misrepresent the insertion),
    // and no ballooning past any plausible repair of the quote.
    const fix = f.lens === "transcription" ? opts.redaction.restore(f.fix?.trim() ?? "") : "";
    const fixOk = fix && fix !== quote && !opts.redaction.hasPlaceholder(fix) && lineSafe(fix, quote);
    // one mark per lens and quote, which is what a rejection and its undo act
    // on: a repeat is the same finding, so it is skipped, not counted unusable
    const have = flags[f.line_id] ??= [];
    if (have.some((x) => x.lens === f.lens && x.quote === quote)) continue;
    have.push({
      // the note is shown in the mark popover and exported to
      // ai-observations.csv, both read by the researcher who listed the terms —
      // restore it like the quote beside it
      quote, reason: opts.redaction.restore(f.note ?? ""), lens: f.lens,
      ...(fixOk ? { fix } : {}),
    });
  }
  return { flags, dropped, droppedIds, usage };
}
