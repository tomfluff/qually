// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Round-2 UI guards that live in markup and CSS text, read the way a11y.test.ts
// reads them: the behaviour is a string or a rule, so the test is too.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { codesInList, nameTaken, voiceCounts } from "./components/FindModal";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
// comments may keep the old name for history; what is SHOWN or SPOKEN may not
const strings = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("the queue of codes with few excerpts is never called “the thin tail” on screen", () => {
  for (const f of ["./components/Tabs.tsx", "./components/AssistView.tsx", "./components/TailQueue.tsx", "./components/CodeMapView.tsx"]) {
    expect(strings(f), f).not.toMatch(/thin tail/i);
  }
  expect(src("./components/Tabs.tsx")).toContain('label: "Codes with few excerpts"');
  expect(src("./components/CodeMapView.tsx")).toContain("Review codes with few excerpts");
});

// N4: "Include the 1 set-aside code" filtered the SELECTION — untick it and a
// ticked set-aside code silently left the run, tick it and it came back.
test("Find's set-aside toggle changes the list, never the selection", () => {
  const book = { a: {}, b: {}, gone: { parked: true }, other: { parked: true } };
  const ticked = new Set(["a", "gone"]);
  // hidden: a ticked set-aside code stays listed (and so stays picked)
  expect([...codesInList(book, ticked, false)].sort()).toEqual(["a", "b", "gone"]);
  // shown: every set-aside code is listed
  expect([...codesInList(book, ticked, true)].sort()).toEqual(["a", "b", "gone", "other"]);
  // nothing ticked, hidden: the working codebook only
  expect([...codesInList(book, new Set(), false)].sort()).toEqual(["a", "b"]);
  // the code-picker ticks wear the app's accent like every other gate checkbox
  expect(src("./styles/browse.css")).toMatch(/\.cpickRow input \{[^}]*accent-color:var\(--accent\)/);
});

// N2: a run in flight shows a bar and a clock in every gate's footer, and the
// map's requests use the same bar instead of a text whose opacity pulsed.
test("a running request is shown by a bar that moves by position, never by fading", () => {
  const about = src("./styles/about.css");
  const map = src("./styles/map.css");
  const modal = src("./components/AiModal.tsx");
  expect(modal).toMatch(/<progress className="ai-bar"/);
  // every gate's busy button says the same thing
  expect(modal).toContain('busy ? "Running…"');
  // reduced motion: an explicit, still, striped bar — not the global rule
  // freezing a stripe mid-slide
  expect(about).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.ai-bar:indeterminate \{ animation:none; background:repeating-linear-gradient/);
  // no opacity animation left on the map's "working" text
  expect(map).not.toMatch(/notePulse|mapNoteGen[^}]*animation/);
  expect(src("./components/CodeMapView.tsx")).toContain("<RunBar run={mapRun.state}");
});

// N6/N7: the Assist rails' rows are one line, and their AI button sits on that
// line and grows with the panel text, rather than a 20px box that sat high.
test("an Assist rail row is one line, and its AI button is sized from the text", () => {
  const css = src("./styles/browse.css");
  expect(css).toMatch(/\.nLens \.rowRun \{[^}]*height:1lh/);
  expect(css).toMatch(/\.nLens \.rowRun svg \{ width:1em; height:1em; \}/);
  expect(css).toMatch(/\.nLens \.cnt \{ line-height:1lh; \}/);
  expect(css).not.toMatch(/\.nLens \.cnt \{ align-self:center/);
  // Contextualize's last-run date is in the row's title and the button's name, not a second line
  const assist = src("./components/AssistView.tsx");
  expect(assist).not.toContain('className="nWhen"');
  expect(assist).toMatch(/aria-label=\{`Contextualize \$\{p\}, with OpenAI, \$\{last\(p\) \? `last run/);
});

// Find makes the code at Send, so after a failure "Change the request…" met its
// own code and refused to send again under the name you had typed
test("the name of a Find is not taken by the code that same Find made", () => {
  const book = { "giving up": {}, other: {} };
  expect(nameTaken(book, "Giving  up", null)).toBe(true);
  expect(nameTaken(book, "Giving  up", "giving up")).toBe(false);
  expect(nameTaken(book, "Other", "giving up")).toBe(true);
});

// rev-ai-modals: "Coded excerpts only" sends a handful of lines, and the Whose
// speech list still gave each speaker's count for the whole transcript
test("Find counts each speaker's lines in the scope that will be sent", () => {
  const lines = ["P", "R", "P", "P", "R "].map((speaker, i) => ({ id: i + 1, speaker, ts: "", text: "x" }));
  const seg = (start: number, end: number, status: string, pid = "P01") => ({ sid: start, pid, start, end, code: "c", status, notes: "" });
  const segments = [seg(1, 2, "accepted"), seg(2, 2, "accepted"), seg(4, 5, "candidate"), seg(3, 5, "accepted", "P02")] as never[];
  const per = [{ pid: "P01", lines }];
  expect(voiceCounts(per, segments, "all")).toEqual([["P", 3], ["R", 2]]);
  // lines 1 and 2 only, each once; a speaker with nothing in scope stays listed
  expect(voiceCounts(per, segments, "coded")).toEqual([["P", 1], ["R", 1]]);
  expect(voiceCounts(per, [], "coded")).toEqual([["P", 0], ["R", 0]]);
});
