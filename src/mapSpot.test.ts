// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { expect, it } from "vitest";
import { isClear, moveClear, type Box } from "./mapSpot";

const box = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });
const moved = (b: Box, d: { dx: number; dy: number }) => box(b.left + d.dx, b.top + d.dy, b.right - b.left, b.bottom - b.top);
// the map at 1333x800, as measured in the browser
const canvas = box(0, 81, 1333, 719), bar = box(12, 91, 512, 47), mini = box(1118, 635, 200, 150), sel = box(467, 740, 400, 45);

it("leaves a panel that is already clear where it is", () => {
  expect(moveClear(box(600, 200, 300, 200), canvas, [bar, mini, sel])).toEqual({ dx: 0, dy: 0 });
});

it("keeps the heading on screen and the buttons out from under the minimap", () => {
  // the similar-codes panel after its AI pass: taller than what is above the selection toolbar
  const panel = box(689, 292, 569, 650);
  const at = moved(panel, moveClear(panel, canvas, [bar, mini, sel]));
  expect(at.top).toBeGreaterThanOrEqual(canvas.top);
  expect(at.right).toBeLessThanOrEqual(mini.left);
});

it("shows the top-left corner of a panel larger than the canvas", () => {
  const at = moved(box(-300, -200, 2000, 1200), moveClear(box(-300, -200, 2000, 1200), canvas, []));
  expect([at.left, at.top]).toEqual([12, 93]);
});

// "Show the card": pan to the clear spot only when all of the group and its card is then in view
it("knows a spot is clear only when nothing floats over any of it", () => {
  const note = box(493, 162, 509, 49);
  // as the fit left it at 1333x800: the group's name under the note the button sits in
  const shown = box(500, 195, 460, 466);
  expect(isClear(shown, canvas, [bar, note, mini, sel])).toBe(false);
  const at = moved(shown, moveClear(shown, canvas, [bar, note, mini, sel]));
  expect(isClear(at, canvas, [bar, note, mini, sel])).toBe(true);
  expect(at.top).toBeGreaterThanOrEqual(note.bottom);
  // too tall for the room under the note and under the revision plan beside it: the best spot still is not clear
  const tall = box(500, 195, 460, 560), plan = box(15, 139, 463, 115);
  expect(isClear(moved(tall, moveClear(tall, canvas, [bar, plan, note, mini, sel])), canvas, [bar, plan, note, mini, sel])).toBe(false);
  // and past the canvas's edge is not clear either
  expect(isClear(box(-10, 300, 100, 100), canvas, [])).toBe(false);
});
