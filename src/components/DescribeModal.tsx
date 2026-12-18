// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for AI-drafted code definitions. Scope: every code with at least
// one accepted segment (the excerpts are the evidence a definition is grounded
// in). Sending PROPOSES: each draft waits on its code in Assist → Definitions,
// where the researcher accepts, edits or rejects it (landDefDrafts). It used to
// write straight in over definitions the researcher had written, which no other
// codebook run does. The review happens in that panel, not in this dialog: a
// stack of textareas here was a worse editor than the panel, and it made a paid
// run discardable by a stray click.
import { useMemo, useRef, useState } from "react";
import { draftWaiting, linesOf, useStore } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { describeCodes, renderDescribePayload, estimateDescribeTokens, DESC_EXEMPLARS,
  type DescCodeInput } from "../ai/describe";
import { refocusSoon } from "../useDialogFocus";
import { sortCodes, type SortBy } from "../codeStats";
import { CodePickBar, CodePickRow } from "./CodePicker";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec } from "./useAiRun";
import { progressLine, runReadout } from "../ai/run";
import { localDay } from "../format";

export function DescribeModal({ initial, onClose }: {
  // What the caller had in view: the codes picked in the Definitions sidebar,
  // or failing that the ones its Show filter is showing. Opening the dialog
  // shouldn't throw away the narrowing you just did. Omitted (the Codebook's AI
  // menu, which has no such context) means every coded code.
  initial?: string[];
  onClose: () => void;
}) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  const aiLog = useStore((s) => s.aiLog);
  const describeLog = useMemo(() => aiLog.filter((c) => c.task === "describe"), [aiLog]);
  const { defined, liveCount, waitingN } = useMemo(() => {
    const live = Object.values(codebook).filter((c) => !c.parked);
    return { defined: live.filter((c) => c.def?.trim()).length, liveCount: live.length,
      waitingN: live.filter((c) => draftWaiting(c)).length };
  }, [codebook]);
  const ai = useStore((s) => s.ai);
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // the undo depth right after the drafts landed: Undo this run is that step
  // the run's own undo entry, by identity: at the undo cap a later push
  // leaves the stack's length unchanged, so a length would name the wrong step
  const landedAt = useRef<unknown>(null);
  // offered only while it is still the newest step: after another change,
  // Ctrl+Z and the Decisions panel are the way back
  const undoTop = useStore((s) => s.undoStack.at(-1));
  const [checked, setChecked] = useState<Set<string> | null>(initial ? new Set(initial) : null); // null = every code
  const [sortBy, setSortBy] = useState<SortBy>("name");

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // one input per code that has accepted segments — name + current def + up to
  // N excerpts — plus the code's full footprint (every accepted segment and
  // every transcript it appears in, uncapped) for the picker
  const codes = useMemo<(DescCodeInput & { segs: number; pids: number })[]>(() => {
    const byCode = new Map<string, { excerpts: string[]; segs: number; pids: Set<string> }>();
    for (const s of segments) {
      if (s.status !== "accepted" || !transcripts[s.pid]) continue;
      // a set-aside code's draft would wait where the Definitions panel never
      // lists it: it is out of the analysis, so it is out of the run
      if (codebook[s.code]?.parked) continue;
      const e = byCode.get(s.code) ?? { excerpts: [], segs: 0, pids: new Set<string>() };
      e.segs++; e.pids.add(s.pid);
      if (e.excerpts.length < DESC_EXEMPLARS) {
        const ex = segExcerpt(s, linesOf(transcripts, lang, s.pid)).excerpt;
        if (ex) e.excerpts.push(ex);
      }
      byCode.set(s.code, e);
    }
    const rows = [...byCode.entries()].map(([name, e]) => ({
      name, def: codebook[name]?.def ?? "", excerpts: e.excerpts, segs: e.segs, pids: e.pids.size,
    }));
    const stats = Object.fromEntries(rows.map((r) => [r.name, { segs: r.segs, pids: r.pids }]));
    const order = sortCodes(rows.map((r) => r.name), stats, sortBy);
    return order.map((n) => rows.find((r) => r.name === n)!);
  }, [segments, transcripts, lang, codebook, sortBy]);

  // The caller's codes and this dialog's are not the same set: it only lists
  // codes with accepted segments (the excerpts a definition is drafted from), so
  // a selection made in the sidebar can name codes that have none. Say which
  // ones fell out rather than quietly widening the run — this one costs money
  // and ships participant data, so the safe direction is the smaller set.
  const dropped = useMemo(() => {
    if (!initial) return [];
    const live = new Set(codes.map((c) => c.name));
    return initial.filter((n) => !live.has(n));
  }, [initial, codes]);

  // everything downstream — payload, estimate, the run itself — sees only the
  // codes still ticked
  const on = checked ?? new Set(codes.map((c) => c.name));
  // memoised on the CHECKED set, not rebuilt per render: the payload preview and
  // the token estimate below hang off this array's identity, and a fresh one
  // every render made their useMemos re-walk every excerpt for nothing
  const sent = useMemo(() => codes.filter((c) => !checked || checked.has(c.name)), [codes, checked]);
  const toggle = (name: string) => setChecked(() => {
    const n = new Set(on); n.has(name) ? n.delete(name) : n.add(name); return n;
  });
  const pick = (which: "all" | "none" | "undefined" | "defined") => setChecked(new Set(
    codes.filter((c) =>
      which === "all" ? true
      : which === "none" ? false
      : which === "undefined" ? !c.def
      : !!c.def).map((c) => c.name)));

  const exCount = sent.reduce((n, c) => n + c.excerpts.length, 0);
  const inTok = useMemo(() => estimateDescribeTokens(sent, red), [sent, red]);
  const redactions = useMemo(() => sent.reduce((n, c) =>
    n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0), [sent, red]);
  // A definition runs one or two sentences (~40 tokens), and every call bills
  // low-effort reasoning at the OUTPUT rate on top — the old guess of ~10 tokens
  // a code, reasoning ignored, showed a price several times under what the run
  // actually cost. Overshoot: this number sits next to the Send button.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(sent.length * 160)) + 300);
  const preview = useMemo(() => renderDescribePayload(sent, red), [sent, red]);
  const enough = sent.length >= 1;

  const noun: [string, string] = ["draft definition", "draft definitions"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, sent, ai.redactTerms]),
    onAttempt: () => { landedAt.current = null; },
    call: () => ({ model: model.id, task: "describe", pid: "(codebook)", lines: sent.length, redactions }),
    send: async (_i, { signal }) => {
      const key = getKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { drafts, unusable, usage } = await describeCodes({ key, model: model.id, codes: sent, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      // Proposed, not written: each draft waits on its code in the Definitions
      // panel. The counts are what was KEPT, not what came back: a draft
      // identical to the stored definition proposes nothing.
      const r = useStore.getState().landDefDrafts(
        drafts.map((d) => ({ code: d.code, def: d.definition })), { id: model.id, name: model.name });
      if (r.waiting.length) landedAt.current = useStore.getState().undoStack.at(-1);
      return { got: { landed: r.waiting.length, skipped: r.same + r.rejected, unusable }, usage };
    },
  };
  const review = () => {
    const st = useStore.getState();
    st.setUi({ assistPanel: "describe" });
    st.setActive("assist");
    onClose();
    // the first draft still waiting, or the panel's heading when a Show
    // filter hides them (the panel then says so)
    refocusSoon(".defDraft .nActs button", ".bSideHead");
  };
  const undoRun = () => {
    if (landedAt.current && useStore.getState().undoStack.at(-1) === landedAt.current) useStore.getState().undo();
    onClose();
  };

  return (
    <AiModal title="Draft definitions" busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt name="Draft definitions" noun={noun} {...runner.receipt(spec)}
          where={<>waiting in <b>Assist → Definitions</b>. Nothing in your codebook changed yet: each one waits
            for you to accept, edit or reject it</>}
          decided="matching your current definition, or one you had already rejected"
          reviewLabel="Review in Assist → Definitions"
          onReview={review} onUndo={landedAt.current !== null && undoTop === landedAt.current ? undoRun : undefined} onClose={onClose} />
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              Drafts each definition from the excerpts you coded with it. Each draft waits in
              Assist → Definitions for you to accept, edit or reject; nothing in your codebook
              changes until you do.
            </p>
            {codes.length === 0 ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                Definitions are drafted from coded excerpts, and no code has an accepted
                segment yet. Code a bit first, then come back.
              </p>
            ) : (
              <>
                {/* what leaves, stated before the controls that change it. The consent
                    sentence itself is in the pinned footer (SendFooter). */}
                <p className="ai-sends">
                  <b>This sends {sent.length} code{sent.length === 1 ? "" : "s"} — names, current definitions,
                  and up to {DESC_EXEMPLARS} excerpts each.</b> A definition you already wrote is
                  replaced only if you accept its draft.
                </p>
                <p className="ai-readout">Draft definitions: {runReadout(describeLog, localDay)}
                  {" "}· {defined} of {liveCount} code{liveCount === 1 ? "" : "s"} defined
                  {waitingN > 0 && <> · {waitingN} draft{waitingN === 1 ? "" : "s"} waiting</>}</p>
                {dropped.length > 0 && (
                  <p className="descDropped">
                    {dropped.length === (initial?.length ?? 0)
                      ? <>None of the {dropped.length} code{dropped.length === 1 ? "" : "s"} you picked
                        {dropped.length === 1 ? " has" : " have"} coded excerpts yet — tick others below.</>
                      : <>{dropped.length} of the codes you picked {dropped.length === 1 ? "has" : "have"} no
                        coded excerpts yet and {dropped.length === 1 ? "is" : "are"} not listed: {dropped.join(", ")}.</>}
                  </p>
                )}
                <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
                <div className="ai-sec">Codes <span className="ai-sec-hint">tick the ones to draft a definition for</span></div>
                <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy} onPick={[
                  { label: "All", run: () => pick("all") },
                  { label: "Undefined", run: () => pick("undefined") },
                  { label: "Defined", run: () => pick("defined") },
                  { label: "None", run: () => pick("none") },
                ]} />
                <div className="cpickList" role="group" aria-label="Codes to draft definitions for">
                  {codes.map((c) => (
                    <CodePickRow key={c.name} code={c} color={codebook[c.name]?.color ?? ""}
                      on={on.has(c.name)} disabled={busy} onToggle={() => toggle(c.name)} />
                  ))}
                </div>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what leaves your device</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{preview}</pre>
                </div>
                <div className="ai-facts">
                  {/* the ticked codes, like every other number here — this read
                      the whole eligible set and contradicted the warning above */}
                  <span>codes <b>{sent.length}</b></span>
                  <span>excerpts <b>{exCount}</b></span>
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: sent.map((c) => c.name) }]} />
              </>
            )}
          </AiBody>


          {codes.length === 0 ? (
            <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
          ) : (
            <SendFooter busy={busy} requests={1} busyLabel="Drafting…" onSend={() => runner.start(spec)}
              status={progressLine(runState.statuses, runState.tally.landed, noun)}
              disabled={!enough} blockedLabel="Tick at least one code"
              onStop={busy ? runner.stop : onClose} />
          )}
        </>
      )}
    </AiModal>
  );
}

/** The receipt's headline, also what is announced: the four outcomes are four
    different sentences, because "the model returned no definitions" was said of
    a run whose every draft simply matched what you already had. */
