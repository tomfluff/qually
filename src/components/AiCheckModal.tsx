// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { focusSoon } from "../useDialogFocus";
import { useMemo, useRef, useState } from "react";
import { linesOf, useStore, type Line } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { LENSES, chunksOf, renderChunk, estimateChunkTokens, scanChunk, facing, hashLine, isRepair } from "../ai/flag";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter } from "./AiModal";
import { RequestPreview, TranscriptList, useSpeech, useTranscriptPick } from "./TranscriptList";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { windowJobs, scanFingerprint, type LineJob, runReadout } from "../ai/run";
import { localDay } from "../format";
import { reviewRun } from "../reviewRun";

// The consent gate. Choose what to look for (lenses) and whose speech to scan
// (speakers — no naming convention assumed), then see the ACTUAL redacted lines
// before a single byte is sent. A privacy policy is unreadable; four lines of
// your own transcript are not.
// Two callers, two scopes (same split as SuggestModal): a transcript's own code
// sidebar locks the scope to that transcript, while the Assist tab passes `choose`
// and picks from the corpus in here — Assist has no active transcript.
export function AiCheckModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const { all, picked, setPicked, pids, pid } = useTranscriptPick(initial, choose);
  const { sources, speakers, excluded, setRole } = useSpeech(pids);
  const aiLog = useStore((s) => s.aiLog);
  const lang = useStore((s) => s.ui.lang);
  const ai = useStore((s) => s.ai);
  const setAi = useStore((s) => s.setAi);
  const aiFlags = useStore((s) => s.aiFlags);
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // the plan as approved, frozen at Send (each answer shrinks the live queue)
  const plan = useRef<LineJob[]>([]);
  const [counts, setCounts] = useState({ errors: 0, notices: 0 });

  const lenses = ai.lenses; // persisted: the ticked scans are remembered across runs
  const toggleLens = (id: string) =>
    setAi({ lenses: lenses.includes(id) ? lenses.filter((x) => x !== id) : [...lenses, id] });

  // What you pick between when the caller didn't decide: every LOADED transcript
  // (open tabs first), with what decides the pick — size, whether it's been scanned,
  // and how many live observations it already carries.
  const choices = useMemo(() => {
    if (!choose) return [];
    return all.map((p) => {
      const runs = aiLog.filter((c) => c.task.startsWith("scan") && c.pid === p);
      let obs = 0;
      // asked in the reading language, like the transcript and the panel: a
      // count of 0 beside a transcript whose marks are on screen is a lie
      for (const l of linesOf(transcripts, lang, p)) {
        const f = facing(aiFlags[`${p}:${l.id}`], l.text);
        if (!f || f.hash !== hashLine(l.text)) continue; // stale marks aren't shown, don't count them
        obs += f.spans.filter((sp) => !isRepair(sp)).length;
      }
      return { pid: p, n: transcripts[p].lines.length, readout: runReadout(runs, localDay), obs };
    });
  }, [choose, all, transcripts, lang, aiLog, aiFlags]);

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  // per-run model override — starts at the Settings default, changes THIS run only
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  const selection = useStore((s) => s.selection);
  const selIds = selection.pid && pids.includes(selection.pid) && selection.lines.size ? selection.lines : null;
  const [onlySel, setOnlySel] = useState(true);
  const scoped = !!selIds && onlySel;

  // Filter before packing, so a request never straddles transcripts.
  const liveJobs = useMemo(() => !lenses.length ? [] : windowJobs(sources.map(({ pid, lines }) => ({
    pid, lines: lines.filter((l) => {
      if (excluded.has(l.speaker.trim())) return false;
      const f = facing(aiFlags[`${pid}:${l.id}`], l.text);
      if (!f || f.hash !== hashLine(l.text)) return true;
      return !lenses.every((x) => (f.lenses ?? ["transcription"]).includes(x));
    }),
  })), (lines) => chunksOf(lines, red), scoped ? selection : undefined),
  [lenses, sources, excluded, aiFlags, red, scoped, selection]);
  // Do not let the preview advance as the run marks lines.
  const jobs = runState.phase === "idle" ? liveJobs : plan.current;
  const todo = useMemo(() => jobs.flatMap((j) => j.lines), [jobs]);
  const inTok = useMemo(
    () => jobs.reduce((n, c) => n + estimateChunkTokens(c.lines, red, lenses), 0),
    [jobs, red, lenses]
  );
  const redactions = useMemo(() => todo.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0), [todo, red]);
  // notices produce more output than error flags; scale the guess with the lens count
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(todo.length * 25 * Math.max(1, lenses.length))));
  const task = `scan:${[...lenses].sort().join("+")}`;
  const sentPids = [...new Set(jobs.map((j) => j.pid))];
  const selectedOnly = scoped && sentPids.length === 1 && sentPids[0] === selection.pid;
  const noun: [string, string] = ["mark", "marks"];
  const lineRed = (c: Line[]) => c.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0);
  const spec: RunSpec = {
    requests: jobs.length,
    label: (i) => jobs[i].pid,
    fingerprint: () => scanFingerprint(jobs, (p) => linesOf(transcripts, lang, p),
      [model.id, [...lenses].sort(), [...excluded].sort(), scoped ? [selection.pid, [...selection.lines].sort()] : null, ai.redactTerms]),
    onAttempt: (kind) => {
      if (kind === "start") { plan.current = jobs; setCounts({ errors: 0, notices: 0 }); }
    },
    call: (i) => ({ model: model.id, task, pid: plan.current[i].pid,
      lines: plan.current[i].lines.length, redactions: lineRed(plan.current[i].lines) }),
    send: async (i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { pid, lines: c } = plan.current[i];
      const { flags, dropped, droppedIds, usage } = await scanChunk({ key, model: model.id, lines: c, lenses, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      // A line with an answer the guard threw away is left as if never sent:
      // recording it as scanned would make the next Scan refuse to retry it,
      // and landing its other marks now would let the retry bring back any of
      // them the researcher dismissed in between. Its marks come with the retry.
      const landed = c.filter((l) => !droppedIds.has(l.id));
      // counted from what actually landed: a mark you rejected, repeated by the
      // model, is already decided, not new
      const kept = useStore.getState().addFlags(pid, flags, landed, lenses, { model: model.id, runId });
      const sent = landed.reduce((n, l) => n + (flags[l.id]?.length ?? 0), 0);
      let errors = 0, notices = 0;
      for (const sp of kept) sp.lens === "transcription" ? errors++ : notices++;
      setCounts((x) => ({ errors: x.errors + errors, notices: x.notices + notices }));
      return { got: { landed: errors + notices, unusable: dropped, skipped: sent - kept.length }, usage };
    },
  };
  const review = () => {
    const st = useStore.getState();
    st.setUi({ assistPanel: "observations" });
    // just what this run landed: the list's own filters may hide all of it
    reviewRun({ panel: "observations", runId: runState.runId, at: runState.at });
    st.setActive("assist");
    onClose();
    // opened from the transcript sidebar, neither its opener nor its owner is left
    focusSoon(".bSideHead");
  };

  return (
    <AiModal title={pid ? <>Scan for observations in “{pid}”</> : <>Scan for observations</>} busy={busy} onClose={onClose}>
        {runState.phase === "ended" ? (
          <RunReceipt decided="marks you had rejected on these lines, or under a lens they were already read for" unusableWhy="it quoted words that are not in the line, or a line that was not sent" name="Scan for observations" noun={noun} {...runner.receipt(spec)}
            where={<>in {runner.where}, and in <b>Assist → Observations</b></>}
            reviewLabel="Review in Assist → Observations" onReview={review} undo="flags" onClose={onClose}>
            {counts.errors > 0 && (
              <p className="about-lede"><b>{counts.errors} possible transcription error{counts.errors === 1 ? "" : "s"}</b> (amber,
                dotted): select the line and press <kbd>M</kbd> to read the fix, or double-click it to correct it against the audio.</p>
            )}
            {counts.notices > 0 && (
              <p className="about-lede"><b>{counts.notices} observation{counts.notices === 1 ? "" : "s"}</b> for your review:
                select a marked line and press <kbd>M</kbd> to read and dismiss it (or hover it, and Alt-click to
                dismiss), or hide them all with the eye button to read blind.</p>
            )}
            {runState.end?.kind === "done" && runState.tally.landed === 0 && runState.tally.unusable === 0 && (
              <p className="about-lede">That's a fine result: the scans only mark what's clearly there.</p>
            )}
          </RunReceipt>
        ) : (
          <>
            <AiBody busy={busy}>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {todo.length > 0 && (
                <p className="ai-sends">
                  <b>This sends {todo.length} {selectedOnly ? "selected " : ""}line{todo.length === 1 ? "" : "s"}{" "}
                  {sentPids.length === 1 ? `of “${sentPids[0]}”` : `from ${sentPids.length} transcripts`}.</b>
                </p>
              )}

              {choose && (
                <>
                  <div className="ai-sec">Transcripts</div>
                  <TranscriptList rows={choices} picked={picked} setPicked={setPicked} label="Transcripts to scan" meta={(c) => (
                    <>{c.n} lines
                      {` · ${c.readout}`}
                      {c.obs > 0 ? ` · ${c.obs} observation${c.obs === 1 ? "" : "s"}` : ""}</>
                  )} />
                </>
              )}
              {selIds && (
                <label className="ai-spk" style={{ margin: "8px 0" }}>
                  <input type="checkbox" checked={onlySel} onChange={() => setOnlySel((v) => !v)} />
                  <span>Only the {selIds.size} line{selIds.size === 1 ? "" : "s"} you selected{pids.length > 1 && ` in ${selection.pid} (other transcripts are unaffected)`}{" "}
                  <em>the rest of {selection.pid} is not sent, and is not scanned</em></span>
                </label>
              )}
              <div className="ai-sec">Look for <span className="ai-sec-hint">marks instances only; coding stays yours</span></div>
              <div className="ai-lenses">
                {LENSES.map((l) => (
                  <label key={l.id} className="ai-lens">
                    <input type="checkbox" checked={lenses.includes(l.id)} onChange={() => toggleLens(l.id)} />
                    <span className="ai-lens-dot" style={{ background: l.color }} />
                    <span>{l.label} <em>{l.method}</em></span>
                  </label>
                ))}
              </div>

              <ModelPicker modelId={modelId} onPick={setModelId} />

              {pids.length > 0 && (
                <>
                  <div className="ai-sec">Whose speech</div>
                  <div className="ai-spks">
                    {speakers.map(([sp, n]) => (
                      <label key={sp} className="ai-spk">
                        <input type="checkbox" checked={!excluded.has(sp)} onChange={() => setRole(sp, excluded.has(sp) ? "rewrite" : "exclude")} />
                        <span>{sp} <em>{n}</em></span>
                      </label>
                    ))}
                  </div>
                </>
              )}

              {todo.length === 0 ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  {lenses.length === 0
                    ? "Tick at least one scan."
                    : !pids.length
                      ? "Pick a transcript above and the payload, the token count and the price appear here."
                      : "Every included line has already been scanned with these lenses at its current text. Edit a line, add a lens, or include another speaker to scan more."}
                </p>
              ) : (
                <>
                  <RequestPreview jobs={jobs} model={model.id} render={({ lines }) => renderChunk(lines, red)} />
                  <div className="ai-facts">
                    <span>lines <b>{todo.length}</b></span>
                    <span>requests <b>{jobs.length}</b></span>
                    <span>redacted <b>{redactions}</b></span>
                    <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span>≈ <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  {redactions === 0 && ai.redactTerms.length === 0 && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      No redaction terms set. Add names, places and organisations in
                      Settings → AI to replace them before sending.
                    </div>
                  )}
                </>
              )}
            </AiBody>

            {/* Pinned above the footer, outside the scrolling body — a run error
                (e.g. no API key) must be visible right where the Send button is,
                not parked at the bottom of a scrolled-away payload preview. */}

            {todo.length === 0 ? (
              <div className="imp-actions">
                {lenses.length > 0 && !pids.length && <button className="btn primary" disabled>Pick a transcript</button>}
                <button className="btn" onClick={onClose}>Close</button>
              </div>
            ) : (
              <SendFooter busy={busy} requests={busy ? runState.statuses.length : jobs.length} doing="Scanning"
                run={runState} noun={noun} label={runner.label}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
