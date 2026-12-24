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
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten } from "./AiModal";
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
  const noun: [string, string] = transient ? ["area", "areas"] : ["theme group", "theme groups"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, codes, ai.redactTerms, transient]),
    call: () => ({ model: model.id, task: "group", pid: "(codebook)", lines: codes.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("No API key set. Add one in Settings → AI."), { notSent: true });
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
        logRunDecision(transient ? "areas" : "group",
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
            unusableWhy="it held fewer than two codes that were sent"
            onReview={onClose} onUndo={canUndo ? undoRun : undefined}
            where={transient
              ? <>laid out on the map: shelves for finding codes worth regrouping. No code was renamed, merged or removed</>
              : <>laid out as islands on the map, for you to reshape. The codes themselves are untouched</>}>
            {runState.end?.kind === "done" && runState.tally.landed === 0 && replacing && (
              <p className="about-lede">Your {transient ? "areas" : "groups"} and layout are as they were.</p>
            )}
          </RunReceipt>
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Adds to the map at once, from your codebook, {transient
                  ? <>a handful of broad areas: shelves for finding your way around a long
                    codebook. A way of looking — saved with the project as the map's areas, but no
                    code is renamed, merged, or removed.</>
                  : <>groups of codes you use alike — near-synonyms, splinters, codes that mark the
                    same kind of moment. They land on the map as theme islands for you to reshape;
                    no code is renamed, merged, or removed.</>}

              </p>
              {pending > 0 && !transient && (
                <div className="ai-warn">
                  <b>{pending} consolidation proposal{pending === 1 ? " is" : "s are"} still pending.</b>{" "}
                  Theming an uncleaned codebook bakes redundancy into the themes — consider finishing
                  the merges first.{" "}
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
                    {" "}<em>an empty answer keeps them; Undo this run, on the receipt, brings them back</em></span>
                </label>
              )}
              {enough && (
                <p className="ai-sends">
                  <b>This sends {codes.length} code{codes.length === 1 ? "" : "s"} — names, definitions,
                  and up to {MERGE_EXEMPLARS} excerpts each, from any transcript and speaker.</b>
                </p>
              )}
              <RunReadoutLine name="Group into themes and Sort into areas" task="group" />
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
              {!enough ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  Grouping needs at least four codes that have coded segments. Code a bit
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
                </>
              )}
            </AiBody>
            {!enough ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <SendFooter busy={busy} requests={1} doing="Grouping"
                run={runState} noun={noun}
                disabled={replacing && !replaceOk}
                blockedLabel={`Tick “Replace…” to send`}
                onSend={() => runner.start(spec)} onStop={busy ? runner.stop : onClose} />
            )}
          </>
        )}
    </AiModal>
  );
}
