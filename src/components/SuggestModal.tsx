// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the code-suggestion run (F3 of AI-ASSIST.md) — same contract
// as the scan/ground/merge modals. Scope: ONE transcript, chunked into windows,
// each sent with the codebook (name + def + a couple of exemplars).
// Applies proposals as CANDIDATE segments (proposedBy "AI · <model>") for review;
// skips any range already carrying that code (accepted or rejected).
// Two callers, two scopes: the transcript's own code sidebar locks the scope to that
// transcript (its menu says "AI for this transcript"), while the Assist tab passes
// `choose` and picks from the corpus in here — Assist has no active transcript.
import { useMemo, useRef, useState } from "react";
import { AI_PROPOSED_BY_PREFIX, guessQuiet, linesOf, liveCodes, useStore } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { chunksOf, renderSuggestChunk, estimateSuggestTokens, suggestChunk, overlapsExisting,
  SUGGEST_EXEMPLARS, type SuggestCode } from "../ai/suggest";
import { progressLine } from "../ai/run";
import { reviewRun } from "../reviewRun";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { CodePickBar, CodePickRow, type CodePick } from "./CodePicker";
import { sortCodes, type SortBy } from "../codeStats";
import { localDay } from "../format";

export function SuggestModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const tabs = useStore((s) => s.tabs);
  const aiLog = useStore((s) => s.aiLog);
  // `choose` shows the picker (Assist); without it the scope is whatever the caller
  // passed and can't be changed here. "" means nothing picked yet.
  const [picked, setPicked] = useState(initial ?? "");
  const pid = picked;
  const allLines = useMemo(() => linesOf(transcripts, lang, pid), [transcripts, lang, pid]);
  // Lines the researcher had selected on THIS transcript, if any. Scoping a run to
  // a passage is the point of the selection they already made; the toggle lives in
  // the gate so the payload preview, the token count and the price answer to it.
  const selection = useStore((s) => s.selection);
  const selIds = useMemo(
    () => (selection.pid === pid && selection.lines.size ? selection.lines : null),
    [selection, pid]);
  const [onlySel, setOnlySel] = useState(true);
  const scoped = !!selIds && onlySel;
  const lines = useMemo(
    () => (scoped ? allLines.filter((l) => selIds!.has(l.id)) : allLines),
    [allLines, scoped, selIds]);

  // Whose speech may CARRY a code. Every line is still sent (the exchange needs
  // its questions), but unticked speakers ride as [context] — never coded, and a
  // proposal landing only on them is dropped (sanitizeSuggestReply). Defaults to
  // the researcher unticked, by the same whole-label guess the speaker map uses;
  // per transcript, so a change of pid recomputes rather than carrying names over.
  const speakers = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of allLines) m.set(l.speaker.trim(), (m.get(l.speaker.trim()) ?? 0) + 1);
    return [...m.entries()];
  }, [allLines]);
  const [context, setContext] = useState<Set<string>>(() => new Set(guessQuiet([...new Set(allLines.map((l) => l.speaker.trim()))])));
  const pickPid = (p: string) => {
    setPicked(p);
    const ls = linesOf(transcripts, lang, p);
    setContext(new Set(guessQuiet([...new Set(ls.map((l) => l.speaker.trim()))])));
  };
  const toggleSpeaker = (sp: string) =>
    setContext((prev) => {
      const n = new Set(prev);
      n.has(sp) ? n.delete(sp) : n.add(sp);
      return n;
    });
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
    const pids = [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))];
    return pids.filter((p) => transcripts[p]).map((p) => {
      const last = aiLog.filter((c) => c.task === "suggest" && c.pid === p).at(-1);
      return {
        pid: p, n: transcripts[p].lines.length, at: last ? localDay(last.at) : null,
        cands: segments.filter((s) => s.pid === p && s.status === "candidate").length,
      };
    });
  }, [choose, tabs, transcripts, aiLog, segments]);

  // A discontiguous selection leaves gaps, and a proposal must never bridge one
  // — the model would be answering across lines it was never shown. That used to
  // be enforced by splitting the selection into one window per run of adjacent
  // lines, which is correct and ruinously expensive: every other line selected
  // in a 300-line transcript meant 150 requests, each repeating the system
  // prompt and the whole codebook. The rule lives in sanitizeSuggestReply now
  // (`omitted`), so the selection packs normally.
  const chunks = useMemo(() => chunksOf(lines, red, context), [lines, red, context]);
  const omitted = useMemo(() => (scoped
    ? new Set(allLines.filter((l) => !selIds!.has(l.id)).map((l) => l.id))
    : undefined), [scoped, allLines, selIds]);
  const inTok = useMemo(() => chunks.reduce((n, c) => n + estimateSuggestTokens(c, chosen, red, context), 0), [chunks, chosen, red, context]);
  const redactions = useMemo(() => {
    const perBook = chosen.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0);
    const win = lines.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0);
    return perBook * chunks.length + win; // the codebook rides every chunk
  }, [chosen, lines, red, chunks.length]);
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(lines.length * 6)));
  const preview = chunks.length ? renderSuggestChunk(chunks[0].slice(0, 8), chosen, red, context) : "";
  const ready = chosen.length > 0 && lines.length > 0;

  const exampleFrom = [...new Set(chosen.flatMap((c) => [...(from.get(c.name) ?? [])]))].sort();
  // what was approved, as one string: Try again resends only if this is unchanged
  const fingerprint = useMemo(() => JSON.stringify([pid, model.id, chunks.map((c) => c.map((l) => [l.id, l.speaker, l.text])),
    chosen, [...context].sort(), [...(omitted ?? [])], ai.redactTerms]), [pid, model.id, chunks, chosen, context, omitted, ai.redactTerms]);
  const noun: [string, string] = ["candidate coding", "candidate codings"];
  const spec: RunSpec = {
    requests: chunks.length, fingerprint,
    call: (i) => ({
      model: model.id, task: "suggest", pid,
      // text AND speaker, plus the codebook that rides every chunk — count
      // what the renderer actually replaces; the same count on a failure row
      lines: chunks[i].length,
      redactions: chunks[i].reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0)
        + chosen.reduce((n, c) => n + red.count(c.def) + c.excerpts.reduce((m, x) => m + red.count(x), 0), 0),
    }),
    send: async (i, { signal, runId }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { proposals, rejected, usage } = await suggestChunk({
        key, model: model.id, lines: chunks[i], codes: chosen, redaction: red, context, omitted,
        // only across a run of more than one request: a cache write bills at
        // 1.25x, so asking on a single request costs more than not asking.
        // Keyed on the run so its windows reach the same machine — and
        // OPAQUE: this is a request field, and it once carried the pid, which
        // is a filename the researcher chose and often a participant ID.
        cacheKey: chunks.length > 1 ? runId : undefined,
        signal,
      });
      // an answer that lands after Stop is ignored: the receipt says so
      if (signal.aborted) throw Object.assign(new Error("stopped"), { name: "AbortError" });
      const by = AI_PROPOSED_BY_PREFIX + model.name;
      let landed = 0, skipped = 0;
      for (const p of proposals) {
        // read live each time: catches candidates added earlier in THIS run and
        // any the user accepted/added in another view during the async run
        const st = useStore.getState();
        // hasOwn, not truthiness: a code legitimately named "toString" or
        // "constructor" still resolves through Object.prototype after it is
        // deleted. Parked counts as gone too — a proposal for a code you set
        // aside is one you asked not to see.
        if (!Object.hasOwn(st.codebook, p.code) || st.codebook[p.code]?.parked) { skipped++; continue; } // renamed/deleted mid-run
        if (overlapsExisting(st.segments, pid, p)) { skipped++; continue; }
        // one undo entry for the whole run; a Try again adds its own, since
        // you may have decided things in between
        if (undoFor.current !== runId) { st.pushUndo(); undoFor.current = runId; }
        st.addSegment(pid, p.startLine, p.endLine, p.code, by, "candidate", "", runId);
        landed++;
      }
      return { got: { landed, skipped, unusable: rejected }, usage };
    },
  };
  // which run has pushed its undo step; cleared on each Send and Try again
  const undoFor = useRef("");
  const retryWhich = runner.retryable(fingerprint);
  const review = () => {
    reviewRun({ panel: "suggest", runId: runState.runId, at: runState.at });
    const st = useStore.getState();
    st.setUi({ assistPanel: "suggest" });
    st.setActive("assist");
    onClose();
  };
  // one undo step of its own, and a Decisions row like Clear candidates; the
  // receipt has nothing left to describe, so the gate closes
  const undoRun = () => {
    useStore.getState().deleteSegmentsBy({ status: "candidate", runId: runState.runId });
    onClose();
  };
  // back to the gate for a fresh approval: its heading takes focus, as on open
  const back = (e: { currentTarget: HTMLElement }) => {
    const dialog = e.currentTarget.closest("[role=dialog]");
    runner.reset();
    requestAnimationFrame(() => dialog?.querySelector<HTMLElement>("h2")?.focus());
  };

  return (
    <AiModal title={pid ? <>Suggest codes for “{pid}”</> : <>Suggest codes</>} busy={busy} onClose={onClose}>

        {runState.phase === "ended" ? (
          <RunReceipt name="Suggest codes" state={runState} noun={noun}
            where={<>in <b>Assist → Suggest codes</b>, and striped in {pid}</>}
            onReview={review} onUndo={undoRun} onBack={back} onClose={onClose}
            retry={retryWhich && { which: retryWhich, onRetry: () => { undoFor.current = ""; runner.retry(spec); } }} />
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                The AI reads {pid ? <b>{pid}</b> : "one transcript"} against your codebook and
                proposes where each existing code might apply. They arrive as <b>candidate
                codings</b> for you to accept or reject — it never invents a code.
              </p>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {ready && (
                <p className="ai-sends">
                  <b>This sends {lines.length} {scoped ? "selected " : ""}line{lines.length === 1 ? "" : "s"} of “{pid}” plus your{" "}
                  {chosen.length}-code codebook (with every request).</b>
                </p>
              )}
              {choose && (
                <>
                  {/* Nothing is preselected when the caller didn't name a transcript: the
                      primary button stays disabled until you pick, so a reflex click can't
                      spend money sending the wrong participant's speech. */}
                  <div className="ai-sec">Transcript <span className="ai-sec-hint">the run reads this one, start to end</span></div>
                  <div className="ai-tlist" role="radiogroup" aria-label="Transcript to suggest codes for">
                    {choices.map((c) => (
                      <label key={c.pid} className={"ai-trow" + (picked === c.pid ? " on" : "")}>
                        <input type="radio" name="suggest-pid" checked={picked === c.pid}
                          onChange={() => pickPid(c.pid)} disabled={busy} />
                        <span className="tName">{c.pid}</span>
                        <em>{c.n} lines
                          {c.at ? ` · run ${c.at}` : " · not run yet"}
                          {c.cands > 0 ? ` · ${c.cands} candidate${c.cands === 1 ? "" : "s"}` : ""}</em>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {selIds && (
                <label className="ai-spk" style={{ margin: "8px 0" }}>
                  <input type="checkbox" checked={onlySel} disabled={busy}
                      onChange={() => setOnlySel((v) => !v)} />
                  <span>Only the {selIds.size} line{selIds.size === 1 ? "" : "s"} you selected{" "}
                  <em>suggestions land only there, and the rest of {pid} is not sent, apart from any codebook examples taken from it</em></span>
                </label>
              )}
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />

              {stale.length > 0 && (
                <div className="settings-note" role="alert">
                  {stale.length === 1
                    ? <>You picked <b>{stale[0]}</b>, and it has since been renamed or removed —
                      it is not in this run.</>
                    : <>{stale.length} codes you picked have since been renamed or removed and are
                      not in this run: {stale.join(", ")}.</>}
                </div>
              )}
              {book.length > 0 && (
                <>
                  {/* the bar's "60 of 60" already says the default is all */}
                  <div className="ai-sec" id="suggestCodesLabel">Codes the AI may propose</div>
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
              {pid && speakers.length > 1 && (
                <>
                  <div className="ai-sec">Whose speech gets coded{" "}
                    <span className="ai-sec-hint">unticked speakers are sent as context, never coded</span></div>
                  <div className="ai-spks">
                    {speakers.map(([sp, n]) => (
                      <label key={sp} className="ai-spk">
                        <input type="checkbox" checked={!context.has(sp)} onChange={() => toggleSpeaker(sp)} disabled={busy} />
                        <span>{sp} <em>{n}</em></span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {!ready ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  {book.length === 0
                    ? "Your codebook is empty — add some codes first, and the AI can suggest where they apply."
                    : !pid
                      ? "Pick a transcript above and the payload, the token count and the price appear here."
                      // the codes are all unticked: a run with nothing to propose
                      // FROM is not a transcript with nothing in it, and saying
                      // the latter sends you looking in the wrong place
                      : chosen.length === 0
                        ? "No codes ticked — tick at least one above."
                        : "This transcript has no lines to read."}
                </p>
              ) : (
                <>
                  <div className="ai-payload">
                    <div className="ai-payload-head">
                      <span className="eyebrow">Exactly what leaves your device</span>
                      <span className="ai-model">{model.id}</span>
                    </div>
                    <pre className="nicescroll">{preview}{chunks[0].length > 8 || chunks.length > 1 ? "\n…" : ""}</pre>
                    {/* the box is headed "exactly what leaves your device" and shows
                        ONE request; with variable packing two singleton chunks used to
                        render with no ellipsis and no hint that more was going */}
                    {chunks.length > 1 && (
                      <p className="ai-payload-more">First of <b>{chunks.length}</b> requests — the rest carry the same shape.</p>
                    )}
                  </div>
                  <div className="ai-facts">
                    <span>lines <b>{lines.length}</b></span>
                    <span>codes <b>{chosen.length}</b></span>
                    <span>requests <b>{chunks.length}</b></span>
                    <span>redacted <b>{redactions}</b></span>
                    <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span>≈ <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten
                    fields={[{ what: "code name", plural: "code names", values: chosen.map((c) => c.name) }]}
                    sources={exampleFrom.length > 0 && <>The codebook's example excerpts come from{" "}
                      {exampleFrom.map((p, i) => <span key={p}>{i > 0 && (i === exampleFrom.length - 1 ? " and " : ", ")}<b>{p}</b></span>)},
                      {" "}with every speaker included; the speaker and line choices here don't apply to them.</>} />
                  {model.id.includes("luna") && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      The cheapest run. <b>Terra</b> usually codes better than Luna. Pick it above.
                    </div>
                  )}
                </>
              )}
            </AiBody>

            {!ready ? (
              <div className="imp-actions">
                {chosen.length > 0 && !pid && <button className="btn primary" disabled>Pick a transcript</button>}
                <button className="btn" onClick={onClose}>Close</button>
              </div>
            ) : (
              <SendFooter busy={busy} requests={chunks.length} busyLabel="Suggesting…"
                status={progressLine(runState.statuses, runState.tally.landed, noun)}
                onSend={() => { undoFor.current = ""; runner.start(spec); }} onStop={runner.stop} />
            )}
          </>
        )}
    </AiModal>
  );
}
