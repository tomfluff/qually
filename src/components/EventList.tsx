// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The session's events as an index. Clicking one scrolls the transcript to where
// the note was made — the list is a way BACK INTO the transcript, not a place to
// read.
//
// Two orders, because a log gets read two ways: BY TYPE (what kinds of thing
// happened, and how often) and BY TIME (what happened next). The choice and the
// list's height persist; which groups you had folded does not — that belongs to the
// transcript you were reading, not to the next study.
import { useMemo, useRef, useState } from "react";
import { clampEventHeight, EVENT_H, useStore } from "../state/store";
import { useMarkerColors, useMarkers } from "../useMarkers";
import { fmtLike, markerColor, markerKey, type Marker } from "../markers";
import { openColorPicker } from "../colorPicker";
import { useClampToViewport, useDismiss, useMenuArrows, useMenuFocus } from "../usePopover";
import { Icon } from "./Icon";

// How much taller a sidebar panel may grow by taking from the code list: down
// to its minimum, and no further — past that, the flex layout would take the
// rest from the docked video's picture (it gives way first, video.css).
export const codesRoom = () => {
  const cl = document.querySelector<HTMLElement>("#sidebar .codeList");
  return cl ? Math.max(0, cl.getBoundingClientRect().height - parseFloat(getComputedStyle(cl).minHeight || "0")) : 0;
};
// Events trades only with the codes while a docked video is open (so the video
// keeps its height); with none, it may grow past them and the sidebar scrolls.
const eventsRoom = () => (document.querySelector(".vdock.docked:not(.collapsed)") ? codesRoom() : Infinity);

export function EventList({ pid }: { pid: string }) {
  const { list, lineOf, offset, tsSample } = useMarkers(pid);
  const colors = useMarkerColors();
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const height = useStore((s) => s.ui.eventListHeight);
  const sort = useStore((s) => s.ui.eventSort);
  const setUi = useStore((s) => s.setUi);
  const [open, setOpen] = useState(true);
  const [shut, setShut] = useState<string[]>([]); // groups explicitly collapsed
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);

  // by event/code, in first-appearance (i.e. time) order — the order the session ran
  const groups = useMemo(() => {
    const by = new Map<string, Marker[]>();
    for (const m of list) {
      const k = markerKey(m);
      const cur = by.get(k);
      if (cur) cur.push(m); else by.set(k, [m]);
    }
    return [...by.entries()];
  }, [list]);

  if (!list.length) return null;

  const jump = (m: Marker) => {
    const line = lineOf.get(m.mid);
    if (line !== undefined) useStore.getState().jumpTo(pid, line);
  };
  // one row per event: the time leads (it's what you scan), the text is clipped —
  // no tooltip; the click lands you on the full note in the transcript anyway
  const row = (m: Marker, withDot: boolean) => (
    <button key={m.mid} className={"evitem" + (withDot ? " flat" : "")}
      onClick={() => jump(m)}>
      <span className="evtime">{fmtLike(m.t - offset, tsSample)}</span>
      {withDot && <span className="evdot" style={{ background: markerColor(markerKey(m), colors) }} />}
      {/* no note: the type stands in — bracketed italics, as in the transcript row */}
      <span className="evtext">{m.label || <em className="mkempty">({markerKey(m)})</em>}</span>
    </button>
  );

  return (
    <div className="eventList" style={open ? { height: clampEventHeight(height) } : undefined}>
      {/* drag to resize, above the header so it reads as the boundary between the
          codes and the events — same gesture as the sidebar's own edge */}
      {open && <HeightGrip height={height} {...EVENT_H} room={eventsRoom}
          onHeight={(h) => setUi({ eventListHeight: clampEventHeight(h) })} />}
      <div className="evhead">
        <button className="evheadmain" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? "chevron-down" : "chevron-up"} size={fs} />
          <span className="evtitle">Events</span>
          <span className="cnt">{list.length}</span>
        </button>
        {open && (
          <button className="sortchip" onClick={() => setUi({ eventSort: sort === "type" ? "time" : "type" })}
            title={sort === "type" ? "Grouped by type — switch to time order" : "In time order — switch to grouping by type"}
            aria-label={sort === "type" ? "Grouped by type. Switch to time order." : "In time order. Switch to grouping by type."}>
            {sort === "type" ? "By type" : "By time"}
          </button>
        )}
      </div>
      {open && (
        <div className="evgroups nicescroll">
          {sort === "time"
            ? list.map((m) => row(m, true))
            : groups.map(([key, ms]) => {
              const closed = shut.includes(key);
              return (
                <div key={key} className="evgroup">
                  <button className="evgrouphead" aria-expanded={!closed}
                    onClick={() => setShut((c) => closed ? c.filter((k) => k !== key) : [...c, key])}
                    // right-click the TYPE: rename / recolor — the codebook's code
                    // menu, for event types (the dot keeps its direct recolor too)
                    onContextMenu={(e) => { e.preventDefault(); setMenu({ key, x: e.clientX, y: e.clientY }); }}>
                    {/* right = folded shut, down = spilled open — the file-tree convention */}
                    <Icon name={closed ? "chevron-right" : "chevron-down"} size={fs - 1} />
                    <span className="evdot" style={{ background: markerColor(key, colors) }}
                      title="Right-click to recolor"
                      onContextMenu={(e) => {
                        e.preventDefault(); e.stopPropagation();
                        openColorPicker(markerColor(key, colors),
                          (v) => useStore.getState().setMarkerColor(key, v), e.currentTarget);
                      }} />
                    <span className="evname">{key}</span>
                    <span className="cnt">{ms.length}</span>
                  </button>
                  {!closed && ms.map((m) => row(m, false))}
                </div>
              );
            })}
        </div>
      )}
      {menu && <TypeMenu evkey={menu.key} x={menu.x} y={menu.y} colors={colors}
        onClose={() => setMenu(null)} />}
    </div>
  );
}

// Right-click menu for an event type: rename every event of the type, or recolor
// it — the tab menu's shape, the codebook menu's verbs.
function TypeMenu({ evkey, x, y, colors, onClose }: {
  evkey: string; x: number; y: number; colors: Record<string, string>; onClose: () => void;
}) {
  const fs = useStore((s) => s.ui.sidebarFontSize);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(evkey);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  // renaming re-keys the group rows, so the opener can be gone on close
  const opener = useMenuFocus(ref, { home: ".eventList" });
  const arrows = useMenuArrows(ref);
  // the events sit at the bottom of the sidebar, so this opens where there is
  // least room below; the rename form is taller than the menu, hence `renaming`
  useClampToViewport(ref, [x, y, renaming, fs]);
  const commit = () => {
    useStore.getState().renameMarkerType(evkey, name);
    onClose();
  };
  return (
    <div className="ctxmenu" ref={ref} role="menu" aria-label={`Event type ${evkey}`} onKeyDown={arrows}
      style={{ left: x, top: y, fontSize: fs }}>
      <div className="ctxhead">{evkey}</div>
      {!renaming ? (
        <button role="menuitem" onClick={() => setRenaming(true)}>
          <Icon name="pencil" size={fs + 2} /> Rename…
        </button>
      ) : (
        <div className="ctxform">
          <input value={name} autoFocus aria-label={`New name for ${evkey}`}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              else if (e.key === "Escape") { e.stopPropagation(); onClose(); }
            }} />
          <div className="ctxrow">
            <button className="btn" onClick={commit}>Rename</button>
            <button className="btn" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
      <button role="menuitem" onClick={() => {
        onClose();
        openColorPicker(markerColor(evkey, colors),
          (v) => useStore.getState().setMarkerColor(evkey, v), { x, y }, opener.current); // the menu's own spot: Enter has no pointer position
      }}>
        <span className="evdot" style={{ background: markerColor(evkey, colors) }} /> Change color…
      </button>
    </div>
  );
}

// Horizontal twin of the panel Resizer: drag (or arrow) the top edge to give the
// events list more or less of the sidebar. Reports the height it should become;
// the caller clamps, so a drag past either bound simply stops.
// While the drag runs the height is previewed IMPERATIVELY (panel.style.height)
// and committed once on release — the same bargain the panel Resizer struck, and
// for the same reason: a store write per mousemove re-renders every subscriber of
// `ui` on every pixel. That was survivable behind the transcript's list and not
// behind the Codebook, which recomputes code counts and the excerpt pane on each
// one, so the set-aside shelf dragged in steps while the events list looked fine.
// `min`/`max` bound the preview too, so the panel never overshoots and snaps
// back, and they are the separator's announced range.
// `target` is the box the grip sizes (its parent, unless told otherwise) and
// `preview` how a drag shows it before the commit. `room` is how much taller it
// may grow right now (the code list's slack, docked under a video): checked
// on each drag and key press, since it changes as the panels around it do.
// Nothing is saved unless the height actually changed: a click, or an arrow
// with no room, must not pin the height on screen (a video at its natural
// height, or one a short window has squeezed), and a drag that ends where it
// began puts the panel back as the store has it (`preview(null)`).
// `onReset` (double-click, or Enter) gives the panel back its natural size,
// where it has one. `height` is the panel as drawn: the separator's value, and
// its range widens to hold one the window has squeezed under `min`.
// One arrow press on a divider: the height to save, or null when the press
// would change nothing drawn — up with no room (even on a panel squeezed under
// the floor, which the clamp would otherwise lift to it), or down on a panel
// the window has already squeezed under the floor (saving the floor there would
// only lower the preference, and keep it small once the window grows again).
export function gripKeyStep(key: "ArrowUp" | "ArrowDown", drawn: number, room: number, min: number, max: number): number | null {
  if (key === "ArrowUp" && room <= 0) return null;
  const clamp = (h: number) => Math.max(min, Math.min(max, h));
  const to = clamp(drawn + (key === "ArrowUp" ? Math.min(16, room) : -16));
  return (key === "ArrowUp" ? to > drawn + 0.5 : to < drawn - 0.5) ? to : null;
}

export function HeightGrip({ height, onHeight, label = "Resize the events list",
  min, max, target = (g) => g.parentElement as HTMLElement, preview, room, onReset, hint }: {
  height: number; onHeight: (h: number) => void; label?: string; min: number; max: number;
  target?: (grip: HTMLElement) => HTMLElement; preview?: (h: number | null) => void; room?: () => number;
  onReset?: () => void; hint?: string;
}) {
  const clamp = (h: number) => Math.max(min, Math.min(max, h));
  const reset = onReset && (() => { onReset(); preview?.(null); });
  const now = Math.round(height);
  const down = (e: React.MouseEvent) => {
    e.preventDefault();
    const panel = target(e.currentTarget as HTMLElement);
    const startY = e.clientY;
    const startH = panel.getBoundingClientRect().height;
    const was = panel.style.height;
    const most = startH + (room?.() ?? Infinity);
    let last = startH;
    const move = (ev: MouseEvent) => {
      // released outside the window: the mouseup never reached us, so this stray
      // move is the first we hear of it — commit rather than drag on
      if (ev.buttons === 0) { up(); return; }
      last = Math.min(most, clamp(startH - (ev.clientY - startY))); // drag up = taller
      if (preview) preview(last); else panel.style.height = `${last}px`;
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      document.body.style.cursor = "";
      if (last !== startH) onHeight(last); // one store write per drag, none for a click
      else if (preview) preview(null); else panel.style.height = was;
    };
    document.body.style.cursor = "row-resize";
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };
  return (
    <div className="evgrip" role="separator" aria-orientation="horizontal" tabIndex={0}
      aria-label={label} title={hint} aria-valuemin={Math.min(min, now)} aria-valuemax={Math.max(max, now)} aria-valuenow={now}
      onMouseDown={down} onDoubleClick={reset}
      onKeyDown={(e) => {
        if (e.key === "Enter" && reset) { e.preventDefault(); e.stopPropagation(); reset(); return; }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        // the divider's arrow, not the transcript's: App's window handler
        // would also move the coding selection on the same press
        e.preventDefault(); e.stopPropagation();
        // from the height on screen (a natural-height video has no stored one)
        const drawn = target(e.currentTarget as HTMLElement).getBoundingClientRect().height;
        const to = gripKeyStep(e.key, drawn, room?.() ?? Infinity, min, max);
        if (to !== null) onHeight(to);
      }} />
  );
}
