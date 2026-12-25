// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Shared shell for the AI consent modals (scan / ground / merge / suggest). Each
// modal keeps its own eligible-set, payload, and run loop; this owns the chrome
// they all repeated: the backdrop, the focus-trapped dialog, and the head.
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { MODELS, modelOf, costOf } from "../ai/openai";
import { getKey, onKeyChange } from "../ai/key";
import { splitTerms } from "../ai/redact";
import { termsInPlain, travelSummary, type TravelField } from "../ai/travels";
import { announce, cancelAnnouncements } from "../announce";
import { progressLine } from "../ai/run";
import { CODEBOOK_TOKEN_CAP } from "../ai/pack";
import type { RunState } from "./useAiRun";
import { guarded } from "../runGuard";
import { useStore } from "../state/store";
import { useDialogFocus } from "../useDialogFocus";
import { Icon } from "./Icon";

export function AiModal({ title, busy, unsaved, onClose, children }: {
  title: ReactNode; busy: boolean; onClose: () => void; children: ReactNode;
  /** something here exists nowhere else yet: a stray click beside the dialog
      must not lose it. X and Escape still close, as they do everywhere. */
  unsaved?: boolean;
}) {
  // Focus opens on the heading, not the close X (see useDialogFocus): the title
  // is what a magnifier needs in view, and Tab goes on into the gate from there.
  const dialogRef = useDialogFocus({ initialFocus: "heading" });
  const titleId = useId();
  // No font-size of its own — it takes .about's 1rem floor. This used to override that
  // with ui.fontSize, the READING ramp (the transcript's 12–48px), which does not belong
  // to modal chrome: the consent gate rendered at up to 48px inside a fixed 680px box and
  // wrapped every lens label onto two lines. Scaling a dialog is browser zoom's job — it
  // grows the icons and padding too, which a font-size setting cannot. Two dialogs do
  // override, deliberately: DefineHost takes the reading ramp (a definition is content),
  // AddEventModal the panel ramp (a flow surface, like the code palette).
  // Every other dialog in the app closes on Escape; App's global handler bails
  // out on .about-backdrop, so these have to carry their own. Not while a run is
  // in flight — a stray Esc must not dismiss something being paid for.
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      // Settings opened from this gate ("Add your OpenAI key") sits on
      // top of it: its Escape closes Settings, not the gate underneath as well.
      if (e.key !== "Escape" || busy || document.querySelector(".set-modal")) return;
      e.stopPropagation(); onClose();
    };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  }, [busy, onClose]);
  return (
    <div className="about-backdrop" onMouseDown={() => !busy && !unsaved && onClose()}>
      {/* ai-check: a fixed-head / scrolling-body / pinned-footer layout so the
          consent buttons stay reachable no matter how tall the payload preview and
          any lens/speaker lists get (without it the footer clipped below 84vh). */}
      <div className="about imp ai-check" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id={titleId} tabIndex={-1}>{title}</h2>
          <button className="btn iconbtn" onClick={onClose} disabled={busy} title="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** What language this run is about to send, for the consent gate.
    Every payload builder resolves its lines through linesOf, so a study read in
    English sends English — and a gate that showed the count and the price but
    not THAT would be describing the wrong request. Renders nothing while the
    study is read in its source language, which is the case that needs no
    saying. The preview beside it already shows the text itself; this names it,
    because a reader who does not know the source language cannot tell from the
    preview alone which of the two they are looking at. */
export function LangFact() {
  const lang = useStore((s) => s.ui.lang);
  const transcripts = useStore((s) => s.transcripts);
  if (lang !== "en") return null;
  // "the English translation" alone would overstate a part-translated study:
  // its untranslated lines go out as spoken, and a gate is the one place that
  // may not round off what is actually leaving the machine.
  const gaps = Object.values(transcripts).some((t) => t.lines.some((l) => !l.en?.trim()));
  return (
    <span className="ai-lang">
      sending the <b>English</b> translation{gaps && ", untranslated lines as spoken"}
    </span>
  );
}

// The per-run model override, identical in every AI modal. The Settings default
// seeds it; this only changes the one run.
export function ModelPicker({ modelId, onPick, disabled }: {
  modelId: string; onPick: (id: string) => void; disabled?: boolean;
}) {
  return (
    <>
      <div className="ai-sec">Model for this run</div>
      <div className="ai-models">
        {MODELS.map((m) => (
          // aria-pressed, not the class alone: which model is selected was
          // carried by colour only, so a screen reader could not tell what the
          // run about to be approved would actually be sent to.
          // disabled while a run is in flight — the closure has already captured
          // its model, so a click here would change the price and the highlight
          // while the request goes on being answered by the other one.
          <button key={m.id} className={modelId === m.id ? "on" : ""}
            aria-pressed={modelId === m.id} disabled={disabled}
            title={`${m.blurb}. $${m.in} per million tokens sent, $${m.out} per million received.`}
            onClick={() => onPick(m.id)}>{m.name}</button>
        ))}
      </div>
    </>
  );
}

/** Whether an OpenAI key is set, kept current while a gate is open. */
export function useHasKey(): boolean {
  return useSyncExternalStore(onKeyChange, () => !!getKey(), () => false);
}

/** Opens Settings on its AI section, on top of whatever is open. */
export const openAiSettings = () =>
  window.dispatchEvent(new CustomEvent("qually:settings", { detail: "AI" }));

/** The synchronous one-run-at-a-time guard for a gate's run function. */
export function useRunGuard() {
  const live = useRef(false);
  return useCallback(<A extends unknown[]>(fn: (...a: A) => Promise<void> | void) => guarded(live, fn), []);
}

/** A gate's scrolling body. A fieldset so that `disabled` locks every control
    in it at once while a run is in flight — the model, the ticks, the briefs,
    the filters. Gates locked these one by one, and seven of thirteen missed the
    model picker: a click mid-run moved the highlight and the price while the
    request went on being answered by the model it was sent to. */
export function AiBody({ busy, children }: { busy: boolean; children: ReactNode }) {
  // the fieldset sits INSIDE the scrolling div: as the flex item itself it would
  // not shrink below its content, and the body ran out under the pinned footer
  return (
    <div className="ai-body nicescroll">
      <fieldset className="ai-lock" disabled={busy}>{children}</fieldset>
    </div>
  );
}

/** The one consent sentence, the same in every gate. */
export const CONSENT = "This goes to OpenAI. Check that your consent form and ethics approval allow sending participant data.";

/** The consent sentence, and with it the one thing a gate's "redacted 0" cannot
    say: with an empty list no name was looked for. */
function Consent({ className = "" }: { className?: string }) {
  const listed = useStore((s) => splitTerms(s.ai.redactTerms).length > 0);
  return (
    <p className={"ai-consent" + className}>
      {CONSENT}
      {!listed && <> <b>No names will be hidden:</b> your redaction list is empty. Add names in Settings → AI.</>}
    </p>
  );
}

/** Under every "Exactly what leaves your device": the preview shows the
    material, and the request also carries the task's instructions. */
/** A codebook run over its ceiling, said above a Send that is disabled for it
    (the words Summarize, Find sections and Contextualize use for theirs).
    `children`: why there is no smaller request, and the way out if there is one. */
export const tooMuch = (inTok: number) => inTok > CODEBOOK_TOKEN_CAP;
export const TooMuch = ({ inTok, children }: { inTok: number; children: ReactNode }) => tooMuch(inTok) && (
  <div className="ai-warn" role="alert">
    <b>This is too much to send in one request</b> (about {Math.round(inTok / 1000)}k
    tokens; the limit is {Math.round(CODEBOOK_TOKEN_CAP / 1000)}k). {children}
  </div>
);

export const AlsoSent = () => (
  <p className="ai-payload-more">The app's instructions to the AI are sent too. They contain no transcript text.</p>
);

/** What this run sends without redaction, and where else its material comes
    from. Warns, without blocking, when a redaction term hides in those fields. */
export function TravelsAsWritten({ fields, sources }: { fields: TravelField[]; sources?: ReactNode }) {
  const terms = useStore((s) => s.ai.redactTerms);
  // with an empty list the consent line already says nothing is hidden
  const summary = splitTerms(terms).length ? travelSummary(fields) : "";
  if (!summary && !sources) return null;
  const hits = termsInPlain(fields, terms);
  return (
    <div className="ai-travels">
      {summary && <p><b>Not redacted:</b> {summary}. The AI needs the exact wording.</p>}
      {sources && <p>{sources}</p>}
      {hits.length > 0 && (
        <p className="ai-travels-warn">
          <b>{hits.length === 1 ? "This name will be sent, not hidden:" : `These ${hits.length} names will be sent, not hidden:`}</b>{" "}
          {hits.map((h, i) => (
            <span key={`${h.what}|${h.value}|${h.term}`}>{i > 0 && "; "}“{h.term}” in the {h.what} “{h.value}”</span>
          ))}. Rename {hits.length === 1 ? "it" : "them"} first if that matters.
        </p>
      )}
    </div>
  );
}

/** Seconds since `since`, as "0:12", ticking once a second. Plain text, never
    in a live region: a clock read out every second drowns everything else. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return (
    <span className="ai-elapsed" title="Time since sending">
      <span className="sr-only">Elapsed </span>{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}

/** A run in flight, seen: a bar and a clock. Several requests fill the bar as
    they are answered; one request has nothing to count, so its bar is
    indeterminate — a stripe that moves by position, never by fading (quiet by
    colour, never by opacity), and stands still, striped, under reduced motion,
    where the clock alone says it is still going. Shared by every gate's footer
    and the map's AI requests. */
export function RunBar({ run, name }: { run: RunState; name: string }) {
  const n = run.statuses.length;
  const done = run.statuses.filter((s) => s === "done").length;
  return (
    <div className="ai-run">
      {/* no value at all for one request: value={0} would be a determinate empty bar */}
      <progress className="ai-bar" aria-label={name} {...(n > 1 ? { max: n, value: done } : {})} />
      {run.since && <Elapsed since={run.since} />}
    </div>
  );
}

/** The pinned footer every gate shares: the consent sentence, then Send and
    Cancel / Stop. With no key set, Send reads "Add your OpenAI key" and
    opens Settings → AI — the missing key used to surface only after Send. The
    same button element in both states, so closing Settings hands focus back to
    it and it is Send by then. */
export function SendFooter({ busy, requests, doing, onSend, onStop, disabled, blockedLabel, title, stopRef, hideSend, run, noun, label, replaces }: {
  busy: boolean; requests: number; onSend: () => void; onStop: () => void;
  /** what the run is doing, said in its state line ("Scanning"); the busy
      button itself reads "Running…" in every gate */
  doing: string;
  disabled?: boolean; blockedLabel?: string; title?: string; stopRef?: RefObject<HTMLButtonElement | null>; hideSend?: boolean;
  /** the run (useAiRun): its bar, its clock and its one state line, in the
      dialog, where focus is, instead of the app-wide live region that
      outlived the run. Such a gate ends in a receipt, which says "Stopped". */
  run?: RunState;
  /** what lands, for "3 marks so far" */
  noun?: [string, string];
  /** what request i covers ("P02"), from the run's spec */
  label?: (i: number) => string;
  /** undecided work this run's answer takes the place of, said before Send */
  replaces?: ReactNode;
}) {
  const hasKey = useHasKey();
  // Send disables itself (and the fieldset locks the body) the instant it is
  // pressed, so focus would fall to <body>, outside the dialog's Tab trap,
  // for the whole run. Stop is what replaced it; Stop gets it.
  const own = useRef<HTMLButtonElement>(null);
  const stop = stopRef ?? own;
  useEffect(() => { if (busy) stop.current?.focus(); }, [busy, stop]);
  // Stop aborts and closes the gate. Its progress line ("Suggesting codes…")
  // stayed in the live region after the dialog was gone: drop it, and say
  // what happened instead. Here, not on unmount — a gate that closes itself
  // on success (Ask) is not stopped.
  const stopNow = () => {
    if (busy && run === undefined) { cancelAnnouncements(); announce("Stopped. Nothing more is sent."); }
    onStop();
  };
  const status = run && progressLine(run.statuses, run.tally.landed, noun ?? ["result", "results"],
    { doing, sentAt: run.sentAt, label });
  const send = `Send ${requests} request${requests === 1 ? "" : "s"} to OpenAI`;
  return (
    <>
      {!hideSend && replaces && <p className="ai-consent">{replaces}</p>}
      {!hideSend && <Consent />}
      {/* right above Stop, where focus is during a run */}
      {busy && run && <RunBar run={run} name={doing} />}
      {/* always mounted, so the first line is spoken: a live region that
          appears with its text in it is often not */}
      {run && <p className="ai-status" role="status">{busy ? status : ""}</p>}
      <div className="imp-actions">
        {!hideSend && (
          <button className="btn primary" disabled={busy || (hasKey && disabled)}
            title={hasKey ? title : "Settings → AI"}
            onClick={hasKey ? onSend : openAiSettings}>
            {busy ? "Running…" : !hasKey ? "Add your OpenAI key" : disabled && blockedLabel ? blockedLabel : send}
          </button>
        )}
        <button ref={stop} className="btn" onClick={stopNow}>
          {busy ? "Stop" : "Cancel"}
        </button>
      </div>
    </>
  );
}

/** The map's one-line confirms: the same truths as a gate's footer, in the
    compact form a popover over the map can carry — what goes plain, the one
    consent sentence, and a Send that asks for the key first. */
/** The map shortcuts' gate (wave 5): the full gate's essentials, compact
    enough to leave the map it is about in view. What is sent and where, the
    redaction count, the price, this run's model, the exact payload, what
    travels unredacted, what Send will change, and the one consent sentence. */
export function MapAiGate({ textId, title, sends, inTok, outTok, redactions, payload, names, outcome, busy, onSend, onCancel }: {
  textId: string; title: string; sends: ReactNode; inTok: number; outTok: number; redactions: number;
  /** the redacted request, built only when the preview is opened */
  payload: () => string; names: string[];
  /** what Send changes, in one line */
  outcome: string;
  /** another map shortcut is running: one at a time */
  busy: boolean;
  onSend: (model: string) => void; onCancel: () => void;
}) {
  const [model, setModel] = useState(() => useStore.getState().ai.model);
  const [shown, setShown] = useState(false);
  const hasKey = useHasKey();
  // focus starts on the title, like a full gate's heading: on Send, a raised
  // text size opened the gate scrolled past what it sends and what it costs
  const titleRef = useRef<HTMLElement>(null);
  useEffect(() => { titleRef.current?.focus(); }, []);
  const cost = costOf(modelOf(model), inTok, outTok);
  return (
    <>
      <div className="mapAiConfirmText">
        <b className="mapAiTitle" ref={titleRef} tabIndex={-1}>{title} (AI)</b>
        <p id={textId}>
          Sends {sends} to <b>OpenAI</b>. <b>{redactions}</b> name{redactions === 1 ? "" : "s"} replaced.
          About <b title="How OpenAI measures text for billing">{inTok.toLocaleString()} tokens</b>, about <b>${cost.toFixed(4)}</b>.
        </p>
        <ModelPicker modelId={model} onPick={setModel} disabled={busy} />
        <details className="mapAiPayload" onToggle={(e) => setShown(e.currentTarget.open)}>
          <summary>Exactly what will be sent</summary>
          {shown && <><pre className="nicescroll">{payload()}</pre><AlsoSent /></>}
        </details>
        <TravelsAsWritten fields={[{ what: "code name", plural: "code names", values: names }]} />
        <p className="mapAiOutcome">{outcome}</p>
        <TooMuch inTok={inTok}>It is read at once, so there is no window to fall back to.</TooMuch>
        <Consent className=" mapAiConsent" />
      </div>
      <div className="mapCardActions">
        {/* the same element with or without a key, so closing Settings hands
            focus back to it and it is Send by then */}
        <button className="btn primary" disabled={busy || (hasKey && tooMuch(inTok))}
          onClick={hasKey ? () => onSend(model) : openAiSettings}>
          {busy ? "Wait: another request is running" : hasKey ? "Send to OpenAI" : "Add your OpenAI key"}
        </button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </>
  );
}
