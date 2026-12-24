// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { useStore, isTranscriptView, VIDEO_H } from "../state/store";
import { registerVideo, tsToSec, isLooping, playheadSec } from "../video/seek";
import { useDismiss, overlayOpen, useMenuToggleFocus, useMenuArrows } from "../usePopover";
import { Icon } from "./Icon";
import { HeightGrip, codesRoom } from "./EventList";
import { onProjectSwap } from "../sessionReset";
import { fitTokens } from "../fitLevels";
import { announce } from "../announce";
import { useNarrow } from "../narrow";

// bottom-RIGHT-anchored: expanding/collapsing grows upward and LEFTWARD, so the
// corner holding the expand/collapse button never moves out from under the
// pointer. `r` is the distance from the window's right edge to the dock's.
// (An older persisted geom stored the LEFT edge as `x`; it has no `r`, so those
// users get one reset to the default corner.)
// docked: the player sits in the code sidebar under Events instead of floating
// (the floating geometry is kept for when it floats again). Docked by default:
// a panel in a known place is found without looking for it.
interface Geom { r: number | null; bottom: number | null; w: number; collapsed: boolean; rate: number; docked: boolean; }
// expanded minimum (collapsed shrinks to its controls); the ONLY width floor —
// video.css sets none. The bar's controls (grip, timecode, play, PiP, speed,
// dock, collapse) on one line at the dock's text size, with an hour on the clock.
const MIN_W = 300;
const DEFAULT: Geom = { r: null, bottom: null, w: MIN_W, collapsed: true, rate: 1, docked: true };
// Collapse steps, so no row of controls ever wraps: 1, the labelled actions
// (Transcript, Mark) go icon-only; 2, Offset and change media move into a ⋯
// menu; 3, the collapsed (or docked) bar's go-to-line and Mark do too; 4,
// docked, PiP does as well, and a row that still can't fit scrolls rather than
// clip.
// The level is a pure function of the dock's width and its font size, through
// fixed gates in em: the narrowest dock (border box) at which each level fits.
// Nothing a level changes feeds back into that width, so a resize can't make
// it flap (measuring the rows live did, between two levels, on a high-DPI
// Windows screen). Gate i is where level i starts to fit; under the last gate,
// the last level.
// The numbers: each level's max-content row width plus the dock's inset, over
// the widest content (Mark offered, the dock toggle, PiP, a "1.75×" speed, an
// hour on the floating clock), measured in Chromium in DejaVu Sans and in
// Segoe UI (DejaVu was the wider, every time), docked at 11, 13, 16, 20, 28
// and 36px text; then +7% and rounded up to the next half em.
//   floating, open (12.4px): the top strip needs 33.57em at 0, 24.45em at 1
//     (10.61em at 2) -> 36, 26.5. The bar under it is the same at every
//     level (24.38em with an hour on the clock, which ellipsises below that)
//   floating, collapsed (sized to its bar, so its room is the window's):
//     24.72em at 0-2 (20.87em at 3) -> 26.5
//   docked (one row; levels 1 and 2 change nothing in it): 15.36em at 0,
//     10.87em at 3 (8.62em at 4, which scrolls) -> 16.5, 12. Docked buttons
//     never go under 24px (max(24px, 1.9em), the WCAG target size), so the
//     font size counts as at least 24/1.9px; at 11px text the row is 16.80em
//     of 11px, 14.63em of that.
export const VDOCK_GATES = {
  float: [36, 26.5],
  shut: [26.5, 26.5, 26.5],
  docked: [16.5, 16.5, 16.5, 12],
};
export const vdockLevel = (width: number, fontPx: number, mode: keyof typeof VDOCK_GATES) => {
  const gates = VDOCK_GATES[mode];
  const em = mode === "docked" ? Math.max(fontPx, 24 / 1.9) : fontPx;
  const n = gates.findIndex((g) => width >= g * em);
  return n < 0 ? gates.length : n;
};
// Where an untouched dock rests: bottom right of the transcript surface, clear of
// the minimap and to the LEFT of the focus button's column (the dock is
// bottom-anchored and covers whatever it lands on at z 74, so the default has to
// leave both reachable).
// In CSS terms rather than numbers, so the spot follows the narrow layout
// (layout.css): --mm-w is the minimap's RENDERED width there (64, or 0 once it
// hides), --float-b lifts the pill over the hotbar, which a narrow window
// centres underneath it (two rows of tiles once it wraps), and on the
// narrowest --dock-r/--dock-b move it above the reading-settings button.
// the higher of the two lifts; each var() keeps a fallback, as an unset custom
// property inside max() would void the whole value
const DEFAULT_BOTTOM = "max(var(--dock-b, 0px), var(--float-b, 45px))";
const DEFAULT_RIGHT = "var(--dock-r, calc(var(--mm-w) + 84px))";
const DOCK_FS = 12.4; // the dock's base size — video.css is em-based off this one number
// docked, a dragged picture height: the cap on its grid row, and no 40vh cap
// on the picture itself (0 leaves both to the natural height)
const dockVars = (h: number) => (h > 0
  ? { "--vdock-h": `${h}px`, "--vdock-cap": "none" } : { "--vdock-h": "", "--vdock-cap": "" }) as React.CSSProperties;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

// The floating dock's width range in a window `vw` wide: MIN_W, unless the
// window itself is narrower (a 320px phone), where both ends are the window's
// room — so the resize slider's range is never inverted.
export const widthBounds = (vw: number) => {
  const max = Math.max(0, vw - 48);
  return { min: Math.min(MIN_W, max), max };
};

// Where a popover opens from its button `r`: anchored at the button's
// top-right corner, upward when its `rows` fit above or there is more room
// above than below, and never taller than that room (`maxH`, scrolled) —
// docked at a 36px sidebar text size the ten speeds are taller than a
// 600px window.
type MenuAt = { x: number; y: number; up: boolean; maxH: number; for: string };
export function menuPlace(r: { top: number; bottom: number; right: number }, rows: number, fs: number, vh: number) {
  // ~1.9em per row + padding; 6px from the button, 8px from the window edge
  const want = rows * fs * 1.9 + 16;
  const above = r.top - 14, below = vh - r.bottom - 14;
  const up = above >= want || above >= below;
  return { x: r.right, y: up ? r.top - 6 : r.bottom + 6, up, maxH: Math.max(0, Math.floor(up ? above : below)) };
}

export function loadGeom(): Geom {
  try {
    // pick known keys only (a blind spread carried the obsolete left-edge `x`
    // forward and re-persisted it forever), validate shapes (localStorage is
    // hand-editable; a NaN transform or negative playbackRate throws later),
    // and CONVERT a legacy left-edge position instead of discarding it
    const p = JSON.parse(localStorage.getItem("coding-app-dock") || "{}");
    const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    const w = num(p.w) ? Math.max(MIN_W, p.w) : DEFAULT.w; // persisted widths under the floor pull up
    const r = num(p.r) ? p.r
      : num(p.x) ? window.innerWidth - p.x - w // pre-right-anchor geom: same spot, new reference edge
      : DEFAULT.r;
    return {
      r, w,
      bottom: num(p.bottom) ? p.bottom : DEFAULT.bottom,
      collapsed: typeof p.collapsed === "boolean" ? p.collapsed : DEFAULT.collapsed,
      rate: num(p.rate) && p.rate > 0 && p.rate <= 4 ? p.rate : DEFAULT.rate,
      docked: typeof p.docked === "boolean" ? p.docked : DEFAULT.docked,
    };
  } catch { return DEFAULT; }
}

// The typed text is held while the field is in use: shown back as a number, a
// lone "-" became 0 and the next digit a POSITIVE offset, so -5 couldn't be typed.
function OffsetInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input type="number" step={1} value={draft ?? value} aria-label="Offset in seconds"
      onChange={(e) => { setDraft(e.target.value); onChange(+e.target.value || 0); }}
      onBlur={() => setDraft(null)} />
  );
}

// The dock is ONE tree around ONE <video>, portaled into a host element that
// MOVES between two homes: App's level (floating) and the sidebar's slot under
// Events (docked). Rendering into a different container would remount the
// element (a reload: position, play state, speed and picture-in-picture all
// gone); moving the host keeps it. moveBefore (Chrome 133+) moves without a
// remove and insert at all; elsewhere appendChild's remove-and-insert inside
// one task is, by the media spec, not a removal that pauses.
let slot: HTMLElement | null = null;
let home: HTMLElement | null = null;
const slotSubs = new Set<() => void>();
const subscribeSlot = (cb: () => void) => { slotSubs.add(cb); return () => { slotSubs.delete(cb); }; };
const getSlot = () => slot;
function moveInto(parent: HTMLElement, node: Node) {
  if (node.parentNode === parent) return;
  const p = parent as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void };
  if (p.moveBefore && node.isConnected && parent.isConnected) {
    try { p.moveBefore(node, null); return; } catch { /* not movable atomically: plain append */ }
  }
  parent.appendChild(node);
}
// Module-level, so the ref is stable: an inline callback would detach and
// re-attach on every sidebar render, carrying the dock out and back each time.
const slotRef = (el: HTMLDivElement | null) => {
  if (!el) return;
  slot = el;
  slotSubs.forEach((f) => f());
  return () => {
    // the sidebar is going (another tab, a project swap): carry the dock out
    // BEFORE React removes the slot, or the video leaves the document with it
    if (home && el.firstChild) moveInto(home, el.firstChild);
    if (slot === el) slot = null;
    slotSubs.forEach((f) => f());
  };
};
const homeRef = (el: HTMLDivElement | null) => {
  if (!el) return;
  home = el;
  return () => { if (home === el) home = null; };
};
// The docked dock's place: under Events in the code sidebar.
export function VideoSlot() {
  return <div className="vslot" ref={slotRef} />;
}

export function VideoDock() {
  const pid = useStore((s) => s.active);
  const hasTranscript = useStore((s) => !!s.transcripts[s.active]);
  const onTranscript = isTranscriptView(pid) && hasTranscript;
  // WHICH transcript's media the dock's one <video> element is playing.
  //
  // Normally the active transcript (and the last one you were on, while you're
  // off in Codebook/Summary/Assist). But a floating video PINS it: popping out
  // means "keep this on my other screen while I work", and that has to survive
  // every tab change, including switching to a transcript with no media of its
  // own. Unmounting the element leaves the browser holding a DETACHED orphan —
  // the window keeps showing a video no control can reach, and the leave event
  // never arrives (a detached node's events don't reach the document), so the
  // toggle stayed lit over a window that wasn't there.
  const [pipPid, setPipPid] = useState("");
  // The user's INTENT, which outlives the window itself: once PiP is turned on,
  // every transcript with media should float. Landing on one WITHOUT media has
  // to close the window (its dock owns no video) — but that exit isn't the user
  // changing their mind, so the intent stays and the next transcript with media
  // re-enters PiP. Only the user's own exits (our toggle, the window's ×/back)
  // clear it. A ref, not state: nothing renders from it.
  const pipWant = useRef(false);
  const lastTab = useRef("");
  useEffect(() => { if (onTranscript) lastTab.current = pid; });
  const [media, setMedia] = useState<Record<string, { url: string; name: string }>>({});
  // a file the browser couldn't open, named where the picture would have been
  const [unplayable, setUnplayable] = useState<{ pid: string; name: string } | null>(null);
  const wantPid = onTranscript ? pid : lastTab.current;
  // The pin is the FALLBACK, not an override: a transcript with its own media
  // takes the element (swapping src keeps the floating window — PiP follows the
  // element, not the source, so it simply starts showing this transcript). The
  // pin only holds OFF transcripts (Codebook/Summary/Assist). A transcript
  // WITHOUT media doesn't hold the float: its dock owns no video, so its
  // controls would drive a picture belonging to another tab — instead the
  // element unmounts and the render-time syncPip below closes the window.
  const vidPid = media[wantPid] ? wantPid : (!onTranscript && pipPid ? pipPid : wantPid);
  const offset = useStore((s) => s.video[vidPid]?.offset ?? 0);
  // keyed to the media on screen, which is the transcript the offset belongs to
  const setOffset = (v: number) =>
    useStore.setState((s) => ({ video: { ...s.video, [vidPid]: { ...s.video[vidPid], offset: v } } }));

  const [geom, setGeom] = useState<Geom>(loadGeom);
  // Docked only where the sidebar is actually in the row: a narrow window turns
  // it into a drawer (closed most of the time) and zen hides it, and a docked
  // video must not vanish with it — there it floats, and the toggle hides.
  const slotEl = useSyncExternalStore(subscribeSlot, getSlot);
  const narrow = useNarrow();
  const zen = useStore((s) => s.ui.zen);
  const canDock = !!slotEl && !narrow && !zen;
  const docked = geom.docked && canDock;
  const sidebarFs = useStore((s) => s.ui.sidebarFontSize);
  // docked, the picture's height: dragged on the divider above the section
  const vidH = useStore((s) => s.ui.videoDockHeight);
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "vhost";
    return el;
  });
  // Floating: a fixed size, DOCK_FS sizes the whole panel (rows, buttons, the
  // menus, the icons). Docked: the sidebar's text size, Events' own scale.
  const fs = docked ? sidebarFs : DOCK_FS;
  const [playing, setPlaying] = useState(false);
  const [pip, setPip] = useState(false); // the video floats in a picture-in-picture window
  const [time, setTime] = useState(0);   // playhead, for the head's timecode
  // anchor coords, not a boolean: the menu renders position:fixed at the button's
  // corner because .vdock's overflow:hidden would clip a child that pokes above it.
  // `up` picks the growth direction — a dock dragged near the top of the window
  // would push an upward menu offscreen.
  const [speedMenu, setSpeedMenu] = useState<MenuAt | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const speedRef = useRef<HTMLDivElement>(null);
  // The dock's own height, for its resting spot: lifted clear of the hotbar
  // and "return" (--dock-b/--float-b), an EXPANDED player on a short window
  // (568x320) ran its header — grip and collapse button — off the top. Capped
  // below so its top stays 8px inside the window.
  const [dockH, setDockH] = useState(0);
  const [picH, setPicH] = useState(0); // the picture as drawn, for the divider's value
  // One row per strip, always: the level is chosen again whenever the dock's
  // box changes (a resize drag, the sidebar's width), and on the renders that
  // change its mode or text size (below).
  const rootEl = useRef<HTMLDivElement | null>(null);
  // the level in state too, so an open ⋯ menu follows it (its items are the
  // ones the row has given up)
  const [level, setLevel] = useState(0);
  const menuFocus = useRef<string | undefined>(undefined);
  // The ONE writer of data-fit and of `level` (which only the portaled ⋯ menu
  // reads), from the dock's width alone (vdockLevel). A collapsed floating dock
  // is as wide as its controls, so its room is the window's left of it.
  // A focused control that a step hides hands focus to the ⋯ now holding it,
  // rather than dropping it to <body>.
  const fit = useCallback(() => {
    const el = rootEl.current;
    if (!el) return;
    const had = el.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    // and one focused in the open ⋯ menu, whose item a step may take away
    // (back into the row): the layout effect below finds it a new home
    const act = document.activeElement instanceof HTMLElement && document.activeElement.closest(".vmore")
      ? document.activeElement.dataset.act : undefined;
    const before = el.dataset.fit ?? "";
    const mode = el.classList.contains("docked") ? "docked" : el.classList.contains("collapsed") ? "shut" : "float";
    // collapsed: the room left of its right edge (the anchor it grows leftward
    // from, which the level doesn't move), 8px inside the window on both sides
    const box = el.getBoundingClientRect();
    const width = mode === "shut" ? Math.min(box.right, window.innerWidth - 8) - 8 : box.width;
    const n = vdockLevel(width, parseFloat(getComputedStyle(el).fontSize), mode);
    el.dataset.fit = fitTokens(n);
    setLevel(n);
    // only a step that changed the level can take an item away
    menuFocus.current = act && el.dataset.fit !== before ? act : undefined;
    if (had && !had.getClientRects().length)
      [...el.querySelectorAll<HTMLElement>(".vmorebtn")].find((b) => b.getClientRects().length)?.focus();
  }, []);
  const dockRef = useCallback((el: HTMLDivElement | null) => {
    rootEl.current = el;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setDockH(el.offsetHeight); setPicH(el.querySelector("video")?.offsetHeight ?? 0); fit();
    });
    ro.observe(el);
    return () => { ro.disconnect(); rootEl.current = null; };
  }, [fit]);
  // the menu is portaled out of speedRef (see below), so contains() can't claim
  // it — the ignore predicate keeps a mousedown on the menu from closing it
  const inSpeedMenu = useCallback((e: MouseEvent) => !!(e.target as Element | null)?.closest?.(".vspeedmenu"), []);
  const closeSpeedMenu = useCallback(() => setSpeedMenu(null), []);
  useDismiss(speedRef, closeSpeedMenu, { enabled: speedMenu !== null, ignore: inSpeedMenu });
  // ⋯ holds what a narrow dock moved out of its rows (fit levels 2 and 3).
  // Portaled and anchored like the speed menu, for the same reasons.
  const [moreMenu, setMoreMenu] = useState<MenuAt | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const onMoreBtn = useCallback((e: MouseEvent) => !!moreBtn.current?.contains(e.target as Node), []);
  const closeMoreMenu = useCallback(() => setMoreMenu(null), []);
  useDismiss(moreRef, closeMoreMenu, { enabled: moreMenu !== null, ignore: onMoreBtn });
  useMenuToggleFocus(moreMenu !== null, moreRef, moreBtn);
  const moreArrows = useMenuArrows(moreRef);
  // it grows leftward from ⋯, and docked at the sidebar's narrowest that ran
  // off the window's left edge: pulled back inside
  // Re-run when the level changes too: a step with the menu open adds or
  // removes items, and the menu's width with them.
  useLayoutEffect(() => {
    const el = moreRef.current;
    if (!moreMenu || !el) return;
    el.style.left = `${moreMenu.x}px`;
    const over = 8 - el.getBoundingClientRect().left;
    if (over > 0) el.style.left = `${moreMenu.x + over}px`;
  }, [moreMenu, level]);
  // A step that took the focused menu item away (it went back into the row)
  // hands focus to that control in the row, or to ⋯ — never to <body>.
  useLayoutEffect(() => {
    const act = menuFocus.current;
    menuFocus.current = undefined;
    const a = document.activeElement;
    if (!act || (a && a !== document.body && a.isConnected)) return;
    const back = rootEl.current?.querySelector<HTMLElement>(`[data-act="${act}"]`);
    if (back?.getClientRects().length && !(back as HTMLButtonElement).disabled) back.focus();
    else moreBtn.current?.focus();
  }, [level]);
  // Where each tab's media was last at. One <video> element serves every tab, so switching
  // tabs swaps its src and resets currentTime to 0 — this remembers each tab's position so
  // returning to it resumes where you left off. `switching` guards the reset: on a source
  // change the browser fires a timeupdate at 0, which would otherwise overwrite the very
  // position we're about to restore.
  const lastTime = useRef<Record<string, number>>({});
  const switching = useRef(false);

  useEffect(() => onProjectSwap(() => {
    // Media is session-only: another project's P01 must never inherit this P01's file.
    videoRef.current?.pause();
    registerVideo(null, 0);
    pipWant.current = false;
    if (document.pictureInPictureElement === videoRef.current && document.pictureInPictureElement)
      void document.exitPictureInPicture().catch(() => { /* already gone */ });
    for (const m of Object.values(media)) URL.revokeObjectURL(m.url);
    lastTime.current = {}; lastTab.current = ""; vidPidRef.current = "";
    switching.current = true;
    setMedia({}); setUnplayable(null); setPlaying(false); setTime(0); setPip(false); setPipPid(""); setSpeedMenu(null); setMoreMenu(null);
  }), [media]);

  // Debounced: geom changes on every mousemove of a drag, and localStorage.setItem is
  // SYNCHRONOUS — it takes a lock over the whole origin's storage. Writing it ~60×/sec
  // put disk I/O on the drag's critical path. The dock's position isn't worth one write
  // per frame; one write once you let go is plenty.
  useEffect(() => {
    // swallow quota/disabled-storage errors: dock geometry isn't worth an
    // uncaught timer exception (the main store has its own save-failed banner)
    const t = setTimeout(() => { try { localStorage.setItem("coding-app-dock", JSON.stringify(geom)); } catch { /* transient */ } }, 250);
    return () => clearTimeout(t);
  }, [geom]);
  const cur = media[vidPid];
  // prune object URLs whose transcript is gone (new/open project, closed data):
  // a loaded video would otherwise stay retained for the page's lifetime
  const transcripts = useStore((s) => s.transcripts);
  useEffect(() => {
    setMedia((m) => {
      const dead = Object.keys(m).filter((k) => !transcripts[k]);
      if (!dead.length) return m;
      const next = { ...m };
      for (const k of dead) { URL.revokeObjectURL(next[k].url); delete next[k]; }
      return next;
    });
  }, [transcripts]);
  // Keep the seek bridge pointed at the current element + offset. Runs after
  // EVERY render, like syncPip below and for the same reason: leaving a
  // transcript unmounts the <video> (the early return at the bottom) without
  // changing cur/offset/vidPid, so a dep list left the bridge holding a
  // detached node — timecode chips and the line-editor repair loop then drove
  // an invisible element while the one on screen never moved.
  useEffect(() => { registerVideo(videoRef.current, offset, vidPid); });
  // the source is about to change (tab switch / new media): ignore the reset-to-0
  // timeupdate that follows, so it can't clobber the position we'll restore on load
  useEffect(() => { switching.current = true; }, [cur?.url]);
  // Apply the persisted playback rate — unless a line-edit loop owns the rate
  // right now (it restores the dock's rate on stop). Every render, not on
  // [cur, geom.rate]: a remounted <video> defaults to 1× while the button and
  // the speed menu still claim 1.75×.
  useEffect(() => { if (videoRef.current && !isLooping()) videoRef.current.playbackRate = geom.rate; });
  // PiP is entered and left from several places — our button, the video's own
  // native control, the floating window's × and back-to-tab, and the browser
  // itself. The button can only mirror that if it reads the truth rather than
  // its own last click, so the state is DERIVED, never remembered: the floating
  // element must be the one this dock is holding.
  //
  // Runs after EVERY render, not just on the events. Events alone were not
  // enough: a video removed from the document takes its leave event with it (a
  // detached node's events never reach the listener), which is precisely the
  // case that left a lit toggle over a window that was gone. Re-deriving costs
  // one identity comparison, and React drops the re-render when nothing moved.
  // The document listeners stay for the transitions that happen while nothing
  // else is re-rendering.
  const syncPip = useCallback(() => {
    const el = document.pictureInPictureElement;
    const ours = !!videoRef.current && el === videoRef.current;
    setPip(ours);
    // A floating element that ISN'T ours is a leftover no control can reach.
    // Close it rather than leave a dead window on someone's second screen.
    if (el && !ours) void document.exitPictureInPicture().catch(() => { /* already gone */ });
    setPipPid((prev) => (ours ? (prev || vidPidRef.current) : ""));
  }, []);
  // vidPid as a ref: syncPip is a stable callback (the listeners below subscribe
  // once) and must still see which transcript is playing right now
  const vidPidRef = useRef(vidPid);
  useEffect(() => { vidPidRef.current = vidPid; });
  useEffect(syncPip);
  useEffect(() => {
    // A leave on OUR mounted element is the user closing the floating window
    // (the ×, or back-to-tab) — that's a real "turn it off". The programmatic
    // exit when a video-less transcript unmounts the element never gets here:
    // a detached node's leave event doesn't reach the document, which is
    // exactly what lets the intent survive that case.
    const onLeave = (e: Event) => {
      if (e.target === videoRef.current) pipWant.current = false;
      syncPip();
    };
    // …and entering from the VIDEO's own native control is the same "float this"
    // as our button. Recording intent here too keeps the two routes identical:
    // otherwise a native pop-out silently opted out of carrying across tabs.
    const onEnter = (e: Event) => {
      if (e.target === videoRef.current) pipWant.current = true;
      syncPip();
    };
    document.addEventListener("enterpictureinpicture", onEnter);
    document.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      document.removeEventListener("enterpictureinpicture", onEnter);
      document.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, [syncPip]);

  // The clamp in `pos` only runs while rendering, and nothing re-renders on a window
  // resize — so shrinking the window left the dock at its old transform, stranded
  // offscreen with no way to grab it back. Nudge state so the clamp gets to do its job.
  // MUST live above the early return below: hooks cannot be conditional, and this one
  // sitting after it meant the Browse tab ran 20 hooks and a transcript tab 21.
  // The new geom object re-fits too (the fit effect below): a collapsed
  // floating dock is as wide as its controls and its room is the window's left
  // of it — a wider window doesn't resize it, so its observer alone would leave
  // it stepped down for good, and the room is read after this clamp moved it.
  useEffect(() => {
    const onResize = () => setGeom((g) => ({ ...g }));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Space: play/pause. [ / ]: step the playback speed down/up. Global — but not
  // while typing (the line editor, any input), not on a focused control (Space
  // must stay "activate button"), and not while a dialog/popover owns the
  // keyboard (same overlay list App.tsx uses).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== " " && e.key !== "[" && e.key !== "]") return;
      const t = e.target as HTMLElement;
      // role=button covers the div rows every code list is built from: they
      // handle Space themselves and only preventDefault, so without this a
      // Space on a code row applied the code AND toggled playback.
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT"
        || t.tagName === "BUTTON" || t.isContentEditable
        || t.getAttribute("role") === "button") return;
      // the focused <video> already handles Space natively — doubling up nets a no-op
      if (t.tagName === "VIDEO" || t.tagName === "A") return;
      if (overlayOpen()) return;
      const v = videoRef.current;
      if (!v) return;
      e.preventDefault(); // Space would otherwise page-scroll the focused list
      if (e.key === " ") { v.paused ? void v.play() : v.pause(); return; }
      setGeom((g) => {
        const i = SPEEDS.indexOf(g.rate);
        const at = i < 0 ? SPEEDS.indexOf(1) : i; // a rate not in the list steps from 1×
        const j = e.key === "]" ? Math.min(SPEEDS.length - 1, at + 1) : Math.max(0, at - 1);
        return { ...g, rate: SPEEDS[j] };
      });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Off a transcript the dock normally goes away — EXCEPT while its video is
  // floating: then it stays as its collapsed pill, so the play/pause, speed and
  // pop-back controls keep reaching the window on your other screen while you
  // work in the Codebook, Summary or Assist tab.
  // Notes is the one reserved view that keeps the dock: its whole point is a
  // thought mid-playback — audio keeps going, and the Stamp keeps its playhead
  // A popover belongs to the view it was opened in. A keyboard tab change
  // (Tab to another transcript, Enter) never reaches the dismiss hook's
  // mousedown, and an Offset editor left up would then edit the NEW
  // transcript's offset with no media and no trigger on screen. Closed during
  // render, the sanctioned way to follow a changed input.
  const menuFor = `${pid}|${vidPid}|${geom.collapsed}|${docked}`;
  if (moreMenu && moreMenu.for !== menuFor) setMoreMenu(null);
  if (speedMenu && speedMenu.for !== menuFor) setSpeedMenu(null);
  // Carry the host to where the dock lives now. Every render: it is one parent
  // check, and the slot can come and go (the sidebar remounts on a project swap).
  // The LIVE slot, not the rendered slotEl: in the commit that unmounts the
  // sidebar (a tab change to Notes, or with PiP up), slotEl still names the slot
  // being removed — its ref cleanup has just carried the host out, and moving it
  // back in would take the video out of the document until the next render.
  useLayoutEffect(() => {
    const to = docked && slot?.isConnected ? slot : home;
    if (to) moveInto(to, host);
  });
  // After a dock or undock, focus goes to the toggle in its new place (the one
  // that was pressed is gone) — so a keyboard user can take it straight back.
  const focusToggle = useRef(false);
  useLayoutEffect(() => {
    if (!focusToggle.current) return;
    focusToggle.current = false;
    rootEl.current?.querySelector<HTMLElement>(".vdocktoggle")?.focus();
  });
  // the mode (docked, collapsed), text size, position (collapsed, its room) or
  // window (a resize renders a new geom) changed, maybe not the dock's box
  const hourClock = time >= 3600;
  useLayoutEffect(() => { fit(); },
    [fit, docked, canDock, fs, geom, cur?.url, onTranscript, vidPid, pid, hourClock]);

  if (!onTranscript && !(pip && cur) && !(pid === "notes" && cur)) return null;
  // One flag for "show only the pill": collapsed by choice, or showing a video
  // that isn't this tab's — off a transcript entirely, or floating another
  // transcript's media. The offset and sync-to-line controls read the ACTIVE
  // transcript, so they'd be acting on one transcript while the picture is
  // another's; the pill's transport is the only thing that still makes sense.
  const shut = geom.collapsed || !onTranscript || vidPid !== pid;

  const pickMedia = (f: File | undefined) => {
    if (!f) return;
    setUnplayable(null);
    setMedia((m) => {
      if (m[pid]) URL.revokeObjectURL(m[pid].url);
      return { ...m, [pid]: { url: URL.createObjectURL(f), name: f.name } };
    });
  };

  // Not a video or audio file, or a format this browser can't decode: a player that
  // never plays says nothing, so take it away and name the file.
  const onMediaError = () => {
    const v = videoRef.current;
    if (!cur || v?.error?.code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || v.src !== cur.url) return;
    URL.revokeObjectURL(cur.url);
    setMedia((m) => { const next = { ...m }; delete next[vidPid]; return next; });
    setUnplayable({ pid: vidPid, name: cur.name });
    announce(`This browser can't play ${cur.name}.`, { assertive: true });
  };

  // The dock is positioned by TRANSFORM, permanently (see `pos` below) — the drag and
  // the resting state share one rendering path. Two earlier attempts each fixed part
  // of a drop flicker and left a remainder:
  //   1. setGeom-per-mousemove: ~60 React renders/sec re-laying-out a fixed panel with
  //      a 34px blur shadow — the drag was sluggish.
  //   2. transform during the drag, left/bottom at rest: numerically seamless (the
  //      committed position matched the last painted one exactly), yet a one-frame
  //      flash survived on real GPUs, because the drop still SWITCHED RENDERING MODES
  //      (transform -> layout), which re-rasterizes the panel.
  // Now the drop writes the same property with the same value the drag just wrote.
  // There is no handoff left to flicker.
  const startDrag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button,input")) return;
    // closest, not parentElement: both bars drag now (vhead sits on .vdock, vctrl on .vbody)
    const el = (e.currentTarget as HTMLElement).closest(".vdock") as HTMLElement;
    const r = el.getBoundingClientRect();
    // If the dock has never been dragged it sits on the CSS default (right:24/bottom:24)
    // with no transform. Convert to transform positioning NOW, before any movement —
    // same place, so nothing visibly changes, and every later write is absolute.
    if (geom.r === null || geom.bottom === null)
      flushSync(() => setGeom((g) => ({ ...g, r: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom })));
    const x0 = e.clientX, y0 = e.clientY, w0 = r.width;
    const br = window.innerWidth - r.right, bb = window.innerHeight - r.bottom; // where this drag starts from
    // Clamp DURING the drag, with the same bounds the render uses (keep a 60px grab
    // handle on screen) — an unclamped drag with a clamped commit relocated the dock
    // on edge drops.
    let tr = br, tb = bb, raf = 0;
    const move = (ev: MouseEvent) => {
      // dragging right = a smaller right-offset
      tr = Math.max(60 - w0, Math.min(br - (ev.clientX - x0), window.innerWidth - 60));
      tb = Math.max(0, Math.min(bb - (ev.clientY - y0), window.innerHeight - 40));
      // coalesce to one write per frame; a mouse can out-pace the display
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        el.style.transform = `translate3d(${-tr}px, ${-tb}px, 0)`;
      });
    };
    const up = () => {
      if (raf) cancelAnimationFrame(raf);
      // One task, so no paint can interleave: write the final transform imperatively
      // (a no-op if the last rAF already did), then commit the SAME numbers — React's
      // render re-writes the identical transform string. The compositor sees no change.
      el.style.transform = `translate3d(${-tr}px, ${-tb}px, 0)`;
      flushSync(() => setGeom((g) => ({ ...g, r: tr, bottom: tb })));
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };

  // Resize like the drag: imperative writes during the gesture, ONE commit on release.
  // The old version setGeom'd on every mousemove — ~60 full re-renders/sec of this whole
  // dock (video element and all) plus reconciliation, which is what made it sluggish.
  // Width is a layout property so the panel still reflows per frame, but that is far
  // cheaper than a React render each frame, and it's rAF-coalesced to one write per frame.
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const el = (e.currentTarget as HTMLElement).closest(".vdock") as HTMLElement;
    // start from the width on screen: a width stored on a narrower window may be
    // under today's minimum, and a click with no move must not write it back
    const b0 = widthBounds(window.innerWidth);
    const x0 = e.clientX, w0 = Math.min(Math.max(geom.w, b0.min), b0.max);
    let w = w0, raf = 0;
    const move = (ev: MouseEvent) => {
      // right edge is the anchor, so the handle rides the LEFT edge: drag left = wider
      const b = widthBounds(window.innerWidth);
      w = Math.max(b.min, Math.min(w0 - (ev.clientX - x0), b.max));
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; el.style.width = `${w}px`; });
    };
    const up = () => {
      if (raf) cancelAnimationFrame(raf);
      el.style.width = `${w}px`;
      flushSync(() => setGeom((g) => ({ ...g, w })));
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
  };

  const setDocked = (d: boolean) => {
    focusToggle.current = true;
    setGeom((g) => ({ ...g, docked: d }));
    announce(d ? "Video docked in the sidebar, under Events." : "Video floating over the transcript.");
  };
  // a popover's anchor (menuPlace), tagged with the view it belongs to.
  // The rect BEFORE setState: React nulls currentTarget after dispatch, and
  // the functional updater may run later than the handler.
  const anchor = (e: React.MouseEvent, rows: number): MenuAt =>
    ({ ...menuPlace((e.currentTarget as HTMLElement).getBoundingClientRect(), rows, fs, window.innerHeight), for: menuFor });
  const toggleShut = () => setGeom((g) => ({ ...g, collapsed: !g.collapsed }));
  const togglePlay = () => { const v = videoRef.current; if (!v) return; v.paused ? void v.play() : v.pause(); };
  const setRate = (rate: number) => setGeom((g) => ({ ...g, rate }));
  // Pop the video into the browser's picture-in-picture window — a real window
  // that moves to another monitor while the SAME element keeps answering every
  // dock control (play/pause, speed, offset, sync). Audio-only media rejects;
  // the catch keeps that (and unsupported browsers) a silent no-op.
  const togglePip = async () => {
    const v = videoRef.current; if (!v) return;
    try {
      // identity, not truthiness: only OUR video floating means "click = bring it back"
      if (document.pictureInPictureElement === v) {
        pipWant.current = false; // an explicit "off" — don't re-enter on the next tab
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
        pipWant.current = true; // only a SUCCESSFUL entry records the intent
      }
    } catch { /* audio-only source, or PiP unavailable */ }
  };

  // remember this tab's position as it plays; restore it when its source loads
  const onTimeUpdate = () => {
    const v = videoRef.current; if (!v) return;
    if (!switching.current) lastTime.current[vidPid] = v.currentTime;
    setTime(v.currentTime);
  };
  const onLoaded = () => {
    const v = videoRef.current; if (!v) return;
    const t = lastTime.current[vidPid];
    if (t != null && t > 0.05) v.currentTime = t;
    switching.current = false;
    // functional bump: plain setTime(0) with time already 0 bails out of the
    // re-render, leaving Mark's disabled state reading the pre-registration null
    setTime((old) => (old === v.currentTime ? v.currentTime + 1e-6 : v.currentTime));
    // `playing` survives the unmount but the element does not: returning to a
    // transcript you left mid-playback showed a Pause icon (and announced
    // "Pause") over a paused video. Re-seed both from the element.
    setPlaying(!v.paused);
    // Standing PiP intent + a fresh source and no window up = we're arriving on
    // a transcript with media after PiP was force-closed elsewhere — re-enter.
    // Here (metadata ready) and not earlier: PiP rejects on an unloaded video.
    // The tab click that brought us here is the transient user activation this
    // call spends; if the browser refuses anyway, the toggle just stays off.
    if (pipWant.current && !document.pictureInPictureElement && document.pictureInPictureEnabled)
      void v.requestPictureInPicture().catch(() => { /* no activation, or audio-only */ });
  };
  // H:MM:SS only once there's an hour to show
  const clock = (s: number) => {
    const t = Math.floor(Math.max(0, s));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), ss = t % 60;
    const two = (n: number) => String(n).padStart(2, "0");
    return h ? `${h}:${two(m)}:${two(ss)}` : `${two(m)}:${two(ss)}`;
  };

  // Feature: jump the transcript to whatever is playing now. The line's position in the
  // video is tsToSec(line.ts) + offset; the line being spoken is the last one whose video
  // start is at or before the playhead. Select it (undoable) and scroll it into view.
  const syncToLine = () => {
    const v = videoRef.current; if (!v) return;
    const t = v.currentTime;
    // the transcript whose media is playing — the button only shows when that is
    // the active one, and keying it to the video keeps the two from ever diverging
    const lines = useStore.getState().transcripts[vidPid]?.lines ?? [];
    let best = -1, bestT = -Infinity;
    for (const l of lines) {
      const s = tsToSec(l.ts);
      if (s === null) continue;
      const vt = s + offset;
      if (vt <= t + 0.001 && vt > bestT) { bestT = vt; best = l.id; }
    }
    if (best < 0) best = lines[0]?.id ?? -1; // before the first timed line
    if (best < 0) return;
    const st = useStore.getState();
    st.pushSelUndo(); st.startSelection(best); st.endSelGesture();
    st.scrollToLine(best);
  };

  // Positioned by transform off a right:0/bottom:0 anchor — the same property the
  // drag writes, so drag and rest are one rendering path (see startDrag). The
  // negative translate keeps the BOTTOM-RIGHT corner pinned when collapse/expand
  // changes the height OR width (the corner is where the toggle button lives).
  // Clamped so a drag (or a position persisted from a larger window) can't strand
  // the dock offscreen with no way to grab it back.
  // clamp against the width actually RENDERED: an expanded dock dragged far left
  // (legitimate negative r) that then collapses to ~150px would otherwise sit
  // entirely offscreen, persisted, with nothing left to grab
  const effW = shut ? 150 : geom.w;
  // the expanded width: the one on screen, the slider's value, inside its range
  const wb = widthBounds(window.innerWidth);
  const renderedW = Math.min(Math.max(cur ? geom.w : MIN_W, wb.min), wb.max);
  const pos = geom.r !== null && geom.bottom !== null
    ? {
        right: 0, bottom: 0, left: "auto" as const, top: "auto" as const,
        transform: `translate3d(${-Math.max(60 - effW, Math.min(geom.r, window.innerWidth - 60))}px, ${
          -Math.max(0, Math.min(geom.bottom, window.innerHeight - 40))}px, 0)`,
      }
    : { right: DEFAULT_RIGHT, bottom: `max(0px, min(${DEFAULT_BOTTOM}, calc(100dvh - ${dockH}px - 8px)))` };

  // the transcript actions only make sense on the transcript the media is filed
  // under: an event goes to that transcript, the jump selects one of its lines
  const owning = onTranscript && vidPid === pid;
  const markAt = () => {
    const t = playheadSec();
    if (t !== null) useStore.getState().setEventAt(t);
  };
  // disabled during the pre-roll (offset puts the playhead before the
  // transcript): a click that silently recorded nothing would lose a live
  // observation. `time` re-renders on timeupdate, so this tracks.
  const preRoll = playheadSec() === null;
  const markTitle = preRoll
    ? "The playhead is before the transcript starts \u2014 nothing to mark yet"
    : "Add a session event at the playhead";
  const syncTitle = "Select the transcript line playing now, and scroll to it";
  const stepper = (
    <div className="stepper">
      <button onClick={() => setOffset(offset - 1)} title="−1s" aria-label="Decrease offset by 1 second">−</button>
      <OffsetInput value={offset} onChange={setOffset} />
      <button onClick={() => setOffset(offset + 1)} title="+1s" aria-label="Increase offset by 1 second">+</button>
    </div>
  );
  // ⋯, in whichever row is out of room: the top strip (level 2) or the collapsed bar (3);
  // docked and expanded, always, holding Offset and change media (and the row's
  // two transcript actions once they leave it, level 3)
  const moreButton = (
    <button className="vbtn icononly vmorebtn" ref={moreBtn}
      onClick={(e) => { const a = anchor(e, 5); setMoreMenu((m) => (m ? null : a)); }}
      title="More video controls" aria-label="More video controls"
      aria-haspopup="dialog" aria-expanded={moreMenu !== null}>
      <Icon name="dots" size={fs + 2} />
    </button>
  );
  // Dock and undock: one button that moves the whole player between the sidebar
  // and the floating panel. Offered only where docking can hold (see canDock).
  const dockToggle = canDock && (
    <button className="vbtn icononly ghost vdocktoggle" onClick={() => setDocked(!docked)}
      title={docked ? "Undock: float the video over the transcript" : "Dock the video in the sidebar, under Events"}
      aria-label={docked ? "Undock the video, float it over the transcript" : "Dock the video in the sidebar"}>
      <Icon name={docked ? "dock-out" : "dock-in"} size={fs + 2} />
    </button>
  );

  const tree = (
    // Docked: a labelled region in the sidebar, Events' own header pattern, no
    // card (no accent border, no shadow, no drag, no position). Floating: the
    // card, accent-bordered so it is found at a glance. ONE element either way,
    // so the <video> inside is never recreated by a mode change.
    <div ref={dockRef}
      className={"vdock" + (shut ? " collapsed" : "")
        + (docked ? " docked" : geom.r === null || geom.bottom === null ? " atrest" : "")}
      role={docked ? "region" : undefined} aria-label={docked ? "Video" : undefined}
      // docked: the picture row's height (video.css), when one was dragged
      // (not without media: the "Choose video/audio" prompt takes its own height)
      style={docked ? dockVars(cur ? vidH : 0) : {
        // collapsed: shrink to the controls (grip + transport + expand), no title —
        // a minimised dock shouldn't cost a filename's width of screen.
        // expanded: floor the width by the text size — magnified chrome in a 380px
        // dock wraps into a three-row jumble. A dragged width wins above the floor.
        width: shut ? "auto" : renderedW,
        fontSize: fs, ...pos,
      }}>
      {/* docked and open: the divider between Events and the video, which sets
          the picture's height — the codes give the room, never Events */}
      {docked && !shut && cur && (
        <HeightGrip height={picH} label="Resize the video" {...VIDEO_H} room={codesRoom}
          hint="Drag, or use the arrow keys, to resize. Double-click or press Enter for its natural height."
          onReset={() => useStore.getState().setUi({ videoDockHeight: 0 })}
          target={(g) => g.parentElement!.querySelector("video")!}
          // null: back to the stored height (a drag that ended where it began, a reset)
          preview={(h) => { for (const [k, v] of Object.entries(dockVars(h ?? useStore.getState().ui.videoDockHeight))) rootEl.current?.style.setProperty(k, v); }}
          onHeight={(h) => useStore.getState().setUi({ videoDockHeight: h })} />
      )}
      {docked && (
        <div className="evhead">
          <button className="evheadmain" aria-expanded={!shut} onClick={toggleShut}
            title={shut ? "Show the video" : "Collapse to audio"}>
            <Icon name={shut ? "chevron-up" : "chevron-down"} size={fs} />
            <span className="evtitle">Video</span>
            {cur && <span className="cnt" title={vidPid === pid ? cur.name : `${vidPid} — ${cur.name}`}>{clock(time)}</span>}
          </button>
          {dockToggle}
        </div>
      )}
      {cur ? (
        <div className="vbody">
          {/* docked, there is no top strip: its actions join the one row below
              the picture, and Offset and change media live in ⋯ */}
          {!shut && !docked && (
            <div className="vctrl" onMouseDown={startDrag}>
              {/* top control: find the current playback position in the transcript.
                  Floating, the strip is also a drag handle (like vhead) — buttons/inputs opt out. */}
              <button className="vbtn vlab" onClick={syncToLine} title={syncTitle}
                aria-label="Go to the transcript line playing now">
                <Icon name="target" size={fs + 2} /> <span className="vlbl">Transcript</span>
              </button>
              {/* the twin of "Transcript": that one takes the playhead TO the text,
                  this one leaves a note AT the playhead. Only offered while you're
                  on the transcript the media belongs to — an event is filed against
                  that transcript, so marking from another tab would file it wrong. */}
              {owning && (
                <button className="vbtn vlab accentline" disabled={preRoll} onClick={markAt}
                  title={markTitle} aria-label="Add a session event at the playhead">
                  <Icon name="bookmark" size={fs + 2} /> <span className="vlbl">Mark</span>
                </button>
              )}
              <span style={{ flex: 1 }} />
              <div className="vminor">
                <span className="vlabel">Offset</span>
                {stepper}
                <span className="unit">s</span>
                <button className="vbtn icononly" onClick={() => fileRef.current?.click()}
                  title="Change media" aria-label="Change media">
                  <Icon name="reload" size={fs + 2} />
                </button>
              </div>
              {moreButton}
            </div>
          )}
          {/* stays mounted when collapsed (0x0) so audio keeps playing but the
              video's dimensions don't affect the collapsed bar's auto width */}
          <video ref={videoRef} src={cur.url} controls aria-label={cur.name}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
            onTimeUpdate={onTimeUpdate} onLoadedMetadata={onLoaded} onError={onMediaError}
            // docked, 100% of its grid row, which gives way first on a short sidebar (video.css)
            style={{ width: shut ? 0 : "100%", height: shut ? 0 : docked ? "100%" : "auto", display: "block", background: "#000" }} />
        </div>
      ) : (!shut && (
        <div className="vbody">
          <div className="vempty">
            <div>{unplayable?.pid === pid ? `This browser can't play ${unplayable.name}.` : `No media loaded for ${pid}.`}</div>
            <button className="btn" style={{ marginTop: 8 }} onClick={() => fileRef.current?.click()}>Choose video/audio</button>
          </div>
        </div>
      ))}

      {/* docked with nothing loaded, the header says it all */}
      {!(docked && !cur) && (
      <div className="vhead" onMouseDown={docked ? undefined : startDrag}>
        {/* docked, the grip, timecode and collapse live in the section header */}
        {!docked && <span className="vgrip" aria-hidden="true"><Icon name="grip-horizontal" size={fs + 1} /></span>}
        {/* minimised with media: controls only — the timecode returns on expand.
            With media it's the playhead (the filename lives in its tooltip);
            with none, a plain "Video" label — a bare grip and chevron says
            nothing about what it is. */}
        {!docked && !(shut && cur) && (
          <span className={"vtitle" + (cur ? " vclock" : "")}
            // when the picture belongs to another transcript (a floating video
            // held while you work elsewhere), say whose — the filename alone
            // wouldn't tell you why this tab is showing someone else's video
            title={cur ? (vidPid === pid ? cur.name : `${vidPid} — ${cur.name}`) : undefined}>
            {cur ? clock(time) : "Video"}
          </span>
        )}
        <span className="vspacer" />
        {cur && (
          <>
            {/* minimised, or docked: the two transcript actions ride along as
                icon-only buttons (floating and expanded, their labelled forms
                live in the top strip), left of play, behind the same
                owning-transcript guard as up there. Docked, ⋯ ends the row. */}
            {(shut || docked) && owning && (
              <>
                <button className="vbtn icononly vshort" data-act="sync" onClick={syncToLine} title={syncTitle}
                  aria-label="Go to the transcript line playing now">
                  <Icon name="target" size={fs + 2} />
                </button>
                <button className="vbtn icononly accentline vshort" data-act="mark" disabled={preRoll} onClick={markAt}
                  title={markTitle} aria-label="Add a session event at the playhead">
                  <Icon name="bookmark" size={fs + 2} />
                </button>
                {!docked && moreButton}
              </>
            )}
            <button className="vbtn playbtn" onClick={togglePlay} title="Play / pause"
              aria-label={playing ? "Pause" : "Play"}>
              <Icon name={playing ? "pause" : "play"} size={fs} />
            </button>
            {"pictureInPictureEnabled" in document && document.pictureInPictureEnabled && (
              <button className={"vbtn icononly vpip" + (pip ? " on" : "")} data-act="pip" onClick={() => void togglePip()}
                title={pip ? "Bring the video back to the dock" : "Pop the video out — a floating window you can move to another screen; every control here still drives it"}
                aria-label={pip ? "Exit picture-in-picture" : "Open picture-in-picture"} aria-pressed={pip}>
                <Icon name="pip" size={fs + 2} />
              </button>
            )}
            {/* speed lives in a popover now — ten steps would not fit as pills */}
            <div className="vspeedwrap" ref={speedRef}>
              <button className={"vbtn speed" + (speedMenu ? " on" : "")}
                onClick={(e) => { const a = anchor(e, SPEEDS.length); setSpeedMenu((m) => (m ? null : a)); }}
                title="Playback speed"
                aria-haspopup="menu" aria-expanded={speedMenu !== null}>{geom.rate}×</button>
              {/* PORTALED to body: .vdock is overflow:hidden AND transformed, so a
                  fixed child would position against the dock (not the viewport) and
                  get clipped at its top edge. The dismiss hook's ignore predicate
                  (above) covers the portal. */}
              {speedMenu && createPortal(
                <div className={"vspeedmenu" + (speedMenu.up ? "" : " down")}
                  role="menu" aria-label="Playback speed"
                  style={{ left: speedMenu.x, top: speedMenu.y, maxHeight: speedMenu.maxH, fontSize: fs }}>
                  {SPEEDS.map((s) => (
                    <button key={s} role="menuitemradio" aria-checked={geom.rate === s}
                      className={"vspeeditem" + (geom.rate === s ? " on" : "")}
                      onClick={() => { setRate(s); setSpeedMenu(null); }}>
                      {/* the ✓ is the non-colour cue for the current rate — the
                          accent fill alone would be colour-only signalling */}
                      {s}×{geom.rate === s ? " ✓" : ""}</button>
                  ))}
                </div>, document.body)}
            </div>
            {docked && owning && moreButton}
          </>
        )}
        {!docked && dockToggle}
        {/* ghost, not a bordered pill: it's a panel affordance (collapse), and
            looked like a sibling of the speed control when framed the same way.
            Off a transcript the pill can't expand (there's nothing to expand
            INTO), so the chevron would be a button that does nothing — hidden. */}
        {!docked && onTranscript && (
          <button className="vbtn icononly ghost" onClick={toggleShut}
            title={shut ? "Expand" : "Collapse to audio"}
            aria-label={shut ? "Expand the video dock" : "Collapse the video dock to audio"}
            aria-expanded={!shut}>
            <Icon name={shut ? "chevron-up" : "chevron-down"} size={fs + 3} />
          </button>
        )}
      </div>
      )}
      {moreMenu && createPortal(
        // the row's transcript actions once they've left it; expanded, offset and media
        <div ref={moreRef} className={"vspeedmenu vmore" + (moreMenu.up ? "" : " down")}
          role="dialog" aria-label="More video controls" onKeyDown={moreArrows}
          style={{ left: moreMenu.x, top: moreMenu.y, maxHeight: moreMenu.maxH, fontSize: fs }}>
          {/* live, from the level: what the row has given up right now */}
          {(shut || (docked && level >= 3)) && (
            <>
              <button className="vspeeditem" data-act="sync" onClick={() => { setMoreMenu(null); syncToLine(); }} title={syncTitle}>
                <Icon name="target" size={fs + 2} /> Go to the line playing now
              </button>
              <button className="vspeeditem" data-act="mark" disabled={preRoll} title={markTitle}
                onClick={() => { setMoreMenu(null); markAt(); }}>
                <Icon name="bookmark" size={fs + 2} /> Mark an event here
              </button>
            </>
          )}
          {docked && level >= 4 && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled && (
            <button className="vspeeditem" data-act="pip" aria-pressed={pip} onClick={() => { setMoreMenu(null); void togglePip(); }}>
              <Icon name="pip" size={fs + 2} /> {pip ? "Bring the video back" : "Picture-in-picture"}
            </button>
          )}
          {!shut && (
            <>
              <div className="vmorerow">
                <span className="vlabel">Offset</span>{stepper}<span className="unit">s</span>
              </div>
              <button className="vspeeditem" onClick={() => { setMoreMenu(null); fileRef.current?.click(); }}>
                <Icon name="reload" size={fs + 2} /> Change media…
              </button>
            </>
          )}
        </div>, document.body)}
      {/* Resize lives on the BAR's corner, not over the video picture. A focusable
          slider, not a bare mousedown target: dragging is the only way to size the
          dock, and a drag is exactly what a tremor or a keyboard-only user cannot
          do. Arrows step, Home/End take the extremes. Floating only: docked, the
          sidebar's own edge sizes it. */}
      {cur && !shut && !docked && (
        <div className="vresize" onMouseDown={startResize} title="Resize"
          role="slider" tabIndex={0} aria-label="Video dock width"
          aria-valuemin={Math.round(wb.min)} aria-valuemax={Math.round(wb.max)}
          aria-valuenow={Math.round(renderedW)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 80 : 20;
            const to = (w: number) => {
              e.preventDefault();
              setGeom((g) => ({ ...g, w: Math.max(wb.min, Math.min(w, wb.max)) }));
            };
            // from the width on screen, so a step always moves what you see
            if (e.key === "ArrowLeft" || e.key === "ArrowUp") to(renderedW + step);
            else if (e.key === "ArrowRight" || e.key === "ArrowDown") to(renderedW - step);
            else if (e.key === "Home") to(wb.min);
            else if (e.key === "End") to(wb.max);
          }} />
      )}
      <input ref={fileRef} type="file" accept="video/*,audio/*" style={{ display: "none" }}
        onChange={(e) => { pickMedia(e.target.files?.[0]); e.target.value = ""; }} />
    </div>
  );
  // the floating home stays in App's tree, where #app.zen's custom properties reach it
  return (
    <>
      <div ref={homeRef} className="vhost" />
      {createPortal(tree, host)}
    </>
  );
}
