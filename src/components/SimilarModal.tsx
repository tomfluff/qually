// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the Code map's semantic-similarity pass. The quick wording
// pass stays local; this second look sends the focus code's evidence and the
// working codebook's definitions, so it carries the same disclosure contract
// as every other off-device AI action.
import { useMemo, useState } from "react";
import { useStore } from "../state/store";
import { AiError, costOf, estimateTokens, modelOf } from "../ai/openai";
import { redactor } from "../ai/redact";
import { estimateSimilarTokens, findSimilarWithAi, similarPayload, type SemanticMatch } from "../ai/similar";
import type { MergeCodeInput } from "../ai/dedupe";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";

export function SimilarModal({ focus, book, onMatches, onClose }: {
  focus: MergeCodeInput;
  book: { name: string; def: string }[];
  onMatches: (matches: SemanticMatch[], cost: number) => void;
  onClose: () => void;
}) {
  const ai = useStore((s) => s.ai);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);
  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const payload = useMemo(() => similarPayload(focus, book, red), [focus, book, red]);
  const inTok = useMemo(() => estimateSimilarTokens(focus, book, red), [focus, book, red]);
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(240)));
  const definitions = Number(!!focus.def) + book.filter((c) => !!c.def).length;
  const ready = book.length > 0;

  const runner = useAiRun();
  const { state: runState, busy } = runner;
  const noun: [string, string] = ["semantic match", "semantic matches"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, focus, book, ai.redactTerms]),
    call: () => ({
      model: model.id, task: "similar", pid: `(similar to: ${focus.name})`,
      lines: book.length + 1, redactions: payload.redactions,
    }),
    send: async (_i, { signal }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { matches, unusable, usage } = await findSimilarWithAi({ key, model: model.id, focus, book, redaction: red, signal });
      if (signal.aborted) return { got: {}, usage };
      // an answer with nothing usable in it is no finding: the map panel would say
      // "No relatives found", and take away the button to ask again
      if (matches.length || !unusable) onMatches(matches, usage.costUsd);
      return { got: { landed: matches.length, unusable }, usage };
    },
  };

  return (
    <AiModal title={<>Find similar codes to “{focus.name}”</>} busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt name="Find similar codes" noun={noun} {...runner.receipt(spec)}
          where={<>in the map panel beside “{focus.name}”, for you to review. Nothing was merged or regrouped</>}
          unusableWhy="it named a code that was not sent, or repeated one"
          onReview={onClose} onClose={onClose}>
          {runState.end?.kind === "done" && runState.tally.landed + runState.tally.unusable === 0 && (
            <p className="about-lede">This code may be doing its own work.</p>
          )}
        </RunReceipt>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              The offline pass already caught overlapping names. This one looks for the same
              idea under different words. Nothing is merged, renamed or regrouped.
            </p>
            {ready && (
              <p className="ai-sends">
                <b>This sends {book.length + 1} code name{book.length === 0 ? "" : "s"}, {definitions} definition{definitions === 1 ? "" : "s"},
                and {focus.excerpts.length} focus-code excerpt{focus.excerpts.length === 1 ? "" : "s"} in one request.</b>
              </p>
            )}
            <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
            {!ready ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                There are no other working codes to compare with this one.
              </p>
            ) : (
              <>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what leaves your device</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{payload.text}</pre>
                  <AlsoSent />
                </div>
                <div className="ai-facts">
                  <span>codes <b>{book.length + 1}</b></span>
                  <span>definitions <b>{definitions}</b></span>
                  <span>excerpts <b>{focus.excerpts.length}</b></span>
                  <span>redacted <b>{payload.redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[{ what: "code name", plural: "code names",
                  values: [focus.name, ...book.map((c) => c.name)] }]} />
              </>
            )}
          </AiBody>
          {!ready ? (
            <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
          ) : (
            <SendFooter busy={busy} requests={1} doing="Finding matches"
              run={runState} noun={noun}
              onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
          )}
        </>
      )}
    </AiModal>
  );
}
