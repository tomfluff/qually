// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A code's definition, shown and edited in place. Editing lives on the page
// rather than in a dialog for two reasons: a modal re-bases its own font size
// (see about.css) so it ignored the reading and sidebar text-size settings this
// app exists for, and the Codebook already shows the coding a definition
// describes — no need to reprint it in a box on top of it.
import { useCallback, useEffect, useRef, useState } from "react";
import { linesOf, useStore } from "../state/store";
import { segExcerpt } from "../contract/excerpt";
import { focusLost, refocusNeighbour, useDialogFocus } from "../useDialogFocus";
import { Icon } from "./Icon";
import { withSubs } from "../markup";
import { onProjectSwap } from "../sessionReset";

// Definitions being written, by code. The editor unmounts whenever its page does
// (another tab, another code picked), and typed text must not go with it: the
// line opens again with the draft in place. Save and Cancel end it.
const drafts = new Map<string, string>();
onProjectSwap(() => drafts.clear()); // the next project reuses code names
// A rename (or its undo) keeps the codebook entry under a new name: the draft goes
// with it. Runs before the views re-render, so the line reopens with its text.
useStore.subscribe((s, was) => {
  if (!drafts.size || s.codebook === was.codebook) return;
  for (const [code, text] of [...drafts]) {
    if (Object.hasOwn(s.codebook, code) || !Object.hasOwn(was.codebook, code)) continue;
    const to = Object.keys(s.codebook).find((c) => s.codebook[c] === was.codebook[code]);
    if (to) { drafts.delete(code); drafts.set(to, text); }
  }
});

// The right-click route needs a surface of its own — it fires from the code
// sidebar and the lane, where there is no definition on screen to edit in place.
// It is the SAME editor in a thin frame (no excerpts, no lede), sized by the
// reading text setting rather than the .about 1rem floor, so it scales like
// everything else. The menu's own form could only show three lines of a
// paragraph.
let openFn: ((code: string, returnTo?: HTMLElement | null) => void) | null = null;
// returnTo: where focus goes on close when the focused element will not survive
// (CodeMenu's item dies with the menu; its own opener, the row's ⋯, does not)
export function openDefine(code: string, returnTo?: HTMLElement | null) { openFn?.(code, returnTo); }

export function DefineHost() {
  const [code, setCode] = useState<string | null>(null);
  const fs = useStore((s) => s.ui.fontSize);
  const entry = useStore((s) => (code === null || !Object.hasOwn(s.codebook, code) ? undefined : s.codebook[code]));
  // Whatever was focused when the menu item was chosen — captured here rather
  // than left to the dialog, because by the time the dialog element attaches
  // the editor inside it has already taken focus, and the row that opened it is
  // no longer recoverable. Without this, closing dropped focus to <body> and
  // Tab restarted from the top of the page.
  const opener = useRef<HTMLElement | null>(null);
  const close = useCallback(() => {
    setCode(null);
    if (opener.current?.isConnected) opener.current.focus();
  }, []);
  // the only dialog in the app that lacked one: Tab used to walk straight out
  // of a dialog announced as modal
  const dialogRef = useDialogFocus();
  useEffect(() => {
    openFn = (c, returnTo) => { opener.current = returnTo ?? document.activeElement as HTMLElement | null; setCode(c); };
    return () => { openFn = null; };
  }, []);
  useEffect(() => {
    if (code === null) return;
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); drafts.delete(code); close(); } };
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  }, [code, close]);
  if (code === null || !entry) return null;
  return (
    <div className="about-backdrop" onMouseDown={close}>
      <div className="about defdlg" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="defdlg-title"
        style={{ fontSize: fs }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id="defdlg-title">
            <span className="swatch" style={{ background: entry.color }} /> {code}
          </h2>
          <DefBadge def={entry.def} ai={entry.defAi} />
          {/* every other dialog in the app carries one; Esc and Cancel also close */}
          <button className="btn iconbtn" onClick={close} title="Close (Esc)" aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <DefLine code={code} autoEdit onDone={close} />
      </div>
    </div>
  );
}

// Definition provenance, wherever a definition shows: AI = the text is untouched
// model output. Anything a person wrote or reshaped carries no badge: the two
// are not told apart (defAi is false for both), so "edited" was a guess.
function DefBadge({ def, ai }: { def: string; ai?: boolean }) {
  return def && ai
    ? <span className="defTag ai" title="Written by AI, not edited yet">AI</span>
    : null;
}

// A few of a code's excerpts, one per transcript first so a code used across
// sessions shows its breadth rather than three quotes from one participant.
function codeExcerpts(code: string, max = 3): { text: string; ref: string; speaker: string }[] {
  const { segments, transcripts, ui } = useStore.getState();
  const out: { text: string; ref: string; speaker: string }[] = [];
  const seenPid = new Set<string>();
  for (const pass of [true, false]) { // pass 1: unseen transcripts only; pass 2: fill up
    for (const s of segments) {
      if (out.length >= max) return out;
      if (s.code !== code || s.status !== "accepted" || !transcripts[s.pid]) continue;
      if (pass === seenPid.has(s.pid)) continue;
      const r = segExcerpt(s, linesOf(transcripts, ui.lang, s.pid));
      if (!r.excerpt || out.some((x) => x.text === r.excerpt)) continue;
      seenPid.add(s.pid);
      out.push({ text: r.excerpt, speaker: r.speaker,
        ref: `${s.pid}:${s.start}${s.end !== s.start ? `-${s.end}` : ""}` });
    }
  }
  return out;
}

// The definition editor, shared by the definition line and by an AI draft's
// "Edit, then accept" (the Definitions panel): one place where a definition is
// typed, so both have the same keys, the same growing box and the same buttons.
// onSave gets the trimmed text.
export function DefEditor({ initial, label, onSave, onCancel, onDraft, autoFocus = true, saveLabel = "Save", className = "" }: {
  initial: string; label: string; onSave: (text: string) => void; onCancel: () => void;
  onDraft?: (text: string) => void; autoFocus?: boolean; saveLabel?: string; className?: string;
}) {
  const [v, setV] = useState(initial);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // grow to the text: scrollHeight is the PADDING box, and these are border-box,
  // so the border has to be added back or the last line sits under the edge
  const fit = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  };
  useEffect(() => { fit(taRef.current); }, []);
  const save = () => onSave(v.trim());
  return (
    <div className={`defLine editing ${className}`}>
      <textarea ref={taRef} className="defEdit" rows={2} autoFocus={autoFocus} value={v}
        aria-label={label} placeholder="Marks moments where…"
        onChange={(e) => { setV(e.target.value); onDraft?.(e.target.value); fit(e.target); }}
        onKeyDown={(e) => {
          // Enter makes a new line here (definitions run to a paragraph), so
          // the commit key is Ctrl/Cmd+Enter — the buttons carry the rest
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
          else if (e.key === "Escape") { e.stopPropagation(); onCancel(); }
        }} />
      <div className="defBar">
        <button className="nBtn pri" onMouseDown={(e) => e.preventDefault()} onClick={save}>{saveLabel}</button>
        <button className="nBtn" onMouseDown={(e) => e.preventDefault()} onClick={onCancel}>Cancel</button>
        <span className="defHint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> {saveLabel.toLowerCase()} · <kbd>Esc</kbd> cancel</span>
      </div>
    </div>
  );
}

// The definition line: the text (or its absence) with its provenance badge,
// double-click to edit in place — the transcript's gesture. `excerpts` adds a
// disclosure with a few of the code's own quotes, for surfaces that don't
// already list them (the Assist panel; the Codebook prints them below).
export function DefLine({ code, excerpts = false, className = "", autoEdit = false, onDone, onEditing }: {
  code: string; excerpts?: boolean; className?: string;
  autoEdit?: boolean;        // open straight into the editor (the dialog route)
  onDone?: () => void;       // told when an edit finishes, either way
  // Told while an edit is OPEN. The unsaved text lives in this component's
  // state, so a list that can filter its rows has to know not to unmount this
  // one out from under it.
  onEditing?: (on: boolean) => void;
}) {
  const entry = useStore((s) => Object.hasOwn(s.codebook, code) ? s.codebook[code] : undefined);
  const setDef = useStore((s) => s.setDef);
  const [editing, setEditing] = useState(autoEdit || drafts.has(code));
  // reopened with its draft, not asked for: the caret stays where it is
  const [resumed, setResumed] = useState(editing && !autoEdit);
  const [open, setOpen] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const stop = () => { drafts.delete(code); setEditing(false); onEditing?.(false); onDone?.();
    // The editor goes, and focus fell to the page with it: after Escape or
    // Save the next Tab started from the top of the window. Back to the line
    // it opened from; when a filter takes the row as the edit ends (Show: no
    // definition yet, and you just wrote one), on to the next line, else the
    // panel's heading. The dialog route (onDone) hands focus back itself.
    const from = document.activeElement as HTMLElement | null;
    if (onDone || !from) return;
    requestAnimationFrame(() => { if (focusLost()) textRef.current?.focus(); });
    refocusNeighbour(from, ".defLine", ".defText", ".bSideHead");
  };

  // the row can still go away for reasons the list doesn't control (the code is
  // deleted or merged) — don't leave it pinned open forever
  useEffect(() => { if (editing) onEditing?.(true); return () => onEditing?.(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // below every hook: an early return above one makes the hook order depend on
  // whether the code still exists
  if (!entry) return null;

  const start = () => { setResumed(false); setEditing(true); onEditing?.(true); };
  const save = (t: string) => {
    // Saving the text UNCHANGED isn't authorship: it must not relabel an AI
    // definition as human-written, which would claim someone vouched for text
    // nobody touched.
    setDef(code, t, t === entry.def.trim() ? entry.defAi : false);
    stop();
  };

  if (editing) {
    // keyed by code: the dialog route re-seeds when it opens on a different code
    return <DefEditor key={code} initial={drafts.get(code) ?? entry.def} label={`Definition for ${code}`}
      autoFocus={!resumed} onDraft={(t) => { drafts.set(code, t); }}
      className={className} onSave={save} onCancel={stop} />;
  }

  const ex = excerpts && open ? codeExcerpts(code) : [];
  return (
    <div className={`defLine ${className}`}>
      {/* A real control, not a div with a double-click: double-click alone left
          the Definitions panel — the surface whose whole job is writing
          definitions — with no keyboard route in at all, and its rows carry no
          context menu to fall back on. Focusable also gives the affordance a
          visible ring instead of a hover title. */}
      <div ref={textRef} className={"defText" + (entry.def ? "" : " none")} onDoubleClick={start}
        tabIndex={0} role="button" aria-label={`Edit definition for ${code}`}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || e.key === "F2") { e.preventDefault(); start(); }
        }}
        title={entry.def ? "Double-click or press Enter to edit the definition" : undefined}>
        {entry.def || "No definition yet. Double-click to write one."}
        <DefBadge def={entry.def} ai={entry.defAi} />
      </div>
      {excerpts && (
        <button className="defMore" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide excerpts" : "Show excerpts"}
        </button>
      )}
      {ex.map((x) => (
        <div key={x.ref} className="defEx" style={{ borderLeftColor: entry.color }}>
          <div>{withSubs(x.text)}</div>
          {/* whose words these are, the way the Codebook already labels them: an
              excerpt the interviewer dominated is not the participant speaking */}
          <div className="defExRef"><span className="refspk">{x.speaker}</span>{x.ref}</div>
        </div>
      ))}
    </div>
  );
}
