// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the code-suggestion run (F3 of AI-ASSIST.md) — same contract
// as the scan/ground/merge modals. Scope: each transcript chunked into windows,
// each sent with the codebook (name + def + a couple of exemplars).
// Applies proposals as CANDIDATE segments (proposedBy "AI · <model>") for review;
// skips any range already carrying that code (accepted or rejected).
// Two callers, two scopes: the transcript's own code sidebar locks the scope to that
// transcript (its menu says "AI for this transcript"), while the Assist tab passes
// `choose` and picks from the corpus in here — Assist has no active transcript.
import { useMemo, useRef, useState } from "react";
import { AI_PROPOSED_BY_PREFIX, linesOf, liveCodes, useStore } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { chunksOf, renderSuggestChunk, estimateSuggestTokens, suggestChunk, overlapKind,
  SUGGEST_EXEMPLARS, type SuggestCode } from "../ai/suggest";
import { windowJobs, jobFingerprint, lineInputs, runReadout } from "../ai/run";
import { reviewRun } from "../reviewRun";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RequestPreview, TranscriptList, useSpeech, useTranscriptPick } from "./TranscriptList";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { CodePickBar, CodePickRow, type CodePick } from "./CodePicker";
import { sortCodes, type SortBy } from "../codeStats";
import { localDay } from "../format";

export function SuggestModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const { all, picked, setPicked, pids, pid } = useTranscriptPick(initial, choose);
  const { sources, speakers, context, setRole } = useSpeech(pids);
  const aiLog = useStore((s) => s.aiLog);
  const selection = useStore((s) => s.selection);
  const selIds = selection.pid && pids.includes(selection.pid) && selection.lines.size ? selection.lines : null;
  const [onlySel, setOnlySel] = useState(true);
  const scoped = !!selIds && onlySel;
  const segments = useStore((s) => s.segments);
  const codebook = useStore((s) => s.codebook);
  const ai = useStore((s) => s.ai);
  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // the codebook as the model sees it: name + def + up to N exemplar excerpts (from
  // this study's accepted segments), which anchor what each code actually means
  // `from`: the transcripts each code's examples were taken from. They ride
  // every request whatever the scope, speakers or transcript picked below, so the
  // gate has to say where they come from (Travels as written).
  const { book, from } = useMemo(() => {
    const from = new Map<string, Set<string>>();
    // a set-aside code is not offered to the model either — it would come
    // back as candidate codings for a code you took out of the analysis
    const book: SuggestCode[] = liveCodes(codebook).map((name) => {
      const excerpts: string[] = [];
      const pids = new Set<string>();
      for (const s of segments) {
        if (excerpts.length >= SUGGEST_EXEMPLARS) break;
        if (s.status !== "accepted" || s.code !== name || !transcripts[s.pid]) continue;
        const ex = segExcerpt(s, linesOf(transcripts, lang, s.pid)).excerpt;
        if (ex) { excerpts.push(ex); pids.add(s.pid); }
      }
      from.set(name, pids);
      return { name, def: codebook[name]?.def ?? "", excerpts };
    });
    return { book, from };
  }, [codebook, segments, transcripts, lang]);

  // Which of them the model may propose. Defaults to ALL, so the run is what it
  // has always been until you narrow it — and narrowing is worth doing: the
  // codebook rides every window, so a run over six codes instead of sixty is a
  // fraction of the tokens as well as a narrower question.
  const [pick, setPick] = useState<Set<string> | null>(null);
  const chosen = useMemo(() => (pick ? book.filter((c) => pick.has(c.name)) : book), [book, pick]);
  // A selection is a list of NAMES, and a rename while this dialog is open
  // leaves one pointing at nothing: the code is still in the book under its new
  // name, but silently stops being part of the run. Say so rather than quietly
  // sending less than the researcher chose.
  const stale = useMemo(() => (pick
    ? [...pick].filter((n) => !book.some((c) => c.name === n))
    : []), [pick, book]);
  const [codeQuery, setCodeQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("name");

  // the same rows Draft definitions and Find show: colour, definition, and how
  // much evidence the code already rests on
  const rows = useMemo<CodePick[]>(() => {
    const by = new Map<string, { segs: number; pids: Set<string> }>();
    for (const s of segments) {
      if (s.status !== "accepted" || !transcripts[s.pid]) continue;
      const e = by.get(s.code) ?? { segs: 0, pids: new Set<string>() };
      e.segs++; e.pids.add(s.pid);
      by.set(s.code, e);
    }
    return book.map((c) => ({
      name: c.name, def: c.def,
      segs: by.get(c.name)?.segs ?? 0, pids: by.get(c.name)?.pids.size ?? 0,
    }));
  }, [book, segments, transcripts]);

  const shownCodes = useMemo(() => {
    const q = codeQuery.trim().toLowerCase();
    const stats = Object.fromEntries(rows.map((r) => [r.name, { segs: r.segs, pids: r.pids }]));
    return sortCodes(rows.map((r) => r.name), stats, sortBy)
      .map((n) => rows.find((r) => r.name === n)!)
      // "a ticked code stays listed" applies to an EXPLICIT selection only.
      // With the default (null = all ticked) it kept every code, so typing in
      // the filter did nothing at all until you had unticked something.
      .filter((r) => !q || pick?.has(r.name) || r.name.toLowerCase().includes(q));
  }, [rows, codeQuery, sortBy, pick]);

  const on = (name: string) => (pick ? pick.has(name) : true);
  const toggle = (name: string) => setPick((cur) => {
    const next = new Set(cur ?? book.map((c) => c.name));
    next.has(name) ? next.delete(name) : next.add(name);
    return next;
  });

  // What you pick between, when the caller didn't decide: every LOADED transcript
  // (open tabs first, the store's own order for "all transcripts"), each with what
  // decides the pick — its size, whether a run already happened, and what it yielded.
  const choices = useMemo(() => {
    if (!choose) return [];
    const findRuns = new Set(aiLog.flatMap((c) => (c.task === "find" && c.runId ? [c.runId] : [])));
    return all.map((p) => {
      const runs = aiLog.filter((c) => c.task === "suggest" && c.pid === p);
      const waiting = segments.filter((s) => s.pid === p && s.status === "candidate");
      return {
        pid: p, n: transcripts[p].lines.length, readout: runReadout(runs, localDay),
        cands: waiting.length, fromFind: waiting.filter((s) => s.runId && findRuns.has(s.runId)).length,
      };
    });
  }, [choose, all, transcripts, aiLog, segments]);

  // A discontiguous selection leaves gaps, and a proposal must never bridge one
  // — the model would be answering across lines it was never shown. That used to
  // be enforced by splitting the selection into one window per run of adjacent
  // lines, which is correct and ruinously expensive: every other line selected
  // in a 300-line transcript meant 150 requests, each repeating the system
  // prompt and the whole codebook. The rule lives in sanitizeSuggestReply now
  // (`omitted`), so the selection packs normally.
  const jobs = useMemo(() => windowJobs(sources, (ls) => chunksOf(ls, red, context), scoped ? selection : undefined, context),
    [sources, red, context, scoped, selection]);
  const lines = useMemo(() => jobs.flatMap((j) => j.lines), [jobs]);
  const inTok = useMemo(() => jobs.reduce((n, j) => n + estimateSuggestTokens(j.lines, chosen, red, context), 0), [jobs, chosen, red, context]);
  const redactions = useMemo(() => {
    const perBook = chosen.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0);
    const win = lines.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0);
    return perBook * jobs.length + win; // the codebook rides every chunk
  }, [chosen, lines, red, jobs.length]);
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(lines.length * 6)));
  const ready = chosen.length > 0 && lines.length > 0;

  const exampleFrom = [...new Set(chosen.flatMap((c) => [...(from.get(c.name) ?? [])]))].sort();
  // what was approved, as one string: Try again resends only if this is unchanged
  const fingerprint = () => jobFingerprint(jobs, [model.id, chosen, [...context].sort(), ai.redactTerms],
    (j) => [lineInputs(j), [...(j.omitted ?? [])]]);
  const sentPids = [...new Set(jobs.map((j) => j.pid))];
  const selectedOnly = scoped && sentPids.length === 1 && sentPids[0] === selection.pid;
  const noun: [string, string] = ["suggestion", "suggestions"];
  const spec: RunSpec = {
    requests: jobs.length, fingerprint, label: (i) => jobs[i].pid,
    onAttempt: () => { undoFor.current = ""; },
    call: (i) => ({
      model: model.id, task: "suggest", pid: jobs[i].pid,
      // text AND speaker, plus the codebook that rides every chunk — count
      // what the renderer actually replaces; the same count on a failure row
      lines: jobs[i].lines.length,
      redactions: jobs[i].lines.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0)
        + chosen.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, x) => m + red.count(x), 0), 0),
    }),
    send: async (i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      const { pid, omitted } = jobs[i];
      const { proposals, rejected, usage } = await suggestChunk({
        key, model: model.id, lines: jobs[i].lines, codes: chosen, redaction: red, context, omitted,
        // only across a run of more than one request: a cache write bills at
        // 1.25x, so asking on a single request costs more than not asking.
        // Keyed on the run so its windows reach the same machine — and
        // OPAQUE: this is a request field, and it once carried the pid, which
        // is a filename the researcher chose and often a participant ID.
        cacheKey: jobs.length > 1 ? runId : undefined,
        signal,
      });
      // an answer that lands after Stop is ignored: the receipt says so
      if (signal.aborted) return { got: {}, usage };
      const by = AI_PROPOSED_BY_PREFIX + model.name;
      let landed = 0, skipped = 0, repeated = 0;
      for (const p of proposals) {
        // read live each time: catches candidates added earlier in THIS run and
        // any the user accepted/added in another view during the async run
        const st = useStore.getState();
        // hasOwn, not truthiness: a code legitimately named "toString" or
        // "constructor" still resolves through Object.prototype after it is
        // deleted. Parked counts as gone too — a proposal for a code you set
        // aside is one you asked not to see.
        if (!Object.hasOwn(st.codebook, p.code) || st.codebook[p.code]?.parked) { skipped++; continue; } // renamed/deleted mid-run
        // overlapping what this run itself just proposed is the model repeating
        // itself, not something already decided
        const over = overlapKind(st.segments, pid, p, runId);
        if (over) { if (over === "repeat") repeated++; else skipped++; continue; }
        // one undo entry for the whole run; a Try again adds its own, since
        // you may have decided things in between
        if (undoFor.current !== runId) { st.pushUndo(); undoFor.current = runId; }
        st.addSegment(pid, p.startLine, p.endLine, p.code, by, "candidate", "", runId);
        landed++;
      }
      return { got: { landed, skipped, unusable: rejected + repeated }, usage };
    },
  };
  // which run has pushed its undo step; cleared on each Send and Try again
  const undoFor = useRef("");
  const review = () => {
    reviewRun({ panel: "suggest", runId: runState.runId, at: runState.at });
    const st = useStore.getState();
    st.setUi({ assistPanel: "suggest" });
    st.setActive("assist");
    onClose();
  };

  return (
    <AiModal title={pid ? <>Suggest codes for “{pid}”</> : <>Suggest codes</>} busy={busy} onClose={onClose}>

        {runState.phase === "ended" ? (
          <RunReceipt unusableWhy="the line or code wasn't in what you sent, or was repeated" name="Suggest codes" noun={noun}
            where={<>In <b>Assist → Suggest codes</b>, and striped in {runner.where}</>}
            {...runner.receipt(spec)} reviewLabel="Review in Assist → Suggest codes" onReview={review} undo="segments" onClose={onClose} />
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Suggests where your codes apply. It uses only codes you already have. You accept or reject each one.
              </p>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {ready && (
                <p className="ai-sends">
                  <b>Sends {lines.length} {selectedOnly ? "selected " : ""}line{lines.length === 1 ? "" : "s"}{" "}
                  {sentPids.length === 1 ? `of ${sentPids[0]}` : `from ${sentPids.length} transcripts`}, and {chosen.length === 1 ? "1 code with its definition"
                    : `${chosen.length} codes with their definitions`} and up to {SUGGEST_EXEMPLARS} example excerpts{chosen.length > 1 && " each"}.</b>
                </p>
              )}
              {choose && (
                <>
                  <div className="ai-sec">Transcripts</div>
                  <TranscriptList rows={choices} picked={picked} setPicked={setPicked} label="Transcripts to suggest codes for" meta={(c) => (
                    <>{c.n} lines
                      {picked.has(c.pid) && !sentPids.includes(c.pid) && (
                        c.n && context.size ? " · nothing to code: no speaker ticked" : " · nothing to code"
                      )}
                      {` · ${c.readout}`}
                      {c.cands > 0 ? ` · ${c.cands} waiting${c.fromFind ? ` (${c.fromFind} from Find passages)` : ""}` : ""}</>
                  )} />
                </>
              )}
              {selIds && (
                <label className="ai-spk" style={{ margin: "8px 0" }}>
                  <input type="checkbox" checked={onlySel} disabled={busy}
                      onChange={() => setOnlySel((v) => !v)} />
                  <span>Only the {selIds.size} line{selIds.size === 1 ? "" : "s"} you selected{pids.length > 1 && ` in ${selection.pid} (other transcripts are unaffected)`}{" "}
                  <em>the rest of {selection.pid} is not sent, except as code examples</em></span>
                </label>
              )}
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />

              {stale.length > 0 && (
                <div className="settings-note" role="alert">
                  {stale.length === 1
                    ? <><b>{stale[0]}</b> was renamed or removed, so it is not in this run.</>
                    : <>Renamed or removed, so not in this run: {stale.join(", ")}.</>}
                </div>
              )}
              {book.length > 0 && (
                <>
                  {/* the bar's "60 of 60" already says the default is all */}
                  <div className="ai-sec" id="suggestCodesLabel">Codes to look for</div>
                  <input className="findName" value={codeQuery} disabled={busy}
                    placeholder="Filter codes…" aria-label="Filter the code list by name"
                    onChange={(e) => setCodeQuery(e.target.value)} />
                  <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy}
                    live={codeQuery.trim() ? `${shownCodes.length} of ${book.length} codes shown` : undefined}
                    onPick={[
                    { label: "All", run: () => setPick(null) },
                    { label: "None", run: () => setPick(new Set()) },
                  ]}>
                    <span className="tMeta">{chosen.length} of {book.length}
                      <span className="sr-only"> codes ticked</span></span>
                  </CodePickBar>
                  <div className="ai-cbox" role="group" aria-labelledby="suggestCodesLabel">
                    {shownCodes.length === 0 && (
                      <p className="settings-note" style={{ margin: "6px 8px" }}>
                        No code matches “{codeQuery.trim()}”.
                      </p>
                    )}
                    {shownCodes.map((c) => (
                      <CodePickRow key={c.name} code={c} color={codebook[c.name]?.color ?? ""}
                        on={on(c.name)} disabled={busy} onToggle={() => toggle(c.name)} />
                    ))}
                  </div>
                </>
              )}
              {/* every line still goes (the exchange needs its questions); unticking
                  only stops a speaker's lines from CARRYING a code */}
              {(speakers.length > 1 || context.size > 0) && pids.length > 0 && (
                <>
                  <div className="ai-sec">Whose speech to code{" "}
                    <span className="ai-sec-hint">unticked speakers are still sent, as context</span></div>
                  <div className="ai-spks">
                    {speakers.map(([sp, n]) => (
                      <label key={sp} className="ai-spk">
                        <input type="checkbox" checked={!context.has(sp)} onChange={() => setRole(sp, context.has(sp) ? "rewrite" : "context")} disabled={busy} />
                        <span>{sp} <em>{n}</em></span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {!ready ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  {book.length === 0
                    ? "Add some codes first."
                    : !pids.length
                      ? "Pick a transcript to see what will be sent and the cost."
                      // the codes are all unticked: a run with nothing to propose
                      // FROM is not a transcript with nothing in it, and saying
                      // the latter sends you looking in the wrong place
                      : chosen.length === 0
                        ? "Tick at least one code."
                        : context.size ? "Tick a speaker to code."
                          : "This transcript is empty."}
                </p>
              ) : (
                <>
                  <RequestPreview jobs={jobs} model={model.id} render={({ lines }) =>
                    renderSuggestChunk(lines, chosen, red, context)} />
                  <div className="ai-facts">
                    <span>lines <b>{lines.length}</b></span>
                    <span>codes <b>{chosen.length}</b></span>
                    <span>requests <b>{jobs.length}</b></span>
                    <span>names replaced <b>{redactions}</b></span>
                    <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten
                    fields={[{ what: "code name", plural: "code names", values: chosen.map((c) => c.name) }]}
                    sources={exampleFrom.length > 0 && <>Code examples come from{" "}
                      {exampleFrom.map((p, i) => <span key={p}>{i > 0 && (i === exampleFrom.length - 1 ? " and " : ", ")}<b>{p}</b></span>)},
                      {" "}from any speaker. Your choices above don't limit them.</>} />
                  {model.id.includes("luna") && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      <b>Terra</b> usually codes better than Luna.
                    </div>
                  )}
                </>
              )}
            </AiBody>

            {!ready ? (
              <div className="imp-actions">
                {chosen.length > 0 && !pids.length && <button className="btn primary" disabled>Pick a transcript</button>}
                <button className="btn" onClick={onClose}>Close</button>
              </div>
            ) : (
              <SendFooter busy={busy} requests={jobs.length} doing="Suggesting"
                run={runState} noun={noun} label={runner.label}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
