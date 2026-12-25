// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the merge-duplicates run (F2 of AI-ASSIST.md) — same contract
// as the scan/ground modals: see exactly what leaves the device before sending.
// Scope: every code that has at least one accepted segment, with up to
// MERGE_EXEMPLARS sample excerpts each. Proposes pairs; applies nothing.
import { useMemo, useState } from "react";
import { useStore } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { dedupeCodes, renderMergePayload, estimateMergeTokens, MERGE_EXEMPLARS,
  type MergeCodeInput } from "../ai/dedupe";
import { gatherCodeEvidence } from "../codeEvidence";
import { viewTranscripts } from "../lineText";
import { pairKey, refusedPairs } from "../sweep";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TooMuch, tooMuch, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { RunReadoutLine } from "./RunReadoutLine";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";

export function MergeModal({ onClose }: { onClose: () => void }) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  const ai = useStore((s) => s.ai);
  const waitingN = useStore((s) => s.mergeProposals.length);
  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // one input per code that has accepted segments — name + def + up to N excerpts
  const codes = useMemo<MergeCodeInput[]>(() =>
    gatherCodeEvidence(segments, viewTranscripts(transcripts, lang), codebook, MERGE_EXEMPLARS),
  [segments, transcripts, lang, codebook]);

  const exCount = codes.reduce((n, c) => n + c.excerpts.length, 0);
  const inTok = useMemo(() => estimateMergeTokens(codes, red), [codes, red]);
  const redactions = useMemo(() => codes.reduce((n, c) =>
    n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0), [codes, red]);
  // pairs + rationales, plus low-effort reasoning billed at the OUTPUT rate
  // (see DescribeModal). Overshoot: this sits next to the Send button.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(codes.length * 60)) + 400);
  const preview = renderMergePayload(codes, red);
  const enough = codes.length >= 2;

  const noun: [string, string] = ["possible duplicate", "possible duplicates"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, codes, ai.redactTerms]),
    call: () => ({ model: model.id, task: "merge", pid: "(codebook)", lines: codes.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      const { proposals, unusable, usage } = await dedupeCodes({ key, model: model.id, codes, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      // D3: a pair you rejected here or in Consolidate is not proposed again
      const refused = refusedPairs(useStore.getState().ledger);
      const fresh = proposals.filter((x) => !refused.has(pairKey(x.from, x.into)));
      if (fresh.length) {
        useStore.getState().setMergeProposals(fresh.map((x) => ({ ...x, model: model.id })), runId);
      }
      return { got: { landed: fresh.length, skipped: proposals.length - fresh.length, unusable }, usage };
    },
  };
  // the proposals are already in the list behind this dialog: Review is
  // closing it, with focus on the first of them
  const review = () => {
    onClose();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".mProp .mSwap")?.focus());
  };

  return (
    <AiModal title="Find duplicates" busy={busy} onClose={onClose}>

        {runState.phase === "ended" ? (
          <RunReceipt name="Find duplicates" noun={noun} {...runner.receipt(spec)}
            where={<>In <b>Assist → Duplicates</b>. Merge or reject each one</>}
            unusableWhy="the code wasn't in what you sent, or the pair was repeated"
            decided="you had rejected them"
            reviewLabel="Review in Assist → Duplicates" onReview={review} undo="proposals" onClose={onClose} />
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Finds pairs of codes that mean the same thing. You decide each merge.
              </p>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {enough && (
                <p className="ai-sends">
                  <b>Sends {codes.length} codes with their definitions and up to {MERGE_EXEMPLARS} excerpts
                  each, from any transcript and speaker.</b>
                </p>
              )}
              <RunReadoutLine task="merge">
                {waitingN > 0 && <> · {waitingN} waiting</>}</RunReadoutLine>
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
              {!enough ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  Needs at least two codes with excerpts.
                </p>
              ) : (
                <>
                  <div className="ai-payload">
                    <div className="ai-payload-head">
                      <span className="eyebrow">Exactly what will be sent</span>
                      <span className="ai-model">{model.id}</span>
                    </div>
                    <pre className="nicescroll">{preview}</pre>
                    <AlsoSent />
                  </div>
                  <div className="ai-facts">
                    <span>codes <b>{codes.length}</b></span>
                    <span>excerpts <b>{exCount}</b></span>
                    <span>names replaced <b>{redactions}</b></span>
                    <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: codes.map((c) => c.name) }]} />
                  {model.id.includes("luna") && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      <b>Terra</b> usually judges overlap better than Luna.
                    </div>
                  )}
                </>
              )}
            </AiBody>

            {!enough ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <>
              <TooMuch inTok={inTok}>Every code is compared with every other at once, so there is
                no window to fall back to. Consolidate, on the Code map, can read one theme or
                the codes you select there.</TooMuch>
              <SendFooter busy={busy} requests={1} doing="Finding duplicates"
                run={runState} noun={noun} disabled={tooMuch(inTok)}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
              </>
            )}
          </>
        )}
    </AiModal>
  );
}
