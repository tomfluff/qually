// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// F8 of AI-ASSIST.md: find passages across the corpus.
//
// Every other AI read in this app is anchored to one transcript. This one flips
// the axis — say what you are looking for, then say where to look — which makes
// it the first run that can span a whole study, and the consent gate carries
// that weight: the cost is broken down per transcript, because one total hides
// which file is expensive.
//
// Two ways to say what you are looking for, ONE landing. Both produce candidate
// codings, reviewed in the machinery that already exists:
//
//   by code     — one or more codes from the codebook. The saturation question:
//                 "where else does this apply?" Goes through ai/suggest.ts, which
//                 already answers exactly this for one transcript.
//   by question — a name and a description for something NOT in the codebook yet.
//                 The researcher writes both, so the code is theirs before the
//                 model reads a line: F3's rule that the AI never invents a code
//                 is kept by construction rather than by a guard.
//
// The second mode deliberately does not invent a third kind of object. An
// earlier draft had "findings" living in their own list with their own dismissal
// memory and their own export column. Naming the thing you are looking for is
// what a codebook entry IS — a name and a definition — so a question search is a
// code search for a code that does not exist yet, and everything downstream
// (the worklist, accept/reject, rejection memory, undo, exports, the ledger)
// works without knowing this feature happened.
import { useEffect, useMemo, useRef, useState } from "react";
import { linesOf, parkedCodes, useStore, guessQuiet, type Line } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor, type Redaction } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { norm } from "../contract/segments";
import { chunksOf, estimateSuggestTokens, renderSuggestChunk, suggestChunk,
  overlapsExisting, SUGGEST_EXEMPLARS, type SuggestCode } from "../ai/suggest";
import { findChunksOf, estimateFindTokens, renderFindChunk, findChunk } from "../ai/find";
import { lineSize, WINDOW_PACK, codedLines } from "../ai/pack";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { progressLine } from "../ai/run";
import { reviewRun } from "../reviewRun";
import { CodePickBar, CodePickRow, type CodePick } from "./CodePicker";
import { sortCodes, type SortBy } from "../codeStats";

/** Whose speech may carry a hit, ride along as context, or not be sent at all.
    The third state is not a cost control: it is the only way to keep a
    speaker's words off the wire, which is a consent question. */
type Voice = "code" | "context" | "exclude";

// Count every field the window redacts so consent and both log paths agree.
const lineRedactions = (lines: Line[], r: Redaction) => lines.reduce((n, l) =>
  n + r.count(l.text) + r.count(l.speaker)
    + (l.coded ?? []).reduce((m, name) => m + r.count(name), 0), 0);

// Opened from the Assist panel (a button that is always there) and from any
// code's own menu (which unmounts the row that opened it). The host captures
// whatever was focused BEFORE the dialog attaches — by the time the modal is
// mounted its own first control has already taken focus and the opener is no
// longer recoverable, which is how a menu-launched dialog drops a keyboard user
// on <body> when it closes. Same pattern, and same reason, as DefineHost.
let openFn: ((codes?: string[]) => void) | null = null;
export function openFind(codes?: string[]) { openFn?.(codes); }

export function FindHost() {
  const [open, setOpen] = useState<{ codes: string[] } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    openFn = (codes) => {
      opener.current = document.activeElement as HTMLElement | null;
      setOpen({ codes: codes ?? [] });
    };
    return () => { openFn = null; };
  }, []);
  if (!open) return null;
  return (
    <FindModal initialCodes={open.codes} onClose={() => {
      setOpen(null);
      // The opener is often ALREADY GONE: from a code's menu it is the menu item,
      // which unmounts with the menu in the same commit this dialog mounts. So
      // fall back to a home the way useMenuFocus does, rather than leaving a
      // keyboard user on <body> with Tab restarting from the top of the page.
      if (opener.current?.isConnected) { opener.current.focus(); return; }
      document.querySelector<HTMLElement>(
        ".cbList, .cbSide, .sideList, .codeList, [role=listbox], .mapCanvas")?.focus();
    }} />
  );
}

export function FindModal({ initialCodes = [], onClose }: {
  initialCodes?: string[]; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const codebook = useStore((s) => s.codebook);
  const segments = useStore((s) => s.segments);
  const lang = useStore((s) => s.ui.lang);
  const ai = useStore((s) => s.ai);
  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  const [mode, setMode] = useState<"codes" | "question">("codes");
  // Every transcript ticked to start with. SuggestModal deliberately preselects
  // NOTHING, "so a reflex click can't spend money" — waived here on purpose,
  // because the corpus IS the point of this run and an empty selection would
  // make the common case a chore. What keeps the principle is that Send always
  // carries the request count, and the per-transcript rows say where it comes
  // from before anything is sent.
  const [pids, setPids] = useState<Set<string>>(() => new Set(Object.keys(transcripts)));
  const [focus, setFocus] = useState<Set<string>>(() => new Set(initialCodes));
  // Set-aside codes are out of the working codebook, and out of this list by
  // default — but "take everything I set aside and look for more of it" is a
  // real question, so they can be shown. Showing is all this does: what is
  // ticked is the selection (see codesInList).
  const [withParked, setWithParked] = useState(false);
  // Where in a transcript to read: the whole of it, or only the lines already
  // inside an accepted excerpt — sent once each, whatever they carry, with
  // their codes named — for "what else applies to what I have coded?"
  const [scope, setScope] = useState<"all" | "coded">("all");
  const [codeQuery, setCodeQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");

  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const all = useMemo(() => Object.keys(transcripts).sort(), [transcripts]);
  const chosen = useMemo(() => all.filter((p) => pids.has(p)), [all, pids]);

  // One speaker setting across the whole selection, keyed by label. Speakers are
  // consistent between files of a study far more often than not (P and R), and a
  // per-transcript matrix would be a grid to operate at a large text size for a
  // distinction almost nobody draws. A label absent from a transcript simply
  // does not apply there.
  const voices = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of chosen) {
      for (const l of linesOf(transcripts, lang, p)) m.set(l.speaker.trim(), (m.get(l.speaker.trim()) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [chosen, transcripts, lang]);
  const [voice, setVoice] = useState<Record<string, Voice>>({});
  // Default the interviewer to context by the same whole-label guess the speaker
  // map uses. Recomputed as the selection grows, but never over a choice already
  // made — changing what a researcher set is worse than leaving a new label at
  // its default.
  useEffect(() => {
    const quiet = new Set(guessQuiet(voices.map(([s]) => s)));
    setVoice((cur) => {
      const next = { ...cur };
      let changed = false;
      for (const [s] of voices) {
        if (next[s]) continue;
        next[s] = quiet.has(s) ? "context" : "code";
        changed = true;
      }
      return changed ? next : cur;
    });
  }, [voices]);

  const context = useMemo(
    () => new Set(Object.entries(voice).filter(([, v]) => v === "context").map(([s]) => s)), [voice]);
  const excluded = useMemo(
    () => new Set(Object.entries(voice).filter(([, v]) => v === "exclude").map(([s]) => s)), [voice]);

  // The codebook as the model reads it — definitions plus a couple of real
  // excerpts to anchor each code's meaning.
  //
  // The exemplars are DRAWN FROM SCOPE, which SuggestModal does not have to
  // worry about because it only ever reads one transcript. Here the scope is a
  // choice the researcher made, and an exemplar is participant speech: pulling
  // one from the whole project would send quotes out of transcripts they did not
  // tick, and out of the mouth of a speaker they set to "not sent", inside the
  // codebook that rides every request. The gate promises what leaves; this is
  // what makes the promise true rather than nearly true.
  const bookFor = useMemo(() => (names: string[]): SuggestCode[] => names.map((n) => {
    const ex: string[] = [];
    for (const s of segments) {
      if (s.status !== "accepted" || s.code !== n) continue;
      if (!pids.has(s.pid) || !transcripts[s.pid]) continue;          // only where they chose to look
      const ls = linesOf(transcripts, lang, s.pid);
      // and never a quote whose speech they withheld
      if (ls.some((l) => l.id >= s.start && l.id <= s.end && excluded.has(l.speaker.trim()))) continue;
      const e = segExcerpt(s, ls).excerpt;
      if (e) ex.push(e);
      if (ex.length === SUGGEST_EXEMPLARS) break;
    }
    return { name: n, def: codebook[n]?.def ?? "", excerpts: ex };
  }), [segments, transcripts, lang, codebook, pids, excluded]);

  // In question mode the code does not exist yet, so it has no excerpts to
  // anchor it — the researcher's own description is the whole definition, which
  // is why the field is not optional.
  // A selection is a list of NAMES. Renaming a picked code while this dialog is
  // open used to leave the old name in `focus`, and bookFor mapped it
  // unconditionally — so a request went out for a code that no longer exists,
  // with no definition and no exemplars, and every proposal it produced was
  // then thrown away by the hasOwn guard. Money spent, nothing added, counts
  // wrong. Only live names are sent; the ones that vanished are named below.
  const live = useMemo(() => codesInList(codebook, focus, withParked), [codebook, focus, withParked]);
  const parked = useMemo(() => parkedCodes(codebook), [codebook]);
  const picked = useMemo(() => [...focus].filter((c) => live.has(c)), [focus, live]);
  const pickedParked = picked.filter((c) => codebook[c]?.parked).length;
  const stale = useMemo(() => [...focus].filter((c) => !Object.hasOwn(codebook, c)), [focus, codebook]);

  const codes = useMemo<SuggestCode[]>(() => (mode === "codes"
    ? bookFor(picked)
    : [{ name: name.trim(), def: about.trim(), excerpts: [] }]), [mode, picked, bookFor, name, about]);

  // ONE construction, used by the estimate, the preview and the request. They
  // were built separately and differed by the trim, so the gate previewed bytes
  // that were not quite the bytes that left.
  const question = `${name.trim()}\n${about.trim()}`;

  // Per transcript: the lines that will actually be sent, and how they pack.
  const perPid = useMemo(() => chosen.map((p) => {
    const everyLine = linesOf(transcripts, lang, p);
    // coded scope: only lines inside an ACCEPTED excerpt, each once, carrying
    // the names of every code over it (see codedField). Candidates and
    // rejections are not evidence of what a line is about, so they neither
    // admit a line nor label it.
    const codedBy = scope === "coded" ? codedLines(everyLine, segments, p) : new Map<number, string[]>();
    const lines = everyLine
      .filter((l) => !excluded.has(l.speaker.trim()) && (scope === "all" || codedBy.has(l.id)))
      .map((l) => (scope === "coded" ? { ...l, coded: codedBy.get(l.id) } : l));
    // A transcript where every remaining speaker is context-only cannot yield
    // anything: the sanitizer drops a hit made only of background speech, so the
    // request would be paid for and its answer thrown away. Not sent at all.
    // every id of the transcript that is NOT going: a withheld speaker's lines,
    // and in coded scope every uncoded line too — a range may span neither
    const sent = new Set(lines.map((l) => l.id));
    const omitted = new Set(everyLine.filter((l) => !sent.has(l.id)).map((l) => l.id));
    const usable = lines.some((l) => !context.has(l.speaker.trim()));
    if (!usable) return { pid: p, lines: [] as Line[], chunks: [] as Line[][], tok: 0, usable, omitted };
    // Withholding a speaker leaves GAPS, and a range must never span one — that
    // would code speech the researcher deliberately kept off the wire. The first
    // version enforced it by BREAKING the window at every gap, which is correct
    // and ruinous: withholding an interleaved speaker turned 150 surviving lines
    // into 150 one-line requests, each paying the full system prompt and prefix
    // — 3 requests and 7.8k tokens became 150 and 70k, for half the transcript.
    // The rule now lives in the sanitizer (`omitted`), where it costs nothing,
    // and the prompt tells the model ids may skip. The window stays whole.
    const chunks = mode === "codes"
      ? chunksOf(lines as Line[], red, context)
      : findChunksOf(lines as Line[], red, context);
    const tok = chunks.reduce((n, c) => n + (mode === "codes"
      ? estimateSuggestTokens(c, codes, red, context)
      : estimateFindTokens(c, question, red, context)), 0);
    return { pid: p, lines, chunks, tok, usable, omitted };
  }), [chosen, transcripts, lang, excluded, mode, red, context, codes, question, scope, segments]);

  const requests = requestCount(perPid);
  const inTok = perPid.reduce((n, x) => n + x.tok, 0);
  const sentLines = perPid.reduce((n, x) => n + x.lines.length, 0);
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(sentLines * 6)));
  // What the STABLE half of each request substitutes — the codebook in one mode,
  // the researcher's own name and description in the other. Defined once so the
  // gate, the success row and the failure row cannot disagree about it.
  const askedRedactions = useMemo(() => (mode === "codes"
    ? codes.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0)
    : red.count(question)), [mode, codes, red, question]);
  const redactions = useMemo(() => perPid.reduce((n, x) =>
    n + lineRedactions(x.lines, red), 0)
    // the stable half rides EVERY request, so the gate counts it per request
    + askedRedactions * requestCount(perPid), [perPid, red, askedRedactions]);

  // A single line whose own rendered size passes the hard cap is still sent —
  // dropping it would lose coverage — but it goes alone and may not fit the
  // model's context. packRun names these; nothing was surfacing them, so the
  // gate enabled Send on a request that could only fail after consent.
  const oversize = useMemo(() => perPid.flatMap((x) =>
    x.lines.filter((l) => lineSize(l, red, context) > WINDOW_PACK.hardCap)
      .map((l) => `${x.pid}:${l.id}`)), [perPid, red, context]);

  const first = perPid.find((x) => x.chunks.length);
  const preview = !first ? ""
    : mode === "codes"
      ? renderSuggestChunk(first.chunks[0].slice(0, 6), codes, red, context)
      : renderFindChunk(first.chunks[0].slice(0, 6), question, red, context);

  // Every live code with what it rests on. Counts come from ACCEPTED segments
  // in loaded transcripts, the same basis the Draft-definitions list uses, so
  // the two dialogs cannot disagree about how big a code is.
  const rows = useMemo<CodePick[]>(() => {
    const by = new Map<string, { segs: number; pids: Set<string> }>();
    for (const s of segments) {
      if (s.status !== "accepted" || !transcripts[s.pid]) continue;
      const e = by.get(s.code) ?? { segs: 0, pids: new Set<string>() };
      e.segs++; e.pids.add(s.pid);
      by.set(s.code, e);
    }
    return [...live].map((name: string) => ({
      name, def: codebook[name]?.def ?? "",
      segs: by.get(name)?.segs ?? 0, pids: by.get(name)?.pids.size ?? 0,
    }));
  }, [segments, transcripts, codebook, live]);

  const shown = useMemo(() => {
    const q = codeQuery.trim().toLowerCase();
    const stats = Object.fromEntries(rows.map((r) => [r.name, { segs: r.segs, pids: r.pids }]));
    const order = sortCodes(rows.map((r) => r.name), stats, sortBy);
    // a ticked code is always listed, whatever the filter says — narrowing the
    // list must never hide a choice already made
    return order.map((n) => rows.find((r) => r.name === n)!)
      .filter((r) => !q || focus.has(r.name) || r.name.toLowerCase().includes(q));
  }, [rows, codeQuery, focus, sortBy]);

  const named = name.trim().length > 0 && about.trim().length > 0;
  // norm() is the store's collision rule (trim, collapse spaces, lowercase), so
  // a raw lookup let "Giving Up" through beside an existing "giving up" and
  // ensureCode then had to reconcile two names for one code.
  const clash = mode === "question"
    && Object.keys(codebook).some((c) => norm(c) === norm(name));
  const ready = chosen.length > 0 && requests > 0
    && (mode === "codes" ? picked.length > 0 : named && !clash);

  // one request per window of each transcript, in order
  const jobs = useMemo(() => perPid.flatMap((t) => t.chunks.map((chunk) => ({ pid: t.pid, chunk, omitted: t.omitted }))),
    [perPid]);
  // what was approved, as one string: Try again resends only if this is unchanged
  const fingerprint = () => JSON.stringify([mode, model.id,
    jobs.map((j) => [j.pid, j.chunk.map((l) => [l.id, l.speaker, l.text, l.coded ?? null]), [...j.omitted]]),
    mode === "codes" ? codes : question, [...context].sort(), ai.redactTerms]);
  const noun: [string, string] = ["candidate coding", "candidate codings"];
  // whether this attempt has pushed its undo step; reset on Send and Try again
  const pushed = useRef(false);
  // the code a question-mode run lands on: made at Send, before the model reads
  // a line, and reused by a Try again (createDefined returns the canonical name)
  const labelRef = useRef<string | null>(null);
  const spec: RunSpec = {
    requests: jobs.length, fingerprint,
    label: (i) => jobs[i].pid,
    onAttempt: (kind) => {
      pushed.current = false;
      if (kind !== "start") return;
      labelRef.current = null;
      if (mode === "question") {
        // Up front, not on the first hit: the claim this feature rests on is
        // that the code is yours before the model reads a line. A search that
        // finds nothing leaves it behind empty, like any code made and not used
        // — far better than the name you typed vanishing. One undo step with
        // the run's codings: createDefined defines it in the same step. Here,
        // after the re-entry guard: a second Send must not make it twice.
        const st = useStore.getState();
        st.pushUndo(); pushed.current = true;
        labelRef.current = st.createDefined(name.trim(), about.trim());
      }
      setMade(labelRef.current);
    },
    call: (i) => ({
      model: model.id, task: "find", pid: jobs[i].pid, lines: jobs[i].chunk.length,
      redactions: lineRedactions(jobs[i].chunk, red) + askedRedactions,
    }),
    send: async (i, { signal, runId }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { pid, chunk, omitted } = jobs[i];
      // opaque, and the run's own: see SuggestModal — never researcher data
      const cacheKey = jobs.length > 1 ? runId : undefined;
      let props: { startLine: number; endLine: number; code: string }[], rejected: number, usage;
      if (mode === "codes") {
        const r = await suggestChunk({ key, model: model.id, lines: chunk, codes, redaction: red, context, omitted, cacheKey, signal });
        props = r.proposals; rejected = r.rejected; usage = r.usage;
      } else {
        const r = await findChunk({ key, model: model.id, lines: chunk, question, redaction: red, context, omitted, cacheKey, signal });
        props = r.hits.map((h) => ({ startLine: h.startLine, endLine: h.endLine, code: labelRef.current! }));
        rejected = r.rejected; usage = r.usage;
      }
      // an answer that lands after Stop is ignored: the receipt says so
      if (signal.aborted) return { got: {}, usage };
      const by = `AI · ${model.name}`;
      let landed = 0, skipped = 0;
      for (const p of props) {
        const st = useStore.getState();
        // hasOwn, not truthiness: a code legitimately named "toString" or
        // "constructor" still resolves through Object.prototype after it is
        // deleted, so the check passed and a candidate landed for a code
        // that is no longer in the book. A set-aside code that was SENT was
        // asked for; one set aside since Send was not, and its proposals are
        // ones you asked not to see.
        if (!Object.hasOwn(st.codebook, p.code)
          || (st.codebook[p.code]?.parked && !codes.some((c) => c.name === p.code))) { skipped++; continue; } // renamed or deleted mid-run
        if (overlapsExisting(st.segments, pid, p)) { skipped++; continue; }
        if (!pushed.current) { st.pushUndo(); pushed.current = true; } // one undo entry for the whole run
        st.addSegment(pid, p.startLine, p.endLine, p.code, by, "candidate", "", runId);
        landed++;
      }
      return { got: { landed, skipped, unusable: rejected }, usage };
    },
  };
  const [made, setMade] = useState<string | null>(null);

  const review = () => {
    reviewRun({ panel: "suggest", runId: runState.runId, at: runState.at });
    const st = useStore.getState();
    st.setUi({ assistPanel: "suggest" });
    st.setActive("assist");
    onClose();
  };
  const undoRun = () => {
    useStore.getState().deleteSegmentsBy({ status: "candidate", runId: runState.runId });
    onClose();
  };


  return (
    <AiModal title="Find passages" busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt unusableWhy="it named a line or a code that was not sent" name="Find passages" noun={noun}
          where={<>waiting in <b>Assist → Suggest codes</b></>}
          {...runner.receipt(spec)} onReview={review} onUndo={undoRun} onClose={onClose}>
          {/* naming before seeing evidence is the cost of this mode; undoing
              that has to be one gesture from here, not a hunt in the codebook */}
          {made && runState.tally.landed === 0 && Object.hasOwn(useStore.getState().codebook, made) && (
            <p className="about-lede">
              <b>{made}</b> is in your codebook, with no codings.{" "}
              <button className="btn" onClick={() => { useStore.getState().deleteCode(made); onClose(); }}>
                Delete “{made}”
              </button>
            </p>
          )}
        </RunReceipt>
      ) : (
        <>
          <AiBody busy={busy}>
            {sentLines > 0 && (
              <p className="ai-sends">
                <b>This sends {sentLines.toLocaleString()} lines from {chosen.length} transcript
                {chosen.length === 1 ? "" : "s"}.</b>
              </p>
            )}

            {/* role=group with aria-pressed, not a radiogroup: role="radio"
                promises arrow-key navigation and a roving tabindex, and a
                keyboard user who presses Down on a radio that does not move
                concludes the control is broken. Same pattern as AssistView's
                segmented controls, which make no promise they cannot keep. */}
            <div className="segmented findMode" role="group" aria-label="What to look for">
              <button className={"seg" + (mode === "codes" ? " on" : "")}
                aria-pressed={mode === "codes"} disabled={busy} onClick={() => setMode("codes")}>
                Codes I already have
              </button>
              <button className={"seg" + (mode === "question" ? " on" : "")}
                aria-pressed={mode === "question"} disabled={busy} onClick={() => setMode("question")}>
                Something new
              </button>
            </div>

            {mode === "codes" ? (
              <>
                <div className="eyebrow">Look for</div>
                {stale.length > 0 && (
                  <div className="settings-note" role="alert">
                    {stale.length === 1
                      ? <><b>{stale[0]}</b> was renamed or removed — not in this run.</>
                      : <>Renamed or removed, not in this run: {stale.join(", ")}.</>}
                  </div>
                )}
                {Object.keys(codebook).length === 0 ? (
                  <p className="about-lede">Your codebook is empty — switch to <b>Something new</b> to
                    describe what you are looking for.</p>
                ) : (
                  <>
                    {/* A real codebook runs to a hundred-odd codes, and a bare
                        checkbox list of those is a scroll hunt. Ticked codes are
                        always shown, whatever the filter, so narrowing the list
                        can never hide a choice already made. */}
                    <input className="findName" value={codeQuery} disabled={busy}
                      placeholder="Filter codes…" aria-label="Filter the code list by name"
                      onChange={(e) => setCodeQuery(e.target.value)} />
                    {/* with a filter on, the ticked codes may be the only thing
                        NOT on screen — say how many are picked, and offer the
                        way back without hunting for them */}
                    {/* the same bar as Draft definitions: bulk picks on the
                        left, sort on the right, ticks surviving a re-sort */}
                    <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy}
                      live={codeQuery.trim() ? `${shown.length} codes shown` : undefined}
                      onPick={[
                      { label: "All shown", run: () => setFocus(new Set(shown.map((c) => c.name))) },
                      { label: "None", run: () => setFocus(new Set()) },
                    ]}>
                      {picked.length > 0 && <span className="tMeta">{picked.length} picked
                        <span className="sr-only"> codes</span>
                        {pickedParked > 0 && <> · {pickedParked} set aside</>}</span>}
                    </CodePickBar>
                    {/* "Show", not "Include": this changes the list, never the
                        selection — a ticked set-aside code is listed either way */}
                    {parked.length > 0 && (
                      <label className="ai-spk" style={{ margin: "4px 0 6px" }}>
                        <input type="checkbox" checked={withParked} disabled={busy}
                          onChange={() => setWithParked((v) => !v)} />
                        <span>Show the {parked.length === 1 ? "1 set-aside code" : `${parked.length} set-aside codes`} in this list{" "}
                          <em>tick {parked.length === 1 ? "it" : "one"} to look for it; hits land as candidates, still set aside</em></span>
                      </label>
                    )}
                  <div className="ai-cbox" role="group" aria-label="Codes to look for">
                    {shown.length === 0 && (
                      <p className="settings-note" style={{ margin: "6px 8px" }}>
                        No code matches “{codeQuery.trim()}”.
                      </p>
                    )}
                    {shown.map((c) => (
                      <CodePickRow key={c.name} code={c} color={codebook[c.name]?.color ?? ""}
                        parked={!!codebook[c.name]?.parked} on={focus.has(c.name)} disabled={busy} onToggle={() => setFocus((f) => {
                          const n = new Set(f); n.has(c.name) ? n.delete(c.name) : n.add(c.name); return n;
                        })} />
                    ))}
                  </div>
                  </>
                )}
              </>
            ) : (
              <>
                <div className="eyebrow">Look for</div>
                {/* Name and description, because that IS a codebook entry. The
                    code is made before the model reads anything, so nothing it
                    returns can have named it. */}
                <input className="findName" value={name} disabled={busy} placeholder="Name it, e.g. giving up"
                  aria-label="Name for what you are looking for" onChange={(e) => setName(e.target.value)} />
                <textarea className="sumCtx" value={about} disabled={busy} rows={3}
                  aria-label="Describe what you are looking for"
                  placeholder="Describe it — where a participant stops trying, abandons a task, or says it is not worth it."
                  onChange={(e) => setAbout(e.target.value)} />
                {clash && (
                  <div className="settings-note" role="alert">
                    <b>{name.trim()}</b> is already in your codebook — switch to{" "}
                    <b>Codes I already have</b> and tick it, or give this one another name.
                  </div>
                )}
                {/* The app has a second free-text box — Assist → Ask — with a
                    different contract: Ask answers FROM work already coded, this
                    reads the raw transcript. Two question boxes that behave
                    differently is a trap, so each says which it is. */}
                <p className="settings-note">
                  Kept as a code of your own; hits land under it as candidates.
                  <em> Ask answers from work you have already coded — this reads the transcripts.</em>
                </p>
              </>
            )}

            <div className="eyebrow">Where to look</div>
            <div className="segmented findMode" role="group" aria-label="How much of each transcript to read">
              <button className={"seg" + (scope === "all" ? " on" : "")}
                aria-pressed={scope === "all"} disabled={busy} onClick={() => setScope("all")}>
                Whole transcripts
              </button>
              <button className={"seg" + (scope === "coded" ? " on" : "")}
                aria-pressed={scope === "coded"} disabled={busy} onClick={() => setScope("coded")}
                title="Only the lines already inside an accepted excerpt, each sent once with the codes it carries">
                Coded excerpts only
              </button>
            </div>
            {scope === "coded" && (
              <p className="settings-note">
                Only lines inside an accepted excerpt are sent, each once, with the codes it already
                carries named — for “what else applies to what I have coded?”. Uncoded lines never
                leave the device, and a hit cannot span one.
              </p>
            )}
            <div className="ai-tlist" role="group" aria-label="Transcripts to search">
              {all.map((p) => {
                const row = perPid.find((x) => x.pid === p);
                return (
                <label key={p} className={"ai-trow" + (pids.has(p) ? " on" : "")}>
                  <input type="checkbox" checked={pids.has(p)} disabled={busy}
                    onChange={() => setPids((s) => {
                      const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n;
                    })} />
                  <span className="tName">{p}</span>
                  {/* per transcript, not just a total: this is the one run that
                      can span a study, and one number hides which file is dear */}
                  <span className="tMeta">
                    {row?.chunks.length
                      ? <>{row.chunks.length} request{row.chunks.length === 1 ? "" : "s"} ·{" "}
                        {row.tok.toLocaleString()} tokens</>
                      /* every speaker in it is context-only or withheld, so the
                         guard would drop any hit — sending it would cost money
                         for an answer that cannot be used */
                      : <em>{scope === "coded" && !row?.lines.length ? "no coded excerpts" : "nothing to search"}</em>}
                  </span>
                </label>
                );
              })}
            </div>
            <div className="ai-rowbtns">
              <button className="btn" disabled={busy} onClick={() => setPids(new Set(all))}>All</button>
              <button className="btn" disabled={busy} onClick={() => setPids(new Set())}>None</button>
            </div>

            {voices.length > 0 && (
              <>
                <div className="eyebrow">Whose speech</div>
                {/* A native select, not a button cycling three states. This is
                    one-of-three, which is what a select IS: it announces the
                    change on pick (a cycling button changes its own name and a
                    screen reader may never say so), it has the platform's own
                    keyboard handling, and it grows with browser zoom without
                    any of this code knowing. */}
                <div className="ai-voices">
                  {voices.map(([s, n]) => (
                    <label key={s} className={"voice " + (voice[s] ?? "code")}>
                      <span className="vName">{s}</span>
                      <span className="vN">{n} lines</span>
                      <select value={voice[s] ?? "code"} disabled={busy}
                        aria-label={`What to do with ${s}'s speech`}
                        onChange={(e) => setVoice((v) => ({ ...v, [s]: e.target.value as Voice }))}>
                        <option value="code">searched</option>
                        <option value="context">context only</option>
                        <option value="exclude">not sent</option>
                      </select>
                    </label>
                  ))}
                </div>
              </>
            )}

            <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />

            {requests > 0 && (
              <>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what leaves your device</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{preview}{"\n…"}</pre>
                  <p className="ai-payload-more">
                    First of <b>{requests}</b> request{requests === 1 ? "" : "s"} across{" "}
                    <b>{chosen.length}</b> transcript{chosen.length === 1 ? "" : "s"}.
                  </p>
                </div>
                <div className="ai-facts">
                  <span>lines <b>{sentLines.toLocaleString()}</b></span>
                  <span>requests <b>{requests}</b></span>
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                {/* codes mode sends the codebook (names plain, see renderCodebook;
                    its examples come only from the transcripts and speakers picked
                    here, see bookFor); the question mode's name and description are
                    redacted */}
                {mode === "codes" && (
                  <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: codes.map((c) => c.name) }]} />
                )}
              </>
            )}
          </AiBody>

          {oversize.length > 0 && (
            <div className="ai-warn" role="alert">
              <b>{oversize.length === 1 ? "One line is" : `${oversize.length} lines are`} too long to fit
              a request</b> ({oversize.slice(0, 3).join(", ")}{oversize.length > 3 ? "…" : ""}).
              {oversize.length === 1 ? " It goes" : " Each goes"} in a request of its own and may be
              refused by the model. Splitting {oversize.length === 1 ? "it" : "them"} in the transcript
              is the fix.
            </div>
          )}

          <SendFooter busy={busy} requests={requests} busyLabel="Searching…"
            status={progressLine(runState.statuses, runState.tally.landed, noun)}
            onSend={() => runner.start(spec)} disabled={!ready}
            blockedLabel={mode === "codes" && !picked.length ? "Pick at least one code"
              : mode === "question" && !named ? "Name it and describe it"
                : !chosen.length ? "Pick at least one transcript"
                  : scope === "coded" && !sentLines ? "No coded excerpts in these transcripts"
                    /* transcripts ARE picked; every speaker in them is
                       context-only, so nothing in them can be a hit */
                    : "Set at least one speaker to searched"}
            onStop={busy ? runner.stop : onClose} />
        </>
      )}
    </AiModal>
  );
}

const requestCount = (per: { chunks: unknown[] }[]) => per.reduce((n, x) => n + x.chunks.length, 0);

/** The codes Find lists: every live one, the set-aside ones when shown, and a
    ticked set-aside code always — showing changes the list, never the
    selection, so hiding the set-aside codes cannot untick one. */
export function codesInList(codebook: Record<string, { parked?: boolean }>, focus: Set<string>, showParked: boolean): Set<string> {
  return new Set(Object.keys(codebook).filter((c) => !codebook[c]?.parked || showParked || focus.has(c)));
}

