// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for the Code map's reconciliation run — same contract as every
// AI surface: see exactly what leaves the device before sending. One pass
// proposes similarity islands AND a per-code revision plan (rename / merge /
// remove-as-reject), reviewed on the map. Scope: the whole codebook, or one
// island for a cheaper local refinement. Evidence depth (excerpts per code) is
// the researcher's dial — more excerpts, better judgments, more tokens.
import { useMemo, useState } from "react";
import { useStore, liveCodes, type CodeGroup } from "../state/store";
import { modelOf, estimateTokens, costOf, AiError, type Usage } from "../ai/openai";
import { redactor } from "../ai/redact";
import { renderMergePayload, type MergeCodeInput } from "../ai/dedupe";
import { gatherCodeEvidence } from "../codeEvidence";
import { viewTranscripts } from "../lineText";
import { reconcileCodes, reconcileFocus, estimateReconcileTokens, estimateFocusTokens, renderFocusPayload, mergeFocusResults, DEFAULT_ASKS, type ReconcilePlan, type ReconcileAsks } from "../ai/reconcile";
import { refusedPairs } from "../sweep";
import { AiBody, AlsoSent, AiModal, LangFact, ModelPicker, SendFooter, TooMuch, tooMuch, TravelsAsWritten } from "./AiModal";
import { RunReceipt } from "./RunReceipt";
import { RunReadoutLine } from "./RunReadoutLine";
import { useAiRun, type RunSpec, runKey } from "./useAiRun";

type ReconcileScope = number | "all" | { focus: string[] };
/** how much evidence each code carries into the request (see exN below) */
const EXCERPTS_PER_CODE = 8;
export function ReconcileModal({ groups, initialScope = "all", selected = [], onPlan, onClose }: {
  groups: CodeGroup[];
  initialScope?: ReconcileScope;
  /** codes selected on the map when this opened — the scope choice is about these */
  selected?: string[];
  onPlan: (plan: ReconcilePlan, scope: ReconcileScope,
    meta?: { runId: string; replaced: number; unreviewed: string[]; model?: string }) =>
    /** what the landing dropped: refused pairs (clusters, actions), and this
        run's own proposals the codebook as it is now could not take */
    { clusters: number; actions: number; stale?: number; staleClusters?: number } | void;
  onClose: () => void;
}) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  const ai = useStore((s) => s.ai);
  const codeClusters = useStore((s) => s.codeClusters);
  const codePlan = useStore((s) => s.codePlan);
  const pendingN = codeClusters.length + codePlan.length;
  const runner = useAiRun();
  const { state: runState, busy } = runner;
  // what this run produced, for the receipt's notes beyond the count
  const [done, setDone] = useState<{ clusters: number; actions: number; replaced?: number; unreviewed?: number } | null>(null);
  // Fixed, not a dial. It was a slider with a cost curve attached, which asked
  // the researcher to trade evidence for pennies on every run — eight excerpts
  // is enough to judge a code by and cheap enough not to think about.
  const exN = EXCERPTS_PER_CODE;
  const [scope, setScope] = useState<ReconcileScope>(initialScope);
  // only codes that still exist can be asked about
  const picked = useMemo(() => selected.filter((c) => Object.hasOwn(codebook, c)), [selected, codebook]);
  // what this run may propose — ticked like the observation scan's lenses
  const [asks, setAsks] = useState<ReconcileAsks>(DEFAULT_ASKS);
  const askable = asks.merge || asks.rename || asks.remove;

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  const focusMode = typeof scope === "object";
  const gather = useMemo(() =>
    (only: Set<string> | null, cap: number, includeEmpty: boolean): MergeCodeInput[] =>
      gatherCodeEvidence(segments, viewTranscripts(transcripts, lang), codebook, cap, only, includeEmpty),
  [segments, transcripts, lang, codebook]);
  // one input per in-scope code — name + def + up to exN excerpts. Focus mode:
  // focus codes carry the full evidence dial (zero-evidence ones included),
  // the REST of the codebook rides as context with 2 excerpts each.
  const focusSet = useMemo(() => (focusMode ? new Set((scope as { focus: string[] }).focus.filter((c) => Object.hasOwn(codebook, c))) : null),
    [focusMode, scope, codebook]);
  const codes = useMemo<MergeCodeInput[]>(() => {
    if (focusMode) return gather(focusSet, exN, true);
    const only = scope === "all" ? null : new Set(groups[scope as number]?.codes ?? []);
    return gather(only, exN, false);
  }, [gather, focusMode, focusSet, exN, scope, groups]);
  const contextCodes = useMemo<MergeCodeInput[]>(() => {
    if (!focusMode) return [];
    const rest = new Set(liveCodes(codebook).filter((c) => !focusSet!.has(c)));
    // includeEmpty: "the WHOLE codebook" means it — a definition-only code
    // with no excerpts yet is often exactly the right home for a stray
    return gather(rest, 2, true);
  }, [gather, focusMode, focusSet, codebook]);

  const exCount = codes.reduce((n, c) => n + c.excerpts.length, 0)
    + contextCodes.reduce((n, c) => n + c.excerpts.length, 0);
  const inTok = useMemo(() => focusMode
    ? estimateFocusTokens(codes, contextCodes, red, asks)
    : estimateReconcileTokens(codes, red, asks), [focusMode, codes, contextCodes, red, asks]);
  const redactions = useMemo(() => [...codes, ...contextCodes].reduce((n, c) =>
    n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0), [codes, contextCodes, red]);
  // clusters + rationales run long, and every call bills low-effort reasoning
  // at the OUTPUT rate on top (see DescribeModal). Overshoot: this number sits
  // next to the Send button.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(codes.length * 80)) + 500);
  // the preview IS the payload — same renderer the request uses
  const preview = focusMode
    ? renderFocusPayload(codes, contextCodes, red)
    : renderMergePayload(codes, red);
  // the pending proposals this scope's answer takes the place of
  const inScope = new Set(codes.map((c) => c.name));
  const touched = scope === "all" ? pendingN : codeClusters.filter((c) => c.codes.some((x) => inScope.has(x))).length
    + codePlan.filter((a) => inScope.has(a.code)).length;
  const enough = focusMode ? codes.length >= 1 && contextCodes.length >= 1 : codes.length >= 4;

  const logPid = focusMode ? `(focus: ${codes.length} codes)`
    : scope === "all" ? "(codebook)" : `(island: ${groups[scope as number]?.name})`;
  const noun: [string, string] = ["suggestion", "suggestions"];
  const spec: RunSpec = {
    requests: 1,
    fingerprint: () => JSON.stringify([model.id, codes, contextCodes, asks, scope, ai.redactTerms]),
    call: () => ({ model: model.id, task: "reconcile", pid: logPid, lines: codes.length + contextCodes.length, redactions }),
    send: async (_i, { signal, runId }) => {
      const key = runKey();
      if (!key) throw Object.assign(new AiError("Add your OpenAI key in Settings → AI first."), { notSent: true });
      let plan: ReconcilePlan; let usage: Usage;
      let fresh: { clusters: number; actions: number } | undefined;
      let gone = 0;
      let unusable: number;
      let meta: { replaced: number; unreviewed: string[]; model?: string } | undefined;
      if (focusMode) {
        const r = await reconcileFocus({
          key, model: model.id, focus: codes, context: contextCodes, redaction: red, asks, signal,
        });
        if (signal.aborted) return { got: {}, usage: r.usage };
        usage = r.usage; unusable = r.plan.unusable ?? 0;
        const st = useStore.getState();
        // only the exactly-once-reviewed set may evict pending work — an
        // omitted code's pending proposal survives the model's oversight
        const merged = mergeFocusResults(st.codeClusters, st.codePlan, r.plan,
          new Set(r.reviewed), Object.keys(st.codebook), refusedPairs(st.ledger), new Set(codes.map((c) => c.name)));
        fresh = { clusters: merged.fresh.clusters.length, actions: merged.fresh.actions.length };
        // about a code renamed or deleted while the request ran: answered,
        // but nothing the codebook as it is now can take
        gone = r.plan.clusters.length + r.plan.actions.length - fresh.clusters - fresh.actions;
        meta = { replaced: merged.replaced, unreviewed: r.unreviewed, model: model.id };
        plan = { clusters: merged.clusters, actions: merged.actions };
      } else {
        const r = await reconcileCodes({ key, model: model.id, codes, redaction: red, asks, signal });
        if (signal.aborted) return { got: {}, usage: r.usage };
        plan = r.plan; usage = r.usage; unusable = r.plan.unusable ?? 0;
      }
      // report what THIS run produced; the merged plan (with pre-existing
      // pending work) still goes to the map via onPlan
      const nC = fresh ? fresh.clusters : plan.clusters.length;
      const nA = fresh ? fresh.actions : plan.actions.length;
      // the model that produced these rides along, so a decision made from
      // them a week later can still name it. A whole-codebook run that came
      // back empty keeps what is pending (and where you placed it) rather than
      // clearing it: "Nothing landed" must stay true
      // D3: proposals that touched a pair you had rejected, as the store dropped them
      // (an answer that changes nothing — all of it stale, and no pending
      // work it replaces — is no undo step, as on the map)
      const was = useStore.getState();
      const drop = ((meta ? nC + nA > 0 || meta.replaced > 0 : nC + nA > 0) ? onPlan(plan, scope, { runId, ...(meta ?? { replaced: 0, unreviewed: [], model: model.id }) }) : null)
        || { clusters: 0, actions: 0 };
      // what is waiting is what the store kept, so the breakdown and the total
      // agree: less what a code renamed or deleted while the request ran took
      const stale = (drop.stale ?? 0) + (drop.staleClusters ?? 0) + gone;
      const kC = Math.max(0, nC - drop.clusters - (drop.staleClusters ?? 0)), kA = Math.max(0, nA - drop.actions - (drop.stale ?? 0));
      setDone({ clusters: kC, actions: kA, ...(meta ? { unreviewed: meta.unreviewed.length } : {}),
        replaced: proposalsGone(was, useStore.getState()) });
      return { got: { landed: kC + kA, skipped: drop.clusters + drop.actions, unusable: unusable + stale }, usage };
    },
  };

  return (
    <AiModal title="Consolidate" busy={busy} onClose={onClose}>
        {runState.phase === "ended" ? (
          <RunReceipt name="Consolidate" noun={noun} {...runner.receipt(spec)}
            where={<>On the map{done ? <>: {done.clusters} merge{done.clusters === 1 ? "" : "s"},{" "}
              {done.actions} rename{done.actions === 1 ? "" : "s"} or removal{done.actions === 1 ? "" : "s"}</> : null}. Nothing changes until you accept one</>}
            decided="you had rejected them"
            unusableWhy="the code had changed, or the new name is taken"
            onReview={onClose} undo="proposals" onClose={onClose}>
            {done?.replaced != null && done.replaced > 0 && (
              <p className="about-lede">{done.replaced} earlier suggestion{done.replaced === 1 ? " was" : "s were"} replaced.{" "}
                {runState.tally.landed ? "Undo this run" : "Ctrl+Z on the map"} restores {done.replaced === 1 ? "it" : "them"}.</p>
            )}
            {done?.unreviewed != null && done.unreviewed > 0 && (
              <div className="settings-note">The AI skipped <b>{done.unreviewed}</b> code{done.unreviewed === 1 ? "" : "s"}. That doesn't mean {done.unreviewed === 1 ? "it is" : "they are"} fine.</div>
            )}
          </RunReceipt>
        ) : (
          <>
            <AiBody busy={busy}>
              <p className="about-lede">
                Suggests merges, renames and removals to tidy your codebook. Each one waits on the map for you.
              </p>
              {enough && (
                <p className="ai-sends">
                  {focusMode ? (
                    <b>Sends your whole codebook: definitions, plus up to {exN} excerpts for {codes.length === 1 ? "the code" : `each of the ${codes.length} codes`} you
                    picked and up to 2 for each other code, from any transcript and speaker.</b>
                  ) : (
                    <b>Sends {codes.length} codes with their definitions and up to {exN} excerpts each,
                    from any transcript and speaker.</b>
                  )}
                </p>
              )}
              <RunReadoutLine task="reconcile">
                {pendingN > 0 && <> · {pendingN} waiting on the map</>}</RunReadoutLine>
              <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
              <div className="recDials">
                {/* What this run may propose. Three permissions, ticked like
                    the observation scan's lenses — the pair of bundles they
                    replace ("Consolidate" / "Full revision") named difficulty
                    settings and said nothing about the one thing that
                    mattered: whether a model may suggest throwing work away. */}
                <div className="ai-sec">Suggest</div>
                <div className="ai-lenses recAsks">
                  {/* the titles carry it; the long explanations moved to the
                      tooltip, where they are there for the one reading that
                      needs them and out of the way of the nine that do not */}
                  {([
                    ["merge", "Merges", "Codes that mean the same thing"],
                    ["rename", "Renames", "Names that don't match their excerpts"],
                    ["remove", "Removals (rejects the code's excerpts; you can undo it)", "Codes that add nothing of their own. Rejected excerpts stay in the file."],
                  ] as const).map(([id, label, hint]) => (
                    <label key={id} className="ai-lens" title={hint}>
                      <input type="checkbox" checked={asks[id]}
                        onChange={() => setAsks((a) => ({ ...a, [id]: !a[id] }))} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                {picked.length > 0 && (
                  <div className="srow" role="radiogroup" aria-label="Codes to review">
                    <span>Codes to review</span>
                    <div className="segmented">
                      <button className={"seg" + (focusMode ? " on" : "")}
                        role="radio" aria-checked={focusMode}
                        onClick={() => setScope({ focus: picked })}
                        title="Compare the selected codes with the whole codebook">
                        {picked.length === 1 ? "The selected code" : `The ${picked.length} selected`}
                      </button>
                      <button className={"seg" + (focusMode ? "" : " on")}
                        role="radio" aria-checked={!focusMode}
                        onClick={() => setScope("all")}
                        title="Compare every code with every other">
                        Whole codebook
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {!enough ? (
                <p className="about-lede" style={{ marginTop: 10 }}>
                  {focusMode
                    ? "The selected codes are gone, or there is nothing to compare them with. Select others on the map."
                    : "Needs at least four codes with excerpts."}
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
                    <span>codes <b>{codes.length + contextCodes.length}</b></span>
                    <span>excerpts <b>{exCount}</b></span>
                    <span>names replaced <b>{redactions}</b></span>
                    <span title="How OpenAI measures text for billing">about <b>{inTok.toLocaleString()}</b> tokens</span>
                    <span title="An estimate. The receipt shows the final cost.">about <b>${estCost.toFixed(4)}</b></span>
                    <LangFact />
                  </div>
                  <TravelsAsWritten fields={[{ what: "code name", plural: "code names",
                    values: [...codes.map((c) => c.name), ...contextCodes.map((c) => c.name)] }]} />
                </>
              )}
            </AiBody>
            {!enough ? (
              <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
            ) : (
              <>
              <TooMuch inTok={inTok}>{focusMode
                ? "The rest of the codebook goes with the selected codes as context, all at once, so there is no window to fall back to."
                : scope === "all"
                  ? "The codes are read at once, so there is no window to fall back to. On the Code map, Consolidate can read one theme (its menu), or the codes you select there."
                  : "The codes of this theme are read at once, so there is no window to fall back to."}</TooMuch>
              <SendFooter busy={busy} requests={1} doing="Consolidating" onSend={() => { setDone(null); runner.start(spec); }}
                run={runState} noun={noun}
                replaces={touched > 0 && (scope === "all"
                  ? <>Replaces the <b>{touched} suggestion{touched === 1 ? "" : "s"} still waiting</b>, unless it finds none.</>
                  : <>Replaces the <b>{touched} suggestion{touched === 1 ? "" : "s"} still waiting</b> for these codes, and any other it overlaps.</>)}
                disabled={!askable || tooMuch(inTok)} blockedLabel={askable ? undefined : "Tick something to suggest"}
                onStop={busy ? runner.stop : onClose} />
              </>
            )}
          </>
        )}
    </AiModal>
  );
}

/** How many proposals waiting before a run landed are no longer there. */
export const proposalsGone = (was: Plan, now: Plan) =>
  was.codeClusters.filter((c) => !now.codeClusters.some((x) => x.cid === c.cid)).length
  + was.codePlan.filter((a) => !now.codePlan.includes(a)).length;
type Plan = Pick<ReturnType<typeof useStore.getState>, "codeClusters" | "codePlan">;
