// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The run half of an AI gate, shared. Every modal carried its own copy of this
// loop — AbortController, progress counters, a catch that logs the one request
// in flight — and each copy ended differently: Stop closed the dialog in
// silence, a failure landed in one of three places, a run that landed nothing
// read as "nothing found" whatever the reason. This owns the plan of requests,
// each request's state, the re-entry guard, the project hold, and how the run
// ended; the gate supplies what one request does, and renders RunReceipt.
import { useCallback, useEffect, useRef, useState } from "react";
import { AiError, holdAi, type Usage } from "../ai/openai";
import { getKey } from "../ai/key";
import { clearInflight, markInflight, pageGoing, type InflightCall } from "../ai/inflight";
import { addTally, costUnknown, emptyTally, retryPlan, type ReqStatus, type RunEnd, type RunTally } from "../ai/run";
import { earcon } from "../earcons";
import { useStore } from "../state/store";
import { activeKey, saveNow, saving } from "../state/persistence";

// The key the request now leaving was approved under. Set only while a
// request's send() runs its synchronous start, where every gate reads it:
// the runner's check and the request then use one read, so a key replaced
// in another tab between them cannot carry participant data elsewhere.
let dispatching = "";
export const runKey = () => dispatching;

// A mark goes only once its row is on disk, which a tab that stopped saving
// (another tab saved this project) never gets it to.
const clearOnceSaved = (mark: string) => {
  saveNow().then(() => { if (saving()) clearInflight(mark); }, () => { /* the next open logs it */ });
};

export interface RunSpec {
  /** how many requests the approved plan sends */
  requests: number;
  /** the approved inputs, as a string: Try again needs them unchanged. A
      function, so a corpus-sized string is built at Send and on the
      receipt, not on every keystroke in the gate. */
  fingerprint: () => string;
  /** what request i covers, when a number alone says little ("P02") */
  label?: (i: number) => string;
  /** each attempt, after the re-entry guard and before the first request:
      "start" for Send, "retry" for Try again (an undo flag, a code to make) */
  onAttempt?: (kind: "start" | "retry") => void;
  /** request i as the AI log records it (the run id is added here) */
  call: (i: number) => Omit<InflightCall, "runId">;
  /** Send request i and land what it returned; say what landed. Check
      `signal` before landing anything, and if it is aborted return the usage
      with nothing landed: the answer is logged with its cost, and ignored. */
  send: (i: number, ctx: { signal: AbortSignal; runId: string }) =>
    Promise<{ got: Partial<Omit<RunTally, "costUsd">>; usage: Usage }>;
}

export interface RunState {
  phase: "idle" | "running" | "ended";
  runId: string;
  statuses: ReqStatus[];
  // A receipt describes the approved windows even if an edit has repacked them.
  labels?: string[];
  byPid?: Map<string, number>;
  tally: RunTally;
  end: RunEnd | null;
  fingerprint: string;
  /** requests of earlier attempts that left the device and never reported a
      cost: Try again clears their state, and the total still leaves them out */
  uncosted?: number;
  /** when the run started, for "from the run at 01:31" */
  at: string;
  /** when this attempt (Send or Try again) started, for the gate's clock */
  since?: string;
  /** when the request in flight left the device, for "Sent to OpenAI at 14:02" */
  sentAt?: string;
}

const IDLE: RunState = { phase: "idle", runId: "", statuses: [], tally: emptyTally(), end: null, fingerprint: "", at: "" };

export function useAiRun() {
  const [state, setState] = useState<RunState>(IDLE);
  const live = useRef(false);               // the synchronous re-entry guard
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  // The key the run was approved under. Every gate reads getKey() as a request
  // leaves; another tab replacing the remembered key mid-run would otherwise
  // send the rest of the transcripts to a different account, unasked.
  const bound = useRef("");
  useEffect(() => {
    alive.current = true; // StrictMode mounts twice: the second mount is alive
    return () => { alive.current = false; abort.current?.abort(); };
  }, []);

  const loop = useCallback(async (spec: RunSpec, base: RunState, which: number[]) => {
    const statuses = [...base.statuses];
    let tally = base.tally;
    const byPid = new Map(base.byPid);
    const ctl = new AbortController();
    abort.current = ctl;
    // the whole run holds the project, not each request: an answer lands in
    // whichever project is open when it arrives (src/state/projects.ts)
    const release = holdAi();
    const put = (patch: Partial<RunState>) => { if (alive.current) setState((s) => ({ ...s, ...patch })); };
    put({ ...base, phase: "running", statuses: [...statuses], end: null, since: new Date().toISOString() });
    earcon.aiStart();
    let i = -1;
    let mark = "";
    let billed = false; // the request that ended the run came back with its cost
    try {
      for (const k of which) {
        // Stop between requests: nothing more is sent, and the next one never left
        if (ctl.signal.aborted) throw Object.assign(new Error("stopped"), { name: "AbortError" });
        i = k;
        if (bound.current && getKey() !== bound.current) throw Object.assign(new AiError(
          "Your OpenAI key changed, so the run stopped. Send again to use the new key."), { notSent: true });
        statuses[k] = "inflight";
        put({ statuses: [...statuses], sentAt: new Date().toISOString() });
        const call = { ...spec.call(k), runId: base.runId };
        mark = markInflight(activeKey(), call);
        dispatching = bound.current || getKey();
        const sent = spec.send(k, { signal: ctl.signal, runId: base.runId });
        dispatching = "";
        const { got, usage } = await sent;
        useStore.getState().logAiCall({
          at: new Date().toISOString(), ...call,
          inTok: usage.inTok, outTok: usage.outTok, cachedTok: usage.cachedTok, writeTok: usage.writeTok,
          costUsd: +usage.costUsd.toFixed(5),
          // an answer that came back as Stop was pressed: the request was
          // stopped, so the run readout must not read it as finished
          ...(ctl.signal.aborted ? { outcome: "aborted" as const } : {}),
        });
        clearOnceSaved(mark); mark = "";
        if (ctl.signal.aborted) {
          // The answer came back as Stop was pressed. It is logged with what it
          // cost (above), and ignored: send() landed nothing. The request stays
          // "in flight" for the receipt, which says exactly that.
          tally = addTally(tally, { costUsd: usage.costUsd });
          billed = true;
          i = -1;
          throw Object.assign(new Error("stopped"), { name: "AbortError" });
        }
        statuses[k] = "done";
        tally = addTally(tally, { ...got, costUsd: usage.costUsd });
        i = -1;
        const pid = base.labels?.[k];
        if (pid) byPid.set(pid, (byPid.get(pid) ?? 0) + (got.landed ?? 0));
        put({ statuses: [...statuses], tally, byPid: new Map(byPid) });
      }
      earcon.aiDone();
      put({ phase: "ended", end: { kind: "done" }, statuses: [...statuses], tally });
    } catch (e) {
      // a request that failed before it was dispatched (no key) never left
      const at = i;
      if ((e as { notSent?: boolean })?.notSent && i >= 0) { statuses[i] = "never"; i = -1; }
      // Only the request in flight: the earlier ones logged themselves, and
      // the later ones never left. It was dispatched, so the data left
      // whether or not an answer came back (logAiIncomplete).
      // (Not while the page is being left: the next open logs it, from its mark.)
      const leaving = !!mark && pageGoing();
      if (i >= 0 && !leaving) useStore.getState().logAiIncomplete(e, { ...spec.call(i), runId: base.runId });
      if (mark && !leaving) clearOnceSaved(mark);
      if (e instanceof AiError && e.usage) { tally = addTally(tally, { costUsd: e.usage.costUsd }); billed = true; }
      const stopped = (e as Error)?.name === "AbortError";
      if (!stopped) earcon.error();
      put({
        phase: "ended", statuses: [...statuses], tally,
        end: stopped ? { kind: "stopped", billed } : {
          kind: "failed", at, billed,
          // an AiError is already worded for the researcher; anything else is not
          error: e instanceof AiError ? e.message : `Something went wrong: ${e instanceof Error ? e.message : String(e)}. Try again.`,
        },
      });
    } finally {
      release();
      live.current = false;
    }
  }, []);

  /** Start a fresh run of the approved plan. Ignored while one is running. */
  const start = useCallback((spec: RunSpec) => {
    if (live.current) return;
    live.current = true;
    const base: RunState = {
      phase: "running", runId: `run_${crypto.randomUUID()}`, at: new Date().toISOString(),
      statuses: Array<ReqStatus>(spec.requests).fill("never"), tally: emptyTally(), end: null,
      fingerprint: spec.fingerprint(),
      labels: spec.label && Array.from({ length: spec.requests }, (_, i) => spec.label!(i)),
    };
    bound.current = getKey();
    spec.onAttempt?.("start");
    void loop(spec, base, base.statuses.map((_, k) => k));
  }, [loop]);

  /** Which requests Try again would send, or null when the inputs changed. */
  // Try again is the approval it was given, under the key it was given with;
  // a run that never had one (it failed for want of it) takes the one added since
  const keyMoved = () => !!bound.current && getKey() !== bound.current;
  const retryable = (spec: RunSpec) =>
    state.phase === "ended" && state.end?.kind !== "done" && !keyMoved()
      ? retryPlan(state.statuses, state.fingerprint, spec.fingerprint()) : null;

  /** Resend what never completed, under the same run. */
  const retry = useCallback((spec: RunSpec) => {
    if (live.current) return;
    const which = retryPlan(state.statuses, state.fingerprint, spec.fingerprint());
    if (!which) return;
    live.current = true;
    bound.current ||= getKey();
    const statuses = state.statuses.map((s) => (s === "done" ? s : "never" as const));
    spec.onAttempt?.("retry");
    const uncosted = (state.uncosted ?? 0) + +costUnknown(state.statuses, state.end);
    void loop(spec, { ...state, statuses, uncosted }, which);
  }, [loop, state]);

  const stop = useCallback(() => abort.current?.abort(), []);
  const reset = useCallback(() => { if (!live.current) setState(IDLE); }, []);

  // back to the gate for a fresh approval: its heading takes focus, as on open
  const back = useCallback((e: { currentTarget: HTMLElement }) => {
    const dialog = e.currentTarget.closest("[role=dialog]");
    reset();
    requestAnimationFrame(() => dialog?.querySelector<HTMLElement>("h2")?.focus());
  }, [reset]);

  /** What every gate's RunReceipt takes from the run: its state, Try again
      (when the approved inputs are unchanged) and the way back to the gate. */
  const { labels, byPid } = state;
  const label = labels && ((i: number) => labels[i]);
  const receipt = (spec: RunSpec) => {
    const which = retryable(spec);
    return {
      state, onBack: back, label,
      retry: which && { which, onRetry: () => retry(spec) },
    };
  };

  const where = byPid && [...byPid].map(([p, n]) => byPid.size === 1 ? p : `${p} (${n})`).join(", ");
  return { state, label, where, start, retry, retryable, stop, reset, receipt, busy: state.phase === "running" };
}
