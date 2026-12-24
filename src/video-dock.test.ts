// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The video dock's two modes: docked in the code sidebar under Events (the
// default), or floating over the transcript. And its rows of controls, which
// collapse in measured steps rather than wrap.
import { test, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { gripKeyStep } from "./components/EventList";
import { loadGeom, VDOCK_GATES, vdockLevel, widthBounds, menuPlace } from "./components/VideoDock";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
let stored: string | null = null;
beforeEach(() => {
  stored = null;
  Object.assign(globalThis, {
    localStorage: { getItem: () => stored, setItem: (_k: string, v: string) => { stored = v; } },
    window: { innerWidth: 1440 },
  });
});

test("a first visit docks the video in the sidebar", () => {
  expect(loadGeom().docked).toBe(true);
});

test("the mode is kept with the dock's other settings, and a garbled one falls back to docked", () => {
  stored = JSON.stringify({ w: 400, collapsed: false, rate: 1.5, docked: false });
  expect(loadGeom()).toMatchObject({ docked: false, w: 400, rate: 1.5 });
  stored = JSON.stringify({ w: 400, docked: true });
  expect(loadGeom().docked).toBe(true);
  // settings saved before the mode existed, or hand-edited into nonsense
  stored = JSON.stringify({ w: 400, collapsed: true, rate: 1 });
  expect(loadGeom().docked).toBe(true);
  stored = JSON.stringify({ docked: "no" });
  expect(loadGeom().docked).toBe(true);
});

test("the mode is saved under the same key as the rest of the dock", () => {
  // persisted as the whole geom object, so the docked flag rides along
  expect(src("./components/VideoDock.tsx")).toMatch(/localStorage\.setItem\("coding-app-dock", JSON\.stringify\(geom\)\)/);
});

test("a narrow dock goes icon-only first, then moves Offset into the ⋯ menu, never wrapping", () => {
  const css = src("./styles/video.css");
  // the strips never wrap, and nothing hides Offset outright any more
  expect(css).toMatch(/\.vctrl \{[^}]*flex-wrap:nowrap/);
  expect(css).not.toMatch(/@container/);
  // 1: labels go; 2: the offset group goes and ⋯ comes; 3: the collapsed bar's actions join it
  expect(css).toMatch(/\.vdock\[data-fit~="1"\] \.vlbl \{[^}]*display:none/);
  expect(css).toMatch(/\.vdock:not\(\[data-fit~="2"\]\) \.vctrl \.vmorebtn, \.vdock\[data-fit~="2"\] \.vminor \{[^}]*display:none/);
  expect(css).toMatch(/\.vdock:not\(\[data-fit~="3"\]\) \.vhead \.vmorebtn, \.vdock\[data-fit~="3"\] \.vshort \{[^}]*display:none/);
  expect(VDOCK_GATES.docked).toHaveLength(4); // docked steps to 4
  // Offset is still reachable from ⋯: the menu renders the same stepper
  const tsx = src("./components/VideoDock.tsx");
  expect(tsx).toMatch(/className="vmorerow">\s*<span className="vlabel">Offset<\/span>\{stepper\}/);
  expect(tsx).toMatch(/<div className="vminor">[\s\S]*?\{stepper\}/);
  // the labelled buttons keep their names when the labels go
  expect(tsx).toMatch(/className="vbtn vlab" [^>]*aria-label="Go to the transcript line playing now"/);
  expect(tsx).toMatch(/className="vbtn vlab accentline" [^>]*aria-label="Add a session event at the playhead"/);

  // a wide dock keeps everything, a narrow one steps only as far as its gates say
  expect(vdockLevel(460, 12.4, "float")).toBe(0);
  expect(vdockLevel(400, 12.4, "float")).toBe(1);
  expect(vdockLevel(300, 12.4, "float")).toBe(2);
  expect(vdockLevel(1000, 12.4, "shut")).toBe(0);
  expect(vdockLevel(320, 12.4, "shut")).toBe(3);
  expect(vdockLevel(230, 13, "docked")).toBe(0); // the default sidebar keeps the full row
  expect(vdockLevel(200, 13, "docked")).toBe(3);
  expect(vdockLevel(150, 13, "docked")).toBe(4);
});

test("changing mode moves one element rather than rendering a second one", () => {
  const tsx = src("./components/VideoDock.tsx");
  // one portal into one host, which moves between the floating home and the slot
  expect(tsx.match(/createPortal\(tree, host\)/g)).toHaveLength(1);
  expect(tsx.match(/<video /g)).toHaveLength(1);
  // the slot's ref is module-level: an inline one would detach and re-attach on
  // every sidebar render, carrying the player out and back each time
  expect(tsx).toMatch(/return <div className="vslot" ref=\{slotRef\} \/>/);
  expect(src("./components/CodeSidebar.tsx")).toMatch(/<EventList pid=\{active\} \/>[\s\S]*?<VideoSlot \/>/);
});

test("docked, the floating card's machinery stays off", () => {
  const tsx = src("./components/VideoDock.tsx");
  expect(tsx).toMatch(/style=\{docked \? dockVars\(cur \? vidH : 0\) : \{/); // no width, position or --dock-* vars, only the picture height
  expect(tsx).toMatch(/\(docked \? " docked" : geom\.r === null \|\| geom\.bottom === null \? " atrest" : ""\)/);
  expect(tsx).toMatch(/onMouseDown=\{docked \? undefined : startDrag\}/);
  expect(tsx).toMatch(/\{cur && !shut && !docked && \(\s*<div className="vresize"/);
  const css = src("./styles/video.css");
  expect(css).toMatch(/\.vdock\.docked \{[^}]*border:none;[^}]*box-shadow:none/);
});

test("on a window narrower than the minimum, the resize range is the window's, never inverted", () => {
  expect(widthBounds(1440)).toEqual({ min: 300, max: 1392 });
  // 320px: the dock renders 272px wide, so that is both ends — Home and End agree with the screen
  expect(widthBounds(320)).toEqual({ min: 272, max: 272 });
  for (const vw of [0, 100, 347, 348, 349, 2000]) {
    const b = widthBounds(vw);
    expect(b.min).toBeLessThanOrEqual(b.max);
  }
});

test("a popover opens toward the larger room and is never taller than it", () => {
  // the ten speeds at a 36px sidebar text size, from a button at the bottom of a 600px window
  const low = menuPlace({ top: 516, bottom: 600, right: 480 }, 10, 36, 600);
  expect(low).toMatchObject({ up: true, y: 510, maxH: 502, x: 480 });
  // near the top, more room below: down, capped at what is below
  const high = menuPlace({ top: 40, bottom: 70, right: 300 }, 10, 36, 600);
  expect(high).toMatchObject({ up: false, y: 76, maxH: 516 });
  // a small menu with room above still opens upward, as before
  expect(menuPlace({ top: 500, bottom: 530, right: 10 }, 2, 12.4, 900).up).toBe(true);
  // both menus wear the cap and scroll inside it
  const tsx = src("./components/VideoDock.tsx");
  expect(tsx).toMatch(/top: speedMenu\.y, maxHeight: speedMenu\.maxH/);
  expect(tsx).toMatch(/top: moreMenu\.y, maxHeight: moreMenu\.maxH/);
  expect(src("./styles/video.css")).toMatch(/\.vspeedmenu \{[^}]*overflow-y:auto/);
});

test("the popovers close when the view they were opened in changes, by keyboard or project swap", () => {
  const tsx = src("./components/VideoDock.tsx");
  expect(tsx).toMatch(/const menuFor = `\$\{pid\}\|\$\{vidPid\}\|/);
  expect(tsx).toMatch(/if \(moreMenu && moreMenu\.for !== menuFor\) setMoreMenu\(null\);/);
  expect(tsx).toMatch(/if \(speedMenu && speedMenu\.for !== menuFor\) setSpeedMenu\(null\);/);
  expect(tsx).toMatch(/onProjectSwap\(\(\) => \{[\s\S]*?setSpeedMenu\(null\); setMoreMenu\(null\);/);
});

test("leaving the sidebar never puts the player back into the slot being removed", () => {
  // the live slot, checked for being in the document — not the rendered slotEl,
  // which still names the old slot in the commit that removes it
  expect(src("./components/VideoDock.tsx")).toMatch(/const to = docked && slot\?\.isConnected \? slot : home;/);
});

test("on a short window the picture gives way before the code list, and nothing is clipped", () => {
  const css = src("./styles/video.css"), layout = src("./styles/layout.css");
  expect(layout).toMatch(/#sidebar \.codeList \{[^}]*min-height:6em/);
  expect(layout).toMatch(/#sidebar \{[^}]*overflow-y:auto/);
  expect(css).toMatch(/\.vdock\.docked \{[^}]*flex:0 100 auto/);
  expect(css).toMatch(/\.vdock\.docked:not\(\.collapsed\) \{ display:grid; grid-template-rows:auto minmax\(0, var\(--vdock-h, auto\)\) auto; min-height:0;\s*grid-template-columns:minmax\(0, 1fr\); \}/);
  expect(src("./components/VideoDock.tsx")).toMatch(/height: shut \? 0 : docked \? "100%" : "auto"/);
});

test("a resize starts from the width on screen, so a click with no move never writes a stored under-minimum width", () => {
  const m = readFileSync(new URL("./components/VideoDock.tsx", import.meta.url), "utf8");
  expect(m).toMatch(/const b0 = widthBounds\(window\.innerWidth\);\s*const x0 = e\.clientX, w0 = Math\.min\(Math\.max\(geom\.w, b0\.min\), b0\.max\);/);
});

test("the level comes from the dock's width and font size alone", () => {
  const tsx = src("./components/VideoDock.tsx");
  // collapsed, the room left of its right-edge anchor (a bar dragged near the
  // window's left edge has less than the window's width), re-fit when it moves
  expect(tsx).toMatch(/const width = mode === "shut" \? Math\.min\(box\.right, window\.innerWidth - 8\) - 8 : box\.width;/);
  expect(tsx).toMatch(/useLayoutEffect\(\(\) => \{ fit\(\); \},\s*\[[^\]]*\bgeom,/);
  expect(tsx).toMatch(/const n = vdockLevel\(width, parseFloat\(getComputedStyle\(el\)\.fontSize\), mode\);/);
  // nothing measures the rows any more
  expect(tsx).not.toMatch(/levelWidths|chooseLevel|style\.width = "max-content"|qually-debug-fit/);
  // one writer, from the observer and the render effect (a window resize renders)
  expect(tsx).toMatch(/new ResizeObserver\(\(\) => \{[^}]*setDockH\(el\.offsetHeight\);[^}]*fit\(\);\s*\}\)/);
  expect(tsx).toMatch(/useLayoutEffect\(\(\) => \{ fit\(\); \}/);
  expect(tsx.match(/dataset\.fit = /g)).toHaveLength(1);
  expect(tsx).not.toMatch(/data-fit=\{/); // React never renders it
});

test("the level never goes back down as the dock narrows, in any mode or text size", () => {
  for (const mode of ["float", "shut", "docked"] as const)
    for (const fs of [11, 12.4, 13, 16, 20, 28, 36]) {
      // the falls are gathered and asserted once: the arithmetic is instant, but
      // an expect() per step was 96,000 of them, seconds on a busy machine
      let prev = 0;
      const fell: number[] = [];
      for (let w = 1200; w >= 60; w -= 0.25) {
        const n = vdockLevel(w, fs, mode);
        if (n < prev) fell.push(w);
        prev = n;
      }
      expect(fell).toEqual([]);
      expect(prev).toBe(VDOCK_GATES[mode].length); // the narrowest takes the last level
    }
  // the gates themselves only step down
  for (const g of Object.values(VDOCK_GATES)) expect([...g].sort((a, b) => b - a)).toEqual(g);
});

test("the gates are in em: twice the text size takes twice the width", () => {
  for (const mode of ["float", "shut", "docked"] as const)
    for (let w = 100; w <= 600; w += 3.5) {
      expect(vdockLevel(w * 2, 28, mode)).toBe(vdockLevel(w, 14, mode));
      expect(vdockLevel(w * 1.5, 30, mode)).toBe(vdockLevel(w, 20, mode));
    }
  // a larger text size steps down at a wider dock
  expect(vdockLevel(300, 13, "docked")).toBe(0);
  expect(vdockLevel(300, 28, "docked")).toBe(4);
});

test("docked buttons never go under 24px, so small text gates as 24/1.9px", () => {
  // 16.5em of 11px would be 181.5px, but the row's 24px buttons need more
  expect(vdockLevel(190, 11, "docked")).toBe(3);
  expect(vdockLevel(16.5 * 24 / 1.9, 11, "docked")).toBe(0);
  expect(vdockLevel(16.5 * 24 / 1.9, 12, "docked")).toBe(0);
  expect(vdockLevel(16.5 * 13 - 0.5, 13, "docked")).toBe(3);
});

test("a docked step never changes the row's height, so the sidebar's scrollbar can't feed the width back", () => {
  const css = src("./styles/video.css");
  expect(css).toMatch(/\.vdock\.docked \.vhead \{[^}]*padding:\.4em 0 3px;/);
  expect(css).toMatch(/\.vdock\.docked\[data-fit~="4"\] \.vhead \{ overflow-x:auto; \}/);
});

test("docked, every control is in one centred row of compact buttons under the picture", () => {
  const tsx = src("./components/VideoDock.tsx"), css = src("./styles/video.css");
  // no top strip docked; its two actions join the bar, and ⋯ ends it
  expect(tsx).toMatch(/\{!shut && !docked && \(\s*<div className="vctrl"/);
  expect(tsx).toMatch(/\{\(shut \|\| docked\) && owning && \(/);
  expect(tsx).toMatch(/\{docked && owning && moreButton\}/);
  expect(css).toMatch(/\.vdock\.docked \.vhead \{[^}]*justify-content:safe center/);
  expect(css).toMatch(/\.vdock\.docked:not\(\.collapsed\) \.vhead \.vmorebtn \{ display:inline-flex; \}/);
  // compact, but never under the 24px target size
  expect(css).toMatch(/\.vdock\.docked \.vhead \.vbtn \{ height:max\(24px, 1\.9em\)/);
  expect(css).toMatch(/\.vdock\.docked \.vhead :is\(\.vbtn\.icononly, \.vbtn\.playbtn\) \{ width:max\(24px, 1\.9em\); \}/);
  // ⋯ holds the actions only once they've left the row, read live from the level
  // (a snapshot at opening went stale when the row stepped with the menu open)
  expect(tsx).toMatch(/\{\(shut \|\| \(docked && level >= 3\)\) && \(/);
  expect(tsx).not.toMatch(/moreMenu\.short/);
});

test("docked at the last level PiP moves into ⋯ too, and a row that still can't fit scrolls, never clips", () => {
  const tsx = src("./components/VideoDock.tsx"), css = src("./styles/video.css");
  expect(css).toMatch(/\.vdock\.docked\[data-fit~="4"\] \.vhead \.vpip \{ display:none; \}/);
  expect(css).toMatch(/\.vdock\.docked\[data-fit~="4"\] \.vhead \{ overflow-x:auto;/);
  expect(tsx).toMatch(/\{docked && level >= 4 && "pictureInPictureEnabled" in document/);
  expect(tsx).toMatch(/className=\{"vbtn icononly vpip"/);
});

test("a step that hides the focused control hands focus to the ⋯ now holding it", () => {
  const tsx = src("./components/VideoDock.tsx");
  expect(tsx).toMatch(/const had = el\.contains\(document\.activeElement\)[\s\S]*?setLevel\(n\);[\s\S]*?if \(had && !had\.getClientRects\(\)\.length\)\s*\[\.\.\.el\.querySelectorAll<HTMLElement>\("\.vmorebtn"\)\]\.find\(\(b\) => b\.getClientRects\(\)\.length\)\?\.focus\(\);/);
});

test("a step with the ⋯ menu open keeps focus and keeps the menu on screen", () => {
  const tsx = src("./components/VideoDock.tsx");
  // the menu's left-edge correction re-runs on a level change, from its anchor
  expect(tsx).toMatch(/el\.style\.left = `\$\{moreMenu\.x\}px`;[\s\S]*?\}, \[moreMenu, level\]\);/);
  // a focused menu item that a step takes away hands focus to its twin in the row, or to ⋯
  expect(tsx).toMatch(/menuFocus\.current = act && el\.dataset\.fit !== before \? act : undefined;/);
  expect(tsx).toMatch(/querySelector<HTMLElement>\(`\[data-act="\$\{act\}"\]`\)[\s\S]*?else moreBtn\.current\?\.focus\(\);\s*\}, \[level\]\);/);
  // every action that moves between the row and the menu is tagged in both places
  for (const act of ["sync", "mark", "pip"]) expect(tsx.match(new RegExp(`data-act="${act}"`, "g"))).toHaveLength(2);
});

test("docked and open, the video has its own divider, and the Events divider never takes from it", () => {
  const tsx = src("./components/VideoDock.tsx"), ev = src("./components/EventList.tsx");
  const css = src("./styles/video.css"), evcss = src("./styles/events.css");
  // the same grip as Events: a separator with a value, sized by the codes' slack only
  // its value is the picture as drawn (a squeezed one too), in a declared range
  expect(tsx).toMatch(/\{docked && !shut && cur && \(\s*<HeightGrip height=\{picH\} label="Resize the video" \{\.\.\.VIDEO_H\} room=\{codesRoom\}/);
  // the value is the height drawn, and the range widens to hold a squeezed one
  expect(ev).toMatch(/role="separator" aria-orientation="horizontal" tabIndex=\{0\}\s*aria-label=\{label\} title=\{hint\} aria-valuemin=\{Math\.min\(min, now\)\} aria-valuemax=\{Math\.max\(max, now\)\} aria-valuenow=\{now\}/);
  expect(ev).toMatch(/const now = Math\.round\(height\);/);
  // Events grows into the codes' slack only while a docked video is open
  expect(ev).toMatch(/const eventsRoom = \(\) => \(document\.querySelector\("\.vdock\.docked:not\(\.collapsed\)"\) \? codesRoom\(\) : Infinity\);/);
  expect(ev).toMatch(/<HeightGrip height=\{height\} \{\.\.\.EVENT_H\} room=\{eventsRoom\}/);
  expect(ev).toMatch(/const most = startH \+ \(room\?\.\(\) \?\? Infinity\);/);
  // the height caps the picture's row (floor 0: a short window still shrinks it first)
  expect(css).toMatch(/\.vdock\.docked video \{[^}]*max-height:var\(--vdock-cap, 40vh\)/);
  expect(evcss).toMatch(/:is\(\.eventList, \.vdock\.docked\) \.evgrip \{ position:absolute;/);
  expect(css).toMatch(/\.vdock\.docked \{ position:relative;/);
});

test("the video height is kept like the Events height, and a garbled one falls back to natural", async () => {
  const { clampVideoHeight } = await import("./state/store");
  expect(clampVideoHeight(0)).toBe(0);
  expect(clampVideoHeight(-5)).toBe(0);
  expect(clampVideoHeight(Number.NaN)).toBe(0);
  expect(clampVideoHeight(10)).toBe(48);
  expect(clampVideoHeight(260)).toBe(260);
  expect(clampVideoHeight(5000)).toBe(900);
  expect(src("./state/store.ts")).toMatch(/s\.ui\.videoDockHeight = clampVideoHeight\(s\.ui\.videoDockHeight \?\? 0\);/);
});

test("the video divider saves only a real change, never 0 from a drag, and a double-click gives back the natural height", async () => {
  const tsx = src("./components/VideoDock.tsx"), ev = src("./components/EventList.tsx");
  const { VIDEO_H, EVENT_H, clampVideoHeight } = await import("./state/store");
  // a drag clamps to the range itself: down past the picture stops at the floor, not at "natural"
  expect(ev).toMatch(/const clamp = \(h: number\) => Math\.max\(min, Math\.min\(max, h\)\);/);
  expect(VIDEO_H.min).toBeGreaterThan(0);
  expect(clampVideoHeight(VIDEO_H.min)).toBe(VIDEO_H.min);
  expect(EVENT_H).toEqual({ min: 72, max: 720 });
  expect(tsx).toMatch(/onHeight=\{\(h\) => useStore\.getState\(\)\.setUi\(\{ videoDockHeight: h \}\)\}/);
  // a click saves nothing, and a drag that ends where it began takes its preview back
  expect(ev).toMatch(/if \(last !== startH\) onHeight\(last\);[^\n]*\n\s*else if \(preview\) preview\(null\); else panel\.style\.height = was;/);
  expect(tsx).toMatch(/dockVars\(h \?\? useStore\.getState\(\)\.ui\.videoDockHeight\)/);
  // the way back to natural: double-click or Enter, said in the separator's description
  expect(ev).toMatch(/const reset = onReset && \(\(\) => \{ onReset\(\); preview\?\.\(null\); \}\);/);
  expect(ev).toMatch(/onDoubleClick=\{reset\}/);
  expect(ev).toMatch(/if \(e\.key === "Enter" && reset\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); reset\(\); return; \}/);
  expect(tsx).toMatch(/hint="[^"]*Double-click or press Enter for its natural height\."/);
  expect(tsx).toMatch(/onReset=\{\(\) => useStore\.getState\(\)\.setUi\(\{ videoDockHeight: 0 \}\)\}/);
});

test("a wider window re-fits a collapsed floating dock, and blocked storage can't break a fit", () => {
  const tsx = src("./components/VideoDock.tsx");
  // the new geom re-runs the fit effect, after the render's clamp has moved the bar
  expect(tsx).toMatch(/const onResize = \(\) => setGeom\(\(g\) => \(\{ \.\.\.g \}\)\);/);
  // and a fit reads no storage at all now
  expect(tsx).not.toMatch(/debugFit/);
});

test("an arrow on a divider saves only a step that changes what is drawn", () => {
  const [min, max] = [48, 900];
  expect(gripKeyStep("ArrowUp", 200, Infinity, min, max)).toBe(216);
  expect(gripKeyStep("ArrowDown", 200, Infinity, min, max)).toBe(184);
  expect(gripKeyStep("ArrowUp", 200, 5, min, max)).toBe(205);     // only the room there is
  expect(gripKeyStep("ArrowUp", 200, 0, min, max)).toBeNull();    // no room: nothing saved
  expect(gripKeyStep("ArrowUp", 900, Infinity, min, max)).toBeNull();
  expect(gripKeyStep("ArrowDown", 56, Infinity, min, max)).toBe(48); // down to the floor
  expect(gripKeyStep("ArrowDown", 48, Infinity, min, max)).toBeNull();
  // squeezed under the floor by a short window: down would only save the floor
  // over a larger preference, with nothing drawn any smaller
  expect(gripKeyStep("ArrowDown", 20, Infinity, min, max)).toBeNull();
  expect(gripKeyStep("ArrowDown", 0, Infinity, min, max)).toBeNull();
  // and up, squeezed with no room: the clamp's floor is no growth either
  expect(gripKeyStep("ArrowUp", 20, 0, min, max)).toBeNull();
  expect(gripKeyStep("ArrowUp", 20, 40, min, max)).toBe(48);
});
