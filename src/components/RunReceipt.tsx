// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// How an AI run ended, said once, in the gate it ran from. The gate never
// closes on its own: a run ends here, as Done, Nothing usable, Stopped or
// Failed, with what it cost and what landed. Focus goes to the heading — never
// straight onto Try again or Undo, which a stray Enter would then press.
import { useEffect, useRef, type ReactNode } from "react";
import { requestStory, spanWords, yieldOf } from "../ai/run";
import { facing, hashLine } from "../ai/flag";
import { draftWaiting, linesOf, useStore } from "../state/store";
import type { RunState } from "./useAiRun";

export function RunReceipt({ name, state, noun, where, onReview, onUndo, retry, onBack, onClose, label, decided, unusableWhy, undo, reviewLabel, children }: {
  /** the feature's stable name, e.g. "Suggest codes" */
  name: string;
  state: RunState;
  /** what lands: ["candidate coding", "candidate codings"] */
  noun: [string, string];
  /** where it is, after the count: "waiting in Assist → Suggest codes" */
  where: ReactNode;
  onReview?: () => void;
  onUndo?: () => void;
  /** the requests Try again would send, or null when it cannot */
  retry?: { which: number[]; onRetry: () => void } | null;
  /** back to the gate, for a fresh approval: offered when Try again can't be */
  onBack?: (e: { currentTarget: HTMLElement }) => void;
  /** what "already decided" means for this feature */
  decided?: string;
  /** why this feature throws an answer away, in brackets after "unusable";
      a reason that starts "it …" becomes "they …" for more than one */
  unusableWhy?: string;
  undo?: "flags" | "segments" | "sections" | "proposals";
  /** Map gates review in place. Other gates name the panel they open. */
  reviewLabel?: string;
  /** what request i covered ("P02"), from the run's spec */
  label?: (i: number) => string;
  onClose: () => void;
  /** feature-specific notes, after the outcome */
  children?: ReactNode;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, [state.end]);
  const { tally, end, statuses, runId } = state;
  // The tally describes the run. Only work still waiting belongs to its receipt.
  const pending = useStore((s) => {
    switch (undo) {
      case "flags": return Object.keys(s.transcripts).some((pid) =>
        linesOf(s.transcripts, s.ui.lang, pid).some((line) => {
          const r = facing(s.aiFlags[`${pid}:${line.id}`], line.text);
          return r && (r.spans.some((sp) => sp.runId === runId)
            || (!tally.landed && Object.values(r.lensRun ?? {}).includes(runId))) && r.hash === hashLine(line.text);
        }));
      case "segments": return s.segments.some((x) => x.runId === runId && x.status === "candidate");
      case "sections": return s.stretches.some((x) => x.runId === runId && x.status === "candidate");
      case "proposals": return s.mergeProposals.some((p) => p.runId === runId)
        || s.codeClusters.some((p) => p.runId === runId) || s.codePlan.some((p) => p.runId === runId)
        || Object.values(s.codebook).some((e) => e.defDraft?.runId === runId && draftWaiting(e));
      default: return false;
    }
  });
  const undoRun = () => {
    const s = useStore.getState();
    switch (undo) {
      case "flags": s.undoFlagRun(runId); break;
      case "segments": s.deleteSegmentsBy({ status: "candidate", runId }); break;
      case "sections": s.deleteStretchesBy({ status: "candidate", runId }); break;
      case "proposals": s.undoProposalRun(runId); break;
    }
    onClose();
  };
  if (!end) return null;
  const n = (k: number, [one, many]: [string, string]) => `${k} ${k === 1 ? one : many}`;
  const y = yieldOf(tally);
  const landed = tally.landed > 0;
  // the heading takes focus, so it carries the outcome on its own: a screen
  // reader hears "Done: 4 candidate codings", not just "Done"
  const heading = end.kind !== "done" ? `${end.kind === "failed" ? "Failed" : "Stopped"}${landed ? `: ${n(tally.landed, noun)} kept` : ""}`
      : landed ? `Done: ${n(tally.landed, noun)}` : y === "nothing-found" ? "Nothing found"
        : y === "all-decided" ? "Nothing new" : "Nothing usable";
  const answers = (k: number) => `${k} answer${k === 1 ? " was" : "s were"}`;
  // a reason worded for one answer ("it named…") agrees with the count
  const why = (k: number) => (unusableWhy ?? "not matched to what was sent").replace(/^it /, k === 1 ? "it " : "they ");
  return (
    <>
      <div className="ai-body nicescroll ai-receipt">
        <h3 ref={head} tabIndex={-1} className="ai-receipt-head">{heading}</h3>
        {end.kind === "failed" && (
          <p role="alert" className="ai-err">
            {name} failed{statuses.length > 1 && end.at >= 0
              ? ` on request ${end.at + 1}${label ? ` (${label(end.at)})` : ""}` : ""}: {end.error}
          </p>
        )}
        {end.kind === "done" ? (
          <p className="about-lede">
            {y === "landed" && <><b>{n(tally.landed, noun)}</b> {where}.</>}
            {y === "nothing-found" && <>The model found nothing to propose. Nothing landed.</>}
            {y === "all-unusable" && <>The model answered, but {tally.unusable === 1 ? "its one answer was"
              : `all ${tally.unusable} answers were`} unusable ({why(tally.unusable)}). Nothing landed.</>}
            {y === "all-decided" && <>Everything the model proposed was already decided — {decided ?? "coded already, or rejected there before"}. Nothing new landed.</>}
            {y === "mixed-nothing" && <>Nothing usable: {answers(tally.unusable)} unusable, and the rest were
              already decided. Nothing landed.</>}
            {landed && tally.unusable > 0 && <> {answers(tally.unusable)} discarded as unusable ({why(tally.unusable)}).</>}
            {landed && tally.skipped > 0 && <> {tally.skipped} skipped as already decided ({decided ?? "coded already, or rejected there before"}).</>}
          </p>
        ) : (
          <>
            {requestStory(statuses, end, tally.landed, noun, label).map((s) => <p key={s} className="about-lede">{s}</p>)}
            {landed && <p className="about-lede">{tally.landed === 1 ? "It is" : "They are"} {where}.</p>}
            {(tally.unusable > 0 || tally.skipped > 0) && (
              <p className="about-lede">
                {tally.unusable > 0 && <>{answers(tally.unusable)} discarded as unusable. </>}
                {tally.skipped > 0 && <>{tally.skipped} skipped as already decided.</>}
              </p>
            )}
          </>
        )}
        {children}
        {/* the total holds only what OpenAI reported: a request cut off on the way may be billed on top */}
        <div className="imp-stats"><div>
          {end.kind !== "done" && !end.billed && statuses.includes("inflight")
            ? <>Cost so far: <b>${tally.costUsd.toFixed(4)}</b>, not counting the request that {end.kind === "failed" ? "failed" : "was stopped"}</>
            : <>Cost: <b>${tally.costUsd.toFixed(4)}</b></>} · every request is in Export → AI log (.csv)
        </div></div>
      </div>
      <div className="imp-actions">
        {landed && onReview && <button className="btn primary" onClick={onReview}>{reviewLabel ?? "Review on the map"}</button>}
        {retry && (
          <button className={"btn" + (landed && onReview ? "" : " primary")} onClick={retry.onRetry}>
            {statuses.length === 1 ? "Try again"
              : `Try again: send ${retry.which.length === 1 ? "request" : "requests"} ${spanWords(retry.which)}`}
          </button>
        )}
        {/* always beside Try again: the receipt hides the gate, so a run that
            failed on its model or its size can only be changed from there */}
        {end.kind !== "done" && onBack && (
          <button className={"btn" + ((landed && onReview) || retry ? "" : " primary")} onClick={onBack}>Change the request…</button>
        )}
        {(pending || onUndo) && <button className="btn" onClick={onUndo ?? undoRun}>Undo this run</button>}
        <button className={"btn" + ((landed && onReview) || retry || (end.kind !== "done" && onBack) ? "" : " primary")}
          onClick={onClose}>Close</button>
      </div>
    </>
  );
}
