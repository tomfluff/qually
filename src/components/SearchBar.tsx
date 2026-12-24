// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Virtualizer } from "virtua";
import { linesOf, useStore } from "../state/store";
import { findMatches, hitSnippet, replaceOccurrence, scopeFilter, parseRange } from "../search";
import { Icon } from "./Icon";
import { announce } from "../announce";
import { searchHighlight } from "./SearchHighlight";

export function SearchBar() {
  const search = useStore((s) => s.search);
  const transcripts = useStore((s) => s.transcripts);
  // Search reads what is on screen. Counting the stored lines while the
  // transcript highlights the resolved ones made the tally and the highlights
  // disagree under an English reading — and Replace All swept text nobody was
  // looking at (see replaceInTranscript).
  const lang = useStore((s) => s.ui.lang);
  const active = useStore((s) => s.active);
  const setSearch = useStore((s) => s.setSearch);
  const closeSearch = useStore((s) => s.closeSearch);
  const scrollToLine = useStore((s) => s.scrollToLine);
  const jumpTo = useStore((s) => s.jumpTo);
  const editLine = useStore((s) => s.editLine);
  const replaceInTranscript = useStore((s) => s.replaceInTranscript);
  const inputRef = useRef<HTMLInputElement>(null);
  const replRef = useRef<HTMLInputElement>(null);
  const [idx, setIdx] = useState(0);
  // Find and replace. Closed by default: most searches are reading, not
  // rewriting, and a rewrite of the transcript is not something to offer by
  // accident. Its own state, not the store's — a half-typed replacement is not
  // project data, and it must not survive the bar closing.
  const [repOpen, setRepOpen] = useState(false);
  const [repl, setRepl] = useState("");
  // Substitutions are the reason this exists: a participant says "the first
  // system" and the researcher writes in which system that was. Brackets are
  // the app-wide convention for "this is my word, not theirs" (see markup.tsx),
  // so the field puts them on for you — and stays out of the way when you are
  // doing an ordinary replace by turning it off.
  const [wrap, setWrap] = useState(true);
  const replText = wrap && repl.trim() && !/^\[.*\]$/.test(repl.trim()) ? `[${repl.trim()}]` : repl;

  // The filter row: closed until asked for, like replace. Its VALUES live in
  // the store with the query (they are part of what is being searched), but
  // whether the row is showing is this component's business.
  const [filtOpen, setFiltOpen] = useState(false);
  const rangeRef = useRef<HTMLInputElement>(null);
  const spkRef = useRef<HTMLSelectElement>(null);

  const { open, query, scope, speaker, range } = search;
  const rng = parseRange(range);
  // an unreadable range counts as filtering: it now matches nothing (see
  // scopeFilter), so the toggle must not sit there looking switched off
  const filtered = !!speaker || !!range.trim();
  // typed but unreadable ("12--40", "abc"): the row says so, and the filter
  // holds everything back until it reads — see scopeFilter
  const badRange = !!range.trim() && !rng;
  const filtSays = [speaker && `${speaker} only`,
    rng ? (rng.time ? range.trim() : `lines ${range.trim()}`) : badRange && "a range it cannot read"]
    .filter(Boolean).join(", ");
  const inScope = useMemo(() => scopeFilter({ speaker, range }), [speaker, range]);
  // every speaker the filter could name: this transcript's in tab scope, all
  // of them across the loaded transcripts in All (the same name is one entry)
  const speakers = useMemo(() => {
    const seen = new Set<string>();
    const src = scope === "tab" ? (transcripts[active] ? [transcripts[active]] : []) : Object.values(transcripts);
    for (const t of src) for (const l of t.lines) { const n = l.speaker.trim(); if (n) seen.add(n); }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [transcripts, active, scope]);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  // opening replace puts the caret where the next thing to type goes; closing
  // it hands the caret back to the query rather than dropping it on <body>
  useEffect(() => {
    if (repOpen) replRef.current?.focus();
    else if (document.activeElement === document.body) inputRef.current?.focus();
  }, [repOpen]);
  useEffect(() => {
    // the caret lands on the FIRST field of the row it just opened; a forward
    // Tab from the range field would never have reached the speaker picker
    if (filtOpen) spkRef.current?.focus();
    else if (document.activeElement === document.body) inputRef.current?.focus();
  }, [filtOpen]);

  // "This tab": flat, ordered list of every occurrence
  const tabMatches = useMemo(() => {
    if (scope !== "tab" || !query) return [] as { line: number; occ: number }[];
    if (!transcripts[active]) return [];
    const out: { line: number; occ: number }[] = [];
    for (const l of linesOf(transcripts, lang, active)) {
      if (!inScope(l)) continue;
      const n = findMatches(l.text, query).length;
      for (let o = 0; o < n; o++) out.push({ line: l.id, occ: o });
    }
    return out;
  }, [transcripts, lang, active, query, scope, inScope]);

  // Back to the first hit when the QUERY changes — not when the match list
  // merely re-derives. It re-derives on every replace (the transcript changed),
  // and resetting there sent the cursor back to hit one: Replace pressed twice
  // rewrote the top of the transcript instead of walking down it, and a
  // replacement containing the query ("system" → "[system A]") rewrote its own
  // output forever.
  useEffect(() => { setIdx(0); }, [query, scope, active, speaker, range]);
  // the list shrinks under the cursor as occurrences are replaced away
  const at = tabMatches.length ? Math.min(idx, tabMatches.length - 1) : 0;
  // The page moves only when YOU move the search: a new query or filter, a step,
  // a replace. The list also re-derives when a line is edited, when the tab
  // changes and when the bar mounts again behind a "jump to line 40" from the
  // Codebook; scrolling on those threw the reader off the line they were on.
  // `go` is set by the acts that move, `seen` is the hit last scrolled to.
  const go = useRef(false);
  const seen = useRef("");
  const hitKey = (m: { line: number; occ: number }) => `${active}:${m.line}:${m.occ}`;
  const goTo = (m: { line: number; occ: number }) => { seen.current = hitKey(m); scrollToLine(m.line); };
  const narrow = (patch: Partial<typeof search>) => {
    if (Object.entries(patch).every(([k, v]) => search[k as keyof typeof search] === v)) return;
    go.current = true;
    setIdx(0);
    setSearch({ ...patch, current: null });
  };
  useEffect(() => {
    const cur = tabMatches[at];
    setSearch({ current: cur ?? null });
    if (!go.current) return;
    go.current = false;
    if (cur) goTo(cur);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- goTo is this render's
  }, [tabMatches, at, setSearch]);

  // "All": every loaded transcript, grouped by participant. On the DEFERRED
  // query: the pass over every line of every transcript is tens of ms on a big
  // study, and it ran on each keystroke before the letter could even appear.
  const allQuery = useDeferredValue(query);
  const allResults = useMemo(() => {
    const query = allQuery;
    if (scope !== "all" || !query) return [] as { pid: string; hits: { line: number; text: string; count: number }[]; total: number }[];
    const groups = [];
    for (const pid of Object.keys(transcripts)) {
      const hits = [];
      for (const l of linesOf(transcripts, lang, pid)) {
        if (!inScope(l)) continue;
        const c = findMatches(l.text, query).length;
        if (c) hits.push({ line: l.id, text: hitSnippet(l.text, query), count: c });
      }
      if (hits.length) groups.push({ pid, hits, total: hits.reduce((a, h) => a + h.count, 0) });
    }
    return groups;
  }, [transcripts, lang, allQuery, scope, inScope]);
  const allTotal = allResults.reduce((a, g) => a + g.total, 0);
  // one flat row list (group heads + hits) for the virtualizer: every hit used
  // to be a mounted, highlighted DOM row — "t" over 20 transcripts was 55k rows
  // and four seconds a keystroke, with the box only capping the height
  const allRows = useMemo(() => allResults.flatMap((g, k) => [
    { kind: "head" as const, pid: g.pid, total: g.total, first: k === 0 },
    ...g.hits.map((h) => ({ kind: "hit" as const, pid: g.pid, line: h.line, text: h.text })),
  ]), [allResults]);
  // the hit holding focus stays mounted when it scrolls out of view: the
  // Virtualizer would otherwise unmount it and drop the caret to <body>
  const [focusHit, setFocusHit] = useState<string | null>(null);
  const keepHit = useMemo(() => {
    const i = focusHit === null ? -1 : allRows.findIndex((r) => r.kind === "hit" && `${r.pid}:${r.line}` === focusHit);
    return i < 0 ? undefined : [i];
  }, [allRows, focusHit]);

  // Flags <html data-search-tall> while the bar reaches down into the row of
  // floating controls along the transcript's bottom ("return", the reading
  // settings, the video pill at rest). On a short window (640x400 is 200%
  // zoom on a laptop) Replace and the filters make it that tall, and there is
  // no room left between bar and hotbar for any of them: they give way
  // (layout.css) until the bar shrinks or closes. How far up the row reaches
  // is search.css's to say (the bar's column-gap, resolved to px by the
  // browser). Observes #content too, so a resized window or zen re-checks.
  // A callback ref: the flags go when the bar does.
  const barRef = useCallback((el: HTMLDivElement | null) => {
    const host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return;
    const root = document.documentElement;
    const fit = () => {
      const reach = parseFloat(getComputedStyle(el).columnGap) || 0;
      root.toggleAttribute("data-search-tall", el.offsetTop + el.offsetHeight > host.clientHeight - reach);
      // shorter still (568x320): the bar runs into the hotbar itself, which
      // covered its Replace row. Its top is the higher of the dock and the
      // handle that sticks up out of it — the handle alone, when the hotbar is
      // collapsed (zero height). Boxes visibility:hidden keeps, so hiding the
      // hotbar cannot flip this back.
      const tops = [...document.querySelectorAll(".hotbar, .hotbar .hbhandle")]
        .map((h) => h.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top);
      root.toggleAttribute("data-search-over-hotbar", tops.length > 0 && el.getBoundingClientRect().bottom > Math.min(...tops));
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    ro.observe(host);
    // and the hotbar itself: expanding a collapsed one changes neither box above
    const hotbar = document.querySelector(".hotbar");
    if (hotbar) ro.observe(hotbar);
    return () => { ro.disconnect(); root.removeAttribute("data-search-tall"); root.removeAttribute("data-search-over-hotbar"); };
  }, []);
  if (!open) return null;
  // forward to a hit the page has not shown yet is that hit itself, not the one after
  const unseen = () => hitKey(tabMatches[at]) !== seen.current;
  const step = (d: number) => {
    if (!tabMatches.length) return;
    const to = d > 0 && unseen() ? at : (at + d + tabMatches.length) % tabMatches.length;
    setIdx(to);
    goTo(tabMatches[to]);
  };
  // Replace the occurrence you are looking at, then stand on the next one.
  // The cursor does NOT move when the list re-counts: the replaced occurrence
  // leaves the list, so the same index is already the next match — except when
  // the replacement text CONTAINS the query ("system" → "[system A]"), which
  // puts new matches in its own place. Step past those, or Replace would sit
  // there rewriting its own output forever.
  const replaceOne = () => {
    const cur = tabMatches[at];
    const line = cur && linesOf(transcripts, lang, active).find((l) => l.id === cur.line);
    // !repl.trim(): the Replace button disables on an empty replacement, but
    // Enter in the field reaches here directly — without the same guard it
    // would replace the occurrence with nothing, i.e. silently DELETE it
    if (!line || !query || !repl.trim()) return;
    // never rewrite a hit that has not been on screen: show it, replace on the next press
    if (unseen()) { goTo(cur); return; }
    const next = replaceOccurrence(line.text, query, cur.occ, replText);
    if (next === line.text) { // it already reads that way — say so, don't claim an edit
      announce("Already written that way — moved on");
      step(1);
      return;
    }
    // the same per-line rule the sweep uses: an untranslated line is showing
    // its spoken words, and replacing there must not invent a translation
    go.current = true; // on to the next one
    editLine(active, line.id, next, lang === "en" && line.en?.trim() ? "en" : "text");
    // the replacement can CONTAIN the query ("system" → "[system A]"): those
    // new occurrences take the replaced one's place in the list, so step past
    // them or Replace would sit here rewriting its own output
    const self = findMatches(replText, query).length;
    const left = tabMatches.length - 1 + self;
    // the list is about to rebuild: the same index is already the next match,
    // self-matches are stepped past, and stepping off the END wraps to the
    // first — clamping there walked BACKWARD onto the previous match instead
    if (left > 0) setIdx((at + self) % left);
    // replacing the LAST occurrence disables the pressed button, and the
    // browser drops focus from a disabled button onto <body> — park it on the
    // field first, so the keyboard flow survives the list emptying
    if (!left) replRef.current?.focus();
    announce(`Replaced. ${left} left in this transcript`);
  };
  const replaceEvery = () => {
    // the same two guards Replace keeps: no query, and never a sweep that
    // replaces every occurrence with nothing
    if (!query || !repl.trim()) return;
    // the replacement containing the query would otherwise be rewritten by its
    // own sweep — one pass over the ORIGINAL text is what the store does, so
    // this is safe, but say the count plainly
    // the text ON SCREEN, like the line editor: a replace under an English
    // reading rewrites the translations, which is what the reader is looking at
    // and what their excerpts quote
    const n = replaceInTranscript(active, query, replText, { speaker, range }, lang);
    // same focus rescue as replaceOne: the sweep usually empties the list
    if (n) replRef.current?.focus();
    announce(n ? `Replaced ${n} occurrence${n === 1 ? "" : "s"} in ${active}${filtered ? ", within the filter" : ""}` : "Nothing to replace");
  };
  // closing unmounts the focused input and focus falls to <body> — hand it back to
  // the transcript list so the arrow-key flow it advertises still works
  const close = () => {
    // the bar renders null while closed but stays MOUNTED, so a half-typed
    // replacement would be waiting the next time it opens — against something
    // the researcher may by then have searched for a different reason
    setRepOpen(false); setRepl(""); setFiltOpen(false);
    closeSearch(); // clears the filter with the query (see NO_SEARCH)
    document.querySelector<HTMLElement>(".tviewlist")?.focus();
  };

  return (
    // Escape closes the bar from ANYWHERE inside it — the speaker picker and
    // the This tab / All buttons included. Without this, App's global Escape
    // catches those and calls closeSearch() straight on the store, which
    // leaves this component's own state (the open replace row, a half-typed
    // replacement) behind for the next time the bar opens, and drops the caret
    // on <body>. Escape only: Enter belongs to the fields, where it steps.
    <div className="searchbar" ref={barRef} onKeyDown={(e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    }}>
      <div className="searchrow">
        <div className="searchmain">
          <input ref={inputRef} className="searchinput" value={query} placeholder="Find in transcript…"
            aria-label="Find in transcript"
            onChange={(e) => narrow({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
            }} />
          {/* role=status: the match position announces as you type/step */}
          <span className="searchcount" role="status">
            {scope === "tab"
              ? (query ? `${tabMatches.length ? at + 1 : 0}/${tabMatches.length}` : "")
              : (query && allQuery === query ? `${allTotal}` : "")}
          </span>
          {scope === "tab" && <>
            <button className="btn iconbtn" onClick={() => step(-1)} disabled={!tabMatches.length} title="Previous (Shift+Enter)">
              <Icon name="chevron-up" size={16} />
            </button>
            <button className="btn iconbtn" onClick={() => step(1)} disabled={!tabMatches.length} title="Next (Enter)">
              <Icon name="chevron-down" size={16} />
            </button>
          </>}
          {scope === "tab" && (
            <button className="btn iconbtn" aria-expanded={repOpen} aria-controls="searchReplaceRow"
              onClick={() => setRepOpen((v) => !v)}
              title={repOpen ? "Hide replace" : "Replace what you find"}
              aria-label={repOpen ? "Hide replace" : "Replace what you find"}>
              <Icon name="replace" size={16} />
            </button>
          )}
          {/* the filter is offered in BOTH scopes: "everything the interviewer
              asked, across every transcript" is one of the reasons it exists */}
          <button className={"btn iconbtn filt" + (filtered ? " on" : "")}
            aria-expanded={filtOpen} aria-controls="searchFilterRow"
            onClick={() => setFiltOpen((v) => !v)}
            title={filtered ? `Filtered to ${filtSays}` : "Search only one speaker, or a stretch of the session"}
            aria-label={filtered ? `Filter, on: ${filtSays}` : "Filter what is searched"}>
            <Icon name="filter" size={16} />
          </button>
          <div className="segmented searchscope">
            <button className={"seg" + (scope === "tab" ? " on" : "")} aria-pressed={scope === "tab"}
              onClick={() => narrow({ scope: "tab" })}>This tab</button>
            <button className={"seg" + (scope === "all" ? " on" : "")} aria-pressed={scope === "all"}
              onClick={() => narrow({ scope: "all" })}>All</button>
          </div>
        </div>
        <button className="searchclose" onClick={close} title="Close (Esc)"><Icon name="x" size={16} /></button>
      </div>

      {filtOpen && (
        // Narrow the search before you widen the damage: a sweep of "the first
        // one" is safe on the participant's lines and wrong on the
        // interviewer's, and the same phrase means different things either
        // side of the task boundary. Both narrow the COUNT and the sweep.
        <div className="searchrow searchfilt" id="searchFilterRow">
          <div className="searchmain">
            <label className="searchfiltlab" htmlFor="searchSpeaker">Speaker</label>
            <select id="searchSpeaker" ref={spkRef} className="searchsel" value={speaker}
              onChange={(e) => narrow({ speaker: e.target.value })}>
              <option value="">Anyone</option>
              {speakers.map((n) => <option key={n} value={n}>{n}</option>)}
              {/* a name kept from another transcript: shown, not silently
                  dropped — a select whose value is in no option renders blank
                  while the filter goes on hiding every hit */}
              {speaker && !speakers.includes(speaker) &&
                <option value={speaker}>{speaker} — not in this transcript</option>}
            </select>
            <label className="searchfiltlab" htmlFor="searchRange">Range</label>
            <input id="searchRange" ref={rangeRef} className="searchinput searchrange" value={range}
              placeholder="12-40 or 3:00-12:30" aria-label="Line or time range"
              aria-invalid={badRange || undefined}
              aria-describedby={badRange ? "searchRangeErr" : undefined}
              onChange={(e) => narrow({ range: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
              }} />
            {/* clearing disables this button, and the browser drops focus from
                a disabled button onto <body> — park it on the range field, the
                same rescue Replace performs when the list empties */}
            <button className="btn" disabled={!speaker && !range.trim()}
              onClick={() => { narrow({ speaker: "", range: "" }); rangeRef.current?.focus(); }}
              title="Search the whole transcript again">Clear</button>
            {/* role=alert, not status: the span mounts already holding its text,
                and screen readers only announce a live region INSERTED with
                content when it is an alert (same as AddEventModal's error) */}
            {badRange && <span className="searchbad" id="searchRangeErr" role="alert">
              Reads as lines <b>12-40</b> or times <b>3:00-12:30</b>. One end may be left off.
            </span>}
          </div>
        </div>
      )}

      {repOpen && scope === "tab" && (
        // One occurrence at a time, reviewed — "first system" is sometimes the
        // system and sometimes the phrase, and only the researcher reading the
        // line can tell. Replace all is there for when they have seen enough.
        <div className="searchrow searchrep" id="searchReplaceRow">
          <div className="searchmain">
            <input ref={replRef} className="searchinput" value={repl} placeholder={wrap ? "Beacon" : "Replace with…"}
              aria-label={wrap ? "Replace with, wrapped in square brackets" : "Replace with"}
              onChange={(e) => setRepl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); replaceOne(); }
              }} />
            <button className={"btn iconbtn brackets" + (wrap ? " on" : "")} aria-pressed={wrap}
              aria-label="Wrap the replacement in square brackets"
              onClick={() => setWrap((v) => !v)}
              title={wrap
                ? "Writing it in as [a substitution] — your word, not the participant's. Click to insert it plain."
                : "Inserting the text as typed. Click to wrap it in square brackets."}>
              <Icon name="brackets" size={18} />
            </button>
            <button className="btn" onClick={replaceOne} disabled={!tabMatches.length || !repl.trim()}
              title="Replace this one and move to the next (Enter)">Replace</button>
            <button className="btn" onClick={() => step(1)} disabled={!tabMatches.length}
              title="Leave this one as it is and move to the next">Skip</button>
            <button className="btn" onClick={replaceEvery} disabled={!tabMatches.length || !repl.trim()}
              title={`Replace every occurrence ${filtered ? `within the filter (${filtSays})` : `in ${active}`} — one undo takes it all back`}>All</button>
          </div>
        </div>
      )}

      {scope === "all" && query && (
        <div className="searchresults nicescroll">
          {allRows.length === 0
            // not while the deferred pass is still catching up with the typing
            ? allQuery === query && <div className="empty">No matches.</div>
            : (
              // the Virtualizer scrolls with its parent, so the box keeps its
              // max-height and only the rows near the viewport exist
              <Virtualizer data={allRows} keepMounted={keepHit}>
                {(r) => r.kind === "head"
                  ? <div key={`h:${r.pid}`} className={"searchgrouphead" + (r.first ? "" : " later")}>{r.pid} <span className="cnt">{r.total}</span></div>
                  : (
                    // focusable like the Browse rows: Tab reaches a hit, Enter/Space jumps
                    <div key={`${r.pid}:${r.line}`} className="searchhit" role="button" tabIndex={0}
                      onFocus={() => setFocusHit(`${r.pid}:${r.line}`)}
                      onBlur={() => setFocusHit((k) => (k === `${r.pid}:${r.line}` ? null : k))}
                      onClick={() => jumpTo(r.pid, r.line)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); jumpTo(r.pid, r.line); }
                      }}>
                      <span className="searchlid">{r.line}</span>
                      <span className="searchtext">{searchHighlight(r.text, allQuery)}</span>
                    </div>
                  )}
              </Virtualizer>
            )}
        </div>
      )}
    </div>
  );
}
