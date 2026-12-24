// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the contextualize run (F9 of AI-ASSIST.md): the researcher
// says what the conditions are called and how to tell them apart, chooses
// whose speech may be rewritten, and sees the payload before a byte is sent.
// Same contract as the sections gate — whole transcript, one request, a
// remembered brief with a per-transcript override — plus Find's three-state
// speaker control, because "context only" is exactly what the interviewer's
// lines are here: read to follow the exchange, never rewritten.
import { focusSoon } from "../useDialogFocus";
import { useMemo, useState } from "react";
import { linesOf, useStore, type Line, type LineFlags } from "../state/store";
import { modelOf, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { eventRedactions } from "../ai/sections";
import { contextualize, estimateContextTokens, renderContext, briefTerms, proseRedactions,
  CONTEXT_TOKEN_CAP, measureGap, SUBS_MAX, SUB_OUT_TOKENS } from "../ai/contextualize";
import { SUBST_LENS, facing, hashLine, spanLens } from "../ai/flag";
import { isEvidence } from "../stretches";
import { announce } from "../announce";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { BriefNote, RequestPreview, TranscriptList, tokenLimit, useRunBrief, useTranscriptPick, useSpeech } from "./TranscriptList";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { jobFingerprint, lineInputs, transcriptJobs, speakerCounts, runReadout } from "../ai/run";
import { localDay } from "../format";

type Voice = "rewrite" | "context" | "exclude";

/** The substitutions waiting for a verdict on these lines, as they read now. */
const subsWaiting = (pid: string, lines: Line[], flags: Record<string, LineFlags>) => lines.reduce((n, l) => {
  const f = facing(flags[`${pid}:${l.id}`], l.text);
  return f?.hash === hashLine(l.text) ? n + f.spans.filter((sp) => spanLens(sp) === SUBST_LENS).length : n;
}, 0);

export function ContextualizeModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const { all, picked, setPicked, pid } = useTranscriptPick(initial, choose);
  const aiLog = useStore((s) => s.aiLog);
  const aiFlags = useStore((s) => s.aiFlags);
  const stretches = useStore((s) => s.stretches);
  const substBrief = useStore((s) => s.substBrief);
  const ai = useStore((s) => s.ai);
  const lang = useStore((s) => s.ui.lang);
  const allMarkers = useStore((s) => s.markers);
  const video = useStore((s) => s.video);
  const { brief, setBrief, briefs, dirty, hasOwn, resetDraft } = useRunBrief(pid, substBrief);
  const { sources, context, excluded, setRole } = useSpeech(all);
  const speakers = useMemo(() => speakerCounts(sources.filter((s) => picked.has(s.pid)))
    .sort((a, b) => b[1] - a[1]), [sources, picked]);
  const terms = briefTerms(brief);

  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);
  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);

  const rows = useMemo(() => transcriptJobs(all, (p) => linesOf(transcripts, lang, p), briefs, excluded)
    .map(({ pid, lines, brief }) => {
      const markers = allMarkers.filter((m) => m.pid === pid);
      const offset = video[pid]?.offset ?? 0;
      const sections = stretches.filter((x) => x.pid === pid && isEvidence(x));
      const terms = briefTerms(brief);
      const inTok = estimateContextTokens(lines, brief, red, context, sections, markers, offset);
      const redactions = lines.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0)
        + proseRedactions(brief, red) + markers.reduce((n, m) => n + eventRedactions(m, red), 0);
      const rewrite = lines.filter((l) => !context.has(l.speaker.trim()));
      // The reply ceiling applies separately to each session.
      const most = Math.min(SUBS_MAX, rewrite.reduce((n, l) => n + measureGap(l.text).n, 0));
      return { pid, lines, brief, markers, offset, sections, terms, rewritable: rewrite.length, most, inTok, redactions };
    }), [all, transcripts, lang, briefs, allMarkers, video, stretches, red, context, excluded]);
  const jobs = rows.filter((j) => picked.has(j.pid));
  // the undecided substitutions this run takes the place of: a re-read answers
  // again for every line it may rewrite
  const waiting = jobs.reduce((n, j) => n + subsWaiting(j.pid, j.lines.filter((l) => !context.has(l.speaker.trim())), aiFlags), 0);
  const [replaced, setReplaced] = useState(0);
  const lines = jobs.flatMap((j) => j.lines);
  const markers = jobs.flatMap((j) => j.markers);
  const inTok = jobs.reduce((n, j) => n + j.inTok, 0);
  const redactions = jobs.reduce((n, j) => n + j.redactions, 0);
  const tooBig = jobs.some((j) => j.inTok > CONTEXT_TOKEN_CAP);
  const ready = jobs.length > 0 && !tooBig && jobs.every((j) => j.lines.length && j.terms.length && j.rewritable);
  const usesDefault = jobs.some((j) => !Object.hasOwn(substBrief, j.pid));
  const sections = jobs.flatMap((j) => j.sections);
  const estCost = costOf(model, inTok, jobs.reduce((n, j) => n + j.most * SUB_OUT_TOKENS, 0));

  const noun: [string, string] = ["substitution", "substitutions"];
  const spec: RunSpec = {
    onAttempt: (kind) => { if (kind === "start") setReplaced(0); },
    requests: jobs.length, label: (i) => jobs[i].pid,
    fingerprint: () => jobFingerprint(jobs, [model.id, ai.redactTerms, speakers.filter(([s]) => context.has(s)).map(([s]) => s).sort()],
      (j) => [lineInputs(j, substBrief), j.markers, j.offset, j.lines.map((l) => l.ts), j.sections]),
    call: (i) => ({ model: model.id, task: "contextualize", pid: jobs[i].pid, lines: jobs[i].lines.length, redactions: jobs[i].redactions }),
    send: async (i, { signal, runId }) => {
      const { pid, lines, brief, markers, offset, sections } = jobs[i];
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { flags, dropped, usage } = await contextualize({
        key, model: model.id, lines, brief, redaction: red, context, sections, markers, offset, signal,
      });
      if (signal.aborted) return { got: {}, usage };
      // an answer with nothing usable in it replaces nothing: what an earlier
      // run left waiting stays, as the receipt says ("Nothing landed")
      if (dropped && !Object.keys(flags).length) return { got: { unusable: dropped }, usage };
      // every sent, rewritable line is recorded as read at its current text,
      // so an earlier run's leftovers on those lines are replaced, not stacked
      // (a re-read on purpose: the brief may have changed since the last one)
      // D2: a substitution you rejected on this text is not proposed again.
      // Counted from what the store landed: its rejection rule (one with no
      // replacement recorded refuses every replacement of the quote) is the
      // one that decides, not a copy of it here
      const st = useStore.getState();
      const read = lines.filter((l) => !context.has(l.speaker.trim()));
      const before = subsWaiting(pid, read, st.aiFlags);
      setReplaced((n) => n + before);
      const landed = st.addFlags(pid, flags, read, [SUBST_LENS],
        { rescan: true, model: model.id, runId });
      const refused = Object.values(flags).reduce((n, f) => n + f.length, 0) - landed.length;
      return { got: { landed: landed.length, unusable: dropped, skipped: refused }, usage };
    },
  };
  const review = () => {
    const st = useStore.getState();
    st.setUi({ assistPanel: "contextualize" });
    st.setActive("assist");
    onClose();
    // opened from the transcript sidebar, neither its opener nor its owner is left
    focusSoon(".bSideHead");
  };

  return (
    <AiModal title={pid ? <>Contextualize “{pid}”</> : <>Contextualize</>} busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt decided="substitutions you had rejected on these lines" unusableWhy="a quote not found once in its line, or a term not in your brief" name="Contextualize" noun={noun} {...runner.receipt(spec)}
          where={<>marked in {runner.where}, and listed in <b>Assist → Contextualize</b>. Nothing changes a line until
            you write it in</>}
          reviewLabel="Review in Assist → Contextualize" onReview={review} undo="flags" onClose={onClose}>
          {replaced > 0 && (
            <p className="about-lede">{replaced} earlier substitution{replaced === 1 ? " that was" : "s that were"} waiting {replaced === 1 ? "was" : "were"} cleared.
              Undo this run brings {replaced === 1 ? "it" : "them"} back.</p>
          )}
          {runState.tally.landed > 0 && (
            <p className="about-lede">In the transcript, select a marked line and press <kbd>M</kbd> (or click the mark) to
              read the evidence and write it in.</p>
          )}
          {runState.end?.kind === "done" && runState.tally.landed === 0 && !runState.tally.unusable && (
            <p className="about-lede">Either every reference was already clear, or the model could not tell which
              condition was meant.</p>
          )}
        </RunReceipt>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              The AI reads {pid ? <b>{pid}</b> : "each selected transcript"} whole and proposes where “the first
              one”, “the second system” or a bare “it” should read as a condition's name — written{" "}
              <b>[in brackets]</b>, the convention for words the researcher put in. It may use only
              the terms you write below, and every proposal waits for you to write it in.
            </p>
            {ready && (
              <p className="ai-sends">
                <b>This sends {lines.length} line{lines.length === 1 ? "" : "s"} {pid ? `of “${pid}”` : `from ${jobs.length} transcripts`}
                {markers.length > 0 && <>, {pid && "its "}{markers.length} session event{markers.length === 1 ? "" : "s"}</>}
                {sections.length > 0 && <>, {pid && "its "}{sections.length} marked section{sections.length === 1 ? "" : "s"}</>}
                {" "}and your notes on the conditions{" "}{pid ? "in one request." : "in one request per transcript."}</b>
              </p>
            )}

            {choose && (
              <>
                <div className="ai-sec">Transcripts</div>
                <TranscriptList rows={rows} picked={picked} setPicked={setPicked} label="Transcripts to contextualize"
                  blocked={tokenLimit(CONTEXT_TOKEN_CAP)} meta={(j) => {
                    const p = j.pid;
                    const runs = aiLog.filter((c) => c.task === "contextualize" && c.pid === p);
                    const pending = subsWaiting(p, linesOf(transcripts, lang, p), aiFlags);
                    return <>{transcripts[p].lines.length} lines
                      {pending > 0 && <> · {pending} awaiting review</>}
                      {" · "}{runReadout(runs, localDay)} · {j.inTok.toLocaleString()} tokens
                      {Object.hasOwn(substBrief, p) && " · own brief"}
                      {picked.has(p) && !j.terms.length && " · no terms declared"}
                      {picked.has(p) && !j.rewritable && " · no lines to rewrite"}
                    </>;
                  }} />
              </>
            )}

            <div className="ai-sec">
              The conditions{" "}
              <span className="ai-sec-hint">
                {hasOwn ? `an override for ${pid}` : "the study default"} — edits below apply to this run only
              </span>
            </div>
            {jobs.length > 1 && <BriefNote />}
            <textarea className="ai-brief" value={brief} rows={6} disabled={busy}
              aria-label="What the conditions are called, in square brackets, and how to tell which one is being discussed"
              placeholder={"Two systems, counterbalanced. Write [Beacon] for the system with the glowing legend and [Harbor] for the one with the side panel.\nP3 saw Harbor first. The moderator names the system before each task."}
              onChange={(e) => setBrief(e.target.value)} />
            {jobs.length > 1 && !usesDefault ? null : terms.length > 0 ? (
              <div className="ai-vocab" role="status">
                <b>These terms, and no others:</b> {terms.join(", ")}
              </div>
            ) : (
              <div className="ai-warn" role="alert">
                <b>No term to write in.</b> Name each condition in square brackets —{" "}
                <code>[Beacon]</code> — and the run may write those and nothing else. Everything
                else you write is context.
              </div>
            )}
            <div className="ai-briefsave">
              <button className="btn" disabled={busy || brief === (substBrief[""] ?? "")}
                onClick={() => { useStore.getState().setSubstBrief("", brief); if (!hasOwn) resetDraft(); announce("Saved as the study default"); }}>
                Save as the study default
              </button>
              <button className="btn" disabled={busy || !dirty || !pid}
                onClick={() => { useStore.getState().setSubstBrief(pid, brief); resetDraft(); announce(`Saved for ${pid}`); }}>
                Save for {pid || "this transcript"}
              </button>
              {hasOwn && (
                <button className="btn" disabled={busy}
                  onClick={() => {
                    useStore.getState().clearSubstBrief(pid);
                    resetDraft();
                    announce("Using the study default again");
                  }}>
                  Use the study default again
                </button>
              )}
            </div>

            {speakers.length > 0 && (
              <>
                <div className="ai-sec">Whose speech <span className="ai-sec-hint">only “rewrite” lines get proposals; “context only” is read, never changed</span></div>
                <div className="ai-voices">
                  {speakers.map(([s, n]) => (
                    <label key={s} className={"voice " + (excluded.has(s) ? "exclude" : context.has(s) ? "context" : "code")}>
                      <span className="vName">{s}</span>
                      <span className="vN">{n} lines</span>
                      <select value={excluded.has(s) ? "exclude" : context.has(s) ? "context" : "rewrite"} disabled={busy}
                        aria-label={`What to do with ${s}'s speech`}
                        onChange={(e) => setRole(s, e.target.value as Voice)}>
                        <option value="rewrite">rewrite</option>
                        <option value="context">context only</option>
                        <option value="exclude">not sent</option>
                      </select>
                    </label>
                  ))}
                </div>
              </>
            )}

            {tooBig && (
              <div className="ai-warn" role="alert">
                <b>This transcript is too long to read in one request</b> (about {Math.round(inTok / 1000)}k
                tokens; the limit is {Math.round(CONTEXT_TOKEN_CAP / 1000)}k). A reference is resolved from
                the whole session, so there is no window to fall back to. Set a speaker to “not sent”,
                or split the transcript.
              </div>
            )}

            <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />

            {ready ? (
              <>
                <RequestPreview jobs={jobs} model={model.id}
                  render={(j) => renderContext(j.lines, j.brief, red, context, j.sections, j.markers, j.offset, 0)} />
                <div className="ai-facts">
                  <span>lines <b>{lines.length}</b></span>
                  {sections.length > 0 && <span>sections <b>{sections.length}</b></span>}
                  {markers.length > 0 && <span>events <b>{markers.length}</b></span>}
                  <span>terms <b>{jobs.reduce((n, j) => n + j.terms.length, 0)}</b></span>
                  <span>requests <b>{jobs.length}</b></span>
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>up to ≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[
                  { what: "[term]", plural: "[terms]", values: jobs.flatMap((j) => j.terms) },
                  { what: "section label", plural: "section labels", values: sections.map((x) => `${x.dim}: ${x.value}`) },
                ]} />
              </>
            ) : (
              <p className="about-lede" style={{ marginTop: 10 }}>
                {jobs.length > 1 ? "Check each ticked transcript above. Each needs a condition in [brackets] and a speaker set to “rewrite”."
                  : !pid ? "Pick a transcript above and the payload, the token count and the price appear here."
                  : !lines.length ? "This transcript has no lines to read."
                    : !jobs[0]?.rewritable ? "Set at least one speaker to “rewrite”."
                      : tooBig ? "Too long for one request — see above."
                        : "Name at least one condition in [brackets] above, and the payload, the token count and the price appear here."}
              </p>
            )}

          </AiBody>

          <SendFooter busy={busy} requests={jobs.length} doing="Reading the whole transcript" hideSend={!ready}
            run={runState} noun={noun} label={runner.label}
            replaces={waiting > 0 && <>Replaces <b>{waiting} waiting substitution{waiting === 1 ? "" : "s"}</b>, even if it finds none.</>}
            onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
        </>
      )}
    </AiModal>
  );
}
