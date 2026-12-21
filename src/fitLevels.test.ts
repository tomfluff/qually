// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fitLevels, levelWidths, chooseLevel } from "./fitLevels";

// a row whose content width at each collapse level is given; 500px of room.
// Measuring a level that is not a scroller resets the scroll, as the browser does.
const row = (widths: number[]) => {
  const el = { dataset: {} as DOMStringMap, clientWidth: 500, scrollLeft: 0,
    get scrollWidth() {
      const fit = el.dataset.fit ?? ""; const n = fit ? fit.split(" ").length : 0;
      if (n < widths.length - 1) el.scrollLeft = 0;
      return widths[n];
    } };
  return el as unknown as HTMLElement & { dataset: DOMStringMap };
};

test("a row that fits keeps every label", () => {
  const el = row([480, 400]);
  expect(fitLevels(el, 6)).toBe(0);
  expect(el.dataset.fit).toBe("");
});

test("the row steps up to the FIRST level that fits, and the levels are cumulative", () => {
  const el = row([900, 800, 700, 499, 300]);
  expect(fitLevels(el, 6)).toBe(3);
  expect(el.dataset.fit).toBe("1 2 3");
});

test("a measurement starts from nothing collapsed, so a wider window gives labels back", () => {
  const el = row([480, 400]);
  el.dataset.fit = "1 2 3 4";
  expect(fitLevels(el, 6)).toBe(0);
});

test("the reader's scroll position survives a measure", () => {
  const el = row([900, 900]);
  el.scrollLeft = 120;
  fitLevels(el, 1);
  expect(el.scrollLeft).toBe(120);
});

test("when nothing fits it stops at the last level, never past it", () => {
  const el = row([900, 900, 900, 900]);
  expect(fitLevels(el, 3)).toBe(3);
  expect(el.dataset.fit).toBe("1 2 3");
});

// The toolbar scrolled from about 640px down. Its last step before the scroll
// makes the project name icon-only and tightens the gaps, so it fits to ~480px;
// the button keeps the full name as its accessible name and tooltip.
test("the toolbar's step before the scroll makes the project name icon-only, name kept", () => {
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const max = Number(src("./components/Toolbar.tsx").match(/const TOOLBAR_LEVELS = (\d+);/)?.[1]);
  const css = src("./styles/toolbar.css");
  expect(css).toMatch(new RegExp(`#toolbar\\[data-fit~="${max}"\\] \\{[^}]*overflow-x:auto`));
  expect(css).toMatch(new RegExp(`#toolbar\\[data-fit~="${max - 1}"\\] \\.project-trigger \\.pname \\{[^}]*display:none`));
  expect(css).toMatch(new RegExp(`#toolbar\\[data-fit~="${max - 1}"\\] \\{[^}]*gap:4px`));
  const trigger = src("./components/ProjectMenu.tsx").match(/<button className="btn iconlabel project-trigger"[^>]*>/)?.[0] ?? "";
  expect(trigger).toMatch(/aria-label=\{`[^`]*\$\{name\}`\}/);
  expect(trigger).toMatch(/title=\{`[^`]*\$\{name\}`\}/);
  // and a row that fits only at that step stops there, short of scrolling
  const el = row([900, 900, 900, 900, 900, 900, 900, 470, 470]);
  expect(fitLevels(el, max)).toBe(max - 1);
});

// ── the video dock: widths per level, and a choice from them ───────────────
test("the least collapsed level that fits is chosen, strictly, and the last when none does", () => {
  const need = [400, 350, 300, 280];
  expect(chooseLevel(need, 400, 0, 8)).toBe(0);
  expect(chooseLevel(need, 399.5, 0, 8)).toBe(1); // half a pixel over is over
  expect(chooseLevel(need, 300, 3, 0)).toBe(2);
  expect(chooseLevel(need, 100, 0, 8)).toBe(3);
});

test("backing up to a less collapsed level takes the hysteresis to spare", () => {
  const need = [400, 350, 300];
  expect(chooseLevel(need, 405, 1, 8)).toBe(1); // fits, but not by 8px
  expect(chooseLevel(need, 408, 1, 8)).toBe(0);
  // it steps back only as far as the room allows: 360 is 10 to spare for level 1
  expect(chooseLevel(need, 360, 2, 8)).toBe(1);
  // collapsing never waits: a level that doesn't fit is left at once
  expect(chooseLevel(need, 399, 0, 8)).toBe(1);
});

// A band of widths around a step's edge, wobbling the way a slow drag does:
// with the level fed back each time, it changes at most once per direction.
test("over a band of widths the level never flips more than once per direction", () => {
  const need = [400, 350, 300];
  const run = (widths: number[], start: number) => {
    let cur = start; const seen = [cur];
    for (const w of widths) { cur = chooseLevel(need, w, cur, 8); seen.push(cur); }
    let changes = 0;
    for (let i = 1; i < seen.length; i++) if (seen[i] !== seen[i - 1]) changes++;
    return { changes, seen };
  };
  const up: number[] = [], down: number[] = [];
  for (let w = 380; w <= 420; w += 0.5) up.push(w, w - 1.5, w + 0.7); // creeping up, with wobble
  for (let w = 420; w >= 380; w -= 0.5) down.push(w, w + 1.5, w - 0.7);
  const u = run(up, 1), d = run(down, 0);
  expect(u.changes).toBe(1);
  expect(d.changes).toBe(1);
  // and holding still at any width in the band changes nothing after the first answer
  for (let w = 390; w <= 415; w += 0.25) {
    for (const start of [0, 1]) {
      const first = chooseLevel(need, w, start, 8);
      expect(chooseLevel(need, w, first, 8)).toBe(first);
    }
  }
});

test("levelWidths reads each row's max-content width at every level, and puts the shown level back", () => {
  const el = { dataset: { fit: "1" } as DOMStringMap } as unknown as HTMLElement;
  const level = () => (el.dataset.fit ? el.dataset.fit.split(" ").length : 0);
  const row = (widths: number[]) => {
    const r = { style: { width: "" }, getClientRects: () => [1],
      getBoundingClientRect: () => ({ width: r.style.width === "max-content" ? widths[level()] : 123 }) };
    return r as unknown as HTMLElement;
  };
  const hidden = { getClientRects: () => [] } as unknown as HTMLElement;
  const a = row([410, 360, 300]), b = row([380, 380, 330]);
  expect(levelWidths(el, 2, () => [a, hidden, b])).toEqual([410, 380, 330]);
  expect(el.dataset.fit).toBe("1");
  expect(a.style.width).toBe("");
});
