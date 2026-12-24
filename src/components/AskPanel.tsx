// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Assist -> Ask: put a question to your own coded material and get back points,
// each carrying the refs it rests on. Every ref is clickable and lands on the
// excerpt or event it names.
//
// It is deliberately NOT a chat. Multi-turn would mean a conversation history in
// every payload — growing cost, and a consent gate that can no longer show you
// one payload and have that be the whole truth. A question is one request; a
// follow-up is another question over the same material.
import { useState } from "react";
import { useStore, type Answer } from "../state/store";
import { refTarget } from "../askCorpus";
import { announce } from "../announce";
import { refocusNeighbour } from "../useDialogFocus";

import { Icon } from "./Icon";

// The scope controls' own membership gesture: a row is IN or OUT, so a click
// toggles it rather than focusing it the way the Definitions rows do. Same row
// visuals, so the panels still look like one another.
export function ScopeGroup({ title, items, on, onToggle, onAll, disabled, unit = "" }: {
  title: string;
  items: { id: string; label: string; n?: number; color?: string }[];
  unit?: string;               // what the row's count counts, for the label
  on: Set<string>;
  onToggle: (id: string) => void;
  onAll: (all: boolean) => void;
  disabled?: boolean;
}) {
  if (!items.length) return null;
  const every = items.every((i) => on.has(i.id));
  return (
    // the heading names the group for a screen reader too, so its rows and its
    // all/none button aren't announced adrift of what they scope
    <div className={"askGroup" + (disabled ? " off" : "")} role="group" aria-label={title}>
      <div className="nGrp askGrpHead">
        <span>{title}</span>
        <button className="defClear" disabled={disabled}
          aria-label={`${every ? "Clear" : "Select"} all ${title.toLowerCase()}`}
          onClick={() => onAll(!every)}>{every ? "none" : "all"}</button>
      </div>
      {items.map((i) => (
        <div key={i.id} className={"nLens" + (on.has(i.id) ? " sel" : "")}
          tabIndex={disabled ? -1 : 0} role="checkbox" aria-checked={on.has(i.id)}
          aria-disabled={disabled || undefined}
          aria-label={`${i.label}${i.n === undefined ? "" : `, ${i.n} ${unit}`}`}
          onClick={() => !disabled && onToggle(i.id)}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(i.id); }
          }}>
          <span className="askTick" aria-hidden="true">
            {on.has(i.id) ? <Icon name="check" size={13} /> : null}
          </span>
          {i.color && <span className="nDot" style={{ background: i.color }} />}
          <span className="nName">{i.label}</span>
          {i.n !== undefined && <span className="cnt" aria-hidden="true">{i.n}</span>}
        </div>
      ))}
    </div>
  );
}

// The answers, newest first — the record of what you asked and what it rested on.
export function AskList({ answers, question, setQuestion, onAsk, canAsk, why }: {
  answers: Answer[];
  question: string;
  setQuestion: (v: string) => void;
  onAsk: () => void;
  canAsk: boolean;
  why: string;                 // why the button is off, when it is
}) {
  const jumpTo = useStore((s) => s.jumpTo);
  const del = useStore((s) => s.deleteAnswer);
  return (
    <>
      <div className="askBox">
        <label className="askLabel" htmlFor="askq">Ask your coded material</label>
        <textarea id="askq" className="askInput" rows={2} value={question}
          placeholder="What did people say about losing the axis labels?"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            // Enter makes a new line (a question runs to a sentence or two), so
            // the send key is Ctrl/Cmd+Enter — the same commit key the definition
            // editor uses
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canAsk) { e.preventDefault(); onAsk(); }
          }} />
        <div className="askBar">
          <button className="btn primary" onClick={onAsk} disabled={!canAsk} title={canAsk ? undefined : why}>
            <Icon name="sparkle" size={14} /> Ask
          </button>
          <span className="askHint">
            {canAsk ? <><kbd>Ctrl</kbd>+<kbd>Enter</kbd> · you approve the payload before it sends</> : why}
          </span>
        </div>
      </div>

      {answers.length === 0 ? (
        <div className="empty">
          No questions yet. Answers come from your coded excerpts and events, not the full
          transcripts, and every point carries the refs it rests on.
        </div>
      ) : (
        <div className="mList">
          {answers.map((a) => (
            <div key={a.aid} className="askAns">
              <div className="askQ">
                {/* focusable from code only: "Read the answer" on Ask's receipt lands
                    here, on the question, not on Delete beside it */}
                <span className="askQText" tabIndex={-1}>{a.question}</span>
                <DeleteAnswer onConfirm={(from) => {
                  // the card unmounts under the keyboard: move on to the next
                  // answer (or the one before, or the panel heading), and say so
                  refocusNeighbour(from, ".askAns", "button", ".bSideHead");
                  del(a.aid);
                  announce("Answer deleted");
                }} />
              </div>
              {a.points.map((p, i) => (
                <div key={i} className="askPoint">
                  <div className="askPointText">{p.text}</div>
                  <div className="askRefs">
                    {p.refs.map((r) => {
                      const w = refTarget(useStore.getState(), r);
                      return (
                        <button key={r} className="askRef" disabled={!w}
                          title={w ? `Open ${r}` : "No longer in the project"}
                          onClick={() => w && jumpTo(w.pid, w.line)}>{r}</button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {!a.points.length && !a.unsupported.length && (
                <div className="askPoint"><div className="askPointText">Nothing in the material in scope answers this.</div></div>
              )}
              {a.unsupported.length > 0 && (
                <div className="askUnsup">
                  {/* named, not hidden: a claim the material could not carry is
                      the most important thing on the card */}
                  <div className="askUnsupHead">Not supported by the material in scope</div>
                  {a.unsupported.map((u, i) => <div key={i} className="askUnsupLine">{u}</div>)}
                </div>
              )}
              <div className="askMeta">
                {a.scope.pids.length} transcript{a.scope.pids.length === 1 ? "" : "s"}
                {a.scope.excerpts && <> · {a.scope.codes.length} code{a.scope.codes.length === 1 ? "" : "s"}</>}
                {a.scope.events && <> · {a.nEvents === undefined ? "with events"
                  : `${a.nEvents} event${a.nEvents === 1 ? "" : "s"}`}</>}
                {" · "}{a.model} · ${a.costUsd.toFixed(4)}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// An answer cost an API call and is a study artifact, so it does not go on one
// stray click — but it is also not worth a dialog. Two clicks, in place.
function DeleteAnswer({ onConfirm }: { onConfirm: (from: HTMLElement) => void }) {
  const [armed, setArmed] = useState(false);
  if (!armed) return <button className="nBtn" title="Delete this answer" onClick={() => setArmed(true)}>Delete</button>;
  return (
    <span className="askDel">
      <button className="nBtn danger" autoFocus onClick={(e) => onConfirm(e.currentTarget)}>Delete for good</button>
      <button className="nBtn" onClick={() => setArmed(false)}>Keep</button>
    </span>
  );
}
