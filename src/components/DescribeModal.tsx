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
import { useMemo, useState } from "react";
import { draftWaiting, linesOf, useStore } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { describeCodes, renderDescribePayload, estimateDescribeTokens, DESC_EXEMPLARS,
  type DescCodeInput } from "../ai/describe";
import { refocusSoon } from "../useDialogFocus";
import { sortCodes, type SortBy } from "../codeStats";
import { CodePickBar, CodePickRow } from "./CodePicker";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TooMuch, tooMuch, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";
import { runReadout } from "../ai/run";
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
  const waitingHere = sent.filter((c) => Object.hasOwn(codebook, c.name) && draftWaiting(codebook[c.name])).length;
  const [replaced, setReplaced] = useState(0);
  const [unanswered, setUnanswered] = useState(0);

  const noun: [string, string] = ["draft definition", "draft definitions"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, sent, ai.redactTerms]),
    call: () => ({ model: model.id, task: "describe", pid: "(codebook)", lines: sent.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      const { drafts, unusable, unanswered, usage } = await describeCodes({ key, model: model.id, codes: sent, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      setUnanswered(unanswered);
      // Proposed, not written: each draft waits on its code in the Definitions
      // panel. The counts are what was KEPT, not what came back: a draft
      // identical to the stored definition proposes nothing.
      const was = useStore.getState().codebook;
      const r = useStore.getState().landDefDrafts(
        drafts.map((d) => ({ code: d.code, def: d.definition })), { id: model.id, name: model.name }, runId);
      setReplaced(r.waiting.filter((c) => draftWaiting(was[c])).length);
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

  return (
    <AiModal title="Draft definitions" busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt name="Draft definitions" noun={noun} {...runner.receipt(spec)}
          where={<>In <b>Assist → Definitions</b>. Accept, edit or reject each one</>}
          decided="same as your definition, or rejected before"
          reviewLabel="Review in Assist → Definitions"
          onReview={review} undo="proposals" onClose={onClose}>
          {replaced > 0 && (
            <p className="about-lede">{replaced} earlier draft{replaced === 1 ? " was" : "s were"} replaced.
              Undo this run restores {replaced === 1 ? "it" : "them"}.</p>
          )}
          {/* sent, and the reply never named it */}
          {unanswered > 0 && runState.end?.kind === "done" && (
            <p className="about-lede">{unanswered} code{unanswered === 1 ? "" : "s"} got no draft from the model.
              Run Draft definitions again to ask about {unanswered === 1 ? "it" : "them"}.</p>
          )}
        </RunReceipt>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              Drafts definitions from your coded excerpts. Your codebook changes only when you accept one.
            </p>
            {codes.length === 0 ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                No coded excerpts yet. Code some first.
              </p>
            ) : (
              <>
                {/* what leaves, stated before the controls that change it. The consent
                    sentence itself is in the pinned footer (SendFooter). */}
                <p className="ai-sends">
                  <b>Sends {sent.length} code{sent.length === 1 ? " with its definition" : "s with their definitions"} and up to{" "}
                  {DESC_EXEMPLARS} excerpts{sent.length === 1 ? "" : " each"}, from any transcript and speaker.</b>
                </p>
                <p className="ai-readout">{runReadout(describeLog, localDay)}
                  {" "}· {defined} of {liveCount} code{liveCount === 1 ? " has a definition" : "s have a definition"}
                  {waitingN > 0 && <> · {waitingN} draft{waitingN === 1 ? "" : "s"} waiting</>}</p>
                {dropped.length > 0 && (
                  <p className="descDropped">
                    {dropped.length === (initial?.length ?? 0)
                      ? <>{dropped.join(", ")} {dropped.length === 1 ? "has" : "have"} no excerpts yet. Tick others below.</>
                      : <>{dropped.length} code{dropped.length === 1 ? " has" : "s have"} no
                        excerpts, so {dropped.length === 1 ? "it" : "they"} can't be drafted: {dropped.join(", ")}.</>}
                  </p>
                )}
                <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
                <div className="ai-sec">Codes to define</div>
                <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy} onPick={[
                  { label: "All", run: () => pick("all") },
                  { label: "No definition", run: () => pick("undefined") },
                  { label: "Has definition", run: () => pick("defined") },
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
                    <span className="eyebrow">Exactly what will be sent</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{preview}</pre>
                  <AlsoSent />
                </div>
                <div className="ai-facts">
                  {/* the ticked codes, like every other number here — this read
                      the whole eligible set and contradicted the warning above */}
                  <span>codes <b>{sent.length}</b></span>
                  <span>excerpts <b>{exCount}</b></span>
                  <span>names replaced <b>{redactions}</b></span>
                  <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: sent.map((c) => c.name) }]} />
              </>
            )}
          </AiBody>


          {codes.length === 0 ? (
            <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
          ) : (
            <>
            <TooMuch inTok={inTok}>The ticked codes are read at once, so there is no window to
              fall back to. Untick some above, and draft the rest in another run.</TooMuch>
            <SendFooter busy={busy} requests={1} doing="Drafting" onSend={() => runner.start(spec)}
              run={runState} noun={noun}
              replaces={waitingHere > 0 && <>New drafts replace the <b>{waitingHere} still waiting</b> for these codes.</>}
              disabled={!enough || tooMuch(inTok)} blockedLabel={enough ? undefined : "Tick at least one code"}
              onStop={busy ? runner.stop : onClose} />
            </>
          )}
        </>
      )}
    </AiModal>
  );
}

/** The receipt's headline, also what is announced: the four outcomes are four
    different sentences, because "the model returned no definitions" was said of
    a run whose every draft simply matched what you already had. */
