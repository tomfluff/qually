// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the grounding run (F1 of AI-ASSIST.md) — same contract as the
// scan modal: see exactly what leaves the device before anything is sent.
// Scope: every ACCEPTED segment of every loaded transcript that doesn't already
// hold a valid grounding (hash — recode/resize/edit invalidates).
import { useMemo, useRef, useState } from "react";
import { linesOf, useStore, logRunDecision, reviseRunDecision } from "../state/store";
import { announce } from "../announce";
import { hasTranslation } from "../lineText";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { chunksOfItems, renderGroundChunk, estimateGroundTokens, groundChunk, groundHash, type GroundItem, type GroundRec } from "../ai/ground";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { planNow, runReadout } from "../ai/run";
import { localDay } from "../format";
import { CodePickBar, CodePickRow, type CodePick } from "./CodePicker";
import { sortCodes, type SortBy } from "../codeStats";

export function GroundModal({ initial, onClose }: {
  /** the codes ticked in the Codebook when this opened; absent = every code */
  initial?: string[]; onClose: () => void;
}) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  const aiGrounds = useStore((s) => s.aiGrounds);
  const ai = useStore((s) => s.ai);
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // The plan is FROZEN when the run starts. `chunks` derives from `todo`,
  // which subscribes to the store the run itself writes to, so it shrinks
  // between requests: request i of a Try again must be the i the run planned.
  const plan = useRef<GroundItem[][]>([]);
  // each record this run replaced, as it was (null: there was none), for
  // Undo this run
  const before = useRef<Record<number, GroundRec | null>>({});
  const [counts, setCounts] = useState({ grounded: 0, empty: 0, emptied: 0 });
  const pushed = useRef(false);
  const logged = useRef(-1);
  const moved = useRef(0); // codings this run highlighted or cleared, Try again included

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  // per-run model override — starts at the Settings default, changes THIS run only
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);
  // re-ground: ignore existing records and run everything again (e.g. after a
  // prompt change — old results don't invalidate by hash, only by content)
  const [reground, setReground] = useState(false);
  // Which codes to ground. It was every code or nothing, and "ground these
  // two" — a code just defined, a code under review — meant paying for the
  // whole book. Same picker as Find and Draft definitions; null = all.
  const [checked, setChecked] = useState<Set<string> | null>(initial?.length ? new Set(initial) : null);
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [codeQuery, setCodeQuery] = useState("");
  const rows = useMemo<CodePick[]>(() => {
    const by = new Map<string, { segs: number; pids: Set<string> }>();
    for (const sg of segments) {
      if (sg.status !== "accepted" || !transcripts[sg.pid]) continue;
      const e = by.get(sg.code) ?? { segs: 0, pids: new Set<string>() };
      e.segs++; e.pids.add(sg.pid); by.set(sg.code, e);
    }
    // only codes with evidence: a code with no accepted excerpt has nothing to ground
    return [...by.keys()].map((name) => ({
      name, def: codebook[name]?.def ?? "", segs: by.get(name)!.segs, pids: by.get(name)!.pids.size,
    }));
  }, [segments, transcripts, codebook]);
  const shownRows = useMemo(() => {
    const q = codeQuery.trim().toLowerCase();
    const stats = Object.fromEntries(rows.map((r) => [r.name, { segs: r.segs, pids: r.pids }]));
    return sortCodes(rows.map((r) => r.name), stats, sortBy).map((n) => rows.find((r) => r.name === n)!)
      .filter((r) => !q || checked?.has(r.name) || r.name.toLowerCase().includes(q));
  }, [rows, codeQuery, checked, sortBy]);
  const on = checked ?? new Set(rows.map((r) => r.name));

  const eligible = useMemo<GroundItem[]>(() => segments
    .filter((s) => s.status === "accepted" && transcripts[s.pid] && (!checked || checked.has(s.code)))
    .map((s) => {
      const excerpt = segExcerpt(s, linesOf(transcripts, lang, s.pid)).excerpt;
      return { sid: s.sid, code: s.code, def: codebook[s.code]?.def ?? "", excerpt };
    })
    .filter((it) => !!it.excerpt),
  [segments, transcripts, lang, codebook, checked]);
  const aiLog = useStore((s) => s.aiLog);
  const groundLog = useMemo(() => aiLog.filter((c) => c.task === "ground"), [aiLog]);
  const alreadyGrounded = useMemo(
    () => eligible.filter((it) => aiGrounds[it.sid]?.hash === groundHash(it.code, it.excerpt)).length,
    [eligible, aiGrounds]);
  // Grounding is keyed to the excerpt it was computed against, and there is one
  // slot per segment: a record whose hash no longer matches will be paid for
  // again and replaced. A reading-language flip is one way to get there — but
  // so is recoding, resizing or editing the segment, and the count cannot tell
  // them apart, so the note says both rather than naming the wrong cause. It is
  // only worth raising at all where a translation exists to have flipped to.
  const anyTranslation = useMemo(
    () => Object.values(transcripts).some((t) => hasTranslation(t.lines)), [transcripts]);
  const staleGrounded = useMemo(
    () => (anyTranslation
      ? eligible.filter((it) => aiGrounds[it.sid]
        && aiGrounds[it.sid].hash !== groundHash(it.code, it.excerpt)).length
      : 0),
    [eligible, aiGrounds, anyTranslation]);
  const todo = useMemo<GroundItem[]>(() => reground ? eligible
    : eligible.filter((it) => aiGrounds[it.sid]?.hash !== groundHash(it.code, it.excerpt)),
  [eligible, aiGrounds, reground]);

  const chunks = useMemo(() => chunksOfItems(todo, red), [todo, red]);
  const inTok = useMemo(() => chunks.reduce((n, c) => n + estimateGroundTokens(c, red), 0), [chunks, red]);
  const redactions = useMemo(() => todo.reduce((n, it) => n + red.count(it.excerpt) + red.count(it.def), 0), [todo, red]);
  // verdicts are short but EVERY chunk bills its own low-effort reasoning at
  // the OUTPUT rate (see DescribeModal). Overshoot: this sits next to Send.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(todo.length * 30)) + chunks.length * 200);
  const preview = chunks.length ? renderGroundChunk(chunks[0].slice(0, 3), red) : "";
  const pids = useMemo(() => [...new Set(todo.map((it) =>
    segments.find((s) => s.sid === it.sid)?.pid ?? ""))].filter(Boolean), [todo, segments]);

  // a grounding cleared (an earlier highlight replaced with none) is a change
  // as much as one written: both count, so a run that only cleared does not
  // read "Nothing found" over evidence it overwrote
  const noun: [string, string] = ["grounding updated", "groundings updated"];
  const redOf = (c: GroundItem[]) => c.reduce((n, it) => n + red.count(it.excerpt) + red.count(it.def), 0);
  const spec: RunSpec = {
    requests: chunks.length,
    // what was approved: the codes, the model, re-ground, redaction, and the
    // plan frozen at Send (until Send, the one on screen) as its excerpts and
    // definitions read now. Not the live chunks — those shrink as the run lands
    fingerprint: () => JSON.stringify([model.id, checked ? [...checked].sort() : null, reground, ai.redactTerms,
      planNow(runState.phase === "idle" ? chunks : plan.current, eligible, (it) => it.sid,
        (it) => [it.code, it.def, it.excerpt])]),
    onAttempt: (kind) => {
      if (kind === "start") {
        plan.current = chunks; before.current = {}; pushed.current = false; logged.current = -1; moved.current = 0;
        setCounts({ grounded: 0, empty: 0, emptied: 0 });
      }
    },
    call: (i) => ({ model: model.id, task: "ground", pid: pids.join("+"), lines: plan.current[i].length, redactions: redOf(plan.current[i]) }),
    send: async (i, { signal, runId }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { recs, usage } = await groundChunk({ key, model: model.id, items: plan.current[i], redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      const st = useStore.getState();
      // the run is one undo step, taken before its first landing: Ctrl+Z
      // takes the whole run back, and its Decisions row with it
      if (!pushed.current && Object.keys(recs).length) { st.pushUndo(); pushed.current = true; }
      for (const sid of Object.keys(recs)) if (!(sid in before.current)) before.current[+sid] = st.aiGrounds[+sid] ?? null;
      let grounded = 0, empty = 0, emptied = 0;
      for (const [sid, r] of Object.entries(recs)) {
        if (r.quotes.length) grounded++;
        else { empty++; if (st.aiGrounds[+sid]?.quotes.length) emptied++; }
      }
      st.addGrounds(Object.fromEntries(Object.entries(recs).map(([sid, r]) => [sid, { ...r, runId }])));
      setCounts((c) => ({ grounded: c.grounded + grounded, empty: c.empty + empty, emptied: c.emptied + emptied }));
      moved.current += grounded + emptied;
      record();
      // a segment with no single span standing out is a finding, not a failure
      return { got: { landed: grounded + emptied }, usage };
    },
  };
  // One Decisions row per run, written as its first change lands (after the
  // run's undo step) and revised as each later request lands: groundings are
  // in the project the moment they land, so a reload mid-run must not leave
  // them there with no row saying where they came from. Try again revises the
  // same row. A run that only cleared earlier highlights changed the study
  // too, so it is recorded, counting the segments it changed either way.
  function record() {
    if (!moved.current) return;
    const st = useStore.getState();
    const sids = new Set(Object.keys(before.current).map(Number)
      .filter((sid) => st.aiGrounds[sid]?.quotes.length || before.current[sid]?.quotes.length));
    const codes = [...new Set(st.segments.filter((s) => sids.has(s.sid)).map((s) => s.code))];
    if (logged.current >= 0) { reviseRunDecision(logged.current, { codes, moved: moved.current }); return; }
    logRunDecision("ground", { codes, moved: moved.current, model: model.id });
    logged.current = useStore.getState().ledger.length - 1;
  }
  const undoRun = () => {
    useStore.getState().restoreGrounds(before.current, runState.runId);
    if (logged.current >= 0) useStore.getState().markDecisionUndone(logged.current);
    announce("This run's grounding is undone; each segment has its earlier grounding back");
    onClose();
  };

  return (
    <AiModal title="Ground codes" busy={busy} onClose={onClose}>
        {runState.phase === "ended" ? (
          <RunReceipt name="Ground codes" noun={noun} {...runner.receipt(spec)}
            where={<>in the excerpts here and in each segment's popover</>}
            onUndo={Object.values(aiGrounds).some((r) => r.hash && r.runId === runState.runId) ? undoRun : undefined} onClose={onClose}>
            {counts.emptied > 0 && (
              <p className="about-lede">{counts.emptied} earlier grounding{counts.emptied === 1 ? " was" : "s were"} replaced
                with none: the model found no span standing out this time. Undo this run brings {counts.emptied === 1 ? "it" : "them"} back.</p>
            )}
            {counts.empty > 0 && (
              <p className="about-lede">{counts.empty} segment{counts.empty === 1 ? " had" : "s had"} no single span standing out.</p>
            )}
            {runState.tally.landed === 0 && runState.end?.kind === "done" && (
              <p className="about-lede">The model only marks what clearly carries a code.</p>
            )}
          </RunReceipt>
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Quotes the passage that earned each code — the evidence for <b>your</b>{" "}
                coding. It proposes nothing.
              </p>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {todo.length > 0 && (
                <p className="ai-sends">
                  <b>This sends {todo.length} coded excerpt{todo.length === 1 ? "" : "s"} from{" "}
                  {pids.join(", ")}.</b>
                </p>
              )}
              {/* the shared readout: last attempt and how it ended, then coverage */}
              {eligible.length > 0 && (
                <p className="ai-readout">Ground codes: {runReadout(groundLog, localDay)} · {alreadyGrounded} of{" "}
                  {eligible.length} coded excerpt{eligible.length === 1 ? "" : "s"} grounded</p>
              )}
              <ModelPicker modelId={modelId} onPick={setModelId} />
              {rows.length > 0 && (
                <>
                  <div className="eyebrow">Which codes</div>
                  <input className="findName" value={codeQuery} disabled={busy}
                    placeholder="Filter codes…" aria-label="Filter the code list by name"
                    onChange={(e) => setCodeQuery(e.target.value)} />
                  <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy}
                    live={codeQuery.trim() ? `${shownRows.length} codes shown` : undefined}
                    onPick={[
                      { label: "All", run: () => setChecked(null) },
                      { label: "None", run: () => setChecked(new Set()) },
                    ]}>
                    <span className="tMeta">{rows.filter((r) => on.has(r.name)).length} of {rows.length} picked<span className="sr-only"> codes</span></span>
                  </CodePickBar>
                  <div className="ai-cbox" role="group" aria-label="Codes to ground">
                    {shownRows.map((c) => (
                      <CodePickRow key={c.name} code={c} color={codebook[c.name]?.color ?? ""}
                        on={on.has(c.name)} disabled={busy} onToggle={() => setChecked((cur) => {
                          const n = new Set(cur ?? rows.map((r) => r.name));
                          n.has(c.name) ? n.delete(c.name) : n.add(c.name); return n;
                        })} />
                    ))}
                  </div>
                </>
              )}
              {alreadyGrounded > 0 && (
                <label className="ai-spk" style={{ marginBottom: 8 }}>
                  <input type="checkbox" checked={reground} onChange={() => setReground((v) => !v)} />
                  <span>Re-ground the {alreadyGrounded} segment{alreadyGrounded === 1 ? "" : "s"} that
                  already {alreadyGrounded === 1 ? "has" : "have"} a grounding{" "}
                  <em>replaces the current quotes</em></span>
                </label>
              )}
              {staleGrounded > 0 && (
                <div className="settings-note" style={{ marginBottom: 8 }}>
                  {staleGrounded === 1 ? "1 segment already holds" : `${staleGrounded} segments already hold`} a
                  grounding made in the other reading, or before the excerpt last changed.
                  Grounding is held per segment rather than per reading, so running
                  now pays for {staleGrounded === 1 ? "it" : "them"} again and replaces
                  what {staleGrounded === 1 ? "is" : "are"} there.
                </div>
              )}
              {todo.length === 0 ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  {!on.size ? "Pick at least one code."
                    : !eligible.length ? "The picked codes have no accepted excerpts to ground."
                      : <>Every accepted segment of the picked codes already has a current
                        grounding. Tick re-ground above to run them again anyway — or recode,
                        resize, or edit a segment to make it eligible.</>}
                </p>
              ) : (
                <>
                  <div className="ai-payload">
                    <div className="ai-payload-head">
                      <span className="eyebrow">Exactly what leaves your device</span>
                      <span className="ai-model">{model.id}</span>
                    </div>
                    <pre className="nicescroll">{preview}{chunks[0].length > 3 || chunks.length > 1 ? "\n…" : ""}</pre>
                    {/* the box is headed "exactly what leaves your device" and shows
                        ONE request; with variable packing two singleton chunks used to
                        render with no ellipsis and no hint that more was going */}
                    {chunks.length > 1 && (
                      <p className="ai-payload-more">First of <b>{chunks.length}</b> requests — the rest carry the same shape.</p>
                    )}
                  </div>
                  <div className="ai-facts">
                    <span>excerpts <b>{todo.length}</b></span>
                    <span>requests <b>{chunks.length}</b></span>
                    <span>redacted <b>{redactions}</b></span>
                    <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span>≈ <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: todo.map((t) => t.code) }]} />
                  {model.id.includes("luna") && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      <b>Terra</b> (Settings → AI) usually reads coded excerpts better than Luna.
                    </div>
                  )}
                </>
              )}
            </AiBody>


            {todo.length === 0 ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <SendFooter busy={busy} requests={busy ? runState.statuses.length : chunks.length} doing="Grounding"
                run={runState} noun={noun}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
