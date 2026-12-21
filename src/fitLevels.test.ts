// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fitLevels } from "./fitLevels";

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

// The video dock holds a <video> and three rows. Its own scrollWidth said
// "fits" while the top strip ran past its right edge, so the strip was clipped.
test("a box of several rows steps until EVERY row fits, whatever the box itself reports", () => {
  const level = (el: HTMLElement) => (el.dataset.fit ? el.dataset.fit.split(" ").length : 0);
  const box = { dataset: {} as DOMStringMap, clientWidth: 400, scrollWidth: 400, scrollLeft: 0 } as unknown as HTMLElement;
  const strip = { clientWidth: 400, get scrollWidth() { return [430, 410, 390][level(box)]; } } as Element;
  const bar = { clientWidth: 400, scrollWidth: 380 } as Element;
  expect(fitLevels(box, 3, () => [bar, strip])).toBe(2);
  expect(box.dataset.fit).toBe("1 2");
  // and the same width measured again lands on the same level: no flapping
  expect(fitLevels(box, 3, () => [bar, strip])).toBe(2);
});

// docked, the row sat in a grid track that grew to fit its buttons: no overflow
// inside the row, but the row itself ran past the sidebar
test("a row wider than its box counts as not fitting", () => {
  const level = (el: HTMLElement) => (el.dataset.fit ? el.dataset.fit.split(" ").length : 0);
  const box = { dataset: {} as DOMStringMap, clientWidth: 300, scrollWidth: 300, scrollLeft: 0 } as unknown as HTMLElement;
  const row = { get clientWidth() { return [340, 310, 290][level(box)]; }, get scrollWidth() { return this.clientWidth; } } as Element;
  expect(fitLevels(box, 3, () => [row])).toBe(2);
});

// named rows fit strictly: 301px of content in 300px is a clipped pixel, not
// rounding — the 1px of slack stays for a lone row (the toolbar, the tabs)
test("a named row one pixel over does not fit; the lone-row slack is unchanged", () => {
  const level = (el: HTMLElement) => (el.dataset.fit ? el.dataset.fit.split(" ").length : 0);
  const box = { dataset: {} as DOMStringMap, clientWidth: 300, scrollWidth: 300, scrollLeft: 0 } as unknown as HTMLElement;
  const row = { clientWidth: 300, get scrollWidth() { return [301, 300][level(box)]; } } as Element;
  expect(fitLevels(box, 2, () => [row])).toBe(1);
  const lone = { dataset: {} as DOMStringMap, clientWidth: 300, scrollWidth: 301, scrollLeft: 0 } as unknown as HTMLElement;
  expect(fitLevels(lone, 2)).toBe(0);
});
