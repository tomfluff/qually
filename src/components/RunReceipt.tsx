// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// How an AI run ended, said once, in the gate it ran from. The gate never
// closes on its own: a run ends here, as Done, Nothing usable, Stopped or
// Failed, with what it cost and what landed. Focus goes to the heading — never
// straight onto Try again or Undo, which a stray Enter would then press.
import { useEffect, useRef, type ReactNode } from "react";
import { costWords, requestStory, spanWords, yieldOf } from "../ai/run";
import { facing, hashLine } from "../ai/flag";
import { draftWaiting, linesOf, useStore } from "../state/store";
import type { RunState } from "./useAiRun";

/** The cost line of a run that ended. The total holds only what OpenAI
    reported: a request cut off on the way may be billed on top, in this
    attempt or in one before a Try again. */
export function RunCost({ state: { tally, statuses, end, uncosted } }: { state: RunState }) {
  if (!end) return null;
  const { label, left } = costWords(statuses, end, uncosted);
  return (
    <div className="imp-stats"><div>
      {label}: <b>${tally.costUsd.toFixed(4)}</b>{left && `, not counting ${left}`}. Details are in Export → AI log.
    </div></div>
  );
}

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
  /** why this feature throws an answer away, after "N dropped:" */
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
  const heading = end.kind !== "done" ? `${end.kind === "failed" ? "Failed" : "Stopped"}${landed ? `. ${n(tally.landed, noun)} kept` : ""}`
      : landed ? `Done: ${n(tally.landed, noun)}` : y === "nothing-found" ? "Nothing found"
        : y === "all-decided" ? "Nothing new" : "No usable answer";
    const why = unusableWhy ?? "not matched to what was sent";
  return (
    <>
      <div className="ai-body nicescroll ai-receipt">
        <h3 ref={head} tabIndex={-1} className="ai-receipt-head">{heading}</h3>
        {end.kind === "failed" && (
          <p role="alert" className="ai-err">
            {statuses.length > 1 && end.at >= 0
              ? `Request ${end.at + 1}${label ? ` (${label(end.at)})` : ""}` : name} failed: {end.error}
          </p>
        )}
        {end.kind === "done" ? (
          <p className="about-lede">
            {y === "landed" && <>{where}.</>}
            {y === "all-unusable" && <>{tally.unusable === 1 ? "The answer was" : `All ${tally.unusable} answers were`} dropped: {why}.</>}
            {y === "all-decided" && <>Everything it suggested was already decided: {decided ?? "coded or rejected"}.</>}
            {y === "mixed-nothing" && <>{tally.unusable} dropped: {why}. You had already decided the rest.</>}
            {landed && tally.unusable > 0 && <> {tally.unusable} dropped: {why}.</>}
            {landed && tally.skipped > 0 && <> {tally.skipped} skipped: {decided ?? "coded or rejected"} already.</>}
          </p>
        ) : (
          <>
            {requestStory(statuses, end, tally.landed, noun, label).map((s) => <p key={s} className="about-lede">{s}</p>)}
            {landed && <p className="about-lede">{where}.</p>}
            {(tally.unusable > 0 || tally.skipped > 0) && (
              <p className="about-lede">
                {tally.unusable > 0 && <>{tally.unusable} dropped: {why}. </>}
                {tally.skipped > 0 && <>{tally.skipped} skipped as already decided.</>}
              </p>
            )}
          </>
        )}
        {children}
        <RunCost state={state} />
      </div>
      <div className="imp-actions">
        {landed && onReview && <button className="btn primary" onClick={onReview}>{reviewLabel ?? "Show on map"}</button>}
        {retry && (
          <button className={"btn" + (landed && onReview ? "" : " primary")} onClick={retry.onRetry}>
            {statuses.length === 1 ? "Try again"
              : `Resend ${retry.which.length === 1 ? "request" : "requests"} ${spanWords(retry.which)}`}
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
