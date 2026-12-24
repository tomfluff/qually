// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The transcript view's own rules. What renders is rendered; what lives in a
// handler is read as text, the way ui-round2.test.ts reads it.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LineEditor } from "./components/TranscriptView";
import { eventSec } from "./components/AddEventModal";
import { anchorMarkers, fmtLike, timeAfter, type Marker } from "./markers";
import { viewLines } from "./lineText";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const editor = (l: { text: string; orig?: string; en?: string; enOrig?: string }, field: "text" | "en") => {
  const stored = [{ id: 1, ts: "", speaker: "J01", ...l }, { id: 2, ts: "", speaker: "J01", text: "二", en: "two" }];
  const line = viewLines(stored, field === "en" ? "en" : "source")[0];
  return renderToStaticMarkup(createElement(LineEditor, { line, nextTs: null, onDone: () => {}, field }));
};

test("writing a missing translation does not offer the spoken line's old text as the English", () => {
  expect(editor({ text: "直した文。", orig: "元の文。" }, "en")).not.toContain("元の文。");
  // the two places the button belongs keep it
  expect(editor({ text: "直した文。", orig: "元の文。" }, "text")).toContain("元の文。");
  expect(editor({ text: "文。", en: "Fixed.", enOrig: "Fixd." }, "en")).toContain("Fixd.");
});

test("Ctrl+C copies the selected lines in the language being read", () => {
  const app = src("./App.tsx");
  const onCopy = app.slice(app.indexOf("const onCopy"), app.indexOf('addEventListener("copy"'));
  expect(onCopy).toContain("linesOf(s.transcripts, s.ui.lang, s.active)");
});

test("the event type menu is kept on screen, and again when it grows into the rename form", () => {
  expect(src("./components/EventList.tsx")).toMatch(/useClampToViewport\(ref, \[x, y, renaming, fs\]\)/);
});

test("saving an event whose time was not retyped leaves it on the same side of its line", () => {
  const lines = [{ id: 1, ts: "02:04", speaker: "R", text: "a" }, { id: 2, ts: "02:10", speaker: "R", text: "b" }];
  const above = (t: number) => [...anchorMarkers([{ mid: 1, t } as Marker], lines, 0).before.keys()];
  const shown = fmtLike(129.5, "02:04");
  expect(above(129.5)).toEqual([2]);
  expect(above(eventSec(shown, shown, 129.5)!)).toEqual([2]);
  expect(eventSec("02:20", shown, 129.5)).toBe(140); // a retyped one is what was typed
  expect(eventSec("  ", shown, 129.5)).toBeNull();
  expect(eventSec("abc", shown, 129.5)).toBeNull();
});

test("E and M reach the selected line from anywhere on the page, not only the list", () => {
  const view = src("./components/TranscriptView.tsx");
  const onList = view.slice(view.indexOf("const onListKeyDown"), view.indexOf("// Browse -> jump"));
  expect(onList).not.toMatch(/openAddEvent\(|cycleMarkPopover\(/);
  const onWindow = view.slice(view.indexOf("// PageUp/PageDown/Home/End scroll"), view.indexOf('window.addEventListener("keydown", onKey)'));
  // after the guards that keep it out of fields and open dialogs
  expect(onWindow).toMatch(/overlayOpen\(\)[\s\S]*selectionKey\.current\(e\)/);
});

test("a dropdown keeps its own keys: choosing a speaker by typing must not code a line", () => {
  const typing = /if \(t\.tagName === "INPUT" \|\| t\.tagName === "TEXTAREA" \|\| t\.tagName === "SELECT"\) return;/;
  expect(src("./App.tsx")).toMatch(typing);
  expect(src("./components/TranscriptView.tsx")).toMatch(typing);
});

test("an open search moves the page only for a query, a step or a replace", () => {
  const bar = src("./components/SearchBar.tsx");
  // one way to scroll, and the effect that runs on every re-derived hit list
  // (an edited line, another tab, a remount) stops short of it
  expect(bar.match(/scrollToLine\(/g)).toHaveLength(1);
  const derived = bar.slice(bar.indexOf("setSearch({ current: cur ?? null });"), bar.indexOf("[tabMatches, at, setSearch]"));
  expect(derived).toMatch(/if \(!go\.current\) return;[\s\S]*goTo\(cur\)/);
  // and a hit left off screen by that is shown before it is rewritten
  expect(bar).toContain("if (unseen()) { goTo(cur); return; }");
});

test("clicking a timecode leaves Space and the speed keys to the media", () => {
  const view = src("./components/TranscriptView.tsx");
  // every timecode button goes through playFrom, which hands the focus back
  expect(view.match(/className="ts"/g)).toHaveLength(2);
  expect(view.match(/playFrom\(e, /g)).toHaveLength(2);
  expect(view).toMatch(/function playFrom[\s\S]{0,200}closest<HTMLElement>\("\.tviewlist"\)\?\.focus\(/);
});

test("an event added after a line with no timecode stays near that line", () => {
  const L = (id: number, ts: string) => ({ id, ts, speaker: "P", text: "x" });
  const lines = [L(1, "00:10"), L(2, "00:50"), L(3, ""), L(4, "01:20"), L(5, ""), L(6, "")];
  expect(timeAfter(lines, 1)).toBe(49);
  expect(timeAfter(lines, 3)).toBe(79);
  expect(timeAfter(lines, 6)).toBe(85); // was 5: above line 1
  expect(anchorMarkers([{ mid: 1, t: timeAfter(lines, 6) } as Marker], lines, 0).tail).toHaveLength(1);
});

test("a line with no timecode draws no empty chip", () => {
  expect(src("./styles/transcript.css")).toMatch(/\.lineRow \.ts:empty \{ visibility:hidden; \}/);
});
