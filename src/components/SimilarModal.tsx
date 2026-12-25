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
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TooMuch, tooMuch, TravelsAsWritten } from "./AiModal";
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
  const noun: [string, string] = ["similar code", "similar codes"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, focus, book, ai.redactTerms]),
    call: () => ({
      model: model.id, task: "similar", pid: `(similar to: ${focus.name})`,
      lines: book.length + 1, redactions: payload.redactions,
    }),
    send: async (_i, { signal }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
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
          where={<>In the panel beside “{focus.name}” on the map</>}
          unusableWhy="the code wasn't in what you sent, or was repeated"
          onReview={onClose} onClose={onClose} />
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              Looks for codes that share an idea but not the same words. It changes nothing.
            </p>
            {ready && (
              <p className="ai-sends">
                <b>Sends {book.length + 1} code name{book.length === 0 ? "" : "s"}, {definitions} definition{definitions === 1 ? "" : "s"},
                and {focus.excerpts.length} excerpt{focus.excerpts.length === 1 ? "" : "s"} of “{focus.name}”.</b>
              </p>
            )}
            <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
            {!ready ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                There are no other codes to compare with.
              </p>
            ) : (
              <>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what will be sent</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{payload.text}</pre>
                  <AlsoSent />
                </div>
                <div className="ai-facts">
                  <span>codes <b>{book.length + 1}</b></span>
                  <span>definitions <b>{definitions}</b></span>
                  <span>excerpts <b>{focus.excerpts.length}</b></span>
                  <span>names replaced <b>{payload.redactions}</b></span>
                  <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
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
            <>
            <TooMuch inTok={inTok}>The code is compared with every other at once, so there is no
              window to fall back to.</TooMuch>
            <SendFooter busy={busy} requests={1} doing="Finding matches"
              run={runState} noun={noun} disabled={tooMuch(inTok)}
              onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            </>
          )}
        </>
      )}
    </AiModal>
  );
}
