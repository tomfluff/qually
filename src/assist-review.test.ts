// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Assist tab's review panels, from the 2026-12-25 review. Logic is run;
// what lives in a handler is read as text, the way ui-round3.test.ts reads it.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MergeList } from "./components/AssistView";
import { AskList } from "./components/AskPanel";
import { modelName } from "./ai/openai";
import { useStore, type Answer } from "./state/store";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// Handing on from the CARD matched no button by its label, so Reject landed on
// the next draft's Accept: a second Enter accepted a definition nobody read
test("rejecting a draft definition moves on to the next Reject, not to its Accept", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/onClick=\{\(e\) => \{ next\(e\.currentTarget\); useStore\.getState\(\)\.rejectDefDraft\(code\); \}\}/);
  expect(view).toMatch(/refocusNeighbour\(from, "\.defDraft"/);
});

// Folding a set-aside code first brought it back into the codebook, as a step
// and a Decisions row of its own: "Undo that" left the code no longer set aside
test("folding a set-aside code is one step, and undoing it leaves the code set aside", () => {
  expect(code("./components/TailQueue.tsx")).toMatch(/if \(aside && what === "keep"\) st\.setParked\(code, false\);/);
  expect(code("./components/TailQueue.tsx")).not.toMatch(/what !== "park"\) st\.setParked/);
});

// The queue is reached from a menu, whose button takes focus back: the card's
// keys did nothing until a click on empty space, and after a click on Set
// aside, Enter (shown as Keep) set the next code aside too
test("the queue's keys belong to the card on arrival and after each verdict", () => {
  const tail = code("./components/TailQueue.tsx");
  expect(tail).toMatch(/a === document\.body \|\| a\.matches\("\.assistcaret"\)\) cardRef\.current\?\.focus\(\)/);
  expect(tail).toMatch(/\?\? null\);\s*cardRef\.current\?\.focus\(\);\s*\}, \[code, segs\.length, seq, at\]\)/);
  // a held key is one verdict, not one per code it scrolls past
  expect(tail).toMatch(/if \(e\.repeat && !e\.key\.startsWith\("Arrow"\)\) return;/);
});

// The set-aside shelf has no size limit, and its empty screen said to raise it;
// and a fold's reason goes into the decisions file as the researcher's own
test("the queue says what is true of an empty shelf and of a code with nothing to read", () => {
  const tail = code("./components/TailQueue.tsx");
  expect(tail).toMatch(/\{scope === "parked" \? "Nothing is set aside\." : /);
  expect(tail).not.toMatch(/segs\.length \|\| "one"/);
});

const answer = (extra: Partial<Answer>): Answer => ({ aid: 1, at: "", question: "Why?", points: [], unsupported: [],
  scope: { pids: ["P1"], codes: [], events: true, excerpts: true }, model: "m", costUsd: 0, ...extra });
const askList = (a: Answer) => renderToStaticMarkup(createElement(AskList,
  { answers: [a], question: "", setQuestion: () => {}, onAsk: () => {}, canAsk: false, why: "" }));

// Ask's receipt promises "the note says so"; the note was a bare question
test("an answer that found nothing says so", () => {
  expect(askList(answer({}))).toContain("Nothing in the material in scope answers this.");
  expect(askList(answer({ unsupported: ["a claim"] }))).not.toContain("Nothing in the material");
});

// Clicking one did nothing at all, on a chip that still looked like a link
test("a citation whose material is gone is drawn as gone, not as a link that does nothing", () => {
  useStore.setState({ transcripts: { P1: { lines: [{ id: 1, ts: "", speaker: "P", text: "one" }] } } } as never);
  const html = askList(answer({ points: [{ text: "x", refs: ["P1:1", "P1:7-8"] }] }));
  expect(html).toContain('title="Open P1:1"');
  expect(html).toContain('disabled="" title="No longer in the project">P1:7-8');
});

// Kept as the list of what was ON, the scope lost whatever was not on show at
// the time: narrow to one transcript, untick a code, widen again, and the other
// transcripts' codes stayed off; a transcript imported later was left out too
test("Ask's scope remembers what was unticked, so what turns up later is in", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/new Set\(askPidList\.filter\(\(p\) => !askOffPids\.includes\(p\)\)\)/);
  expect(view).toMatch(/new Set\(askCodeList\.map\(\(c\) => c\.id\)\.filter\(\(c\) => !askOffCodes\.includes\(c\)\)\)/);
});

// A group's button is in no row, so the walk to the next one found nothing and
// focus went to the left pane, with another transcript's group still waiting
test("Accept all and Write in all hand focus to the next transcript's own", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/refocusNeighbour\(e\.currentTarget, "\.bGroup", "\.nGrp button"\); useStore\.getState\(\)\.acceptSections\(pid\)/);
  expect(view).toMatch(/if \(skip\) focusGroupRow\(from\); else refocusNeighbour\(from, "\.bGroup", "\.nGrp button"\);/);
});

// Picking a code, or Escape, unmounted the box under the caret and left focus
// on the page body, with nothing said about the coding
test("coding an observation, or changing your mind, keeps your place in the list", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/onPick=\{\(c\) => codeInstance\(n, c\)\} onClose=\{\(\) => leaveBox\(false\)\}/);
  expect(view).toMatch(/leaveBox\(onlyUncoded\);/);
  expect(view).toMatch(/announce\(`Coded \$\{n\.pid\}:\$\{n\.id\} as \$\{code\}`\)/);
  // coding a line takes every one of its observations off the list, so the
  // very next row can be leaving too
  expect(code("./useDialogFocus.ts")).toMatch(/\.find\(\(r\) => r\.isConnected/);
});

// One run read "Luna" on its codings and "gpt-5.6-luna" on its definitions
test("Decisions names a model the way every proposal does", () => {
  expect(["gpt-5.6-luna", "Luna", "gpt-4-retired"].map(modelName)).toEqual(["Luna", "Luna", "gpt-4-retired"]);
  expect(code("./components/DecisionsPanel.tsx")).toMatch(/dvModel">\{modelName\(d\.model\)\}/);
  expect(code("./components/Provenance.tsx")).toMatch(/modelName\(model\)/);
});

// The menu is how you see that something waits. Duplicates and definition
// drafts waited without a word, and Suggest counted rows its list cannot show
test("the Assist menu counts what waits in Merge duplicates and Definitions", () => {
  const tabs = code("./components/Tabs.tsx");
  expect(tabs).toMatch(/out\.merge = `\$\{pairs\} to review`/);
  expect(tabs).toMatch(/out\.describe = drafts \? `\$\{drafts\} to review` : `\$\{undef\} without one`/);
  expect(tabs).toMatch(/x\.status === "candidate" && transcripts\[x\.pid\]/);
});

// Merging into a set-aside code takes live excerpts out of the working codebook
// (the rename box warns about exactly this); the proposal did not say so
test("a proposal that touches a set-aside code says so", () => {
  const list = (parked: string) => renderToStaticMarkup(createElement(MergeList, {
    proposals: [{ from: "tiny text", into: "small text", rationale: "", tier: "same" }] as never,
    codebook: Object.fromEntries(["tiny text", "small text"].map((c) => [c, { color: "", def: "", status: "accepted", parked: c === parked }])),
    onAccept: () => {}, onReject: () => {}, onFlip: () => {},
  }));
  expect(list("small text")).toContain("“small text” is set aside, so these excerpts leave the working codebook.");
  expect(list("tiny text")).toContain("set aside");
  expect(list("tiny text")).not.toContain("leave the working codebook");
  expect(list("")).not.toContain("set aside");
});
