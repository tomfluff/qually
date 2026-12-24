// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for one question put to the coded material. Same contract as the
// other AI modals: see exactly what leaves the device before it goes. The answer
// is written straight into the project when it lands — it is a study artifact,
// and the citation check has already thrown out anything the corpus didn't carry,
// so there is nothing left for a review step to decide.
import { useMemo, useState } from "react";
import { useStore } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { askQuestion, renderAskPayload, estimateAskTokens } from "../ai/ask";
import { buildCorpus, type AskScope } from "../askCorpus";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";

// Beyond this the payload is too big to answer well, whatever the context window
// allows: past it the ask is really "read my study", and the honest move is to
// say so and let the researcher narrow rather than quietly send it anyway.
const MAX_TOK = 120_000;

export function AskModal({ question, scope, onAsked, onClose }: {
  question: string; scope: AskScope;
  // told only when an answer was actually WRITTEN — the question has moved into
  // the record then, so the box is free. On a failure or a cancel it stays put:
  // nothing was saved, and retyping it is the last thing anyone wants to do.
  onAsked: () => void;
  onClose: () => void;
}) {
  const ai = useStore((s) => s.ai);
  // the re-entry guard, the Stop and the logging are the shared run's
  // (useAiRun); a cancel that loses the race still logs what it cost
  const runner = useAiRun();
  const { state: runState, busy } = runner;

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // built from the store ONCE, and the same object feeds the preview, the
  // estimate, the request and the citation check — a corpus that differed
  // between the preview and the send would make the gate a lie
  const corpus = useMemo(() => buildCorpus(useStore.getState(), scope), [scope]);
  const preview = useMemo(() => renderAskPayload(question, corpus, red), [question, corpus, red]);
  // measured off the preview, not built a second time: the corpus can run to tens
  // of thousands of tokens and rendering it twice per change is real work
  const inTok = useMemo(() => estimateAskTokens(preview), [preview]);
  // every field the renderer redacts is counted — ref, speaker and time
  // included, or the facts row under-reports what actually got replaced
  const redactions = useMemo(() =>
    corpus.excerpts.reduce((n, x) => n + red.count(x.text) + red.count(x.ref)
      + red.count(x.speaker ?? "") + red.count(x.time ?? ""), 0)
    + corpus.events.reduce((n, x) => n + red.count(x.text) + red.count(x.type) + red.count(x.ref), 0)
    + corpus.sections.reduce((n, x) => n + red.count(x.pid), 0)
    + corpus.codes.reduce((n, c) => n + red.count(c.def), 0)
    + red.count(question), [corpus, red, question]);
  // an answer runs a handful of points with refs; reasoning bills at the output
  // rate on top, so the estimate errs high rather than low (see DescribeModal)
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(3000)) + 400);
  const items = corpus.excerpts.length + corpus.events.length;
  const tooBig = inTok > MAX_TOK;

  // the answer is what lands, even one that finds nothing: it is kept, saying so
  const noun: [string, string] = ["answer", "answers"];
  const [points, setPoints] = useState(0);
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, question, corpus, ai.redactTerms]),
    call: () => ({ model: model.id, task: "ask", pid: "(corpus)", lines: items, redactions }),
    send: async (_i, { signal }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
      const { reply, usage } = await askQuestion({ key, model: model.id, question, corpus, redaction: red, signal });
      // an answer written after Stop is one the researcher never agreed to keep
      if (signal.aborted) return { got: {}, usage };
      useStore.getState().addAnswer({
        question, points: reply.points, unsupported: reply.unsupported,
        scope, nEvents: corpus.events.length, model: model.id, costUsd: usage.costUsd,
      });
      // the question has moved into the record: the box is free
      onAsked();
      setPoints(reply.points.length);
      return { got: { landed: 1 }, usage };
    },
  };
  // the answer is a note at the top of the list behind this dialog: its
  // question takes focus, after the dialog has handed focus back to its opener
  const review = () => {
    onClose();
    requestAnimationFrame(() => requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(".askAns .askQText")?.focus()));
  };

  return (
    <AiModal title="Ask your coded material" busy={busy} onClose={onClose}>
      {runState.phase === "ended" ? (
        <RunReceipt name="Ask" noun={noun} {...runner.receipt(spec)}
          where={<>kept as a note in <b>Assist → Ask</b></>}
          reviewLabel="Read the answer" onReview={review} onClose={onClose}>
          {runState.end?.kind === "done" && (
            <p className="about-lede">{points
              ? <>{points} point{points === 1 ? "" : "s"}, each with the refs it rests on.</>
              : <>Nothing in the material in scope answers that, and the note says so.</>}</p>
          )}
        </RunReceipt>
      ) : (<>
      <AiBody busy={busy}>
        <p className="about-lede">
          Answers from your codes, coded excerpts and events, not from the full transcripts.
          Every point carries the refs it rests on.
        </p>
        <p className="ai-sends">
          <b>This sends your question, {corpus.excerpts.length} coded
          excerpt{corpus.excerpts.length === 1 ? "" : "s"}, {corpus.events.length} event{corpus.events.length === 1 ? "" : "s"},{" "}
          {corpus.sections.length > 0 && <>{corpus.sections.length} marked section{corpus.sections.length === 1 ? "" : "s"}, </>}
          and {corpus.codes.length} code{corpus.codes.length === 1 ? "" : "s"} with definitions.</b>
        </p>
        {tooBig && (
          <p className="ai-err" style={{ marginTop: 8 }}>
            That's {inTok.toLocaleString()} tokens — more than one question can be answered
            well from. Cancel, then narrow the scope on the left (fewer transcripts, or fewer codes) and ask again.
          </p>
        )}
        <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
        <div className="ai-sec">Your question</div>
        <div className="askQuoted">{question}</div>
        <div className="ai-payload">
          <div className="ai-payload-head">
            <span className="eyebrow">Exactly what leaves your device</span>
            <span className="ai-model">{model.id}</span>
          </div>
          <pre className="nicescroll">{preview}</pre>
          <AlsoSent />
        </div>
        <div className="ai-facts">
          <span>excerpts <b>{corpus.excerpts.length}</b></span>
          <span>events <b>{corpus.events.length}</b></span>
          <span>codes <b>{corpus.codes.length}</b></span>
          {/* sections leave with the rest of it now, so the row that says what
              leaves has to count them — a gate that lists everything BUT one
              kind of material is describing a different request */}
          {corpus.sections.length > 0 && <span>sections <b>{corpus.sections.length}</b></span>}
          <span>redacted <b>{redactions}</b></span>
          <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
          <span>≈ <b>${estCost.toFixed(4)}</b></span>
          <LangFact />
        </div>
        <TravelsAsWritten fields={[
          { what: "code name", plural: "code names",
            values: [...corpus.codes.map((c) => c.name), ...corpus.excerpts.flatMap((x) => x.codes)] },
          { what: "section label", plural: "section labels",
            values: corpus.sections.map((x) => `${x.dim}: ${x.value}`) },
        ]} />
      </AiBody>

      <SendFooter busy={busy} requests={1} doing="Asking" onSend={() => runner.start(spec)}
        run={runState} noun={noun}
        disabled={!items || tooBig} title={items ? undefined : "Nothing in scope to answer from"}
        onStop={busy ? runner.stop : onClose} />
      </>)}
    </AiModal>
  );
}
