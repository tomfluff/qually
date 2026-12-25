// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the Code map's group-by-similarity run — same contract as
// the merge/scan modals: see exactly what leaves the device before sending.
// Scope: every code with at least one accepted segment (same payload as the
// merge scan). Proposes a grouping; the map is where you reshape it.
import { useMemo, useState } from "react";
import { useStore, logRunDecision, ownsGroups, type CodeGroup, type GroupRun } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { MERGE_EXEMPLARS, renderMergePayload, type MergeCodeInput } from "../ai/dedupe";
import { gatherCodeEvidence } from "../codeEvidence";
import { viewTranscripts } from "../lineText";
import { clusterCodes, estimateClusterTokens } from "../ai/cluster";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TooMuch, tooMuch, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { RunReadoutLine } from "./RunReadoutLine";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";

export function GroupModal({ transient = false, onGroups, onReconcileInstead, onClose }: {
  // transient: the result is the map's AREAS (Sort into areas), not theme
  // islands. Areas are project data too: saved, undoable, and in the file.
  transient?: boolean;
  onGroups: (g: CodeGroup[]) => void;
  onReconcileInstead: () => void;
  onClose: () => void;
}) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  // theming an uncleaned codebook bakes redundancy into the themes — warn,
  // never refuse (design decision)
  const pending = useStore((s) => s.codeClusters.length + s.codePlan.length);
  const ai = useStore((s) => s.ai);
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // D9: what a run replaces that you made. Groups/areas are layout, not
  // analysis, so they apply without a review step — which is why the gate asks
  // before it overwrites hand work, rather than after.
  const sets = useStore((s) => (transient ? s.codeAreas.length : s.codeGroups.length));
  const placed = useStore((s) => (transient ? 0
    : Object.keys(s.mapPositions.themes).length + Object.keys(s.mapIslandPos.themes).length));
  const replaces = { sets, placed };
  const [replaceOk, setReplaceOk] = useState(false);
  const replacing = replaces.sets > 0 || replaces.placed > 0;

  const [landing, setLanding] = useState<GroupRun | null>(null);
  const current = useStore((s) => transient ? s.codeAreas : s.codeGroups);
  const canUndo = landing?.runId === runState.runId && ownsGroups(current, landing.runId);

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // one input per code that has accepted segments — name + def + up to N excerpts
  const codes = useMemo<MergeCodeInput[]>(() =>
    gatherCodeEvidence(segments, viewTranscripts(transcripts, lang), codebook, MERGE_EXEMPLARS),
  [segments, transcripts, lang, codebook]);

  const exCount = codes.reduce((n, c) => n + c.excerpts.length, 0);
  const inTok = useMemo(() => estimateClusterTokens(codes, red, transient ? "areas" : "usage"), [codes, red, transient]);
  const redactions = useMemo(() => codes.reduce((n, c) =>
    n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0), [codes, red]);
  // group names + memberships + rationales, plus low-effort reasoning billed
  // at the OUTPUT rate (see DescribeModal). Overshoot: this sits next to Send.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(codes.length * 60)) + 400);
  const preview = renderMergePayload(codes, red);
  const enough = codes.length >= 4;

  const name = transient ? "Sort into areas" : "Group into themes";
  const task = transient ? "areas" : "group";
  const noun: [string, string] = transient ? ["area", "areas"] : ["theme group", "theme groups"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, codes, ai.redactTerms, transient]),
    call: () => ({ model: model.id, task, pid: "(codebook)", lines: codes.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      const { groups, unusable, usage } = await clusterCodes({
        key, model: model.id, codes, redaction: red,
        // the map's view wants a few broad shelves; theming wants usage groups
        kind: transient ? "areas" : "usage", signal,
      });
      if (signal.aborted) return { got: {}, usage };
      // D9: an empty answer keeps the layout you have, rather than wiping it
      const kept = groups.filter((g) => g.codes.length > 0);
      if (kept.length) {
        const { codeAreas, codeAreasFp, codeGroups, mapPositions, mapIslandPos } = useStore.getState();
        onGroups(kept.map((g) => ({ ...g, runId })));
        const st = useStore.getState();
        setLanding({ runId, row: st.ledger.length,
          before: transient ? { codeAreas, codeAreasFp, islands: mapIslandPos.areas }
            : { codeGroups, positions: mapPositions.themes, islands: mapIslandPos.themes } });
        // after the change and its undo step: Undo this run then marks the row
        logRunDecision(task,
          { codes: [...new Set(kept.flatMap((g) => g.codes))], moved: kept.length, model: model.id });
      }
      return { got: { landed: kept.length, unusable }, usage };
    },
  };
  const undoRun = () => {
    if (landing) useStore.getState().undoGroupRun(landing);
    onClose();
  };

  return (
    <AiModal title={transient ? "Sort into areas" : "Group into themes"} busy={busy} onClose={onClose}>
        {runState.phase === "ended" ? (
          <RunReceipt name={name} noun={noun} {...runner.receipt(spec)} onClose={onClose}
            unusableWhy="fewer than two of your codes in it"
            onReview={onClose} onUndo={canUndo ? undoRun : undefined}
            where={transient
              ? <>On the map. Your codes are unchanged</>
              : <>On the map. Drag codes to adjust them. Your codes are unchanged</>}>
            {runState.end?.kind === "done" && runState.tally.landed === 0 && replacing && (
              <p className="about-lede">Nothing changed.</p>
            )}
          </RunReceipt>
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                {transient ? "Sorts your codes into a few broad areas on the map." : "Groups related codes into themes on the map."}{" "}
                Applied at once; you can undo it. Your codes don't change.
              </p>
              {pending > 0 && !transient && (
                <div className="ai-warn">
                  <b>{pending} Consolidate suggestion{pending === 1 ? " is" : "s are"} still waiting.</b>{" "}
                  Decide {pending === 1 ? "it" : "them"} first for cleaner themes.{" "}
                  <button className="btn" onClick={onReconcileInstead}>Go to Consolidate</button>
                </div>
              )}
              {enough && replacing && (
                <label className="ai-spk ai-replace">
                  <input type="checkbox" checked={replaceOk} disabled={busy} onChange={() => setReplaceOk((v) => !v)} />
                  <span><b>Replace {replaces.sets > 0 && <>your {replaces.sets} {transient
                    ? (replaces.sets === 1 ? "area" : "areas") : (replaces.sets === 1 ? "group" : "groups")}</>}
                    {replaces.sets > 0 && replaces.placed > 0 && " and "}
                    {replaces.placed > 0 && <>{replaces.placed} position{replaces.placed === 1 ? "" : "s"} you placed by hand</>}</b>
                    {" "}<em>you can undo this</em></span>
                </label>
              )}
              {enough && (
                <p className="ai-sends">
                  <b>Sends {codes.length} codes with their definitions and up to {MERGE_EXEMPLARS} excerpts
                  each, from any transcript and speaker.</b>
                </p>
              )}
              <RunReadoutLine task={task} />
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
              {!enough ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  Needs at least four codes with excerpts.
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
                </>
              )}
            </AiBody>
            {!enough ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <>
              <TooMuch inTok={inTok}>The codes are {transient ? "sorted" : "grouped"} by reading all of
                them at once, so there is no window to fall back to.</TooMuch>
              <SendFooter busy={busy} requests={1} doing="Sorting codes"
                run={runState} noun={noun}
                disabled={(replacing && !replaceOk) || tooMuch(inTok)}
                blockedLabel={tooMuch(inTok) ? undefined : `Tick “Replace…” to send`}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
              </>
            )}
          </>
        )}
    </AiModal>
  );
}
