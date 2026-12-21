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
// `rows` names the boxes that must each fit, when `el` holds several rows (the
// video dock): `el`'s own scrollWidth also counts whatever else it holds (a
// <video> and the browser's controls over it), so it can neither stand for a
// row nor be trusted to see one.
export function fitLevels(el: HTMLElement, max: number, rows: () => Iterable<Element> = () => [el]): number {
  const x = el.scrollLeft;
  for (let n = 0; ; n++) {
    el.dataset.fit = Array.from({ length: n }, (_, i) => i + 1).join(" ");
    // 1px of slack: a fractional width at some zoom levels reads as overflow
    // a row that grew past `el` (a grid track sized to its content) is as
    // clipped as one that overflows itself
    const room = (r: Element) => (r === el ? r.clientWidth : Math.min(r.clientWidth, el.clientWidth));
    if (n === max || Array.from(rows()).every((r) => r.scrollWidth <= room(r) + 1)) { el.scrollLeft = x; return n; }
  }
}
