// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore, draftWaiting, liveCodes, linesOf } from "../state/store";
import { SCROLL_BASE, wheelPixels } from "../scrollSpeed";
import { useClampToViewport, useDismiss, useMenuArrows, useMenuFocus } from "../usePopover";
import { MAP_VIEW_ITEMS, currentMapView, openMapView, type MapView } from "./CodeMapView";
import { Icon } from "./Icon";
import { spanLens, facing, hashLine, SUBST_LENS } from "../ai/flag";
import { collectNotices } from "../notices";
import { hasTranslation, untranslated } from "../lineText";
import { codeStats } from "../codeStats";
import { tailQueue, type TailLimit } from "./TailQueue";
import { parseCSV } from "../contract/csv";
import { readText } from "../download";
import { isMarkerRows } from "../markers";
import { announce } from "../announce";
import { projectGeneration } from "../sessionReset";
import { fitLevels } from "../fitLevels";

export function Tabs() {
  const tabs = useStore((s) => s.tabs);
  const pinnedTabs = useStore((s) => s.pinnedTabs);
  const active = useStore((s) => s.active);
  const transcripts = useStore((s) => s.transcripts);
  const fontSize = useStore((s) => s.ui.sidebarFontSize);
  const setActive = useStore((s) => s.setActive);
  const [menu, setMenu] = useState<{ pid: string; x: number; y: number } | null>(null);
  const [assistMenu, setAssistMenu] = useState<{ x: number; y: number } | null>(null);
  const [mapMenu, setMapMenu] = useState<{ x: number; y: number } | null>(null);
  const [reopenMenu, setReopenMenu] = useState<{ x: number; y: number } | null>(null);
  // the × asks first — see CloseConfirm
  const [closing, setClosing] = useState<{ pid: string; x: number; y: number } | null>(null);
  const [dragPid, setDragPid] = useState<string | null>(null);
  // loaded transcripts with no tab: closing one only hid it, so these are all
  // reopenable. The + only exists while there is something to reopen.
  const closed = Object.keys(transcripts).filter((p) => !tabs.includes(p));
  const openMenuAt = (pid: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenu({ pid, x: r.left, y: r.bottom + 4 });
  };
  // The bar scrolls sideways now, so the selected tab can sit off-screen after a
  // keyboard switch, an import, or a reorder. Pull it back into view. The browser
  // already does this when a tab takes FOCUS; selection can move without focus
  // (reopening from the +, closing a neighbour), so it needs its own nudge.
  // inline+block "nearest" scrolls the bar only when the tab is actually outside it
  // and never scrolls the page vertically.
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stripRef.current?.querySelector<HTMLElement>(".tab.active")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [active, tabs]);
  // A vertical wheel over a container that only scrolls sideways does NOT move it in
  // Chrome, so the bar looked scrollable and then ignored the wheel. Translate deltaY
  // into scrollLeft ourselves, at the same pace Settings → scroll distance sets for
  // every other list (installScrollSpeed governs the vertical axis only, and skips
  // this element because its overflow-y is hidden).
  // Native listener, not onWheel: React registers wheel on its root as PASSIVE, so a
  // preventDefault from a React handler is dropped.
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // ctrl+wheel is browser zoom; a real horizontal wheel already works natively
      if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      // a popover opened FROM the strip lives inside it, so its wheel bubbles
      // here — and scrolling a menu used to drag the whole tab row sideways
      if (e.target instanceof Element && e.target.closest(".ctxmenu")) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) return;
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
      const px = wheelPixels(e.deltaY, e.deltaMode, lh, el.clientWidth)
        * SCROLL_BASE * (useStore.getState().ui.scrollSpeed || 1);
      const next = Math.max(0, Math.min(el.scrollLeft + px, max));
      if (next === el.scrollLeft) return; // already at that end — let the wheel through
      e.preventDefault();
      el.scrollLeft = next;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  // With the scrollbar hidden (see tabs.css) the strip had no way of saying it
  // continued past either edge — a half-clipped tab reads as a rendering fault,
  // not as "there is more". A chevron appears on whichever side still has tabs
  // on it, and scrolls a screenful when pressed.
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    // 1px, not 0: a fractional scrollLeft at the far end is normal at some zoom
    // levels, and an arrow that points at nothing is worse than no arrow
    const next = { left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
    // same object every time it has not changed: this runs after EVERY render,
    // and a fresh literal would re-render forever
    setMore((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  // Out of room, the view tabs (Codebook through Map) go icon-only before the
  // strip has to scroll: their names stay as the accessible name and tooltip.
  // Not on scroll, nor on a menu opening: neither changes what it measures.
  const fitViews = useCallback(() => { if (stripRef.current) fitLevels(stripRef.current, 1); }, []);
  // on what changes the strip's width: its tabs, pins, the + and the text size
  useLayoutEffect(fitViews, [fitViews, tabs, pinnedTabs, closed.length, fontSize]);
  // after every render, because opening, closing or reordering a tab changes
  // scrollWidth — which no observer here would otherwise see
  useLayoutEffect(measure);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    el.addEventListener("scroll", measure, { passive: true });
    // the window resizes, and so does the strip on its own: the sidebar drag and
    // the text-size setting both change how much of it is visible
    const ro = new ResizeObserver(() => { fitViews(); measure(); });
    ro.observe(el);
    return () => { el.removeEventListener("scroll", measure); ro.disconnect(); };
  }, [measure, fitViews]);
  // The press that reaches an end REMOVES the button that was pressed, and focus
  // falls to <body> — a keyboard user loses their place entirely at the exact
  // moment they finish scrolling. Noted here, handed over below once the strip
  // has settled: the surviving arrow does not exist yet at click time.
  const handOff = useRef(false);
  useLayoutEffect(() => {
    if (!handOff.current) return;
    const act = document.activeElement as HTMLElement | null;
    if (act && act !== document.body) {
      // A smooth scroll passes THROUGH the state where both arrows show, and
      // this runs then too — with the pressed button still focused and still
      // mounted. Stay armed for the run that actually takes it away; disarm
      // only once focus has gone somewhere that is not an arrow at all, which
      // is the user saying where they want to be.
      if (!act.closest?.(".tabScroll")) handOff.current = false;
      return;
    }
    handOff.current = false;
    const strip = stripRef.current;
    const sibling = strip?.parentElement?.querySelector<HTMLElement>(".tabScroll");
    if (sibling) { sibling.focus(); return; }
    // nothing left to hand to (a strip that barely overflowed): land on the
    // strip itself rather than <body>, the same fallback useMenuFocus uses
    if (!strip) return;
    strip.tabIndex = -1;
    strip.focus();
  }, [more]);
  const page = (dir: -1 | 1) => {
    const el = stripRef.current;
    if (!el) return;
    // 0.8 of a screenful, so a tab or two stays on screen as an anchor — a full
    // page leaves nothing recognisable behind to say where you just were.
    const step = dir * el.clientWidth * 0.8;
    const max = el.scrollWidth - el.clientWidth;
    const target = Math.max(0, Math.min(max, el.scrollLeft + step));
    handOff.current = dir < 0 ? target <= 1 : target >= max - 1;
    // The CSS reduced-motion kill-switch cannot reach a scrollBy, so ask here
    // (the same as the map's find flight does).
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: step, behavior: still ? "auto" : "smooth" });
  };
  const arrow = (dir: -1 | 1) => (
    <button className={"tabScroll " + (dir < 0 ? "tsLeft" : "tsRight")}
      aria-label={`Scroll tabs ${dir < 0 ? "left" : "right"}`}
      title={`More tabs to the ${dir < 0 ? "left" : "right"}`}
      onClick={() => page(dir)}>
      {/* sized from the setting, like the pin and × on the tabs beside it: a
          fixed 18px left the mark a small glyph in a big box the moment the
          reader turned the text up, which is precisely when it matters most */}
      <Icon name={dir < 0 ? "chevron-left" : "chevron-right"} size={Math.round(fontSize * 1.3)} />
    </button>
  );
  const openAssistMenu = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    // toggle, not open: the second click on the caret closes (see useDismiss's
    // ignore in AssistMenu — without it the outside-mousedown closes the menu
    // a moment before this click would, and the click reopens it). The sibling
    // closes explicitly: keyboard activation fires click with no mousedown, so
    // the dismiss handler never saw it.
    setReopenMenu(null); setMapMenu(null);
    setAssistMenu((m) => (m ? null : { x: r.left, y: r.bottom + 4 }));
  };
  const openMapMenu = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setReopenMenu(null); setAssistMenu(null);
    setMapMenu((m) => (m ? null : { x: r.left, y: r.bottom + 4 }));
  };

  return (
    // the wrapper exists so the two chevrons are NOT children of the tablist —
    // they are controls for the strip, not tabs in it. Left one first in the DOM
    // so the focus order runs left arrow, tabs, right arrow, as the eye does.
    <div id="tabsWrap" style={{ fontSize }}>
      {more.left && arrow(-1)}
      <div id="tabs" className="nicescroll" role="tablist"
        aria-label="Transcripts" ref={stripRef}>
      {/* label and × are real <button>s so the keyboard can switch and close tabs;
          the label's click bubbles to the wrapper's onClick (whole tab stays clickable).
          The wrapper is presentation so the tablist's exposed children are the tab
          buttons themselves (the × stays a plain button — it is not a tab). */}
      {tabs.map((pid) => (
        <div key={pid} className={"tab" + (active === pid ? " active" : "") + (dragPid === pid ? " dragging" : "")}
          role="presentation" onClick={() => setActive(pid)}
          onContextMenu={(e) => { e.preventDefault(); setMenu({ pid, x: e.clientX, y: e.clientY }); }}
          // drag to reorder: the list REORDERS LIVE under the pointer (moveTab per
          // dragover), so the drop itself has nothing left to do. Crossing the pin
          // boundary is clamped in the store — pinned tabs keep the front.
          draggable
          onDragStart={(e) => { setDragPid(pid); e.dataTransfer.effectAllowed = "move"; }}
          onDragEnd={() => setDragPid(null)}
          onDragOver={(e) => {
            if (!dragPid || dragPid === pid) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const before = e.clientX < r.left + r.width / 2;
            let to = tabs.indexOf(pid) + (before ? 0 : 1);
            if (tabs.indexOf(dragPid) < to) to--; // removing the dragged tab shifts the target left
            useStore.getState().moveTab(dragPid, to);
          }}>
          <button className="tabname" role="tab" aria-selected={active === pid}
            onKeyDown={(e: ReactKeyboardEvent<HTMLButtonElement>) => {
              // keyboard route to the tab menu, matching the sidebar rows
              if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                e.preventDefault(); openMenuAt(pid, e.currentTarget);
              }
            }}>
            {pinnedTabs.includes(pid) && <Icon name="pin" size={fontSize} />}
            {pid}
          </button>
          <button className="x" aria-label={`Close ${pid}`}
            onClick={(e) => {
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setClosing({ pid, x: r.left, y: r.bottom + 4 });
            }}><Icon name="x" size={Math.round(fontSize * 0.85)} /></button>
        </div>
      ))}
      {/* reopen: the closed transcripts are still loaded, one click from the bar */}
      {closed.length > 0 && (
        <button className="tab tabadd" aria-haspopup="menu" aria-expanded={!!reopenMenu}
          title={`Reopen a closed transcript (${closed.length})`}
          aria-label={`Reopen a closed transcript (${closed.length} available)`}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setAssistMenu(null); setMapMenu(null); // keyboard activation fires no mousedown for the dismiss handler
            setReopenMenu((m) => m ? null : { x: r.left, y: r.bottom + 4 });
          }}>
          <Icon name="plus" size={14} />
        </button>
      )}
      <button className={"tab browsetab" + (active === "browse" ? " active" : "")}
        role="tab" aria-selected={active === "browse"} onClick={() => setActive("browse")}
        title="Codebook: every code and its excerpts">
        <Icon name="list" size={14} /> <span className="vlabel">Codebook</span>
      </button>
      <button className={"tab browsetab" + (active === "summary" ? " active" : "")}
        role="tab" aria-selected={active === "summary"} onClick={() => setActive("summary")}
        title="Per-transcript session record and summary">
        <Icon name="file-text" size={14} /> <span className="vlabel">Summary</span>
      </button>
      <button className={"tab browsetab" + (active === "notes" ? " active" : "")}
        role="tab" aria-selected={active === "notes"} onClick={() => setActive("notes")}
        title="Project notes: analytic memos with context stamps (N)">
        <Icon name="pencil" size={14} /> <span className="vlabel">Notes</span>
      </button>
      {/* Assist tab: click to open, the chevron opens a menu to pick which panel
          (Observations / Merge / Suggest) shows. Right-click opens it too. */}
      <div className={"tab assisttab" + (active === "assist" ? " active" : "")}
        role="presentation"
        onContextMenu={(e) => { e.preventDefault(); setAssistMenu({ x: e.clientX, y: e.clientY }); }}>
        <button className="assistname" role="tab" aria-selected={active === "assist"}
          onClick={() => setActive("assist")}
          title="AI assistance: observations, merge duplicate codes, suggest codes">
          <Icon name="sparkle" size={14} /> <span className="vlabel">Assist</span>
        </button>
        <button className="assistcaret" aria-haspopup="menu" aria-expanded={!!assistMenu}
          aria-label="Choose Assist panel" title="Choose panel"
          onClick={(e) => { e.stopPropagation(); openAssistMenu(e.currentTarget); }}>
          <Icon name={assistMenu ? "chevron-up" : "chevron-down"} size={12} />
        </button>
      </div>
      {/* Map tab: same shape as Assist — click opens the map, the caret picks
          which view. Last on the row: it and Assist are the analysis pair. */}
      <div className={"tab assisttab maptab" + (active === "map" ? " active" : "")}
        role="presentation"
        onContextMenu={(e) => { e.preventDefault(); setMapMenu({ x: e.clientX, y: e.clientY }); }}>
        <button className="assistname" role="tab" aria-selected={active === "map"}
          onClick={() => setActive("map")}
          title="Code map: see the whole codebook spatially — select, inspect, merge">
          <Icon name="layout-grid" size={14} /> <span className="vlabel">Map</span>
        </button>
        <button className="mapcaret" aria-haspopup="menu" aria-expanded={!!mapMenu}
          aria-label="Choose map view" title="Choose view"
          onClick={(e) => { e.stopPropagation(); openMapMenu(e.currentTarget); }}>
          <Icon name={mapMenu ? "chevron-up" : "chevron-down"} size={12} />
        </button>
      </div>
      {menu && <TabMenu pid={menu.pid} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {assistMenu && <AssistMenu x={assistMenu.x} y={assistMenu.y} onClose={() => setAssistMenu(null)} />}
      {mapMenu && <MapViewsMenu x={mapMenu.x} y={mapMenu.y} onClose={() => setMapMenu(null)} />}
      {reopenMenu && <ReopenMenu pids={closed} x={reopenMenu.x} y={reopenMenu.y}
        onClose={() => setReopenMenu(null)} />}
      {closing && <CloseConfirm pid={closing.pid} x={closing.x} y={closing.y}
        onClose={() => setClosing(null)} />}
      </div>
      {more.right && arrow(1)}
    </div>
  );
}

// The × asks before it acts. Closing costs no data — the transcript, its coding,
// its events and its summary all stay loaded, and the + on the bar puts it back —
// so this is a confirmation, not a warning, and it says exactly that. What a
// close DOES cost is the tab's selection and scroll position (closeTab drops
// both), which is why a stray click shouldn't be able to spend it.
function CloseConfirm({ pid, x, y, onClose }: { pid: string; x: number; y: number; onClose: () => void }) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  useClampToViewport(ref, [x, y, fs]);
  // confirming CLOSES the tab, destroying the × that opened this — fall back to
  // the tab bar rather than dropping the caret to <body>
  useMenuFocus(ref, { home: "#tabs" });
  const confirm = () => { useStore.getState().closeTab(pid); onClose(); };
  return (
    <div className="ctxmenu" ref={ref} role="dialog" aria-label={`Close ${pid}?`}
      style={{ left: Math.min(x, window.innerWidth - 260), top: y, fontSize: fs }}>
      <div className="ctxhead">Close {pid}?</div>
      <div className="ctxnote">Nothing is deleted — the coding stays, and the <b>+</b> on the tab bar reopens it.</div>
      <div className="ctxform">
        <div className="ctxrow">
          <button className="btn" autoFocus onClick={confirm}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>Close tab</button>
          <button className="btn" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// Every loaded transcript that has no tab. Reopening is a view change (openTab),
// so a transcript closed by accident is one click away rather than a re-import —
// which would have re-run the import machinery over data already in the project.
function ReopenMenu({ pids, x, y, onClose }: {
  pids: string[]; x: number; y: number; onClose: () => void;
}) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const ref = useRef<HTMLDivElement>(null);
  // the + button toggles; its own mousedown must not count as "outside"
  useDismiss(ref, onClose, { ignore: (e) => !!(e.target as Element | null)?.closest?.(".tabadd") });
  useClampToViewport(ref, [x, y, fs]);
  useMenuFocus(ref, { home: "#tabs" });
  const arrows = useMenuArrows(ref);
  return (
    <div className="ctxmenu" ref={ref} role="menu" aria-label="Reopen a closed transcript" onKeyDown={arrows}
      style={{ left: Math.min(x, window.innerWidth - 240), top: y, fontSize: fs }}>
      <div className="ctxhead">Reopen</div>
      {pids.map((p) => (
        <button key={p} role="menuitem"
          onClick={() => { useStore.getState().openTab(p); onClose(); }}>
          <Icon name="file-text" size={fs + 2} /> {p}
        </button>
      ))}
    </div>
  );
}

// Right-click menu for a transcript tab: pin to the front of the list, rename the
// file (renameTranscript remaps every pid-keyed slice), or load this session's
// event log.
//
// Events load from HERE, per tab, rather than through the global Import: which
// participant a recorder's events belong to is a guess from a filename or a
// `session` column, and a wrong guess writes another participant's notes into this
// transcript. The tab you right-clicked is not a guess.
function TabMenu({ pid, x, y, onClose }: { pid: string; x: number; y: number; onClose: () => void }) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const pinned = useStore((s) => s.pinnedTabs.includes(pid));
  const evCount = useStore((s) => s.markers.filter((m) => m.pid === pid).length);
  const segCount = useStore((s) => s.segments.filter((x) => x.pid === pid).length);
  const lang = useStore((s) => s.ui.lang);
  const lines = useStore((s) => s.transcripts[pid]?.lines);
  const translated = !!lines && hasTranslation(lines);
  const noEnglish = translated ? untranslated(lines) : 0;
  const [renaming, setRenaming] = useState(false);
  // deleting a transcript can't be undone (see the store), so the menu asks first
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(pid);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const evRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  useClampToViewport(ref, [x, y, fs, renaming, confirming, err, note]);
  // pinning and closing both re-order the bar, so the opening tab can be gone
  useMenuFocus(ref, { home: "#tabs" });
  const arrows = useMenuArrows(ref);
  const commit = () => {
    const e = useStore.getState().renameTranscript(pid, name);
    if (e) setErr(e); else onClose();
  };

  const loadEvents = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setErr(null); setNote(null);
    const home = projectGeneration();
    try {
      const text = await readText(f);
      // another project opened while it was read: this pid is not that project's.
      // Said aloud (this tab's own error line may be gone with it), in the words
      // importFiles uses for the same refusal
      if (projectGeneration() !== home) {
        announce(`${f.name} wasn't loaded: the project changed while it was being read`, { assertive: true });
        return;
      }
      const rows = parseCSV(text);
      if (!rows.length) { setErr(`${f.name} has no rows.`); return; }
      if (!isMarkerRows(rows)) {
        setErr("Not an events CSV — it needs an “event” column and a time (video_time_s, rec_offset_s, or video_time_hms).");
        return;
      }
      // An export written before the pid column existed cannot say which
      // transcript its rows belong to, and the only thing that can be meant is
      // the tab they were dropped on. For a MULTI-transcript study that is the
      // old bug reproduced exactly, so say it before it happens rather than
      // report a success that moved another participant's events.
      const noPid = rows.length > 0 && !rows.some((r) => "pid" in r);
      const many = Object.keys(useStore.getState().transcripts).length > 1;
      const { added, skipped, foreign } = useStore.getState().importMarkers(pid, rows);
      // each cause named separately: "already loaded, or no usable time" is a
      // false explanation for a row that simply belongs to another transcript
      const msg = `${added} event${added === 1 ? "" : "s"} loaded onto ${pid}`
        + (skipped ? `; ${skipped} skipped (already loaded, or no usable time)` : "")
        + (foreign ? `; ${foreign} belong to other transcripts` : "")
        + (noPid && many ? `; this file names no transcript, so every row went to ${pid}` : "");
      announce(msg);
      // rows left out, or placed by guess, are said on screen as well as aloud:
      // closing on them told only a screen reader
      if (added && !skipped && !foreign && !(noPid && many)) onClose(); else setNote(msg);
    } catch (e) {
      setErr(`Couldn't read that file: ${(e as Error).message}`);
    }
  };
  return (
    <div className="ctxmenu" ref={ref} role="menu" aria-label={`Tab ${pid}`} onKeyDown={arrows}
      style={{ left: Math.min(x, window.innerWidth - 240), top: y, fontSize: fs }}>
      <div className="ctxhead">{pid}</div>
      <button role="menuitem"
        onClick={() => { useStore.getState().togglePinTab(pid); onClose(); }}>
        <Icon name="pin" size={fs + 2} /> {pinned ? "Unpin" : "Pin to front"}
      </button>
      <button role="menuitem" onClick={() => evRef.current?.click()}>
        <Icon name="upload" size={fs + 2} /> Load events…
        {evCount > 0 && <span className="ctxcount">{evCount}</span>}
      </button>
      <input ref={evRef} type="file" accept=".csv,text/csv" hidden
        aria-hidden="true" tabIndex={-1}
        onChange={(e) => { void loadEvents(e.target.files); e.target.value = ""; }} />
      {note && <div className="ctxnote">{note}</div>}
      {/* the rename form shows its own errors inline; this is the events one */}
      {err && !renaming && <div className="ctxerr">{err}</div>}
      {evCount > 0 && (
        <button role="menuitem"
          onClick={() => { useStore.getState().clearMarkers(pid); onClose(); }}>
          <Icon name="trash" size={fs + 2} /> Remove all events ({evCount})
        </button>
      )}
      {!renaming ? (
        <button role="menuitem" onClick={() => setRenaming(true)}>
          <Icon name="pencil" size={fs + 2} /> Rename
        </button>
      ) : (
        <div className="ctxform">
          <input value={name} autoFocus aria-label={`New name for ${pid}`}
            onChange={(e) => { setName(e.target.value); setErr(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              else if (e.key === "Escape") { e.stopPropagation(); onClose(); }
            }} />
          {err && <div className="ctxerr">{err}</div>}
          <div className="ctxrow">
            <button className="btn" onClick={commit}>Rename</button>
            <button className="btn" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
      {/* Which text of a line is THE text. Only where this transcript carries a
          translation — everywhere else there is nothing to choose between. It is
          a study-wide setting reached from one tab, which is why the rows name
          the languages rather than saying "switch": the same two rows mean the
          same thing whichever tab you opened them from. */}
      {translated && (
        <div role="group" aria-label="Reading language">
          <div className="ctxgrp" aria-hidden="true">Reading language</div>
          {([["source", "Source"], ["en", "English"]] as const).map(([id, label]) => (
            <button key={id} role="menuitemradio" aria-checked={lang === id}
              className={lang === id ? "on" : ""}
              onClick={() => { useStore.getState().setUi({ lang: id }); onClose(); }}>
              <Icon name={lang === id ? "check" : "text"} size={fs + 2} /> {label}
              {id === "en" && noEnglish > 0 && (
                <span className="ctxcount">{noEnglish} as spoken</span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="ctxdiv" />
      {!confirming ? (
        <button className="danger" role="menuitem" onClick={() => setConfirming(true)}>
          <Icon name="trash" size={fs + 2} /> Delete transcript
        </button>
      ) : (
        <div className="ctxform">
          {/* spell out what goes: closing a tab looks the same and keeps everything,
              so the two have to be told apart before the irreversible one runs */}
          <div className="ctxnote">
            Delete <b>{pid}</b> and everything on it
            {segCount > 0 && <> — {segCount} coding{segCount === 1 ? "" : "s"}</>}
            {evCount > 0 && <>{segCount > 0 ? "," : " —"} {evCount} event{evCount === 1 ? "" : "s"}</>}
            ? This can't be undone. To just clear it off the bar, close the tab instead.
          </div>
          <div className="ctxrow">
            <button className="btn danger" autoFocus
              onClick={() => { useStore.getState().deleteTranscript(pid); onClose(); }}>Delete</button>
            <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

// The Assist tab's panels, grouped by WHAT THEY WORK ON rather than by which
// of them happen to use a model. Eight items is past the size where a flat
// list reads as a list — you scan it instead of choosing from it — and the
// three groups are the three things a researcher is actually doing: coding a
// transcript, working on the codebook, or looking back at what they did.
const ASSIST_GROUPS = [
  {
    name: "While you code",
    items: [
      { id: "observations", label: "Observations", hint: "AI observations to code, and transcription errors to fix" },
      { id: "suggest", label: "Suggest codes", hint: "candidate codings from your codebook" },
      { id: "sections", label: "Sections", hint: "which stretch of a session belongs to which part of the study" },
      { id: "contextualize", label: "Contextualize", hint: "which condition “it” and “the first one” mean, written in [brackets]" },
      { id: "summary", label: "Transcript summary", hint: "AI-drafted session summaries to edit and own" },
    ],
  },
  {
    name: "On the codebook",
    items: [
      { id: "tail", label: "Codes with few excerpts", hint: "codes resting on one excerpt or a few, read one at a time" },
      { id: "merge", label: "Merge duplicates", hint: "near-duplicate codes to fold together" },
      { id: "describe", label: "Definitions", hint: "AI-drafted code definitions from your excerpts" },
    ],
  },
  {
    name: "Looking back",
    items: [
      { id: "ask", label: "Ask", hint: "questions answered from your codes, excerpts and events" },
      { id: "decisions", label: "Decisions", hint: "what you decided about the codebook and the model's proposals, and why" },
    ],
  },
] as const;
type AssistPanelId = (typeof ASSIST_GROUPS)[number]["items"][number]["id"];

// What each panel HAS in it right now, said before you go there — the same
// slot the Code map's view menu uses. Only the counts that are cheap to derive
// and honest: each one is the number of rows the panel will show.
function useAssistCounts(): Partial<Record<AssistPanelId, string>> {
  const segments = useStore((s) => s.segments);
  const stretches = useStore((s) => s.stretches);
  const transcripts = useStore((s) => s.transcripts);
  const codebook = useStore((s) => s.codebook);
  const aiFlags = useStore((s) => s.aiFlags);
  const ledger = useStore((s) => s.ledger);
  const answers = useStore((s) => s.answers);
  const summaries = useStore((s) => s.summaries);
  const tailLimit = useStore((s) => s.ui.tailLimit) as TailLimit;
  const lang = useStore((s) => s.ui.lang);
  const mergeProposals = useStore((s) => s.mergeProposals);
  // the panel's own list, transcription errors included, so the number here
  // is the number of rows you will find there. Its own memo, without the
  // segments: coding a line changes no mark's count, only its "coded as",
  // and every coding action used to re-hash every marked line here
  const { notices, subs } = useMemo(() => {
    // hashed against the reading, like the panel it counts for — a line edited
    // since the run hides its proposals there, so it must not be counted here
    let subs = 0;
    for (const p of Object.keys(transcripts)) for (const l of linesOf(transcripts, lang, p)) {
      const f = facing(aiFlags[`${p}:${l.id}`], l.text);
      if (f && f.hash === hashLine(l.text)) subs += f.spans.filter((x) => spanLens(x) === SUBST_LENS && x.fix).length;
    }
    return { notices: collectNotices(Object.keys(transcripts), transcripts, aiFlags, [], lang).length, subs };
  }, [transcripts, aiFlags, lang]);
  return useMemo(() => {
    const out: Partial<Record<AssistPanelId, string>> = {};
    if (notices) out.observations = `${notices} to review`;
    const cand = segments.filter((x) => x.status === "candidate" && transcripts[x.pid]).length;
    if (cand) out.suggest = `${cand} candidate${cand === 1 ? "" : "s"}`;
    const sect = stretches.filter((x) => x.status === "candidate").length;
    if (sect) out.sections = `${sect} to review`;
    if (subs) out.contextualize = `${subs} to write in`;
    const written = Object.keys(summaries).filter((p) => (summaries[p] ?? "").trim() && transcripts[p]).length;
    const pids = Object.keys(transcripts).length;
    if (pids) out.summary = `${written} of ${pids} written`;
    const undef = liveCodes(codebook).filter((c) => !(codebook[c]?.def ?? "").trim()).length;
    const drafts = liveCodes(codebook).filter((c) => draftWaiting(codebook[c])).length;
    if (drafts || undef) out.describe = drafts ? `${drafts} to review` : `${undef} without one`;
    // as the panel lists them: a pair whose code is gone is not shown
    const pairs = mergeProposals.filter((p) => Object.hasOwn(codebook, p.from) && Object.hasOwn(codebook, p.into)).length;
    if (pairs) out.merge = `${pairs} to review`;
    const stats = codeStats(segments, transcripts);
    const left = tailQueue(codebook, stats, ledger, tailLimit).length;
    if (left) out.tail = `${left} left to read`;
    if (answers.length) out.ask = `${answers.length} answered`;
    if (ledger.length) out.decisions = `${ledger.length} recorded`;
    return out;
  }, [notices, subs, segments, stretches, transcripts, codebook, ledger, answers, summaries, tailLimit, mergeProposals]);
}

// The Map tab's menu: the seven views, the working three flat and the derived
// groupings under one head — the AssistMenu's shape, because the two tabs are
// the same kind of door.
function MapViewsMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const clusters = useStore((s) => s.codeClusters);
  const plan = useStore((s) => s.codePlan);
  const areas = useStore((s) => s.codeAreas);
  const groups = useStore((s) => s.codeGroups);
  // live codes only: set-aside codes are off the map, so they are off its count
  const codeCount = liveCodes(useStore((s) => s.codebook)).length;
  const pending = clusters.length + plan.length;
  const current = currentMapView(pending);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose, { ignore: (e) => !!(e.target as Element | null)?.closest?.(".mapcaret") });
  useClampToViewport(ref, [fs]);
  useMenuFocus(ref);
  const counts: Partial<Record<MapView, string>> = {
    reconcile: pending ? `${pending} pending` : "",
    themes: groups.length ? `${groups.length}` : "",
    areas: areas.length ? `${areas.length}` : "",
  };
  const pick = (id: MapView) => { openMapView(id); onClose(); };
  const onArrows = useMenuArrows(ref);
  const row = (v: typeof MAP_VIEW_ITEMS[number]) => (
    <button key={v.id} role="menuitemradio" aria-checked={current === v.id}
      className={current === v.id ? "on" : ""} onClick={() => pick(v.id)}>
      <span className="assistmenu-check"><Icon name="check" size={fs} /></span>
      <span className="assistmenu-label">
        <span className="amTop">{v.label}{counts[v.id] && <span className="amCount">{counts[v.id]}</span>}</span>
        <em>{v.hint}</em>
      </span>
    </button>
  );
  return (
    <div className="ctxmenu assistmenu mapviewsmenu" ref={ref} role="menu" aria-label="Map view"
      onKeyDown={onArrows}
      style={{ left: Math.max(8, Math.min(x, window.innerWidth - 260)), top: y, fontSize: fs }}>
      <div className="amGroup" role="group" aria-label={`Views · ${codeCount} codes`}>
        <div className="amGroupHead" aria-hidden="true">Views · {codeCount} code{codeCount === 1 ? "" : "s"}</div>
        {MAP_VIEW_ITEMS.filter((v) => !v.grouping).map(row)}
      </div>
      <div className="amGroup" role="group" aria-label="Grouping">
        <div className="amGroupHead" aria-hidden="true">Grouping</div>
        {MAP_VIEW_ITEMS.filter((v) => v.grouping).map(row)}
      </div>
    </div>
  );
}

function AssistMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const current = useStore((s) => s.ui.assistPanel);
  const counts = useAssistCounts();
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose, { ignore: (e) => !!(e.target as Element | null)?.closest?.(".assistcaret") });
  // it grows with the text setting and with every panel added, so measure and
  // pull it back rather than trusting the anchor
  useClampToViewport(ref, [fs]);
  useMenuFocus(ref);
  const pick = (id: AssistPanelId) => {
    useStore.getState().setUi({ assistPanel: id });
    useStore.getState().setActive("assist");
    onClose();
  };
  // Up/Down walk every item in reading order, whatever the columns do
  const onArrows = useMenuArrows(ref);
  return (
    <div className="ctxmenu assistmenu" ref={ref} role="menu" aria-label="Assist panel"
      onKeyDown={onArrows}
      style={{ left: Math.max(8, Math.min(x, window.innerWidth - 260)), top: y, fontSize: fs }}>
      {ASSIST_GROUPS.map((g) => (
        // the caption is a picture of the split; role="group" is what carries
        // the same split into the accessibility tree (as the map's view menu)
        <div key={g.name} className="amGroup" role="group" aria-label={g.name}>
          <div className="amGroupHead" aria-hidden="true">{g.name}</div>
          {g.items.map((p) => (
            <button key={p.id} role="menuitemradio" aria-checked={current === p.id}
              className={current === p.id ? "on" : ""} onClick={() => pick(p.id)}>
              <span className="assistmenu-check"><Icon name="check" size={fs} /></span>
              <span className="assistmenu-label">
                <span className="amTop">{p.label}{counts[p.id] && <span className="amCount">{counts[p.id]}</span>}</span>
                <em>{p.hint}</em>
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
