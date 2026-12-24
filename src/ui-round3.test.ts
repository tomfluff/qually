// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Round-3 guards from the outside review of the AI branch. Where the behaviour
// is logic it is run; where it lives in a component's markup or a handler, it
// is read as text, the way ui-round2.test.ts reads it.
import { beforeEach, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { collectNotices } from "./notices";
import { hashLine } from "./ai/flag";
// not inside a test: loading the views takes seconds on a busy machine, and
// there it would count against the test's own time limit
import { draftFlags } from "./components/AssistView";
import { TellApartModal } from "./components/TellApartModal";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const get = useStore.getState;

beforeEach(() => {
  const entry = { def: "", color: "#4477aa", status: "candidate" };
  useStore.setState({ codebook: { A: entry, B: entry, X: entry }, segments: [], ledger: [], codeClusters: [], codePlan: [] });
});

// A describe or argue gate held its capsule by position: a run landing while
// it was open could put another group at that index, and Send went out for it
test("the map's AI gate follows its capsule by id, and closes when the capsule changes", async () => {
  const { gateIndex } = await import("./ai/reconcile");
  const gate = { cid: 7, codes: ["A", "B"] };
  expect(gateIndex([{ cid: 3, codes: ["X", "A"] }, { cid: 7, codes: ["A", "B"] }], gate)).toBe(1);
  expect(gateIndex([{ cid: 7, codes: ["A", "B"] }], gate)).toBe(0);              // an earlier capsule went
  expect(gateIndex([{ cid: 3, codes: ["A", "B"] }], gate)).toBe(-1);             // another capsule at that place
  expect(gateIndex([{ cid: 7, codes: ["A", "B", "X"] }], gate)).toBe(-1);        // what was approved changed
});

test("a failed map request takes focus only from where Send left it, or from nowhere", () => {
  const map = code("./components/CodeMapView.tsx");
  expect(map).not.toContain('!a.closest(".react-flow__node") || a.matches("input, textarea, [contenteditable]")');
  expect(map).toMatch(/a !== mapLanded\.current\) return;/);
});

test("a long search result list keeps the focused hit mounted", () => {
  expect(code("./components/SearchBar.tsx")).toMatch(/<Virtualizer data=\{allRows\} keepMounted=\{/);
});

test("a dialog inside a dialog: Tab handled by the inner trap is not handled again by the outer one", () => {
  expect(code("./useDialogFocus.ts")).toMatch(/if \(e\.key !== "Tab" \|\| e\.defaultPrevented\) return;/);
});

test("Accept all leaves a draft that is open in its editor", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/draftWaiting\(codebook\[c\]\) && !inEdit\.has\(c\)/);
});

test("Accept all asks about a draft whose definition was cleared since it was drafted", () => {
  const draft = (prev: string) => ({ text: "new", prev, status: "waiting" as const, model: "", modelName: "", at: "" });
  const book = {
    cleared: { def: "", color: "", status: "", defDraft: draft("what I wrote") },
    fresh: { def: "", color: "", status: "", defDraft: draft("") },
    mine: { def: "mine", color: "", status: "", defDraft: draft("mine") },
  };
  expect(draftFlags(book, ["cleared", "fresh", "mine"]).map((f) => f.c)).toEqual(["cleared", "mine"]);
});

// Accepting a pair renamed onto a name another code holds also folds that
// code in: the dialog says so on the button that does it
test("What separates these two names a third code the merge would fold in", () => {
  // useDialogFocus asks whether focus is on an element; on the server nothing is
  (globalThis as { HTMLElement?: unknown }).HTMLElement ??= class {};
  const initial = useStore.getInitialState();
  const saved = { ...initial };
  try {
    Object.assign(initial, get());
    const html = (newName?: string) => renderToStaticMarkup(createElement(TellApartModal,
      { codes: ["A", "B"], survivor: "A", newName, onClose: () => {} }));
    expect(html("x")).toContain("“X”");
    expect(html("Fresh name")).not.toContain("“X”");
  } finally {
    Object.assign(initial, saved);
  }
});

test("a single request's preview shows the whole request", () => {
  for (const f of ["SuggestModal", "FindModal", "AiCheckModal", "SectionsModal", "ContextualizeModal"]) {
    const m = code(`./components/${f}.tsx`);
    expect(m, f).not.toMatch(/multi \? (lines|chunk) : (lines|chunk)\.slice\(0, \d\)/);
    expect(m, f).not.toMatch(/multi \? 0 : 6/);
    expect(m, f).not.toContain("singleTitle=");
  }
});

test("Change the request keeps the way back to the summary a save replaced", () => {
  const m = code("./components/SummarizeModal.tsx");
  expect(m).not.toMatch(/setSaves\(new Map\(\)\)/);
  // a later attempt about another transcript still offers each earlier one's way back
  expect(m.match(/\{otherBacks\}/g)?.length).toBe(2);
  // and the receipt of a failed or empty attempt offers this transcript's own
  expect(m).toMatch(/onClose=\{onClose\}>\s*\{backs\(true\)\}/);
  // the request screen of a later attempt, single or several transcripts, offers them too
  expect(m).toMatch(/You review it before it is saved\.\s*<\/p>\s*\{requestBacks\.length > 0/);
  expect(m).not.toMatch(/const requestBacks = jobs\.length/);
  // restoring another transcript, or with a draft not yet used, closes nothing
  expect(m).toMatch(/p === pid && saved\.text === draft/);
});

test("Ground's preview shows every request whole", () => {
  expect(code("./components/GroundModal.tsx")).not.toMatch(/chunks\[0\]\.slice\(0, 3\)/);
});

test("Ground writes its Decisions row as the first change lands, and counts a cleared grounding as a change", () => {
  const g = code("./components/GroundModal.tsx");
  expect(g).toMatch(/send: async[\s\S]*record\(\);[\s\S]*return \{ got: \{ landed: grounded \+ emptied/);
});

test("Contextualize counts what the store landed, not its own guess", () => {
  expect(code("./components/ContextualizeModal.tsx")).toMatch(/const landed = st\.addFlags\(/);
});

test("Find lets through only the set-aside codes that were set aside when it was sent", () => {
  expect(code("./components/FindModal.tsx")).toMatch(/parkedAtSend\.current\.has\(p\.code\)/);
});

// Review on a Scan receipt shows that run's marks, whatever the list's own
// filters (a transcript, a lens, Only uncoded) were left on
test("a Scan's Review shows the marks that run landed", () => {
  const lines = [{ id: 1, ts: "", speaker: "P", text: "it was slow" }];
  const flags = { "P:1": { hash: hashLine("it was slow"), spans: [
    { quote: "slow", reason: "", lens: "evaluation", runId: "scan" }] } };
  expect(collectNotices(["P"], { P: { lines } }, flags, [], "source")[0].runId).toBe("scan");
  expect(code("./components/AiCheckModal.tsx")).toMatch(/reviewRun\(\{ panel: "observations"/);
});

test("a focus answer that changes nothing is no undo step", () => {
  expect(code("./components/ReconcileModal.tsx")).toMatch(/meta \? nC \+ nA > 0 \|\| meta\.replaced > 0/);
});

test("merging a selection on the map is one undo step, whatever its size", () => {
  expect(code("./components/CodeMapView.tsx"))
    .toMatch(/st\.pushUndo\(\);\s*menuSel\.filter\(\(c\) => c !== into\)\.forEach\(\(c\) => st\.mergeCode\(c, into, "Merged by hand on the map", "you", undefined, false\)\)/);
  // what that call does
  useStore.setState({ undoStack: [], redoStack: [] });
  get().pushUndo();
  for (const c of ["A", "B"]) get().mergeCode(c, "X", "", "you", undefined, false);
  expect(Object.keys(get().codebook)).toEqual(["X"]);
  get().undo();
  expect(Object.keys(get().codebook).sort()).toEqual(["A", "B", "X"]);
  expect(get().ledger.every((d) => d.undone)).toBe(true);
});

// picking Consolidate while pending work had already opened it pinned nothing:
// settling the last proposal moved the map to Themes under a menu that still
// ticked Consolidate
test("a map view picked from the menu stays picked, even when it was already showing", () => {
  expect(code("./components/CodeMapView.tsx")).toMatch(/setViewOverride\(next\);\s*if \(next === view\) return;/);
});

// a run opened from a theme that proposed only renames landed them in the plan,
// which Themes does not show: "Review on the map" led to an unchanged map
test("Review on the map goes to the plan when a run landed renames and no capsule", () => {
  const map = code("./components/CodeMapView.tsx");
  expect(map).toMatch(/landed\.current = halos\.length \? halos\s*: now\.codePlan\.filter\(\(a\) => !pending\.has\(a\)\)\.map\(\(a\) => a\.code\)/);
});

test("a drop on the map says what changed, not that a loose code left a group", () => {
  const map = code("./components/CodeMapView.tsx");
  expect(map).toContain("if (was >= 0) freed++; else placed++;");
  expect(map).toMatch(/if \(was !== \(view === "areas" \? d!\.ai : view === "themes" \? d!\.gi : d!\.ci\)\) \{ joined\+\+;/);
});

test("every fit of the whole map leaves room for the bar and the captions above the groups", () => {
  const map = code("./components/CodeMapView.tsx");
  expect(map).toMatch(/<Controls [^>]*fitViewOptions=\{FIT\}/);
  expect(map.match(/fitView\(\{ duration: 200[^)]*\)/g)?.every((c) => c.includes("...FIT"))).toBe(true);
});

test("confirming a Japanese word while renaming a group on the map does not end the rename", () => {
  expect(code("./components/CodeMapView.tsx")
    .match(/if \(e\.nativeEvent\.isComposing\) return;.*\s*if \(e\.key === "Enter"\) \{ rename\(\); refocus\(\); \}/g)).toHaveLength(2);
});

test("a new group from a selection gets a number no group already has", () => {
  expect(code("./components/CodeMapView.tsx")).toContain("while (codeGroups.some((g) => g.name === `Group ${n}`)) n++;");
});

test("comparing on the map falls back to every dimension when the ticked ones are gone", () => {
  expect(code("./components/CodeMapView.tsx")).toContain("return on.length ? on : allDims;");
});

test("the map's bar stays inside a narrow window, so its last button is in reach", () => {
  expect(src("./styles/map.css")).toMatch(/\.mapBar \{[^}]*max-width:calc\(100% - 24px\)/);
});
