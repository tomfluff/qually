// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk

// A row that must stay one row (the toolbar, the tab strip) collapses in
// steps, decided by measuring rather than by a media query: a breakpoint is
// tuned for one font, one project name and one coder name, and the user's
// own (a long name, Segoe UI, browser zoom) moved it by hundreds of pixels.
// Steps up from 0 until the content fits, or stops at `max`. The levels are
// cumulative and written as tokens — level 3 is data-fit="1 2 3" — so the CSS
// for each step is one `[data-fit~="N"]` rule that holds at every level above.
// The scroll position is put back afterwards: a step may be the one that
// makes the row a scroller (the toolbar's last), and measuring from 0 takes
// that away for a moment, which resets where the reader had scrolled to.
export function fitLevels(el: HTMLElement, max: number): number {
  const x = el.scrollLeft;
  for (let n = 0; ; n++) {
    el.dataset.fit = Array.from({ length: n }, (_, i) => i + 1).join(" ");
    // 1px of slack: a fractional width at some zoom levels reads as overflow
    if (n === max || el.scrollWidth <= el.clientWidth + 1) { el.scrollLeft = x; return n; }
  }
}

// The video dock's rows choose their level from WIDTHS, not from live overflow.
// `levelWidths` lays each level out in turn and reads every row's max-content
// width there: what the row needs, whatever room it has now and whatever level
// is on screen. `chooseLevel` then takes the least collapsed level that fits.
// Neither depends on the level shown, so a choice can't feed back into the
// next measure — re-measuring live overflow every resize frame flapped
// between two levels across a band of widths on a high-DPI Windows screen.
export const fitTokens = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(" ");
export function levelWidths(el: HTMLElement, max: number, rows: () => Iterable<HTMLElement>): number[] {
  const shown = el.dataset.fit ?? "";
  const need: number[] = [];
  for (let n = 0; n <= max; n++) {
    el.dataset.fit = fitTokens(n);
    let w = 0;
    for (const r of rows()) {
      if (!r.getClientRects().length) continue;
      r.style.width = "max-content";
      w = Math.max(w, r.getBoundingClientRect().width);
      r.style.width = "";
    }
    need.push(w);
  }
  el.dataset.fit = shown;
  return need;
}
// The least collapsed level whose rows fit `room` (the last when none does).
// Back up to a less collapsed level only with `hyst` px to spare: a width at a
// step's edge then can't flip it back and forth, and over a one-way drag the
// level moves one way only.
export function chooseLevel(need: number[], room: number, cur: number, hyst: number): number {
  let n = need.findIndex((w) => w <= room);
  if (n < 0) n = need.length - 1;
  while (n < cur && need[n] > room - hyst) n++;
  return n;
}
