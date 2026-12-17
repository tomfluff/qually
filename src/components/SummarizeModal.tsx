// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the session-summary draft — same contract as the other AI
// modals: see exactly what leaves the device before sending. Scope: ONE
// transcript's event log and/or accepted coded excerpts (the researcher picks
// which), plus an optional note of researcher context. One request. The draft is
// shown before it lands: Use it writes the Summary tab's text pane (replacing
// what's there — the modal says so when that's the case), Discard keeps the run
// as a log entry and nothing else.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, logRunDecision } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { renderSummaryPayload, estimateSummaryTokens, summarize } from "../ai/summarize";
import { useSummaryData } from "../useSummaryData";
import { announce } from "../announce";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { progressLine, runReadout } from "../ai/run";
import { localDay } from "../format";
import { openSummary } from "./SummaryView";
import { refocusSoon } from "../useDialogFocus";

/** The most estimated input tokens one summary may send. A summary reads the
    whole selection in ONE call — there is no window to fall back to — so the
    ceiling is the only thing standing between a large study and a request that
    fails after consent. Matches AskModal's MAX_TOK; SECTIONS_TOKEN_CAP is
    higher because a transcript is one file where this is the whole corpus. */
const MAX_TOK = 120_000;

/** Stable empties — see evSel/exSel below. */
const NONE_EV: never[] = [];
const NONE_EX: never[] = [];

export function SummarizeModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const transcripts = useStore((s) => s.transcripts);
  const tabs = useStore((s) => s.tabs);
  const markers = useStore((s) => s.markers);
  const segments = useStore((s) => s.segments);
  const summaries = useStore((s) => s.summaries);
  const aiLog = useStore((s) => s.aiLog);
  const ai = useStore((s) => s.ai);
  const [picked, setPicked] = useState(initial ?? "");
  const pid = picked;
  const { events, excerpts, sections } = useSummaryData(pid);

  // which material rides along — either alone is a valid session record
  const [incEvents, setIncEvents] = useState(true);
  const [incCodes, setIncCodes] = useState(true);
  const [context, setContext] = useState("");
  // ONE empty array, not a fresh one per render: these feed two useMemos below,
  // and a new [] each time made both of them re-run on every keystroke in the
  // context box for as long as the toggle was off
  const evSel = incEvents ? events : NONE_EV;
  const exSel = incCodes ? excerpts : NONE_EX;

  const runner = useAiRun();
  const { state: runState, busy } = runner;
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  // after "Use": what it replaced (null: there was none), so it can come back
  const [saved, setSaved] = useState<{ prev: string | null; row: number } | null>(null);
  const savedHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (saved) savedHead.current?.focus(); }, [saved]);
  // the run ends in the draft, reviewed here: focus on its heading, never on Use
  const draftHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (draft && runState.phase === "ended") draftHead.current?.focus(); }, [draft, runState.phase]);

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  const choices = useMemo(() => {
    if (!choose) return [];
    const pids = [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))];
    return pids.filter((p) => transcripts[p]).map((p) => ({
      pid: p,
      ev: markers.filter((m) => m.pid === p).length,
      seg: segments.filter((s) => s.pid === p && s.status === "accepted").length,
      has: !!summaries[p]?.trim(),
      readout: runReadout(aiLog.filter((c) => c.task === "summary" && c.pid === p), localDay),
    }));
  }, [choose, tabs, transcripts, markers, segments, summaries, aiLog]);

  // Like SECTIONS_TOKEN_CAP and AskModal's MAX_TOK: callJson has no context
  // preflight, so without a ceiling an oversized study becomes a failed request
  // the researcher has already consented to and may be billed for. A summary is
  // one call over everything selected, so the only way back under is to select
  // less — which is what the warning says.
  const inTok = useMemo(() => estimateSummaryTokens(evSel, exSel, context, red, sections),
    [evSel, exSel, context, red, sections]);
  const redactions = useMemo(() =>
    evSel.reduce((n, e) => n + red.count(e.text) + red.count(e.type), 0)
    + exSel.reduce((n, x) => n + red.count(x.excerpt) + red.count(x.ref), 0)
    + sections.reduce((n, x) => n + red.count(x.time), 0)
    + red.count(context), [evSel, exSel, sections, context, red]);
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(2400))); // a summary runs a few hundred tokens out
  const preview = renderSummaryPayload(evSel, exSel, context, red, sections);
  const overwriting = !!summaries[pid]?.trim();
  const tooBig = inTok > MAX_TOK;
  const ready = !!pid && (evSel.length > 0 || exSel.length > 0);

  const noun: [string, string] = ["draft summary", "draft summaries"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([pid, model.id, evSel, exSel, context, sections, ai.redactTerms]),
    onAttempt: () => setDraft(null),
    call: () => ({ model: model.id, task: "summary", pid, lines: evSel.length + exSel.length, redactions }),
    send: async (_i, { signal }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { summary, usage } = await summarize({
        key, model: model.id, events: evSel, excerpts: exSel, context, redaction: red, sections, signal,
      });
      if (signal.aborted) return { got: {}, usage };
      if (summary.trim()) setDraft({ text: summary });
      return { got: { landed: summary.trim() ? 1 : 0 }, usage };
    },
  };

  // Saved, and the gate stays: replacing a summary you wrote is the one AI
  // result here that overwrites your own words, so the way back is offered
  // where it happened, not left to Ctrl+Z (summaries are not undo steps)
  const use = () => {
    const prev = useStore.getState().summaries[pid]?.trim() ? useStore.getState().summaries[pid] : null;
    useStore.getState().setSummary(pid, draft!.text);
    logRunDecision("summary", { codes: [], model: model.id, pid });
    setSaved({ prev, row: useStore.getState().ledger.length - 1 });
  };
  const restore = () => {
    if (!saved) return;
    useStore.getState().setSummary(pid, saved.prev ?? "");
    useStore.getState().markDecisionUndone(saved.row);
    announce(`Your previous summary for ${pid} is back.`);
    onClose();
  };
  const open = () => {
    onClose();
    openSummary(pid); // land where the text now lives, editable
    // and put the keyboard there too: opened from Assist, the opener went with
    // the view, and focus fell to the page
    refocusSoon(".sumText", ".sumFab");
  };
  const cost = runState.tally.costUsd;

  return (
    <AiModal title={pid ? <>Summarize session “{pid}”</> : <>Summarize session</>} busy={busy} onClose={onClose}>
      {saved ? (
        <>
          <div className="ai-body nicescroll ai-receipt">
            <h3 ref={savedHead} tabIndex={-1} className="ai-receipt-head">Saved</h3>
            <p className="about-lede">
              The summary for {pid} is saved in the Summary tab, where you can edit every word.
              {saved.prev != null && <> It replaced the one you had; that one can come back until you close this.</>}
            </p>
          </div>
          <div className="imp-actions">
            <button className="btn primary" onClick={open}>Open in the Summary tab</button>
            {saved.prev != null && <button className="btn" onClick={restore}>Restore my previous summary</button>}
            <button className="btn" onClick={onClose}>Close</button>
          </div>
        </>
      ) : runState.phase === "ended" && !(runState.end?.kind === "done" && draft) ? (
        <RunReceipt name="Summarize session" noun={noun} {...runner.receipt(spec)}
          where={<>ready</>} onClose={onClose} />
      ) : runState.phase === "ended" && draft ? (
        <>
          <div className="ai-body nicescroll ai-receipt">
            <h3 ref={draftHead} tabIndex={-1} className="ai-receipt-head">Draft ready</h3>
            <p className="about-lede">
              The draft below is not saved yet.{" "}
              {overwriting
                ? <b>Using it replaces the summary you already wrote for {pid}.</b>
                : <>Use it and it lands in the Summary tab, where you can edit every word.</>}
            </p>
            <div className="ai-payload">
              <div className="ai-payload-head">
                <span className="eyebrow">The draft</span>
                <span className="ai-model">{model.id}</span>
              </div>
              <pre className="nicescroll sumDraft">{draft.text}</pre>
            </div>
            <div className="imp-stats"><div>Cost: <b>${cost.toFixed(4)}</b> · every request is in the AI log</div></div>
          </div>
          <div className="imp-actions">
            <button className="btn primary" onClick={use}>
              {overwriting ? "Replace my summary" : "Use this summary"}
            </button>
            <button className="btn" onClick={onClose}>Discard</button>
          </div>
        </>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              {/* the shortest of the five ledes on purpose: this modal's warning is the
                  one that has to share a 700px window with a six-line intro */}
              The AI drafts a prose summary of {pid ? <b>{pid}</b> : "one session"} — what
              happened, what was expressed, what was observed, and highlights — from the
              event log and the excerpts you coded. You review it before it is saved.
            </p>
            {/* what leaves, stated before the controls that change it. The consent
                sentence itself is in the pinned footer (SendFooter): up here it
                scrolled out of view while Send stayed visible and enabled. */}
            {ready && (
              <p className="ai-sends">
                <b>This sends {evSel.length ? `${evSel.length} session event${evSel.length === 1 ? "" : "s"}` : ""}
                {evSel.length && exSel.length ? " and " : ""}
                {exSel.length ? `${exSel.length} coded excerpt${exSel.length === 1 ? "" : "s"}` : ""} of
                “{pid}”.</b>
              </p>
            )}
            {choose && (
              <>
                <div className="ai-sec">Transcript <span className="ai-sec-hint">the summary covers this session</span></div>
                <div className="ai-tlist" role="radiogroup" aria-label="Transcript to summarize">
                  {choices.map((c) => (
                    <label key={c.pid} className={"ai-trow" + (picked === c.pid ? " on" : "")}>
                      <input type="radio" name="sum-pid" checked={picked === c.pid}
                        onChange={() => setPicked(c.pid)} disabled={busy} />
                      <span className="tName">{c.pid}</span>
                      <em>{c.ev} event{c.ev === 1 ? "" : "s"} · {c.seg} coding{c.seg === 1 ? "" : "s"}
                        {` · ${c.readout}`}{c.has ? " · has a summary" : ""}</em>
                    </label>
                  ))}
                </div>
              </>
            )}
            <ModelPicker modelId={modelId} onPick={setModelId} />
            {pid && (
              <>
                <div className="ai-sec">Material <span className="ai-sec-hint">what the draft is grounded in; either alone works</span></div>
                <div className="ai-spks">
                  <label className="ai-spk">
                    <input type="checkbox" checked={incEvents} onChange={() => setIncEvents((v) => !v)} disabled={busy} />
                    <span>session events <em>{events.length}</em></span>
                  </label>
                  <label className="ai-spk">
                    <input type="checkbox" checked={incCodes} onChange={() => setIncCodes((v) => !v)} disabled={busy} />
                    <span>coded excerpts <em>{excerpts.length}</em></span>
                  </label>
                </div>
                <div className="ai-sec">Additional context <span className="ai-sec-hint">optional study background; it is sent too</span></div>
                <textarea className="sumCtx" value={context} disabled={busy}
                  placeholder="e.g. Third session with this participant; the task was chart reading with a screen reader."
                  onChange={(e) => setContext(e.target.value)} />
              </>
            )}
            {!ready ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                {!pid
                  ? "Pick a transcript above and the payload, the token count and the price appear here."
                  : "Nothing to summarize — this session has no events or accepted codings ticked. Load an events CSV, accept some codings, or tick a source above."}
              </p>
            ) : (
              <>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what leaves your device</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{preview}</pre>
                </div>
                <div className="ai-facts">
                  <span>events <b>{evSel.length}</b></span>
                  <span>excerpts <b>{exSel.length}</b></span>
                  {/* the session's own shape goes too — counted here for the
                      same reason everything else on this row is */}
                  {sections.length > 0 && <span>sections <b>{sections.length}</b></span>}
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[
                  { what: "code name", plural: "code names", values: exSel.map((x) => x.code) },
                  { what: "section label", plural: "section labels", values: sections.map((x) => `${x.dim}: ${x.value}`) },
                ]} />
                {overwriting && (
                  <div className="settings-note" style={{ marginTop: 6 }}>
                    <b>{pid}</b> already has a summary. Nothing is replaced until you use the draft.
                  </div>
                )}
              </>
            )}
          </AiBody>


          {!ready ? (
            <div className="imp-actions">
              {!pid && choose && <button className="btn primary" disabled>Pick a transcript</button>}
              <button className="btn" onClick={onClose}>Close</button>
            </div>
          ) : (
            <>
            {tooBig && (
              <div className="ai-warn" role="alert">
                <b>This is too much to summarize in one request</b> (about {Math.round(inTok / 1000)}k
                tokens; the limit is {Math.round(MAX_TOK / 1000)}k). A summary reads everything at
                once, so there is no window to fall back to — untick events or codes above, or
                summarize one transcript at a time.
              </div>
            )}
            <SendFooter busy={busy} requests={1} busyLabel="Drafting…" onSend={() => runner.start(spec)} disabled={tooBig}
              status={progressLine(runState.statuses, runState.tally.landed, noun)}
              onStop={busy ? runner.stop : onClose} />
            </>
          )}
        </>
      )}
    </AiModal>
  );
}
