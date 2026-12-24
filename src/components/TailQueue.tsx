// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Codes with few excerpts, read one code at a time.
//
// Half a first-cycle codebook usually rests on a single excerpt, and the only
// way to know what those codes are is to read them. So this is a reading
// queue, not a cleanup wizard: one code per screen, its excerpts at full size,
// and four ways out. It never shows a list, because a list is what you
// accept-all your way through.
//
// The default is KEEP, and it is the fastest key. A thin code is not a fault —
// it is often the most interesting thing in the study, and the queue exists to
// make sure you saw it, not to talk you out of it.
//
// Three ways out, each of which does something. A fourth — "code more of this"
// — recorded an intention and changed nothing, and nobody could say how it
// differed from Keep, which is the test a verdict has to pass in a queue you
// work at speed.
//
// What you decided is remembered in the ledger, which is also what keeps a
// second pass from asking again.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { linesOf, useStore, liveCodes, type Decision, type Segment } from "../state/store";
import { codeStats } from "../codeStats";
import { CodeCombobox } from "./CodeCombobox";
import { segExcerpt } from "../contract/excerpt";
import { norm } from "../contract/segments";
import { scoreSimilar } from "../similar";
import { announce } from "../announce";
import { earcon } from "../earcons";
import { preselectBrowse } from "./BrowseView";
import { withSubs } from "../markup";

/** how thin is thin — the researcher's call, not the tool's */
// The rail is narrow and this ramp scales with the text setting, so the
// buttons carry the number and the label above them carries the noun.
const TAIL_LIMITS = [
  { id: 1, label: "1", said: "One excerpt" },
  { id: 2, label: "2", said: "Two or fewer" },
  { id: 3, label: "3", said: "Three or fewer" },
] as const;
export type TailLimit = (typeof TAIL_LIMITS)[number]["id"];
export type TailScope = "all" | "parked";

/** the verdict each code currently carries, if any — the last one that still
    stands. The ledger is the memory. Keyed by norm(), and carried along by a
    rename: the case sweep in Settings renames codes with no ledger row, and a
    code you kept is not a new question because you fixed its name. Ask through
    norm(). */
export function lastVerdicts(ledger: Decision[]): Map<string, { kind: Decision["kind"]; at: number }> {
  const out = new Map<string, { kind: Decision["kind"]; at: number }>();
  ledger.forEach((d, at) => {
    if (d.undone) return;
    const codes = d.codes.map(norm);
    // A Keep that brought the code back is two rows, and undo strikes only the
    // first: with the code set aside again, the Keep after it does not stand
    const was = ledger[at - 1];
    if (d.kind === "keep" && was?.undone && was.kind === "unpark" && norm(was.codes[0]) === codes[0]) return;
    // verdicts about a code that goes on existing: dealt with, do not re-ask.
    // "remove" belongs here — rejecting a code's excerpts leaves the code in
    // the book with none, which is exactly the shape the queue is looking for,
    // and asking about the code you just withdrew is the definition of nagging.
    if (["keep", "define", "park", "remove"].includes(d.kind)) codes.forEach((c) => out.set(c, { kind: d.kind, at }));
    else if (d.kind === "rename") {
      const [now, before] = codes;
      const v = out.get(before);
      if (v && now !== before) { out.delete(before); out.set(now, v); }
    }
    // Bringing a code back is the un-verdict: it leaves the card open again.
    // A merge marks NOBODY as read. The name folded away is out of the book,
    // and the survivor just had someone else's excerpts poured into it — if it
    // is still thin after that, it is thin with evidence nobody has read, which
    // is exactly what this queue is for. A deleted name sheds its verdict for
    // the other reason: it is gone, and a code someone types later with the
    // same name is a new code that deserves its turn.
    else if (d.kind === "unpark" || d.kind === "merge" || d.kind === "delete") codes.forEach((c) => out.delete(c));
  });
  return out;
}

/** codes this queue has already had a verdict on */
export const triaged = (ledger: Decision[]): Set<string> => new Set(lastVerdicts(ledger).keys());

/** every thin code, decided or not — the thing you walk back and forth through */
export function tailSequence(
  codebook: Record<string, { def: string; parked?: boolean }>,
  stats: Record<string, { segs: number; pids: number }>,
  limit: TailLimit,
  scope: TailScope = "all",
): string[] {
  // parked codes stay IN the sequence: setting one aside is a verdict you must
  // be able to walk back to and change, and it is the only surface that offers
  // the way back short of hunting for it in the Codebook.
  // "parked" scope is the shelf of codes you put down, read one at a time —
  // which is how you decide whether to bring one back. The thin-size limit does
  // NOT apply there: a code was set aside by a decision, not by its size, and a
  // shelf that silently hid the five-excerpt codes would answer "which of these
  // should come back" with a subset while claiming to show the shelf.
  return Object.keys(codebook)
    .filter((c) => (scope === "parked" ? !!codebook[c]?.parked : (stats[c]?.segs ?? 0) <= limit))
    .sort((a, b) => (stats[a]?.segs ?? 0) - (stats[b]?.segs ?? 0) || a.localeCompare(b));
}

/** Which card the queue sits on. The cursor is held as a CODE, not a position:
    a fold, a park on the shelf or a fold's new excerpt count rebuilds the
    sequence, and an index remembered from the old one then pointed past the
    card it meant, so an unread card was skipped. null, or a code that has
    left the sequence, follows the work: the first card with no verdict yet. */
export function cardAt(seq: string[], cursor: string | null, decided: (c: string) => boolean): number {
  const i = cursor === null ? -1 : seq.indexOf(cursor);
  if (i !== -1) return i;
  const open = seq.findIndex((c) => !decided(c));
  return open === -1 ? Math.max(0, seq.length - 1) : open;
}

export function tailQueue(
  codebook: Record<string, { def: string; parked?: boolean }>,
  stats: Record<string, { segs: number; pids: number }>,
  ledger: Decision[],
  limit: TailLimit,
): string[] {
  const done = triaged(ledger);
  const thin = liveCodes(codebook as never)
    .filter((c) => (stats[c]?.segs ?? 0) <= limit && !done.has(norm(c)));
  // thinnest first, so the queue front-loads the codes with least to read
  return thin.sort((a, b) => (stats[a]?.segs ?? 0) - (stats[b]?.segs ?? 0) || a.localeCompare(b));
}

export function TailSide({ limit, setLimit }: { limit: TailLimit; setLimit: (n: TailLimit) => void }) {
  const codebook = useStore((s) => s.codebook);
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const ledger = useStore((s) => s.ledger);
  const stats = useMemo(() => codeStats(segments, transcripts), [segments, transcripts]);
  const scope = useStore((st) => st.ui.tailScope);
  const setUi = useStore((st) => st.setUi);
  const seq = useMemo(() => tailSequence(codebook, stats, limit, scope), [codebook, stats, limit, scope]);
  const verdicts = useMemo(() => lastVerdicts(ledger), [ledger]);
  const thin = seq.length;
  const done = seq.filter((c) => verdicts.has(norm(c))).length;
  return (
    <>
      {/* Scope leads, and the size filter follows it — never the other way. The
          scope control is always here; the limit only applies to "all thin", so
          putting the limit first made these buttons jump down the panel every
          time the scope changed, moving the control under the cursor. */}
      {/* the shelf, on its own: "which of the codes I put down should come back"
          is a different sitting from "which thin codes need a verdict", and it
          was previously only answerable by scrolling the Codebook */}
      <div className="aByLabel" id="tailScopeLabel">Look at</div>
      {/* named by what they show (speech input says the visible words); the
          longer wording is the description */}
      <div className="segmented" role="group" aria-labelledby="tailScopeLabel">
        {([["all", "All of them", "Every code with few excerpts"],
           ["parked", "Set aside", "Only the codes you set aside"]] as const).map(([id, label, said]) => (
          <button key={id} className={"seg" + (scope === id ? " on" : "")}
            aria-pressed={scope === id} title={said}
            onClick={() => setUi({ tailScope: id })}>{label}</button>
        ))}
      </div>
      {scope !== "parked" && <>
        <div className="aByLabel" id="tailLimitLabel">“Few” means, at most, this many excerpts</div>
        <div className="segmented" role="group" aria-labelledby="tailLimitLabel">
          {TAIL_LIMITS.map((t) => (
            <button key={t.id} className={"seg" + (limit === t.id ? " on" : "")}
              aria-pressed={limit === t.id} title={t.said}
              onClick={() => setLimit(t.id)}>{t.label}</button>
          ))}
        </div>
      </>}
      <div className="tqProgress">
        <div className="tqBar"><span style={{ width: `${thin ? (done / thin) * 100 : 0}%` }} /></div>
        <p className="dvNote">
          {thin === 0
            ? (scope === "parked" ? "Nothing is set aside." : "No code has this few excerpts.")
            : `${done} of ${thin} decided. ${thin - done} still open.`}
        </p>
      </div>
      <p className="dvNote">
        A code resting on one excerpt is not a fault — this just makes sure you have seen each one.
      </p>
    </>
  );
}

export function TailQueue({ limit }: { limit: TailLimit }) {
  const codebook = useStore((s) => s.codebook);
  const segments = useStore((s) => s.segments);
  const transcripts = useStore((s) => s.transcripts);
  const ledger = useStore((s) => s.ledger);
  const stats = useMemo(() => codeStats(segments, transcripts), [segments, transcripts]);
  // Triage, not a conveyor: the sequence holds every thin code, decided or
  // not, and you move through it in both directions. A card you have already
  // decided shows its verdict and lets you change it — which is what "I
  // pressed a key before I understood what it did" actually needs.
  const scope = useStore((st) => st.ui.tailScope);
  const seq = useMemo(() => tailSequence(codebook, stats, limit, scope), [codebook, stats, limit, scope]);
  const verdicts = useMemo(() => lastVerdicts(ledger), [ledger]);
  const [folding, setFolding] = useState(false);
  // A fold changes data, so its way back is the history stack rather than a
  // verdict swap; this remembers whether that undo is still ours to offer.
  //
  // It holds the ENTRY the fold pushed, not how deep the stack was. The stack is
  // capped at 80 and drops from the bottom when full, so its LENGTH stops
  // changing the moment a real session fills it — and a depth check then said
  // "something else has changed" forever, on a stack nothing else had touched.
  // (The same cap broke arrow-key undo once before; see pushSelUndo's note.)
  // A snapshot is a fresh object per push, so identity answers the real
  // question — is our entry still the top — and no cap can lie about it.
  const [lastFold, setLastFold] = useState<
    { code: string; into: string; entry: unknown } | null>(null);
  // null = follow the work: sit on the first card with no verdict yet
  const [cursor, setCursor] = useState<string | null>(null);

  const at = cardAt(seq, cursor, (c) => verdicts.has(norm(c)));
  const code = seq[at];
  const verdict = code ? verdicts.get(norm(code)) : undefined;
  const left = seq.filter((c) => !verdicts.has(norm(c))).length;
  // moving to another card abandons a half-finished fold
  useEffect(() => { setFolding(false); }, [code]);

  const go = useCallback((delta: number) => {
    setCursor((cur) => {
      const from = cardAt(seq, cur, (c) => verdicts.has(norm(c)));
      return seq[Math.max(0, Math.min(seq.length - 1, from + delta))] ?? null;
    });
  }, [seq, verdicts]);

  const lang = useStore((s) => s.ui.lang);
  const segs = useMemo(
    () => (code ? segments.filter((s) => norm(s.code) === norm(code) && s.status === "accepted") : []),
    [segments, code]);
  const excerpts = useMemo(() => segs.map((s: Segment) => {
    if (!transcripts[s.pid]) return null;
    const r = segExcerpt(s, linesOf(transcripts, lang, s.pid));
    return { pid: s.pid, speaker: r.speaker, text: r.excerpt };
  }).filter((x): x is { pid: string; speaker: string; text: string } => !!x && !!x.text), [segs, transcripts, lang]);

  // Fold targets: the codes that already carry evidence, closest wording
  // first. Offered only AFTER the excerpt has been read, which is the whole
  // point of the queue — and searchable, because the nearest name is often
  // not the right home.
  const targets = useMemo(() => {
    if (!code) return [];
    // ranked by how much this code RESEMBLES each other one, name and
    // definition together — the picker offers these before anything is typed,
    // and takes over with its own fuzzy match once something is
    const others = liveCodes(codebook).filter((c) => c !== code);
    return others
      .map((c) => ({ c, s: scoreSimilar({ name: code, def: codebook[code]?.def ?? "" },
        { name: c, def: codebook[c]?.def ?? "" }).score }))
      .sort((a, b) => b.s - a.s || (stats[b.c]?.segs ?? 0) - (stats[a.c]?.segs ?? 0))
      .slice(0, 8).map((x) => x.c);
  }, [code, codebook, stats]);

  // The keys act from the card. Opened from the Assist menu (its button has
  // taken focus back by now) or the map, the queue starts there; reached by the
  // Assist tab itself, focus stays on the tab.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const a = document.activeElement;
    if (!a || a === document.body || a.matches(".assistcaret")) cardRef.current?.focus();
  }, []);

  const act = useCallback((what: "keep" | "park" | "fold", into?: string) => {
    if (!code) return;
    const st = useStore.getState();
    if (what === "fold" && !into) { setFolding(true); return; }
    // changing your mind: the verdict this card already carries is taken back
    // first, so a code never holds two
    const cur = lastVerdicts(st.ledger).get(norm(code));
    if (cur?.kind === "keep" && what !== "fold") st.retractVerdict(cur.at);
    // Only Keep brings a set-aside code back. A fold takes the code away, set
    // aside or not, in its own one step: bringing it back first was a second
    // step that Undo left standing. The codebook is asked, not the verdict:
    // Ctrl+Z after a Keep sets the code aside again and leaves the Keep noted.
    const aside = !!st.codebook[code]?.parked;
    if (aside && what === "keep") st.setParked(code, false);

    if (what === "fold") {
      // (from, into): the THIN code is the one folded away, into the one that
      // already carries the evidence
      st.mergeCode(code, into!, segs.length
        ? `Folded in after reading its ${segs.length} excerpt${segs.length === 1 ? "" : "s"}`
        : "Folded in; it had no accepted excerpts", "you");
      // the entry mergeCode just pushed — the state as it was before the fold
      const stack = useStore.getState().undoStack;
      setLastFold({ code, into: into!, entry: stack[stack.length - 1] });
      earcon.join();
    } else if (what === "park") {
      if (!aside) st.setParked(code, true);
      earcon.evict();
    } else {
      st.noteVerdict(code);
      earcon.accept();
    }
    // move on to the next card with no verdict yet, or simply the next one —
    // named by its code, since this card may have just left the sequence
    const now = lastVerdicts(useStore.getState().ledger);
    setCursor(seq.find((c, i) => i > at && !now.has(norm(c))) ?? seq[Math.min(at + 1, seq.length - 1)] ?? null);
    // off the button just clicked: it is the next card's button now, and Enter
    // on it would give that code this one's verdict instead of Keep
    cardRef.current?.focus();
  }, [code, segs.length, seq, at]);

  /** take the verdict off this card and leave it undecided */
  const clearVerdict = useCallback(() => {
    if (!code || !verdict) return;
    const st = useStore.getState();
    if (verdict.kind === "keep") st.retractVerdict(verdict.at);
    else if (verdict.kind === "park") st.setParked(code, false);
    else { announce("That one changed data — use Undo in the toolbar to take it back", { assertive: true }); return; }
    earcon.undo();
  }, [code, verdict]);

  // A fold moved excerpts, so its way back is the history stack — offered only
  // while nothing else has pushed onto it since.
  const undoFold = useCallback(() => {
    if (!lastFold) return;
    const st = useStore.getState();
    if (st.undoStack[st.undoStack.length - 1] !== lastFold.entry) {
      announce("Something else has changed since — use Undo in the toolbar", { assertive: true });
      return;
    }
    st.undo();
    earcon.undo();
    setLastFold(null);
  }, [lastFold]);

  // The keys are the queue: Enter keeps, and the other three sit under the
  // fingers already there. Live only while a card is on screen and nothing
  // else has the caret.
  useEffect(() => {
    if (!code) return;
    const onKey = (e: KeyboardEvent) => {
      // the target is whatever has focus, which is the window itself when
      // nothing does — instanceof, not a cast, or the guard throws on it.
      // The keys belong to the card: they act only when nothing has focus
      // (body) or focus sits on an inert part of the card itself. A focused
      // control ANYWHERE — a tab button, a field, the card's own buttons —
      // keeps its native Enter/typing; anything else would let plain
      // navigation write rows into the decision ledger.
      const t = e.target;
      if (t instanceof HTMLElement) {
        if (t !== document.body && !t.closest(".tqCard")) return;
        if (t.closest("button, a, input, textarea, select") || t.isContentEditable) return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // a key held a moment too long must not decide about cards nobody saw
      if (e.repeat && !e.key.startsWith("Arrow")) return;
      // while the fold picker is open, the card's own keys go quiet: Enter
      // must not "keep" the code someone is halfway through folding away
      if (folding) {
        if (e.key === "Escape") { e.preventDefault(); setFolding(false); }
        return;
      }
      const k = e.key.toLowerCase();
      if (e.key === "Enter") { e.preventDefault(); act("keep"); }
      else if (k === "f") { e.preventDefault(); act("fold"); }
      else if (k === "p") { e.preventDefault(); act("park"); }
      // walking the queue: both directions, freely, decided or not
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
      else if (e.key === "Backspace") { e.preventDefault(); verdict ? clearVerdict() : go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [code, act, folding, go, verdict, clearVerdict]);

  // The fold banner rides along into the empty state. Folding the LAST thin
  // code empties the queue, and the way back used to disappear with the card —
  // at exactly the moment it is most wanted, because emptying the queue is when
  // you find out you folded the wrong thing.
  const foldBanner = lastFold && !verdict && (
    <div className="tqLast" role="status">
      <span>“{lastFold.code}” folded into “{lastFold.into}”. Its excerpts moved across.</span>
      <button className="nBtn" onClick={undoFold}>Undo that</button>
    </div>
  );

  if (!code) {
    return (
      <div className="tqCard">
        {foldBanner}
        <p className="empty" style={{ padding: 0 }}>
          {scope === "parked" ? "Nothing is set aside." : "No code has this few excerpts. Raise the limit on the left, or carry on coding."}
        </p>
      </div>
    );
  }
  const n = stats[code]?.segs ?? 0;
  const where = stats[code]?.pids ?? 0;
  const VERDICT_SAID: Partial<Record<string, string>> = {
    keep: "You kept this one.",
    park: "You set this aside — its excerpts are untouched, and the Codebook keeps it under Set aside.",
    remove: "You withdrew this code's excerpts.",
    define: "You kept this apart from its twin — the sentence became both definitions.",
  };
  return (
    <div className="tqCard" ref={cardRef} tabIndex={-1} role="group" aria-label={code}>
      {/* where you are, and the way in both directions. Triage is walking a
          pile twice as often as it is walking it once. */}
      <div className="tqNav">
        <button className="nBtn" onClick={() => go(-1)} disabled={at === 0}
          title="The one before (←)">← Back</button>
        <span className="tqPos">{at + 1} of {seq.length}{left ? ` · ${left} still open` : " · all decided"}</span>
        <button className="nBtn" onClick={() => go(1)} disabled={at >= seq.length - 1}
          title="The one after (→)">Next →</button>
      </div>
      {verdict && (
        <div className="tqLast" role="status">
          <span>{VERDICT_SAID[verdict.kind] ?? "You decided about this one."}</span>
          <button className="nBtn" onClick={clearVerdict}>Take it back <kbd>⌫</kbd></button>
        </div>
      )}
      {foldBanner}
      <div className="tqHead">
        <h2 className="tqName">{code}</h2>
        <button className="nBtn"
          onClick={() => { preselectBrowse([code]); useStore.getState().setActive("browse"); }}
          title="Open this code in the Codebook">See it in the Codebook</button>
      </div>
      <p className="dvNote">
        {n === 0 ? "No accepted excerpts" : `${n} excerpt${n === 1 ? "" : "s"} in ${where} transcript${where === 1 ? "" : "s"}`}
        {(codebook[code]?.def ?? "").trim() ? "" : " · no definition written"}
        {codebook[code]?.parked ? " · set aside" : ""}
      </p>
      {(codebook[code]?.def ?? "").trim() && <p className="tqDef">{codebook[code].def}</p>}
      {excerpts.length === 0 ? (
        <p className="dvNote">This code has no accepted excerpt to read — it may have been coded and then rejected.</p>
      ) : excerpts.map((e, i) => (
        <blockquote key={i} className="tqEx">
          <span className="tqWho">{e.pid} · {e.speaker}</span>
          {withSubs(e.text)}
        </blockquote>
      ))}
      <div className="tqActs">
        <button className="nBtn pri" onClick={() => act("keep")}>Keep <kbd>↵</kbd></button>
        <button className="nBtn" onClick={() => act("fold")}>Fold into… <kbd>F</kbd></button>
        <button className="nBtn" onClick={() => act("park")}>Set aside <kbd>P</kbd></button>
      </div>
      {folding && (
        <div className="tqFold">
          {/* The app's own code picker, not a second one. This used to be a bare
              input beside a row of buttons: no arrow keys, no listbox, no
              combobox semantics — and its Escape never fired, because the card's
              window handler steps aside for a focused field and the field
              autofocuses. The shared control answers all of that, and `suggest`
              is what this surface knows that the sidebar does not: which codes
              the one being read most resembles, before anything is typed. */}
          {/* Cancel sits on the LABEL row, not under the picker: the picker's
              list is an absolutely-positioned dropdown, and a button below it
              was covered by the very list you would be cancelling. */}
          <div className="fldRow">
            <span>Fold <b>{code}</b> into</span>
            <button className="nBtn" onClick={() => setFolding(false)}>Cancel <kbd>Esc</kbd></button>
          </div>
          <CodeCombobox autoFocus placeholder="Search your codes…"
            suggest={targets} exclude={code} allowCreate={false}
            onPick={(t: string) => act("fold", t)} onClose={() => setFolding(false)} />
        </div>
      )}
    </div>
  );
}

/** the map's launcher: take me to the queue of codes with this few excerpts */
export function openTailQueue(limit?: TailLimit) {
  const st = useStore.getState();
  st.setUi({ assistPanel: "tail", ...(limit ? { tailLimit: limit } : {}) });
  st.setActive("assist");
  announce("Codes with few excerpts, one code at a time");
}
