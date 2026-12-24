// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The transcript view's own rules. What renders is rendered; what lives in a
// handler is read as text, the way ui-round2.test.ts reads it.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LineEditor } from "./components/TranscriptView";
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
