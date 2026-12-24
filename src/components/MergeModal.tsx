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
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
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

  const noun: [string, string] = ["proposed merge", "proposed merges"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, codes, ai.redactTerms]),
    call: () => ({ model: model.id, task: "merge", pid: "(codebook)", lines: codes.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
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
            where={<>waiting in <b>Assist → Merge duplicates</b>. Nothing has changed yet: you merge or reject each one</>}
            unusableWhy="it named a code that was not sent, or repeated a pair"
            decided="pairs you had rejected before, here or in Consolidate"
            reviewLabel="Review in Assist → Merge duplicates" onReview={review} undo="proposals" onClose={onClose} />
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Proposes pairs that look like one concept under two labels. You accept
                each merge yourself.
              </p>
              {/* what leaves, stated before the controls that change it. The consent
                  sentence itself is in the pinned footer (SendFooter): up here it
                  scrolled out of view while Send stayed visible and enabled. */}
              {enough && (
                <p className="ai-sends">
                  <b>This sends {codes.length} code{codes.length === 1 ? "" : "s"} — names, definitions,
                  and up to {MERGE_EXEMPLARS} excerpts each, from any transcript and speaker.</b>
                </p>
              )}
              <RunReadoutLine name="Find duplicates" task="merge">
                {waitingN > 0 && <> · {waitingN} proposed merge{waitingN === 1 ? "" : "s"} waiting</>}</RunReadoutLine>
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
              {!enough ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  Merge needs at least two codes that have coded segments. Code a bit
                  more, then come back.
                </p>
              ) : (
                <>
                  <div className="ai-payload">
                    <div className="ai-payload-head">
                      <span className="eyebrow">Exactly what leaves your device</span>
                      <span className="ai-model">{model.id}</span>
                    </div>
                    <pre className="nicescroll">{preview}</pre>
                    <AlsoSent />
                  </div>
                  <div className="ai-facts">
                    <span>codes <b>{codes.length}</b></span>
                    <span>excerpts <b>{exCount}</b></span>
                    <span>redacted <b>{redactions}</b></span>
                    <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span>≈ <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: codes.map((c) => c.name) }]} />
                  {model.id.includes("luna") && (
                    <div className="settings-note" style={{ marginTop: 6 }}>
                      <b>Terra</b> usually judges code overlap better than Luna. Pick it above.
                    </div>
                  )}
                </>
              )}
            </AiBody>

            {!enough ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <SendFooter busy={busy} requests={1} doing="Finding duplicates"
                run={runState} noun={noun}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
