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

// "1 2 3" for level 3: the cumulative tokens of a level
export const fitTokens = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(" ");
