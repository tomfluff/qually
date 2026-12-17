// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Consent gate for AI-drafted code definitions. Scope: every code with at least
// one accepted segment (the excerpts are the evidence a definition is grounded
// in). Sending PROPOSES: each draft waits on its code in Assist → Definitions,
// where the researcher accepts, edits or rejects it (landDefDrafts). It used to
// write straight in over definitions the researcher had written, which no other
// codebook run does. The review happens in that panel, not in this dialog: a
// stack of textareas here was a worse editor than the panel, and it made a paid
// run discardable by a stray click.
import { useEffect, useMemo, useRef, useState } from "react";
import { linesOf, useStore } from "../state/store";
import { getKey } from "../ai/key";
import { modelOf, estimateTokens, costOf, AiError } from "../ai/openai";
import { redactor } from "../ai/redact";
import { segExcerpt } from "../contract/excerpt";
import { describeCodes, renderDescribePayload, estimateDescribeTokens, DESC_EXEMPLARS,
  type DescCodeInput } from "../ai/describe";
import { announce } from "../announce";
import { refocusSoon } from "../useDialogFocus";
import { earcon } from "../earcons";
import { sortCodes, type SortBy } from "../codeStats";
import { CodePickBar, CodePickRow } from "./CodePicker";
import { AiBody, AiModal, LangFact, ModelPicker, SendFooter, TravelsAsWritten, useRunGuard } from "./AiModal";

export function DescribeModal({ initial, onClose }: {
  // What the caller had in view: the codes picked in the Definitions sidebar,
  // or failing that the ones its Show filter is showing. Opening the dialog
  // shouldn't throw away the narrowing you just did. Omitted (the Codebook's AI
  // menu, which has no such context) means every coded code.
  initial?: string[];
  onClose: () => void;
}) {
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const lang = useStore((s) => s.ui.lang);
  const codebook = useStore((s) => s.codebook);
  const ai = useStore((s) => s.ai);
  const [busy, setBusy] = useState(false);
  // null = still on the consent stage; after the run, what now waits for you,
  // what was not kept and why, and what it cost — the receipt every run shows.
  const [done, setDone] = useState<{
    waiting: number; same: number; rejected: number; unusable: number; cost: number;
  } | null>(null);
  const [checked, setChecked] = useState<Set<string> | null>(initial ? new Set(initial) : null); // null = every code
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  // Send disables itself the instant it is pressed, so focus falls to <body> —
  // and useDialogFocus's Tab trap listens on the dialog, where a keydown on
  // <body> never arrives. Hand focus to whatever replaced it. Same fix, and
  // same reason, as FindModal.
  const stopRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (busy) stopRef.current?.focus(); }, [busy]);
  useEffect(() => () => abort.current?.abort(), []);

  const red = useMemo(() => redactor(ai.redactTerms), [ai.redactTerms]);
  const [modelId, setModelId] = useState(ai.model);
  const model = modelOf(modelId);

  // one input per code that has accepted segments — name + current def + up to
  // N excerpts — plus the code's full footprint (every accepted segment and
  // every transcript it appears in, uncapped) for the picker
  const codes = useMemo<(DescCodeInput & { segs: number; pids: number })[]>(() => {
    const byCode = new Map<string, { excerpts: string[]; segs: number; pids: Set<string> }>();
    for (const s of segments) {
      if (s.status !== "accepted" || !transcripts[s.pid]) continue;
      // a set-aside code's draft would wait where the Definitions panel never
      // lists it: it is out of the analysis, so it is out of the run
      if (codebook[s.code]?.parked) continue;
      const e = byCode.get(s.code) ?? { excerpts: [], segs: 0, pids: new Set<string>() };
      e.segs++; e.pids.add(s.pid);
      if (e.excerpts.length < DESC_EXEMPLARS) {
        const ex = segExcerpt(s, linesOf(transcripts, lang, s.pid)).excerpt;
        if (ex) e.excerpts.push(ex);
      }
      byCode.set(s.code, e);
    }
    const rows = [...byCode.entries()].map(([name, e]) => ({
      name, def: codebook[name]?.def ?? "", excerpts: e.excerpts, segs: e.segs, pids: e.pids.size,
    }));
    const stats = Object.fromEntries(rows.map((r) => [r.name, { segs: r.segs, pids: r.pids }]));
    const order = sortCodes(rows.map((r) => r.name), stats, sortBy);
    return order.map((n) => rows.find((r) => r.name === n)!);
  }, [segments, transcripts, lang, codebook, sortBy]);

  // The caller's codes and this dialog's are not the same set: it only lists
  // codes with accepted segments (the excerpts a definition is drafted from), so
  // a selection made in the sidebar can name codes that have none. Say which
  // ones fell out rather than quietly widening the run — this one costs money
  // and ships participant data, so the safe direction is the smaller set.
  const dropped = useMemo(() => {
    if (!initial) return [];
    const live = new Set(codes.map((c) => c.name));
    return initial.filter((n) => !live.has(n));
  }, [initial, codes]);

  // everything downstream — payload, estimate, the run itself — sees only the
  // codes still ticked
  const on = checked ?? new Set(codes.map((c) => c.name));
  // memoised on the CHECKED set, not rebuilt per render: the payload preview and
  // the token estimate below hang off this array's identity, and a fresh one
  // every render made their useMemos re-walk every excerpt for nothing
  const sent = useMemo(() => codes.filter((c) => !checked || checked.has(c.name)), [codes, checked]);
  const toggle = (name: string) => setChecked(() => {
    const n = new Set(on); n.has(name) ? n.delete(name) : n.add(name); return n;
  });
  const pick = (which: "all" | "none" | "undefined" | "defined") => setChecked(new Set(
    codes.filter((c) =>
      which === "all" ? true
      : which === "none" ? false
      : which === "undefined" ? !c.def
      : !!c.def).map((c) => c.name)));

  const exCount = sent.reduce((n, c) => n + c.excerpts.length, 0);
  const inTok = useMemo(() => estimateDescribeTokens(sent, red), [sent, red]);
  const redactions = useMemo(() => sent.reduce((n, c) =>
    n + red.count(c.def) + c.excerpts.reduce((m, e) => m + red.count(e), 0), 0), [sent, red]);
  // A definition runs one or two sentences (~40 tokens), and every call bills
  // low-effort reasoning at the OUTPUT rate on top — the old guess of ~10 tokens
  // a code, reasoning ignored, showed a price several times under what the run
  // actually cost. Overshoot: this number sits next to the Send button.
  const estCost = costOf(model, inTok, estimateTokens(" ".repeat(sent.length * 160)) + 300);
  const preview = useMemo(() => renderDescribePayload(sent, red), [sent, red]);
  const enough = sent.length >= 1;

  const once = useRunGuard();
  const run = once(async () => {
    const key = getKey();
    if (!key) {
      const m = "No API key set. Add one in Settings → AI.";
      setErr(m); announce(m, { assertive: true }); return;
    }
    setBusy(true); setErr(null);
    announce(`Drafting definitions for ${sent.length} code${sent.length === 1 ? "" : "s"}…`);
    earcon.aiStart();
    abort.current = new AbortController();
    try {
      const { drafts, unusable, usage } = await describeCodes({
        key, model: model.id, codes: sent, redaction: red, signal: abort.current.signal,
      });
      useStore.getState().logAiCall({
        at: new Date().toISOString(), model: model.id, task: "describe", pid: "(codebook)",
        lines: sent.length, redactions,
        inTok: usage.inTok, outTok: usage.outTok, cachedTok: usage.cachedTok, writeTok: usage.writeTok,
          costUsd: +usage.costUsd.toFixed(5),
      });
      // Proposed, not written: each draft waits on its code in the Definitions
      // panel, which scales with the reading-size setting and shows the
      // excerpts each definition is answerable to. The counts are what was
      // KEPT, not what came back: a draft identical to the stored definition
      // proposes nothing and must not be counted as one.
      const r = useStore.getState().landDefDrafts(
        drafts.map((d) => ({ code: d.code, def: d.definition })), { id: model.id, name: model.name });
      const d = { waiting: r.waiting.length, same: r.same, rejected: r.rejected, unusable, cost: usage.costUsd };
      setDone(d);
      earcon.aiDone();
      announce(receiptLine(d));
    } catch (e) {
      // the request was dispatched, so the data left whether or not an answer
      // came back — the provenance log says so (see logAiIncomplete)
      useStore.getState().logAiIncomplete(e, { model: model.id, task: "describe", pid: "(codebook)", lines: sent.length, redactions });
      if ((e as Error).name === "AbortError") return;
      const msg = e instanceof AiError ? e.message : `Unexpected error: ${(e as Error).message}`;
      setErr(msg);
      earcon.error();
      announce(`Draft definitions failed: ${msg}`, { assertive: true });
    } finally {
      setBusy(false);
    }
  });

  return (
    <AiModal title="Draft definitions" busy={busy} onClose={onClose}>
      {done ? (
        <>
          <div className="ai-body nicescroll">
            <p className="about-lede">
              {done.waiting > 0
                ? <><b>{receiptLine(done)}</b> Nothing in your codebook changed yet: each one waits for
                  you to accept, edit or reject it.</>
                : receiptLine(done)}
            </p>
            {/* what was not kept, and why — only beside drafts that were, or the
                headline above has already said it */}
            {done.waiting > 0 && done.same > 0 && (
              <p className="about-lede">
                {done.same} draft{done.same === 1 ? "" : "s"} matched your current
                definition and {done.same === 1 ? "was" : "were"} not kept.
              </p>
            )}
            {done.waiting > 0 && done.rejected > 0 && (
              <p className="about-lede">
                {done.rejected} draft{done.rejected === 1 ? " was one" : "s were ones"} you had already
                rejected, and {done.rejected === 1 ? "was" : "were"} not brought back.
              </p>
            )}
            {done.waiting > 0 && done.unusable > 0 && (
              <p className="about-lede">
                {done.unusable} unusable answer{done.unusable === 1 ? "" : "s"} discarded.
              </p>
            )}
            <div className="imp-stats"><div>Cost: <b>${done.cost.toFixed(4)}</b> · logged to the AI log</div></div>
          </div>
          <div className="imp-actions">
            {/* no Review when there is nothing to review */}
            {done.waiting > 0 && (
              <button className="btn primary" onClick={() => {
                const st = useStore.getState();
                st.setUi({ assistPanel: "describe" });
                st.setActive("assist");
                onClose();
                // the first draft still waiting, or the panel's heading when a
                // Show filter hides them (the panel then says so)
                refocusSoon(".defDraft .nActs button", ".bSideHead");
              }}>Review in Assist → Definitions</button>
            )}
            <button className={"btn" + (done.waiting > 0 ? "" : " primary")} onClick={onClose}>Done</button>
          </div>
        </>
      ) : (
        <>
          <AiBody busy={busy}>
            <p className="about-lede">
              Drafts each definition from the excerpts you coded with it. Each draft waits in
              Assist → Definitions for you to accept, edit or reject; nothing in your codebook
              changes until you do.
            </p>
            {codes.length === 0 ? (
              <p className="about-lede" style={{ marginTop: 10 }}>
                Definitions are drafted from coded excerpts, and no code has an accepted
                segment yet. Code a bit first, then come back.
              </p>
            ) : (
              <>
                {/* what leaves, stated before the controls that change it. The consent
                    sentence itself is in the pinned footer (SendFooter). */}
                <p className="ai-sends">
                  <b>This sends {sent.length} code{sent.length === 1 ? "" : "s"} — names, current definitions,
                  and up to {DESC_EXEMPLARS} excerpts each.</b> A definition you already wrote is
                  replaced only if you accept its draft.
                </p>
                {dropped.length > 0 && (
                  <p className="descDropped">
                    {dropped.length === (initial?.length ?? 0)
                      ? <>None of the {dropped.length} code{dropped.length === 1 ? "" : "s"} you picked
                        {dropped.length === 1 ? " has" : " have"} coded excerpts yet — tick others below.</>
                      : <>{dropped.length} of the codes you picked {dropped.length === 1 ? "has" : "have"} no
                        coded excerpts yet and {dropped.length === 1 ? "is" : "are"} not listed: {dropped.join(", ")}.</>}
                  </p>
                )}
                <ModelPicker modelId={modelId} onPick={setModelId} disabled={busy} />
                <div className="ai-sec">Codes <span className="ai-sec-hint">tick the ones to draft a definition for</span></div>
                <CodePickBar sortBy={sortBy} onSort={setSortBy} disabled={busy} onPick={[
                  { label: "All", run: () => pick("all") },
                  { label: "Undefined", run: () => pick("undefined") },
                  { label: "Defined", run: () => pick("defined") },
                  { label: "None", run: () => pick("none") },
                ]} />
                <div className="cpickList" role="group" aria-label="Codes to draft definitions for">
                  {codes.map((c) => (
                    <CodePickRow key={c.name} code={c} color={codebook[c.name]?.color ?? ""}
                      on={on.has(c.name)} disabled={busy} onToggle={() => toggle(c.name)} />
                  ))}
                </div>
                <div className="ai-payload">
                  <div className="ai-payload-head">
                    <span className="eyebrow">Exactly what leaves your device</span>
                    <span className="ai-model">{model.id}</span>
                  </div>
                  <pre className="nicescroll">{preview}</pre>
                </div>
                <div className="ai-facts">
                  {/* the ticked codes, like every other number here — this read
                      the whole eligible set and contradicted the warning above */}
                  <span>codes <b>{sent.length}</b></span>
                  <span>excerpts <b>{exCount}</b></span>
                  <span>redacted <b>{redactions}</b></span>
                  <span>≈ <b>{inTok.toLocaleString()}</b> tokens</span>
                  <span>≈ <b>${estCost.toFixed(4)}</b></span>
                  <LangFact />
                </div>
                <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: sent.map((c) => c.name) }]} />
              </>
            )}
          </AiBody>

          {err && <div className="ai-err">{err}</div>}

          {codes.length === 0 ? (
            <div className="imp-actions"><button className="btn" onClick={onClose}>Close</button></div>
          ) : (
            <SendFooter busy={busy} requests={1} busyLabel="Drafting…" onSend={run}
              disabled={!enough} blockedLabel="Tick at least one code" stopRef={stopRef}
              onStop={() => { abort.current?.abort(); onClose(); }} />
          )}
        </>
      )}
    </AiModal>
  );
}

/** The receipt's headline, also what is announced: the four outcomes are four
    different sentences, because "the model returned no definitions" was said of
    a run whose every draft simply matched what you already had. */
function receiptLine(d: { waiting: number; same: number; rejected: number; unusable: number }): string {
  if (d.waiting > 0)
    return `${d.waiting} draft definition${d.waiting === 1 ? "" : "s"} waiting in Assist → Definitions.`;
  if (d.same + d.rejected > 0) {
    const why = d.rejected === 0 ? "matched the definition you already have"
      : d.same === 0 ? "was one you had already rejected"
      : "matched your current definition or one you had already rejected";
    return `Nothing to review: every draft ${why}. Nothing changed.`
      + (d.unusable ? ` ${d.unusable} unusable answer${d.unusable === 1 ? "" : "s"} discarded.` : "");
  }
  if (d.unusable > 0)
    return `None of the model's ${d.unusable} answer${d.unusable === 1 ? "" : "s"} could be used. Nothing changed.`;
  return "The model returned no definitions. Nothing changed.";
}
