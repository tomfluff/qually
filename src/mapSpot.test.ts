// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { expect, it } from "vitest";
import { moveClear, type Box } from "./mapSpot";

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
