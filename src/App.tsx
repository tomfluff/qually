// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useEffect, useState, useLayoutEffect } from "react";
import { installScrollSpeed } from "./scrollSpeed";
import { setSounds, setVolume } from "./earcons";
import { linesOf, useStore, isTranscriptView } from "./state/store";
import { Toolbar } from "./components/Toolbar";
import { Tabs } from "./components/Tabs";
import { CodeSidebar } from "./components/CodeSidebar";
import { Resizer } from "./components/Resizer";
import { TranscriptView } from "./components/TranscriptView";
import { BrowseView } from "./components/BrowseView";
import { AssistView } from "./components/AssistView";
import { SummaryView } from "./components/SummaryView";
import { NotesView, leaveNotes } from "./components/NotesView";
import { CodeMapView } from "./components/CodeMapView";
import { VideoDock } from "./components/VideoDock";
import { HotbarDock } from "./components/HotbarDock";
import { CommandPalette } from "./components/CommandPalette";
import { ImportModal, SegUpdateModal, ImportSignModal } from "./components/ImportModal";
import { ProjectModal } from "./components/ProjectModal";
import { SearchBar } from "./components/SearchBar";
import { Welcome } from "./components/Welcome";
import { Tooltip } from "./components/Tooltip";
import { ColorPickerHost } from "./colorPicker";
import { DefineHost } from "./components/CodeDef";
import { FindHost } from "./components/FindModal";
import { Icon } from "./components/Icon";
import { speakerGroupedText } from "./format";
import { accentFor } from "./palettes";
import { LENSES, SUBST, isRepair, spanLens } from "./ai/flag";
import { useCallback, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { useDismiss, OVERLAY_SELECTOR, overlayOpen } from "./usePopover";
import { hasVideo, playheadSecFor } from "./video/seek";
import { announce } from "./announce";
import { saveBlob } from "./download";
import { onProjectSwap } from "./sessionReset";
import { useDialogFocus } from "./useDialogFocus";
import { useNarrow } from "./narrow";


// Show/hide the AI noticing highlights — the blind-reading control. Only appears
// once the active transcript actually has notices, so it costs no chrome before.
function NoticeToggle() {
  const active = useStore((s) => s.active);
  const aiFlags = useStore((s) => s.aiFlags);
  const show = useStore((s) => s.ui.showNotices);
  const hiddenLenses = useStore((s) => s.ui.hiddenLenses);
  const sidebarFontSize = useStore((s) => s.ui.sidebarFontSize);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // stable callback: an inline arrow re-attached useDismiss's document listeners
  // on every re-render (and this component re-renders per flag write during a scan)
  const closeMenu = useCallback(() => setMenu(false), []);
  useDismiss(ref, closeMenu, { enabled: menu });
  // which lenses actually have marks here. The two repair kinds are ALWAYS
  // listed, first, transcription then substitution — a fixed slot that reads
  // as one group, and an absent one says why it is grey — while a noticing
  // lens appears only once it has marks.
  const present = useMemo(() => {
    const p = new Set<string>();
    for (const [k, v] of Object.entries(aiFlags))
      if (k.startsWith(`${active}:`)) for (const sp of [...v.spans, ...v.prevReading?.spans ?? []]) p.add(spanLens(sp));
    return p;
  }, [aiFlags, active]);
  const repairs = [LENSES[0], SUBST]; // transcription, substitution
  const presentLenses = useMemo(
    () => [...repairs, ...LENSES.filter((l) => !isRepair({ lens: l.id }) && present.has(l.id))],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- repairs is a constant pair
    [present]);
  // render when ANY marks exist — a transcription-only transcript still needs the
  // dropdown (its checkbox is the only way BACK if transcription was hidden)
  if (!present.size) return null;
  const toggleLens = (id: string) =>
    useStore.getState().setUi({
      hiddenLenses: hiddenLenses.includes(id)
        ? hiddenLenses.filter((x) => x !== id) : [...hiddenLenses, id],
    });
  return (
    <div className="noticewrap" ref={ref}>
      <button className="noticetoggle" onClick={() => useStore.getState().setUi({ showNotices: !show })}
        aria-label={show ? "Hide AI observations (read blind)" : "Show AI observations"}
        title={show ? "Hide AI observations (read blind)" : "Show AI observations"}>
        <Icon name={show ? "eye" : "eye-off"} size={17} />
      </button>
      <button className="noticemore" onClick={() => setMenu((m) => !m)}
        aria-expanded={menu} aria-haspopup="menu"
        aria-label="Choose which observations are shown" title="Choose which observations are shown">
        <Icon name={menu ? "chevron-up" : "chevron-down"} size={13} />
      </button>
      {menu && (
        <div className="noticemenu" role="group" aria-label="Observations shown"
          style={{ fontSize: sidebarFontSize }}>
          {presentLenses.map((l) => {
            // repairs (transcription errors, substitutions) ignore the eye (it
            // hides NOTICINGS) — their checkbox stays live even while reading blind
            const t = isRepair({ lens: l.id });
            const here = present.has(l.id);
            const on = t ? here : show; // NOT "active" — that's the project id above
            // lensdiv: a repair is a different KIND of mark (an edit to apply, not
            // a noticing) — a quiet divider under the last one keeps the two apart
            const last = t && l === repairs[repairs.length - 1];
            const why = t && !here
              ? (l.id === "transcription" ? "No transcription errors marked — run Scan for observations first"
                : "No substitutions proposed — run Contextualize first")
              : undefined;
            return (
              <label key={l.id} className={(on ? "" : "off") + (last ? " lensdiv" : "")} title={why}>
                <input type="checkbox" disabled={!on}
                  checked={on && !hiddenLenses.includes(l.id)}
                  onChange={() => toggleLens(l.id)} />
                <span className="lensdot" style={{ background: l.color }} />
                <span className="lenslabel">{l.label}</span>
              </label>
            );
          })}
          {!show && <div className="noticemenu-note">Observations are hidden (the eye)</div>}
        </div>
      )}
    </div>
  );
}

const READ_FONTS: Record<"system" | "serif" | "atkinson", string> = {
  system: "system-ui, Segoe UI, Roboto, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  atkinson: "'Atkinson Hyperlegible', system-ui, sans-serif",
};

export function App() {
  const active = useStore((s) => s.active);
  // A reused transcript/code name must not carry an editor or menu into another study.
  const [projectSession, setProjectSession] = useState(0);
  useEffect(() => onProjectSwap(() => setProjectSession((n) => n + 1)), []);
  // Tabs are a VIEW: closing the last one must not fake a wiped project. As long as
  // any transcript is loaded, keep the Browse pill and the coded work on screen —
  // Welcome is only for a genuinely empty workspace.
  const hasData = useStore((s) => s.tabs.length > 0 || Object.keys(s.transcripts).length > 0);
  const dark = useStore((s) => s.ui.dark);
  const accent = useStore((s) => s.ui.accent);
  const minimapWidth = useStore((s) => s.ui.minimapWidth);
  const fontFamily = useStore((s) => s.ui.fontFamily);
  const sounds = useStore((s) => s.ui.mapSounds);
  const zen = useStore((s) => s.ui.zen);
  const sidebarFontSize = useStore((s) => s.ui.sidebarFontSize);
  const searchOpen = useStore((s) => s.search.open);
  // Codebook and Assist are non-transcript views; transcript-only chrome hides on both.
  const onTranscript = isTranscriptView(active);
  // the skip link needs a list to land on, not just a transcript-kind tab
  const hasList = useStore((s) => !!s.transcripts[s.active]);

  // The narrow-screen sidebar drawer. Open only where a docked sidebar would
  // render; widening the window or leaving the transcript drops a stale "open",
  // so it never springs back by itself later (state set during render, the
  // React-sanctioned way to follow a changed input).
  const narrow = useNarrow();
  const canDrawer = narrow && hasData && onTranscript;
  const [drawer, setDrawer] = useState(false);
  if (drawer && !canDrawer) setDrawer(false);
  const drawerBtn = useRef<HTMLButtonElement>(null);
  const drawerEl = useRef<HTMLDivElement | null>(null);
  // a modal's focus contract: in on open (the panel itself, not the new-code
  // field, whose focus would pop its suggestion list), Tab kept inside, and back
  // to the Codes button on close
  const trap = useDialogFocus({ initialFocus: "container", returnFocus: drawerBtn });
  const drawerRef = useCallback((el: HTMLDivElement | null) => {
    drawerEl.current = el;
    const off = trap(el);
    return () => { drawerEl.current = null; off?.(); };
  }, [trap]);
  // Escape only; a click outside lands on the scrim (below), which closes the
  // drawer without the transcript under it ever seeing the press — a dismiss
  // that also re-selected lines would cost the researcher their selection.
  // Not useDismiss: its Escape always stops propagation, which would swallow
  // the Escape meant for a menu or dialog opened FROM the drawer (a code's ⋯
  // menu, an event rename, an AI gate). Those are layers above the drawer; it
  // closes only when it is the top one.
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // an open suggestion list owns the first Escape (same rule as useDismiss)
      if ((e.target as HTMLElement | null)?.closest?.('[role="combobox"][aria-expanded="true"]')) return;
      if (overlayOpen(drawerEl.current)) return;
      // stopped: App's own Escape would otherwise also clear the selection,
      // two layers on one press
      e.stopPropagation();
      setDrawer(false);
    };
    // WINDOW capture, ahead of every document-level Escape: a menu opened before
    // the drawer (left open while the window narrowed) registered first, closed
    // on the same press, and the drawer then saw no layer above it and shut too
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [drawer]);
  // A menu or dialog left open in the docked sidebar would vanish with it as
  // the window narrows past the breakpoint (display:none) — an AI gate mid-run
  // included, its Stop out of reach. Open the drawer instead, so whatever was
  // up stays up. Checked by presence: by now the sidebar is already hidden.
  useLayoutEffect(() => {
    if (canDrawer && document.querySelector("#sidebar")?.querySelector(OVERLAY_SELECTOR)) setDrawer(true);
  }, [canDrawer]);

  // useLayoutEffect, NOT useEffect: React runs effects child-first, so every
  // canvas in the app painted BEFORE this attribute was written and read the
  // OLD theme's custom properties out of getComputedStyle. The minimap kept the
  // previous theme's background until something else made it redraw — switching
  // tabs — which is exactly what it looked like. A layout effect runs in the
  // commit phase, before any passive effect anywhere, so the variables are right
  // by the time anything reads them.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "";
    // chosen primary for this theme; CSS derives every other chromatic tint from it
    document.documentElement.style.setProperty("--accent", accentFor(accent, dark));
  }, [dark, accent]);

  // one wheel handler for every scrolling surface in the app (see scrollSpeed.ts)
  useEffect(installScrollSpeed, []);

  // remember the transcript you were last on — the Notes stamp reads it after
  // you've switched to a reserved view, even when another project reuses its pid
  useEffect(() => { if (onTranscript) useStore.getState().setLastPid(active); }, [active, onTranscript, projectSession]);

  // panel text size, for CSS that must clear a control sized by it: zen's exit
  // pill, "return", the search bar's room for "return" (layout.css, zen.css)
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--panel-fs", `${sidebarFontSize}px`);
  }, [sidebarFontSize]);

  // minimap width drives its own width + the search bar/toggle offset
  useEffect(() => {
    document.documentElement.style.setProperty("--mm-w", `${minimapWidth}px`);
  }, [minimapWidth]);

  // Reading font for the transcript text and Browse excerpts (the chrome stays
  // system). Atkinson Hyperlegible is embedded (styles/fonts.css); the others map
  // to platform faces, so only the one the reader picks costs anything.
  useEffect(() => {
    document.documentElement.style.setProperty("--read-font", READ_FONTS[fontFamily]);
  }, [fontFamily]);

  // earcons deliberately import nothing (the store sounds undo and coding, so
  // reading the store from there would close an import cycle) — the setting is
  // mirrored in instead
  useEffect(() => { setSounds(sounds); }, [sounds]);
  const soundVolume = useStore((s) => s.ui.soundVolume);
  useEffect(() => { setVolume(soundVolume); }, [soundVolume]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      // The re-import / open-project modals are decision points: they own the
      // keyboard until answered. Checked before the input guard below — the file
      // input still holds focus right after an import, and Esc has to close them.
      if (s.pendingProject) {
        if (e.key === "Escape") s.setPendingProject(null);
        return;
      }
      if (s.pendingImports.length) {
        if (e.key === "Escape") s.resolveImport("cancel");
        return;
      }
      if (s.pendingSegUpdates.length) {
        if (e.key === "Escape") s.resolveSegUpdates(false); // Esc = "Keep mine", per its tooltip
        return;
      }
      // Ctrl+F opens transcript search (works from anywhere, incl. inputs)
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        if (isTranscriptView(s.active)) {
          // A dialog, menu or popover (other than the drawer) owns the keys:
          // search focused behind a modal would walk Tab out of its trap. Not
          // even preventDefault — the browser's own find still works there.
          if (overlayOpen(drawerEl.current)) return;
          e.preventDefault();
          // The drawer is modal: search opening behind it took focus out of its
          // trap. Search is what was asked for, so the drawer steps aside first
          // — unless a menu or dialog is up inside it, which owns the keys
          // (the check above).
          if (drawerEl.current) {
            // synchronously, so the drawer and its Tab trap are gone before
            // search takes focus below. Its focus hand-back (to Codes) runs a
            // frame later and only if focus is lost, which it then is not.
            flushSync(() => setDrawer(false));
          }
          s.openSearch();
          // already open (behind the drawer, or just out of focus): its own
          // on-open focus will not run again, so take the caret there here
          document.querySelector<HTMLInputElement>('.searchbar input[aria-label="Find in transcript"]')?.focus();
        }
        return;
      }
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
      // A dialog or popover owns the keyboard while it's up. Without this, arrows and
      // digit hotkeys reached through an open Help modal or segment popover and moved
      // the selection — or applied a code — on the transcript underneath it. Checked
      // by PRESENCE in the DOM, not the event target's ancestry: the segment popover
      // and code menu open without taking focus, so keydowns still target the list
      // under them. Each of these closes itself on Escape; the palette additionally
      // needs the hand below for when focus has left its input.
      if (overlayOpen()) {
        // (the add-event card closes itself on a document-level capture Escape,
        // so it never needs help from here)
        if (e.key === "Escape" && s.paletteOpen) {
          s.setPalette(false); // and back to the list, same as the palette's own close
          document.querySelector<HTMLElement>(".tviewlist")?.focus();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
        e.preventDefault(); e.shiftKey ? s.redo() : s.undo(); return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "y" || e.key === "Y")) { e.preventDefault(); s.redo(); return; }
      // Esc peels one layer at a time: palette -> search -> zen -> selection
      if (e.key === "Escape") {
        if (s.paletteOpen) s.setPalette(false);
        else if (s.search.open) s.closeSearch();
        else if (s.ui.zen) s.setZen(false);
        else s.clearSelection();
        return;
      }
      // arrow nav: plain jumps to the adjacent line, Shift moves the head (W2 item 7).
      // Not an arrow some control already used (a divider resizing, a list walking
      // its rows): one press moved that AND the coding selection.
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.defaultPrevented && isTranscriptView(s.active)
        && s.selection.pid === s.active && s.selection.lines.size) {
        e.preventDefault();
        s.moveSelection(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
        return;
      }
      // plain digits only — Ctrl+0 (zoom reset), Ctrl+1-9 (tab switch), Alt+digit stay with the browser
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "0") { e.preventDefault(); s.setPalette(true); return; }
      // N: the Notes tab, and back — a mid-playback thought shouldn't need the mouse
      if ((e.key === "n" || e.key === "N") && s.tabs.length + Object.keys(s.transcripts).length > 0) {
        e.preventDefault();
        if (s.active === "notes") leaveNotes(); else s.setActive("notes");
        return;
      }
      // E with a line selected is the transcript list's own (it knows which group
      // the head sits in). With nothing selected and media loaded, it means the
      // other thing you could be marking: where the playhead is.
      if ((e.key === "e" || e.key === "E") && isTranscriptView(s.active) && !s.selection.lines.size) {
        const t = playheadSecFor(s.active); // pid-checked: never another transcript's pinned video
        if (t !== null) { e.preventDefault(); s.setEventAt(t); }
        // pre-roll (media loaded, playhead before the transcript): say why nothing
        // happened instead of silently eating the key
        else if (hasVideo()) announce("The playhead is before the transcript starts — nothing to mark yet.");
        return;
      }
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= 9 && s.selection.lines.size) {
        const code = s.hotbarCache[n - 1];
        if (code) s.applyCode(code);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Ctrl+C: copy selected lines, speaker-grouped, in transcript order (W2 item 8).
  // Handled on the copy event so it wins over the (empty) native selection.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (window.getSelection()?.toString().trim()) return; // let a real text selection copy itself
      if (document.querySelector(".pop")) return; // an open segment popover copies itself
      const s = useStore.getState();
      if (!isTranscriptView(s.active) || s.selection.pid !== s.active || !s.selection.lines.size) return;
      // the reading language, like the segment popover's copy: what is pasted
      // has to be what was on screen
      const sel = linesOf(s.transcripts, s.ui.lang, s.active).filter((l) => s.selection.lines.has(l.id));
      if (!sel.length) return;
      e.clipboardData?.setData("text/plain", speakerGroupedText(sel));
      e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, []);

  return (
    <div id="app" className={zen ? "zen" : ""}>
      {/* WCAG 2.4.1: the toolbar, the tab strip and two tab stops per sidebar
          code row (184 with 60 codes) stood between a keyboard and the reading */}
      {hasData && onTranscript && hasList && (
        <a className="skiplink" href="#transcript" onClick={(e) => {
          e.preventDefault();
          document.querySelector<HTMLElement>(".tviewlist")?.focus();
        }}>Skip to transcript</a>
      )}
      <Toolbar lead={canDrawer && (
        <button ref={drawerBtn} className="btn iconlabel sbtoggle" aria-expanded={drawer}
          aria-controls="sidebar" title="Codes and events" onClick={() => setDrawer((v) => !v)}>
          <Icon name="list" size={16} /> <span className="blabel">Codes</span>
        </button>
      )} />
      {hasData && <Tabs key={`tabs-${projectSession}`} />}
      <div id="main" key={`main-${projectSession}`}>
        {hasData && onTranscript && (
          <>
            <CodeSidebar drawerRef={drawer ? drawerRef : undefined} />
            <Resizer clamp={(w) => Math.max(useStore.getState().ui.sidebarFontSize * 14, Math.min(560, w))}
              onWidth={(w) => useStore.getState().setUi({ sidebarWidth: w })} />
            {/* the drawer's backdrop: takes the click that dismisses it, so nothing
                behind (a transcript line, a hotbar tile) acts on that press.
                mousedown is held back too, or focus would drop to <body> and the
                drawer's trap would pull it to the new-code field mid-close. */}
            {drawer && <div className="sbscrim" aria-hidden="true"
              onMouseDown={(e) => e.preventDefault()} onClick={() => setDrawer(false)} />}
          </>
        )}
        <div id="content">
          {hasData && onTranscript && !searchOpen && (
            <button className="searchtoggle" title="Search (Ctrl+F)"
              onClick={() => useStore.getState().openSearch()}>
              <Icon name="search" size={17} />
            </button>
          )}
          {hasData && onTranscript && !searchOpen && <NoticeToggle />}
          {hasData && onTranscript && <SearchBar />}
          {!hasData ? <Welcome />
            : active === "browse" ? <BrowseView />
            : active === "summary" ? <SummaryView />
            : active === "assist" ? <AssistView />
            : active === "notes" ? <NotesView />
            : active === "map" ? <CodeMapView />
            : <TranscriptView />}
        </div>
      </div>
      {onTranscript && <HotbarDock />}
      <VideoDock />
      {zen && (
        <button className="zenexit" style={{ fontSize: sidebarFontSize }}
          onClick={() => useStore.getState().setZen(false)}>
          <Icon name="x" size={sidebarFontSize + 1} /> Exit zen <kbd>Esc</kbd>
        </button>
      )}
      <CommandPalette key={`palette-${projectSession}`} />
      {/* their drafts (a signature typed for one batch) belong to the project they were raised in */}
      <ImportModal key={`import-${projectSession}`} />
      <SegUpdateModal key={`segupd-${projectSession}`} />
      <ImportSignModal key={`sign-${projectSession}`} />
      <ProjectModal />
      <SaveWarning />
      <ColorPickerHost key={`color-${projectSession}`} />
      <DefineHost key={`define-${projectSession}`} />
      <FindHost key={`find-${projectSession}`} />
      <Tooltip />
    </div>
  );
}

// The browser refused the autosave write (storage full, private mode, a broken
// profile): everything coded from this moment on exists only in memory. This
// must out-shout everything else.
function SaveWarning() {
  const overtaken = useStore((s) => s.overtaken);
  const saveFailed = useStore((s) => s.saveFailed) || overtaken;
  // dismissible, but it re-arms: if saves recover and then fail AGAIN, that is a
  // new emergency, not the one that was already acknowledged
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { if (!saveFailed) setDismissed(false); }, [saveFailed]);
  // ...and so is another tab taking over: waving away the first says nothing about it
  useEffect(() => { if (overtaken) setDismissed(false); }, [overtaken]);
  if (!saveFailed || dismissed) return null;
  const exportProject = () => {
    saveBlob(new Blob([useStore.getState().exportProject()], { type: "application/json" }),
      "qually-backup.qually.json");
  };
  return (
    <div className="savewarn" role="alert">
      <Icon name="alert-triangle" size={16} />
      {overtaken
        ? <span><b>This project changed in another tab</b>, so this tab has stopped saving. Reload to get
          the latest. Export first if you changed something here that you want to keep.</span>
        : <span><b>Autosave is failing</b> — the browser is refusing to store the project. Nothing
          saves until it recovers. Export your project now, so this session's work is safe.</span>}
      {overtaken && <button className="btn primary" onClick={() => location.reload()}>Reload</button>}
      <button className="btn" onClick={exportProject}>Export project</button>
      <button className="btn iconbtn" onClick={() => setDismissed(true)} title="Dismiss — saving is still broken"
        aria-label="Dismiss warning"><Icon name="x" size={14} /></button>
    </div>
  );
}
