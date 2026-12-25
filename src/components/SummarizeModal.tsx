// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the session-summary draft — same contract as the other AI
// modals: see exactly what leaves the device before sending. Each
// transcript's event log and/or accepted coded excerpts (the researcher picks
// which), plus optional context, go in one request per session. The draft is
// shown before it lands: Use it writes the Summary tab's text pane (replacing
// what's there — the modal says so when that's the case), Discard keeps the run
// as a log entry and nothing else.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, logRunDecision } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { renderSummaryPayload, estimateSummaryTokens, summarize } from "../ai/summarize";
import { useSummaryMaterials } from "../useSummaryData";
import { announce } from "../announce";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RequestPreview, TranscriptList, tokenLimit, useTranscriptPick } from "./TranscriptList";
import { RunCost, RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { jobFingerprint, runReadout } from "../ai/run";
import { localDay } from "../format";
import { openSummary } from "./SummaryView";
import { refocusSoon } from "../useDialogFocus";

/** The most estimated input tokens one summary may send. A summary reads the
    whole selection in ONE call — there is no window to fall back to — so the
    ceiling is the only thing standing between a large study and a request that
    fails after consent. Matches AskModal's MAX_TOK; SECTIONS_TOKEN_CAP is
    higher because a transcript is one file where this is the whole corpus. */
const MAX_TOK = 120_000;

export function SummarizeModal({ pid: initial, choose, onClose }: {
  pid?: string; choose?: boolean; onClose: () => void;
}) {
  const { all, picked, setPicked, pid } = useTranscriptPick(initial, choose);
  const material = useSummaryMaterials(all);
  const summaries = useStore((s) => s.summaries);
  const aiLog = useStore((s) => s.aiLog);
  const ai = useStore((s) => s.ai);
  // which material rides along — either alone is a valid session record
  const [incEvents, setIncEvents] = useState(true);
  const [incCodes, setIncCodes] = useState(true);
  const [context, setContext] = useState("");
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  const [drafts, setDrafts] = useState(new Map<string, string>());
  // the model that wrote each draft: one kept from an earlier request may not
  // be the model picked now, and its Decisions row names who wrote it
  const madeBy = useRef(new Map<string, string>());
  // Per transcript: the summary a save replaced, kept across attempts (Change
  // the request… and Send again) until restored or the dialog closes —
  // summaries are outside Ctrl+Z, so this is the only copy. `text` is what
  // was saved, so a new draft is not taken for one already saved.
  const [saves, setSaves] = useState(new Map<string, { prev: string | null; rows: number[]; text: string }>());
  const draft = drafts.get(pid);
  const kept = saves.get(pid);
  const saved = kept && kept.text === draft ? kept : undefined;
  const savedHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (saved) savedHead.current?.focus(); }, [saved]);
  // the run ends in the draft, reviewed here: focus on its heading, never on Use
  const draftHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (draft && runState.phase === "ended") draftHead.current?.focus(); }, [draft, runState.phase]);

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  const rows = useMemo(() => material.map(({ pid, events, excerpts, sections }) => {
    const evSel = incEvents ? events : [];
    const exSel = incCodes ? excerpts : [];
    const inTok = estimateSummaryTokens(evSel, exSel, context, red, sections);
    const redactions = evSel.reduce((n, e) => n + red.count(e.text) + red.count(e.type), 0)
      + exSel.reduce((n, x) => n + red.count(x.excerpt) + red.count(x.ref), 0)
      + sections.reduce((n, x) => n + red.count(x.time), 0) + red.count(context);
    return { pid, events, excerpts, evSel, exSel, sections, inTok, redactions };
  }), [material, incEvents, incCodes, context, red]);
  const jobs = rows.filter((j) => picked.has(j.pid));
  const evSel = jobs.flatMap((j) => j.evSel);
  const exSel = jobs.flatMap((j) => j.exSel);
  const sections = jobs.flatMap((j) => j.sections);
  const inTok = jobs.reduce((n, j) => n + j.inTok, 0);
  const redactions = jobs.reduce((n, j) => n + j.redactions, 0);
  const estCost = costOf(model, inTok, jobs.length * estimateTokens(" ".repeat(2400)));
  const overwriting = !!summaries[pid]?.trim();
  const tooBig = jobs.some((j) => j.inTok > MAX_TOK);
  const ready = jobs.length > 0 && jobs.every((j) => j.evSel.length || j.exSel.length);

  const noun: [string, string] = ["draft summary", "draft summaries"];
  const spec: RunSpec = {
    requests: jobs.length, label: (i) => jobs[i].pid,
    fingerprint: () => jobFingerprint(jobs, [model.id, context, ai.redactTerms], (j) => [j.evSel, j.exSel, j.sections]),
    onAttempt: (kind) => {
      // The receipt said they were kept, so a new request does not take away the
      // drafts not used yet. A saved one has its way back in `saves`.
      if (kind === "start") setDrafts((d) => unusedDrafts(d, saves));
    },
    call: (i) => ({ model: model.id, task: "summary", pid: jobs[i].pid,
      lines: jobs[i].evSel.length + jobs[i].exSel.length, redactions: jobs[i].redactions }),
    send: async (i, { signal }) => {
      const { pid, evSel, exSel, sections } = jobs[i];
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      const { summary, usage } = await summarize({
        key, model: model.id, events: evSel, excerpts: exSel, context, redaction: red, sections, signal,
      });
      if (signal.aborted) return { got: {}, usage };
      if (summary.trim()) { madeBy.current.set(pid, model.id); setDrafts((d) => new Map(d).set(pid, summary)); }
      return { got: { landed: summary.trim() ? 1 : 0 }, usage };
    },
  };

  // Saved, and the gate stays: replacing a summary you wrote is the one AI
  // result here that overwrites your own words, so the way back is offered
  // where it happened, not left to Ctrl+Z (summaries are not undo steps)
  const shown = pid; // the one whose draft has the screen, if one does
  const saveDraft = (pid: string) => {
    const was = saves.get(pid);
    // the summary before this dialog's first save, not an earlier attempt's draft
    const prev = was ? was.prev : useStore.getState().summaries[pid]?.trim() ? useStore.getState().summaries[pid] : null;
    const text = drafts.get(pid)!;
    useStore.getState().setSummary(pid, text);
    logRunDecision("summary", { codes: [], model: madeBy.current.get(pid) ?? model.id, pid });
    const rows = [...(was?.rows ?? []), useStore.getState().ledger.length - 1];
    setSaves((s) => new Map(s).set(pid, { prev, rows, text }));
    // an earlier draft used from the request screen has no Saved screen to say it
    if (jobs.length > 1 || pid !== shown || runState.phase !== "ended") announce(`Saved the summary for ${pid}.`);
  };
  const restore = (p: string) => {
    const saved = saves.get(p);
    if (!saved) return;
    useStore.getState().setSummary(p, saved.prev ?? "");
    for (const row of saved.rows) useStore.getState().markDecisionUndone(row);
    announce(`Your old summary for ${p} is back.`);
    // from this transcript's Saved screen, done; otherwise stay: another
    // save's way back, or a draft not yet used, is still on screen (and so is
    // the request, after Change the request…: restoring there is not leaving)
    if (runState.phase === "ended" && jobs.length === 1 && p === pid && saved.text === draft && ![...saves.keys()].some((k) => k !== p)
      && ![...unusedDrafts(drafts, saves).keys()].some((k) => k !== p)) onClose();
    else setSaves((s) => { const next = new Map(s); next.delete(p); return next; });
  };
  // an earlier attempt (before Change the request) saved over a summary: its
  // way back stays on every screen of a later single-transcript attempt — on
  // its receipt for this transcript too, where no draft offers it
  // (one still listed as a draft has its way back beside it: draftList)
  const backs = (own: boolean) => jobs.length === 1 && [...saves].filter(([p, x]) =>
    (own || p !== pid) && !drafts.has(p) && x.prev != null).map(([p]) => (
    <button key={p} className="btn" onClick={() => restore(p)}>Restore my old summary for {p}</button>));
  const otherBacks = backs(false);
  // the request screen after Change the request…: every way back, any number
  // of transcripts, or closing from here would lose the replaced summary
  // (one whose draft is listed on that screen has its way back beside the draft)
  const requestBacks = [...saves].filter(([p, x]) => x.prev != null && !drafts.has(p)).map(([p]) => (
    <button key={p} className="btn" onClick={() => restore(p)}>Restore my old summary for {p}</button>));
  const open = (pid: string) => {
    onClose();
    openSummary(pid); // land where the text now lives, editable
    // and put the keyboard there too: opened from Assist, the opener went with
    // the view, and focus fell to the page
    refocusSoon(".sumText", ".sumFab");
  };
  // each transcript's draft, to read and use. After Change the request… they may
  // be an earlier attempt's, beside a request about another transcript.
  const draftList = (list: (readonly [string, string])[]) => list.map(([p, text]) => {
    const back = saves.get(p)?.prev != null && (
      <button className="btn" aria-label={`Restore my old summary for ${p}`}
        onClick={(e) => { e.currentTarget.closest("section")?.querySelector("h4")?.focus(); restore(p); }}>
        Restore my old summary
      </button>);
    return (
      <section key={p} aria-label={`Summary for ${p}`}>
        <h4 tabIndex={-1}>{p}</h4>
        <div className="ai-payload"><pre className="nicescroll sumDraft">{text}</pre></div>
        {saves.get(p)?.text === text ? (
          <p className="about-lede">Saved in the Summary tab.{" "}{back}</p>
        ) : (
          <p className="about-lede">
            <button className="btn primary" aria-label={`${summaries[p]?.trim() ? "Replace my summary" : "Use this summary"} for ${p}`}
              onClick={(e) => { e.currentTarget.closest("section")?.querySelector("h4")?.focus(); saveDraft(p); }}>
              {summaries[p]?.trim() ? "Replace my summary" : "Use this summary"}
            </button>{" "}{back}
          </p>
        )}
      </section>
    );
  });
  const others = draftList([...drafts].filter(([p]) => p !== pid));

  return (
    <AiModal title={pid ? <>Summarize session “{pid}”</> : <>Summarize session</>} busy={busy} unsaved={onlyHere(drafts, saves)} onClose={onClose}>
      {runState.phase === "ended" && saved ? (
        <>
          <div className="ai-body nicescroll ai-receipt">
            <h3 ref={savedHead} tabIndex={-1} className="ai-receipt-head">Saved</h3>
            <p className="about-lede">
              The summary of {pid} is saved in the Summary tab.
              {saved.prev != null && <> Your old summary can be restored until you close this.</>}
            </p>
            {others}
          </div>
          <div className="imp-actions">
            <button className="btn primary" onClick={() => open(pid)}>Open summary</button>
            {saved.prev != null && <button className="btn" onClick={() => restore(pid)}>Restore my old summary</button>}
            {otherBacks}
            <button className="btn" onClick={onClose}>Close</button>
          </div>
        </>
      ) : runState.phase === "ended" && !(runState.end?.kind === "done" && draft) ? (
        <RunReceipt name="Summarize session" noun={noun} {...runner.receipt(spec)}
          where={<>{jobs.length > 1 ? "Not saved until you use them" : "Not saved until you use it"}</>} onClose={onClose}>
          {backs(true)}
          {/* this attempt's drafts, and any summary an earlier attempt saved
              over yours: its way back stays until you close this */}
          {jobs.length > 1 ? draftList([...new Map([...[...saves].map(([p, x]) => [p, x.text] as const), ...drafts])]) : draftList([...drafts])}
        </RunReceipt>
      ) : runState.phase === "ended" && draft ? (
        <>
          <div className="ai-body nicescroll ai-receipt">
            <h3 ref={draftHead} tabIndex={-1} className="ai-receipt-head">Draft ready</h3>
            <p className="about-lede">
              Not saved yet.{" "}
              {overwriting
                ? <b>Using it replaces the summary you wrote.</b>
                : <>Use it, then edit it in the Summary tab.</>}
            </p>
            <div className="ai-payload">
              <div className="ai-payload-head">
                <span className="eyebrow">The draft</span>
                <span className="ai-model">{model.id}</span>
              </div>
              <pre className="nicescroll sumDraft">{draft}</pre>
            </div>
            <RunCost state={runState} />
            {others}
          </div>
          <div className="imp-actions">
            <button className="btn primary" onClick={() => saveDraft(pid)}>
              {overwriting ? "Replace my summary" : "Use this summary"}
              {/* another transcript's draft sits just above with the same button */}
              {others.length > 0 && ` for ${pid}`}
            </button>
            {/* an earlier attempt in this dialog saved over your summary */}
            {kept?.prev != null && <button className="btn" onClick={() => restore(pid)}>Restore my old summary</button>}
            {otherBacks}
            <button className="btn" onClick={onClose}>Discard</button>
          </div>
        </>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              {/* the shortest of the five ledes on purpose: this modal's warning is the
                  one that has to share a 700px window with a six-line intro */}
              Drafts a session summary from the events and the excerpts you coded. You review it before it is saved.
            </p>
            {requestBacks.length > 0 && (
              <div className="imp-actions">{requestBacks}</div>
            )}
            {/* the drafts the receipt said were kept: Change the request… hid the
                receipt, and they could then be read or used only by sending again
                (not during a run: its own drafts land in the same list) */}
            {!busy && drafts.size > 0 && (
              <>
                <div className="ai-sec">Earlier drafts</div>
                {draftList([...drafts])}
              </>
            )}
            {/* what leaves, stated before the controls that change it. The consent
                sentence itself is in the pinned footer (SendFooter): up here it
                scrolled out of view while Send stayed visible and enabled. */}
            {ready && (
              <p className="ai-sends">
                <b>Sends, from {pid || `${jobs.length} transcripts`}: {[
                  evSel.length && `${evSel.length} event${evSel.length === 1 ? "" : "s"}`,
                  exSel.length && `${exSel.length} coded excerpt${exSel.length === 1 ? "" : "s"} with ${exSel.length === 1 ? "its code name" : "their code names"}`,
                  sections.length && `${sections.length} marked section${sections.length === 1 ? "" : "s"}`,
                  context.trim() && "and the background you add below"].filter(Boolean).join(", ")}.</b>
              </p>
            )}
            {choose && (
              <>
                <div className="ai-sec">Transcripts</div>
                <TranscriptList rows={rows} picked={picked} setPicked={setPicked} label="Transcripts to summarize"
                  blocked={tokenLimit(MAX_TOK)} meta={(j) => {
                    const p = j.pid;
                    const runs = aiLog.filter((c) => c.task === "summary" && c.pid === p);
                    return <>{j.events.length} event{j.events.length === 1 ? "" : "s"} · {j.excerpts.length} excerpt{j.excerpts.length === 1 ? "" : "s"}
                      {" · "}{runReadout(runs, localDay)}{summaries[p]?.trim() ? " · has a summary" : ""}
                      {" · "}{j.inTok.toLocaleString()} tokens
                      {!j.evSel.length && !j.exSel.length && " · nothing to summarize"}</>;
                  }} />
              </>
            )}
            <ModelPicker modelId={modelId} onPick={setModelId} />
            {(jobs.length > 0 || rows.some((j) => j.inTok > MAX_TOK)) && (
              <>
                <div className="ai-sec">Based on</div>
                <div className="ai-spks">
                  <label className="ai-spk">
                    <input type="checkbox" checked={incEvents} onChange={() => setIncEvents((v) => !v)} disabled={busy} />
                    <span>events <em>{jobs.reduce((n, j) => n + j.events.length, 0)}</em></span>
                  </label>
                  <label className="ai-spk">
                    <input type="checkbox" checked={incCodes} onChange={() => setIncCodes((v) => !v)} disabled={busy} />
                    <span>coded excerpts <em>{jobs.reduce((n, j) => n + j.excerpts.length, 0)}</em></span>
                  </label>
                </div>
                <div className="ai-sec">Background <span className="ai-sec-hint">optional, also sent{jobs.length > 1 && " with every request"}</span></div>
                <textarea className="sumCtx" value={context} disabled={busy}
                  placeholder="e.g. Third session. The task was reading charts with a screen reader."
                  onChange={(e) => setContext(e.target.value)} />
              </>
            )}
            {!ready ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                {jobs.length > 1 ? "Every ticked session needs events or coded excerpts." : !pid
                  ? "Pick a transcript to see what will be sent and the cost."
                  : "Nothing to summarize yet. Code some excerpts, import events, or tick a source above."}
              </p>
            ) : (
              <>
                <RequestPreview jobs={jobs} model={model.id}
                  render={(j) => renderSummaryPayload(j.evSel, j.exSel, context, red, j.sections)} />
                <div className="ai-facts">
                  <span>events <b>{evSel.length}</b></span>
                  <span>excerpts <b>{exSel.length}</b></span>
                  {/* the session's own shape goes too — counted here for the
                      same reason everything else on this row is */}
                  {sections.length > 0 && <span>sections <b>{sections.length}</b></span>}
                  <span>requests <b>{jobs.length}</b></span>
                  <span>names replaced <b>{redactions}</b></span>
                  <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[
                  { what: "code name", plural: "code names", values: exSel.map((x) => x.code) },
                  { what: "section label", plural: "section labels", values: sections.map((x) => `${x.dim}: ${x.value}`) },
                ]} />
                {overwriting && (
                  <div className="settings-note" style={{ marginTop: 6 }}>
                    <b>{pid}</b> already has a summary. It stays until you use the draft.
                  </div>
                )}
              </>
            )}
          </AiBody>


          {!ready ? (
            <div className="imp-actions">
              {!jobs.length && choose && <button className="btn primary" disabled>Pick a transcript</button>}
              <button className="btn" onClick={onClose}>Close</button>
            </div>
          ) : (
            <>
            {tooBig && (
              <div className="ai-warn" role="alert">
                <b>Too much for one request</b> (about {Math.round(inTok / 1000)}k tokens,
                limit {Math.round(MAX_TOK / 1000)}k). Untick events or excerpts above.
              </div>
            )}
            <SendFooter busy={busy} requests={jobs.length} doing="Drafting" onSend={() => runner.start(spec)} disabled={tooBig}
              run={runState} noun={noun} label={runner.label}
              onStop={busy ? runner.stop : onClose} />
            </>
          )}
        </>
      )}
    </AiModal>
  );
}

/** Whether closing would lose words kept nowhere else: a paid draft not used
    yet, or the summary of yours that one replaced. */
export const onlyHere = (drafts: Map<string, string>, saves: Map<string, { prev: string | null; text: string }>) =>
  unusedDrafts(drafts, saves).size > 0 || [...saves.values()].some((x) => x.prev != null);
/** the drafts whose words are not in the Summary tab */
export const unusedDrafts = (drafts: Map<string, string>, saves: Map<string, { text: string }>) =>
  new Map([...drafts].filter(([p, text]) => saves.get(p)?.text !== text));
