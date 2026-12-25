// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Where on the map's canvas a panel can be read whole. The bar, the revision
// plan, the minimap and the selection toolbar all float over the canvas, so
// "inside the canvas" is not enough: a panel panned to its edge still sat with
// its buttons under the minimap.
export interface Box { left: number; top: number; right: number; bottom: number }

/** The least move that brings `el` clear of everything floating over `canvas`.
    When no clear space holds all of it, the space that shows the most of it,
    from its top-left corner: the header names the question. */
export function moveClear(el: Box, canvas: Box, covers: readonly Box[], pad = 12): { dx: number; dy: number } {
  const w = el.right - el.left, h = el.bottom - el.top;
  let best = { dx: 0, dy: 0 }, shown = -1, cost = 0;
  // every clear rectangle has each side on the canvas's edge or on a cover's
  // ponytail: (covers+1)^4 of them, a few thousand checks for the handful of covers there are
  for (const left of [canvas.left, ...covers.map((c) => c.right)])
    for (const right of [canvas.right, ...covers.map((c) => c.left)])
      for (const top of [canvas.top, ...covers.map((c) => c.bottom)])
        for (const bottom of [canvas.bottom, ...covers.map((c) => c.top)]) {
          const roomW = right - left - 2 * pad, roomH = bottom - top - 2 * pad;
          if (roomW <= 0 || roomH <= 0
            || left < canvas.left || right > canvas.right || top < canvas.top || bottom > canvas.bottom
            || covers.some((c) => c.left < right && c.right > left && c.top < bottom && c.bottom > top)) continue;
          const x = Math.max(left + pad, Math.min(el.left, right - pad - w));
          const y = Math.max(top + pad, Math.min(el.top, bottom - pad - h));
          const dx = x - el.left, dy = y - el.top;
          const s = Math.min(w, roomW) * Math.min(h, roomH), c = Math.abs(dx) + Math.abs(dy);
          if (s > shown || (s === shown && c < cost)) { best = { dx, dy }; shown = s; cost = c; }
        }
  return best;
}

/** Whether `el` is in clear view where it is: inside `canvas`, nothing floating over any of it. */
export const isClear = (el: Box, canvas: Box, covers: readonly Box[]): boolean =>
  el.left >= canvas.left && el.right <= canvas.right && el.top >= canvas.top && el.bottom <= canvas.bottom
  && !covers.some((c) => c.left < el.right && c.right > el.left && c.top < el.bottom && c.bottom > el.top);
