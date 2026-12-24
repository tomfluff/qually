// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the sections run (F7 of AI-ASSIST.md) — the same contract as
// the scan / ground / merge / suggest modals, with one addition the others do
// not need: the researcher writes the vocabulary here, and the gate SHOWS what
// it parsed out of it before a byte is sent. A misparsed declaration is then
// something they see, not something they discover as an empty result.
//
// Two callers, two scopes, as everywhere: a transcript's own sidebar locks the
// scope to that transcript; the Assist tab passes `choose` and picks in here.
import { focusSoon } from "../useDialogFocus";
import { useMemo, useState } from "react";
import { linesOf, AI_PROPOSED_BY_PREFIX, useStore } from "../state/store";
import { modelOf, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { parseBrief, vocabSays, vocabRespelled, briefProse } from "../sections";
import { proposeSections, estimateSectionsTokens, renderSections, eventRedactions,
  SECTIONS_TOKEN_CAP, SECTIONS_MAX, SECTION_OUT_TOKENS } from "../ai/sections";
import { announce } from "../announce";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { BriefNote, RequestPreview, TranscriptList, tokenLimit, useRunBrief, useTranscriptPick } from "./TranscriptList";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { jobFingerprint, lineInputs, transcriptJobs, runReadout } from "../ai/run";
import { Icon } from "./Icon";
import { localDay } from "../format";

export function SectionsModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const { all, picked, setPicked, pid } = useTranscriptPick(initial, choose);
  const aiLog = useStore((s) => s.aiLog);
  const stretches = useStore((s) => s.stretches);
  const studyBrief = useStore((s) => s.studyBrief);
  const ai = useStore((s) => s.ai);
  const lang = useStore((s) => s.ui.lang);
  const allMarkers = useStore((s) => s.markers);
  const video = useStore((s) => s.video);
  const { brief, setBrief, briefs, dirty, hasOwn, resetDraft } = useRunBrief(pid, studyBrief);

  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);
  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);

  // The project's own stretches decide the spelling, so a declared "phase" cannot fork a
  // gutter column away from a hand-marked "Phase".
  const vocab = useMemo(() => parseBrief(brief, stretches), [brief, stretches]);
  const declared = vocab.axes.reduce((n, a) => n + a.values.length, 0);
  const respelled = useMemo(() => vocabRespelled(brief, stretches), [brief, stretches]);
  const rows = useMemo(() => transcriptJobs(all, (p) => linesOf(transcripts, lang, p), briefs)
    .map(({ pid, lines, brief }) => {
      const markers = allMarkers.filter((m) => m.pid === pid);
      const offset = video[pid]?.offset ?? 0;
      const vocab = parseBrief(brief, stretches);
      const declared = vocab.axes.reduce((n, a) => n + a.values.length, 0);
      const settled = stretches.filter((x) => x.pid === pid && x.status !== "candidate");
      const inTok = estimateSectionsTokens(lines, vocab, brief, red, markers, offset, settled);
      const redactions = lines.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0)
        + red.count(briefProse(brief)) + markers.reduce((n, m) => n + eventRedactions(m, red), 0);
      return { pid, lines, brief, markers, offset, vocab, declared, settled, inTok, redactions };
    }), [all, transcripts, lang, briefs, allMarkers, video, stretches, red]);
  const jobs = rows.filter((j) => picked.has(j.pid));
  const lines = jobs.flatMap((j) => j.lines);
  const markers = jobs.flatMap((j) => j.markers);
  const settled = jobs.reduce((n, j) => n + j.settled.length, 0);
  const inTok = jobs.reduce((n, j) => n + j.inTok, 0);
  const redactions = jobs.reduce((n, j) => n + j.redactions, 0);
  const tooBig = jobs.some((j) => j.inTok > SECTIONS_TOKEN_CAP);
  const ready = jobs.length > 0 && !tooBig && jobs.every((j) => j.lines.length && j.declared);
  const usesDefault = jobs.some((j) => !Object.hasOwn(studyBrief, j.pid));
  const estCost = costOf(model, inTok, jobs.length * SECTIONS_MAX * SECTION_OUT_TOKENS);

  const noun: [string, string] = ["proposed section", "proposed sections"];
  const spec: RunSpec = {
    requests: jobs.length, label: (i) => jobs[i].pid,
    fingerprint: () => jobFingerprint(jobs, [model.id, ai.redactTerms],
      (j) => [lineInputs(j, studyBrief), j.markers, j.offset, j.lines.map((l) => l.ts), j.vocab, j.settled]),
    // logged whether or not anything came back: a run that proposed nothing is
    // a result — the session did not have the shape the brief expected — and
    // the methods appendix should be able to say it was asked
    call: (i) => ({ model: model.id, task: "sections", pid: jobs[i].pid, lines: jobs[i].lines.length, redactions: jobs[i].redactions }),
    send: async (i, { signal, runId }) => {
      const { pid, lines, brief, markers, offset, vocab } = jobs[i];
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { sections, usage, unusable, decided } = await proposeSections({
        key, model: model.id, lines, vocab, brief, redaction: red, markers, offset,
        existing: stretches, pid, signal,
      });
      if (signal.aborted) return { got: {}, usage };
      const added = useStore.getState().landSections(pid, sections, AI_PROPOSED_BY_PREFIX + model.name, runId);
      return { got: { landed: added, unusable, skipped: decided }, usage };
    },
  };
  const review = () => {
    const st = useStore.getState();
    st.setUi({ assistPanel: "sections" });
    st.setActive("assist");
    onClose();
    // opened from the transcript sidebar, neither its opener nor its owner is left
    focusSoon(".bSideHead");
  };

  return (
    <AiModal title={pid ? <>Find sections in “{pid}”</> : <>Find sections</>} busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt name="Find sections" noun={noun} {...runner.receipt(spec)}
          where={<>striped in the gutter of {runner.where}, and listed in <b>Assist → Sections</b>. Nothing counts
            towards your analysis until you accept it</>}
          decided="sections already here: marked, waiting for review, or rejected before"
          unusableWhy="a label not in your brief, lines outside this transcript, a repeat, or past the limit per run"
          reviewLabel="Review in Assist → Sections" onReview={review} undo="sections" onClose={onClose}>
          {runState.tally.landed > 0 && (
            <p className="about-lede">In the transcript, select a line inside one and press <kbd>Shift</kbd>+<kbd>F10</kbd> (or
              right-click it) to read why it was proposed and accept or reject it.</p>
          )}
          {runState.end?.kind === "done" && runState.tally.landed === 0 && !runState.tally.unusable && (
            <p className="about-lede">The transcript may not have the shape the brief describes, or every section it
              found is already marked.</p>
          )}
        </RunReceipt>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              The AI reads {pid ? <b>{pid}</b> : "each selected transcript"} whole and proposes which stretch of
              it belongs to which part of your study. It may use <b>only the labels you declare
              below</b> — it never invents one — and every proposal arrives as a <b>candidate
              section</b> for you to accept or reject.
            </p>
            {ready && (
              <p className="ai-sends">
                <b>This sends all {lines.length} lines {pid ? `of “${pid}”` : `from ${jobs.length} transcripts`}
                {markers.length > 0 && <>, {pid && "its "}{markers.length} session event{markers.length === 1 ? "" : "s"}</>}
                {settled > 0 && <>, {pid && "its "}{settled} section{settled === 1 ? "" : "s"} already marked or rejected</>}
                {" "}and your study brief{" "}{pid ? "in one request." : "in one request per transcript."}</b>
              </p>
            )}

            {choose && (
              <>
                <div className="ai-sec">Transcripts</div>
                <TranscriptList rows={rows} picked={picked} setPicked={setPicked} label="Transcripts to find sections in"
                  blocked={tokenLimit(SECTIONS_TOKEN_CAP)} meta={(j) => {
                    const p = j.pid;
                    const runs = aiLog.filter((c) => c.task === "sections" && c.pid === p);
                    const marked = j.settled.filter((s) => !s.status || s.status === "accepted").length;
                    const pending = stretches.filter((s) => s.pid === p && s.status === "candidate").length;
                    return <>{j.lines.length} lines
                      {marked > 0 && <> · {marked} section{marked === 1 ? "" : "s"} marked</>}
                      {pending > 0 && <> · {pending} awaiting review</>}
                      {" · "}{runReadout(runs, localDay)} · {j.inTok.toLocaleString()} tokens
                      {Object.hasOwn(studyBrief, p) && " · own brief"}
                      {!j.lines.length && " · no lines"}
                      {picked.has(p) && !j.declared && " · no labels declared"}
                    </>;
                  }} />
              </>
            )}

            <div className="ai-sec">
              Your study brief{" "}
              <span className="ai-sec-hint">
                {hasOwn ? `an override for ${pid}` : "the study default"} — edits below apply to this run only
              </span>
            </div>
            {jobs.length > 1 && <BriefNote />}
            <textarea className="ai-brief" value={brief} rows={7} disabled={busy}
              aria-label="Study brief: prose about the study, and bulleted lines declaring the section labels"
              placeholder={"A within-subject study, two systems, counterbalanced.\nIgnore the moderator's setup chatter at the start.\n\n- phase: warm-up, task 1, task 2, debrief\n- condition: baseline, beacon"}
              onChange={(e) => setBrief(e.target.value)} />

            {/* The echo. Everything the run promises to accept, said back in the
                researcher's own spellings — because a declaration that did not
                parse does not merely misread, it leaves the label unavailable,
                and finding that out from an empty result is finding out too late. */}
            {jobs.length > 1 && !usesDefault ? null : declared > 0 ? (
              <div className="ai-vocab" role="status">
                <Icon name="check" size={14} />
                <div>
                  <b>These labels, and no others:</b> {vocabSays(vocab)}
                  {respelled.length > 0 && (
                    // said, not hidden: silently restyling what the researcher
                    // just typed is the kind of helpfulness that reads as a bug
                    <div className="ai-respell">
                      Written to match the spelling your project already uses: {respelled.join(", ")}.
                      To keep a new label distinct, give it a name that differs by more than case.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="ai-warn" role="alert">
                <b>No labels declared, so there is nothing to look for.</b> Add a bulleted line for
                each axis — <code>- phase: warm-up, task 1, debrief</code> — and the run will accept
                those labels and nothing else. Everything else you write is context.
              </div>
            )}

            <div className="ai-briefsave">
              {/* not gated on `declared`: only RUNNING needs a vocabulary. A
                  brief half-written, or all prose with the axes still to come,
                  is exactly the thing worth saving before you lose it.
                  The default's button is gated on differing from THE DEFAULT,
                  not from `saved` — otherwise an untouched per-transcript
                  override could never be promoted to the study default. */}
              <button className="btn" disabled={busy || brief === (studyBrief[""] ?? "")}
                onClick={() => { useStore.getState().setStudyBrief("", brief); if (!hasOwn) resetDraft(); announce("Saved as the study default"); }}>
                Save as the study default
              </button>
              <button className="btn" disabled={busy || !dirty || !pid}
                onClick={() => { useStore.getState().setStudyBrief(pid, brief); resetDraft(); announce(`Saved for ${pid}`); }}>
                Save for {pid || "this transcript"}
              </button>
              {hasOwn && (
                <button className="btn" disabled={busy}
                  onClick={() => {
                    useStore.getState().clearStudyBrief(pid);
                    resetDraft();
                    announce("Using the study default again");
                  }}>
                  Use the study default again
                </button>
              )}
            </div>

            {tooBig && (
              <div className="ai-warn" role="alert">
                <b>This transcript is too long to read in one request</b> (about {Math.round(inTok / 1000)}k
                tokens; the limit is {Math.round(SECTIONS_TOKEN_CAP / 1000)}k). Sections are found by
                reading the whole session at once, so there is no window to fall back to. Split the
                transcript, or mark this one's sections by hand.
              </div>
            )}

            <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />

            {ready ? (
              <>
                <RequestPreview jobs={jobs} model={model.id}
                  render={(j) => renderSections(j.lines, j.vocab, j.brief, red, j.markers, j.offset, 0, j.settled)} />
                <div className="ai-facts">
                  <span>lines <b>{lines.length}</b></span>
                  {markers.length > 0 && <span>events <b>{markers.length}</b></span>}
                  <span>labels <b>{jobs.reduce((n, j) => n + j.declared, 0)}</b></span>
                  <span>requests <b>{jobs.length}</b></span>
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>up to ≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                {/* the declared labels, and the settled sections listed under
                    ALREADY DECIDED — both go plain (see renderSections) */}
                <TravelsAsWritten fields={[{ what: "section label", plural: "section labels", values: jobs.flatMap(({ vocab, settled }) => [
                  ...vocab.axes.flatMap((a) => a.values.map((v) => `${a.dim}: ${v}`)),
                  ...settled.map((x) => `${x.dim}: ${x.value}`),
                ]) }]} />
              </>
            ) : (
              <p className="about-lede" style={{ marginTop: 10 }}>
                {jobs.length > 1 ? "Check each ticked transcript above. Each needs lines and at least one declared label."
                  : !pid ? "Pick a transcript above and the payload, the token count and the price appear here."
                  : !lines.length ? "This transcript has no lines to read."
                    : tooBig ? "Too long for one request — see above."
                      : "Declare at least one label above, and the payload, the token count and the price appear here."}
              </p>
            )}

          </AiBody>

          <SendFooter busy={busy} requests={jobs.length} doing="Reading the whole transcript" hideSend={!ready}
            run={runState} noun={noun} label={runner.label}
            onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
        </>
      )}
    </AiModal>
  );
}
