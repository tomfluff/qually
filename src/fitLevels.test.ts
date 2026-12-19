// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { test, expect } from "vitest";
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
