// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { focusSoon } from "../useDialogFocus";
import { useMemo, useRef, useState } from "react";
import { linesOf, useStore, type Line } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { LENSES, chunksOf, renderChunk, estimateChunkTokens, scanChunk, hashLine, isRepair } from "../ai/flag";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { planNow, progressLine, runReadout } from "../ai/run";
import { localDay } from "../format";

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
  const tabs = useStore((s) => s.tabs);
  const aiLog = useStore((s) => s.aiLog);
  const [picked, setPicked] = useState(initial ?? ""); // "" = nothing picked yet
  const pid = picked;
  const lang = useStore((s) => s.ui.lang);
  // the gate below says which language this sends; it has to be true
  const allLines = linesOf(transcripts, lang, pid);
  const ai = useStore((s) => s.ai);
  const setAi = useStore((s) => s.setAi);
  const aiFlags = useStore((s) => s.aiFlags);
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // the plan as approved, frozen at Send (see sentTodo below)
  const plan = useRef<Line[][]>([]);
  const [counts, setCounts] = useState({ errors: 0, notices: 0 });

  const lenses = ai.lenses; // persisted: the ticked scans are remembered across runs
  const toggleLens = (id: string) =>
    setAi({ lenses: lenses.includes(id) ? lenses.filter((x) => x !== id) : [...lenses, id] });

  // Speakers come from the transcript itself — multi-speaker sessions and any
  // labelling convention work the same. All ticked by default, per run.
  const speakers = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of allLines) m.set(l.speaker.trim(), (m.get(l.speaker.trim()) ?? 0) + 1);
    return [...m.entries()];
  }, [allLines]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  // Speaker names are per-transcript, so an exclusion carried across a change of
  // transcript would silently skip a speaker you never looked at.
  const pick = (p: string) => { setPicked(p); setExcluded(new Set()); };

  // What you pick between when the caller didn't decide: every LOADED transcript
  // (open tabs first), with what decides the pick — size, whether it's been scanned,
  // and how many live observations it already carries.
  const choices = useMemo(() => {
    if (!choose) return [];
    const pids = [...tabs, ...Object.keys(transcripts).filter((p) => !tabs.includes(p))];
    return pids.filter((p) => transcripts[p]).map((p) => {
      const runs = aiLog.filter((c) => c.task.startsWith("scan") && c.pid === p);
      let obs = 0;
      // asked in the reading language, like the transcript and the panel: a
      // count of 0 beside a transcript whose marks are on screen is a lie
      for (const l of linesOf(transcripts, lang, p)) {
        const f = aiFlags[`${p}:${l.id}`];
        if (!f || f.hash !== hashLine(l.text)) continue; // stale marks aren't shown, don't count them
        obs += f.spans.filter((sp) => !isRepair(sp)).length;
      }
      return { pid: p, n: transcripts[p].lines.length, readout: runReadout(runs, localDay), obs };
    });
  }, [choose, tabs, transcripts, lang, aiLog, aiFlags]);

  const toggleSpeaker = (sp: string) =>
    setExcluded((prev) => {
      const n = new Set(prev);
      n.has(sp) ? n.delete(sp) : n.add(sp);
      return n;
    });

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  // per-run model override — starts at the Settings default, changes THIS run only
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // Lines the researcher had selected on THIS transcript, if any. Scoping a run to
  // a passage is the point of the selection they already made; the toggle lives in
  // the gate so the payload preview, the token count and the price all answer to it.
  const selection = useStore((s) => s.selection);
  const selIds = useMemo(
    () => (selection.pid === pid && selection.lines.size ? selection.lines : null),
    [selection, pid]);
  const [onlySel, setOnlySel] = useState(true);
  const scoped = !!selIds && onlySel;
  const lines = useMemo(
    () => (scoped ? allLines.filter((l) => selIds!.has(l.id)) : allLines),
    [allLines, scoped, selIds]);

  // Send only lines that need it: right speaker, and not already scanned under
  // every requested lens at their current text (edits invalidate by hash).
  // No lens, nothing to send: the request would carry an empty lens list.
  const liveTodo = useMemo(() => !lenses.length ? [] : lines.filter((l) => {
    if (excluded.has(l.speaker.trim())) return false;
    const f = aiFlags[`${pid}:${l.id}`];
    if (!f || f.hash !== hashLine(l.text)) return true;
    const scanned = f.lenses ?? ["transcription"];
    return !lenses.every((x) => scanned.includes(x));
  }), [lines, excluded, aiFlags, pid, lenses]);
  // While a run is in flight the gate shows the run as it was consented to. Each
  // chunk that lands writes aiFlags, and a recount then read "This sends 912
  // lines" at chunk 1 of 12 while the preview slid ahead to lines not yet sent.
  const [sentTodo, setSentTodo] = useState<typeof liveTodo | null>(null);
  const todo = busy && sentTodo ? sentTodo : liveTodo;

  const chunks = useMemo(() => chunksOf(todo, red), [todo, red]);
  const inTok = useMemo(
    () => chunks.reduce((n, c) => n + estimateChunkTokens(c, red, lenses), 0),
    [chunks, red, lenses]
  );
  const redactions = useMemo(() => todo.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0), [todo, red]);
  // notices produce more output than error flags; scale the guess with the lens count
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(todo.length * 25 * Math.max(1, lenses.length))));
  const preview = chunks.length ? renderChunk(chunks[0].slice(0, 6), red) : "";

  const task = `scan:${[...lenses].sort().join("+")}`;
  const noun: [string, string] = ["mark", "marks"];
  const lineRed = (c: Line[]) => c.reduce((n, l) => n + red.count(l.text) + red.count(l.speaker), 0);
  const spec: RunSpec = {
    requests: chunks.length,
    // what was approved; not the live chunks, which shrink as the run marks
    // lines, but the plan frozen at Send (until Send, the one on screen) with
    // the text its lines have now: an edit since means a fresh approval
    fingerprint: () => JSON.stringify([pid, model.id, [...lenses].sort(), [...excluded].sort(),
      scoped ? [...selIds!].sort() : null, ai.redactTerms,
      planNow(runState.phase === "idle" ? chunks : plan.current, allLines, (l) => l.id,
        (l) => [l.speaker, l.text])]),
    onAttempt: (kind) => {
      if (kind === "start") { setSentTodo(todo); plan.current = chunks; setCounts({ errors: 0, notices: 0 }); }
    },
    call: (i) => ({ model: model.id, task, pid, lines: plan.current[i].length, redactions: lineRed(plan.current[i]) }),
    send: async (i, { signal }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const c = plan.current[i];
      const { flags, dropped, droppedIds, usage } = await scanChunk({ key, model: model.id, lines: c, lenses, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      // A line with an answer the guard threw away is left as if never sent:
      // recording it as scanned would make the next Scan refuse to retry it,
      // and landing its other marks now would let the retry bring back any of
      // them the researcher dismissed in between. Its marks come with the retry.
      const landed = c.filter((l) => !droppedIds.has(l.id));
      // counted from what actually landed: a mark you rejected, repeated by the
      // model, is already decided, not new
      const kept = useStore.getState().addFlags(pid, flags, landed, lenses, { model: model.id });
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
    st.setActive("assist");
    onClose();
    // opened from the transcript sidebar, neither its opener nor its owner is left
    focusSoon(".bSideHead");
  };

  return (
    <AiModal title={pid ? <>Scan for observations in “{pid}”</> : <>Scan for observations</>} busy={busy} onClose={onClose}>
        {runState.phase === "ended" ? (
          <RunReceipt decided="marks you had rejected on these lines, or under a lens they were already read for" unusableWhy="it quoted words that are not in the line, or a line that was not sent" name="Scan for observations" noun={noun} {...runner.receipt(spec)}
            where={<>in {pid}, and in <b>Assist → Observations</b></>}
            reviewLabel="Review in Assist → Observations" onReview={review} onClose={onClose}>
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
                  <b>This sends {todo.length} {scoped ? "selected " : ""}line{todo.length === 1 ? "" : "s"} of “{pid}”.</b>
                </p>
              )}

              {choose && (
                <>
                  {/* Nothing preselected: the primary stays disabled until you pick, so a
                      reflex click can't scan the wrong participant. */}
                  <div className="ai-sec">Transcript <span className="ai-sec-hint">the scan reads this one, start to end</span></div>
                  <div className="ai-tlist" role="radiogroup" aria-label="Transcript to scan">
                    {choices.map((c) => (
                      <label key={c.pid} className={"ai-trow" + (picked === c.pid ? " on" : "")}>
                        <input type="radio" name="scan-pid" checked={picked === c.pid}
                          onChange={() => pick(c.pid)} disabled={busy} />
                        <span className="tName">{c.pid}</span>
                        <em>{c.n} lines
                          {` · ${c.readout}`}
                          {c.obs > 0 ? ` · ${c.obs} observation${c.obs === 1 ? "" : "s"}` : ""}</em>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {selIds && (
                <label className="ai-spk" style={{ margin: "8px 0" }}>
                  <input type="checkbox" checked={onlySel} onChange={() => setOnlySel((v) => !v)} />
                  <span>Only the {selIds.size} line{selIds.size === 1 ? "" : "s"} you selected{" "}
                  <em>the rest of {pid} is not sent, and is not scanned</em></span>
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

              {/* the speaker list is this transcript's own — there's nothing to show
                  until one is picked */}
              {pid && (
                <>
                  <div className="ai-sec">Whose speech</div>
                  <div className="ai-spks">
                    {speakers.map(([sp, n]) => (
                      <label key={sp} className="ai-spk">
                        <input type="checkbox" checked={!excluded.has(sp)} onChange={() => toggleSpeaker(sp)} />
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
                    : !pid
                      ? "Pick a transcript above and the payload, the token count and the price appear here."
                      : "Every included line has already been scanned with these lenses at its current text. Edit a line, add a lens, or include another speaker to scan more."}
                </p>
              ) : (
                <>
                  <div className="ai-payload">
                    <div className="ai-payload-head">
                      <span className="eyebrow">Exactly what leaves your device</span>
                      <span className="ai-model">{model.id}</span>
                    </div>
                    <pre className="nicescroll">{preview}{chunks[0].length > 6 || chunks.length > 1 ? "\n…" : ""}</pre>
                    {/* the box is headed "exactly what leaves your device" and shows
                        ONE request; with variable packing two singleton chunks used to
                        render with no ellipsis and no hint that more was going */}
                    {chunks.length > 1 && (
                      <p className="ai-payload-more">First of <b>{chunks.length}</b> requests — the rest carry the same shape.</p>
                    )}
                  </div>

                  <div className="ai-facts">
                    <span>lines <b>{todo.length}</b></span>
                    <span>requests <b>{chunks.length}</b></span>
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
                {lenses.length > 0 && !pid && <button className="btn primary" disabled>Pick a transcript</button>}
                <button className="btn" onClick={onClose}>Close</button>
              </div>
            ) : (
              <SendFooter busy={busy} requests={busy ? runState.statuses.length : chunks.length} busyLabel="Scanning…"
                status={progressLine(runState.statuses, runState.tally.landed, noun)}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
