// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { beforeEach, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunReceipt } from "./components/RunReceipt";
import { emptyTally } from "./ai/run";
import { SUBST_LENS } from "./ai/flag";
import { collectNotices } from "./notices";
import { parseProject } from "./project";
import { parseBrief, sanitizeSections } from "./sections";
import { logRunDecision, useStore } from "./state/store";

const get = useStore.getState;
const lines = [1, 2].map((id) => ({ id, ts: "0:00", speaker: "P", text: "it was slow" }));
const mark = { quote: "slow", reason: "", lens: "evaluation" };
const scan = (id: number) => get().addFlags("P", { [id]: [mark] }, [lines[id - 1]], [mark.lens], { runId: "scan" });

beforeEach(() => {
  const entry = { def: "", color: "#4477aa", status: "candidate" };
  useStore.setState({
    transcripts: { P: { lines } }, tabs: ["P"], active: "P", aiFlags: {}, aiGrounds: {}, ledger: [],
    mapPositions: { themes: {}, areas: {}, reconcile: {} }, mapIslandPos: { themes: {}, areas: {}, reconcile: {} },
    segments: [], stretches: [], undoStack: [], redoStack: [], mergeProposals: [],
    codebook: { A: entry, B: entry }, codeClusters: [], codePlan: [], codeGroups: [], codeAreas: [],
  });
});

test("Scan undo keeps another run, a rejection and a later edit", () => {
  get().addFlags("P", { 1: [{ ...mark, lens: "other" }] }, [lines[0]], ["other"], { runId: "other" });
  get().addFlags("P", { 1: [mark, { ...mark, quote: "was" }] }, [lines[0]], [mark.lens], { runId: "scan" });
  get().rejectMark("P", 1, mark.lens, "was");
  get().editLine("P", 2, "later");
  get().undoFlagRun("scan");
  expect(get().aiFlags["P:1"]).toMatchObject({
    spans: [{ ...mark, lens: "other", runId: "other" }], lenses: ["other"],
    rejected: [{ lens: mark.lens, quote: "was" }],
  });
  expect(get().transcripts.P.lines[1].text).toBe("later");
  expect(scan(1)).toHaveLength(1);
});

test("Ctrl+Z and redo cover both Scan requests in one step", () => {
  scan(1);
  scan(2);
  expect(get().undoStack).toHaveLength(1);
  const after = get().aiFlags;
  get().undo();
  expect(get().aiFlags).toEqual({});
  get().redo();
  expect(get().aiFlags).toEqual(after);
});

test("Ctrl+Z reverses Undo this run", () => {
  scan(1);
  get().addFlags("P", {}, [lines[1]], [mark.lens], { runId: "scan" });
  const after = get().aiFlags;
  get().undoFlagRun("scan");
  expect(get().aiFlags).toEqual({});
  get().undo();
  expect(get().aiFlags).toEqual(after);
  get().redo();
  expect(get().aiFlags).toEqual({});
});

test("Contextualize undo follows the last reread of the substitution lens", () => {
  const read = (runId: string) => get().addFlags("P", {
    1: [{ quote: "it", lens: SUBST_LENS, fix: "[A]", reason: "" }],
  }, [lines[0]], [SUBST_LENS], { rescan: true, runId });
  read("old");
  const old = get().aiFlags;
  read("new");
  get().undoFlagRun("old");
  expect(get().aiFlags["P:1"].spans[0].runId).toBe("new");
  get().undoFlagRun("new");
  expect(get().aiFlags).toEqual(old);
  get().undo();
  get().undo();
  expect(get().aiFlags["P:1"].spans[0].runId).toBe("old");
});

test("Reread undo after reload keeps rejections, other lenses and edited lines", () => {
  const sub = { quote: "it", lens: SUBST_LENS, fix: "[A]", reason: "" };
  const other = { ...sub, quote: "slow", fix: "[B]" };
  get().addFlags("P", { 1: [sub, other], 2: [sub] }, lines, [SUBST_LENS], { runId: "old" });
  get().addFlags("P", { 1: [sub] }, lines, [SUBST_LENS], { rescan: true, runId: "new" });
  get().rejectMark("P", 1, SUBST_LENS, "it");
  scan(1);
  get().editLine("P", 2, "edited");
  useStore.setState({ aiFlags: parseProject(get().exportProject()).aiFlags });
  get().undoFlagRun("new");
  expect(get().aiFlags["P:1"].lensRun).toEqual({ [SUBST_LENS]: "old", evaluation: "scan" });
  expect(get().aiFlags["P:1"].spans).toEqual(expect.arrayContaining([
    { ...other, runId: "old" }, { ...mark, runId: "scan" },
  ]));
  expect(get().aiFlags["P:1"].spans).toHaveLength(2);
  expect(get().aiFlags["P:2"]?.spans ?? []).toEqual([]);
});

test("Ctrl+Z and redo cover both transcripts in one Sections run", () => {
  const proposals = sanitizeSections(parseBrief("- phase: start"), [1, 2], [
    { dim: "phase", value: "start", line_start: 1, line_end: 1, why: "first" },
  ]);
  for (const pid of ["P", "Q"]) get().landSections(pid, proposals, "AI · Terra", "sections");
  const after = get().stretches;
  expect(after).toHaveLength(2);
  get().undo();
  expect(get().stretches).toEqual([]);
  get().redo();
  expect(get().stretches).toEqual(after);
});

test("Sections undo preserves accepted and unrelated sections", () => {
  const proposals = sanitizeSections(parseBrief("- phase: start, end"), [1, 2], [
    { dim: "phase", value: "start", line_start: 1, line_end: 1, why: "first" },
    { dim: "phase", value: "end", line_start: 2, line_end: 2, why: "last" },
  ]);
  get().landSections("P", proposals, "AI · Terra", "sections");
  get().setStretchStatus(0, "accepted");
  get().landSections("Q", proposals.slice(0, 1), "AI · Terra", "other");
  expect(get().deleteStretchesBy({ status: "candidate", runId: "sections" })).toBe(1);
  expect(get().stretches).toMatchObject([{ status: "accepted" }, { pid: "Q" }]);
  get().undo();
  expect(get().stretches).toHaveLength(3);
});

test("Definitions undo leaves rejected drafts and later merge proposals", () => {
  get().landDefDrafts([{ code: "A", def: "one" }, { code: "B", def: "two" }], { id: "m", name: "M" }, "defs");
  get().rejectDefDraft("A");
  get().setMergeProposals([{ from: "A", into: "B", rationale: "", tier: "overlap" }], "merge");
  get().undoProposalRun("defs");
  expect(get().codebook.A.defDraft?.status).toBe("rejected");
  expect(get().codebook.B.defDraft).toBeUndefined();
  expect(get().mergeProposals).toHaveLength(1);
  get().undoProposalRun("merge");
  expect(get().mergeProposals).toHaveLength(0);
  get().undo();
  expect(get().mergeProposals[0].runId).toBe("merge");
});

test("Reconcile undo leaves carried proposals alone", () => {
  get().setCodePlan([{ code: "A", action: "remove", rationale: "" }]);
  get().applyReconcilePlan([], [...get().codePlan, { code: "B", action: "remove", rationale: "" }], false, "ai", "m", "plan");
  get().undoProposalRun("plan");
  expect(get().codePlan.map((a) => a.code)).toEqual(["A"]);
});

test("Group undo restores areas and the decision only while still current", () => {
  const before = { codeAreas: [{ name: "old", codes: ["B"] }], codeAreasFp: "old", islands: { "area:old": { x: 5, y: 6 } } };
  const { islands, ...areas } = before;
  useStore.setState({ ...areas, mapIslandPos: { ...get().mapIslandPos, areas: islands } });
  get().setCodeAreas([{ name: "new", codes: ["A"], runId: "areas" }], "new");
  logRunDecision("areas", { codes: ["A"], moved: 1, model: "m" });
  const run = { runId: "areas", row: 0, before };
  get().setCodeGroups([{ name: "theme", codes: ["B"] }]);
  get().undoGroupRun(run);
  expect(get()).toMatchObject(areas);
  expect(get().mapIslandPos.areas).toEqual(islands); // and the spot you had moved it to
  expect(get().codeGroups[0].name).toBe("theme");
  expect(get().ledger[0].undone).toBe(true);
  get().undo();
  expect(get().ledger[0].undone).toBeFalsy();
  expect(get().codeAreasFp).toBe("new");
  get().setCodeAreas([], "later");
  get().undoGroupRun(run);
  expect(get().codeAreasFp).toBe("later");
});

test("Ground undo skips replaced and deleted records", () => {
  const old = { hash: "old", quotes: ["earlier"] };
  const fresh = { hash: "new", quotes: [], runId: "ground" };
  const later = { ...old, runId: "later" };
  get().addGrounds({ 1: fresh, 2: later });
  get().restoreGrounds({ 1: old, 2: null, 3: old }, "ground");
  expect(get().aiGrounds).toEqual({ 1: old, 2: later });
  get().undo();
  expect(get().aiGrounds).toEqual({ 1: fresh, 2: later });
});

test("Definitions undo restores displaced drafts only where still waiting", () => {
  const land = (id: string) => get().landDefDrafts(["A", "B"].map((code) => ({ code, def: id })), { id, name: id }, id);
  land("old");
  const old = get().codebook.A.defDraft;
  land("new");
  get().rejectDefDraft("B");
  get().undoProposalRun("new");
  expect(get().codebook.A.defDraft).toEqual(old);
  expect(get().codebook.B.defDraft?.status).toBe("rejected");
  get().undo();
  expect(get().codebook.A.defDraft?.runId).toBe("new");
});

test("Find duplicates undo restores the displaced pair in its original direction", () => {
  get().setMergeProposals([{ from: "A", into: "B", rationale: "old", tier: "overlap" }], "old");
  const old = get().mergeProposals;
  get().setMergeProposals([{ from: "B", into: "A", rationale: "new", tier: "duplicate" }], "new");
  get().undoProposalRun("old");
  get().undoProposalRun("new");
  expect(get().mergeProposals).toEqual(old);
});

test("Reconcile undo restores displaced proposals and layout without losing later moves", () => {
  const cluster = { survivor: "A", codes: ["A", "B"], rationale: "old" };
  get().applyReconcilePlan([cluster], [], true, "ai", "m", "old");
  const old = get().codeClusters;
  get().applyMapDrop({ stage: "reconcile", chips: { A: { x: 1, y: 2 } }, islands: { shelf: { x: 3, y: 4 } } });
  get().applyReconcilePlan([], [{ code: "A", action: "remove", rationale: "" }], true, "ai", "m", "new");
  get().applyMapDrop({ stage: "reconcile", chips: { B: { x: 5, y: 6 } } });
  get().undoProposalRun("new");
  expect(get().codeClusters).toEqual(old);
  expect(get().mapPositions.reconcile).toEqual({ A: { x: 1, y: 2 }, B: { x: 5, y: 6 } });
  expect(get().mapIslandPos.reconcile).toEqual({ shelf: { x: 3, y: 4 } });
  get().undo();
  expect(get().codePlan[0].runId).toBe("new");
  expect(get().mapIslandPos.reconcile).toEqual({});
});

test("Reconcile undo skips a replacement already decided", () => {
  const actions = ["A", "B"].map((code) => ({ code, action: "remove" as const, rationale: "old" }));
  get().setCodePlan(actions);
  get().applyReconcilePlan([], actions.map((a) => ({ ...a, rationale: "new" })), false, "ai", "m", "new");
  get().setCodePlan(get().codePlan.slice(1));
  get().undoProposalRun("new");
  expect(get().codePlan).toEqual([actions[1]]);
});

test("Group undo survives an unrelated code rename", () => {
  const before = { codeAreas: [], codeAreasFp: "", islands: {} };
  const groups = [{ name: "area", codes: ["A"], runId: "areas" }];
  get().setCodeAreas(groups, "new");
  const run = { runId: "areas", row: 0, before };
  get().renameCode("B", "C");
  get().undoGroupRun(run);
  expect(get().codeAreas).toEqual([]);
});

test("Group undo preserves later theme moves", () => {
  const before = { codeGroups: [], positions: { A: { x: 1, y: 2 } }, islands: {} };
  get().applyThemeGroups([{ name: "theme", codes: ["A"], runId: "themes" }]);
  const run = { runId: "themes", row: 0, before };
  get().applyMapDrop({ stage: "themes", chips: { A: { x: 3, y: 4 } } });
  get().undoGroupRun(run);
  expect(get().mapPositions.themes.A).toEqual({ x: 3, y: 4 });
});

test("Ground undo keeps a definition edit's invalidation", () => {
  useStore.setState({ segments: [{ sid: 1, pid: "P", start: 1, end: 1, code: "A", status: "accepted", notes: "", proposedBy: "" }] });
  get().addGrounds({ 1: { hash: "new", quotes: [], runId: "ground" } });
  get().setDef("A", "changed");
  get().restoreGrounds({ 1: { hash: "old", quotes: ["earlier"] } }, "ground");
  expect(get().aiGrounds[1].hash).toBe("");
});

test("Scan receipt ignores stale marks in the reading language", () => {
  scan(1);
  // Zustand uses its initial state for server rendering.
  const initial = useStore.getInitialState();
  const saved = { ...initial };
  const receipt = () => {
    Object.assign(initial, get());
    return renderToStaticMarkup(createElement(RunReceipt, {
      name: "Scan", noun: ["mark", "marks"], where: "waiting", onClose: () => {}, undo: "flags",
      state: { phase: "ended", runId: "scan", statuses: ["done"], tally: { ...emptyTally(), landed: 1 },
        end: { kind: "done" }, fingerprint: "", at: "" },
    }));
  };
  try {
    expect(receipt()).toContain("Undo this run");
    get().editLine("P", 1, "different", "en");
    get().setUi({ lang: "en" });
    expect(receipt()).not.toContain("Undo this run");
    get().setUi({ lang: "source" });
    expect(receipt()).toContain("Undo this run");
    get().editLine("P", 1, "changed");
    expect(receipt()).not.toContain("Undo this run");
  } finally {
    Object.assign(initial, saved);
  }
});

test("Undo this run reaches marks on the other reading of a translated line", () => {
  const sub = { quote: "it", lens: SUBST_LENS, fix: "[A]", reason: "" };
  const both = lines.map((l) => ({ ...l, en: "it was slow (en)" }));
  useStore.setState({ transcripts: { P: { lines: both } } });
  get().addFlags("P", { 1: [sub] }, both, [SUBST_LENS], { runId: "old" });
  get().addFlags("P", { 1: [{ ...sub, fix: "[B]" }] }, both, [SUBST_LENS], { rescan: true, runId: "new" });
  useStore.setState({ ui: { ...get().ui, lang: "en" } });
  get().undoFlagRun("new");
  expect(get().aiFlags["P:1"].spans).toEqual([{ ...sub, runId: "old" }]);
});

// A candidate collapsing into its accepted twin is the same coding twice; its
// note is not, so it travels into the row that stays (mergeInto's rule)
test("accepting a candidate into its accepted twin keeps the candidate's note", () => {
  const seg = { pid: "P", start: 1, end: 1, code: "A", proposedBy: "AI · m" };
  useStore.setState({ segments: [
    { ...seg, sid: 1, status: "accepted", notes: "mine" },
    { ...seg, sid: 2, status: "candidate", notes: "why the model thought so" },
    { ...seg, sid: 3, status: "candidate", notes: "again", start: 2, end: 2 },
    { ...seg, sid: 4, status: "accepted", notes: "", start: 2, end: 2 },
  ] });
  get().acceptCandidates([2]);
  expect(get().segments.find((x) => x.sid === 1)?.notes).toBe("mine\nwhy the model thought so");
  get().setStatus(3, "accepted");
  expect(get().segments.map((x) => [x.sid, x.notes])).toEqual([[1, "mine\nwhy the model thought so"], [4, "again"]]);
});

// An island rerun whose every proposal was refused replaced nothing: it must
// not evict the island's pending work while its receipt says nothing landed
test("an island rerun whose proposals were all refused leaves the pending work", () => {
  get().applyReconcilePlan([{ survivor: "A", codes: ["A", "B"], rationale: "pending" }], [], false, "ai", "m", "old");
  const pending = get().codeClusters;
  get().logDecision({ kind: "dismiss", codes: ["A", "B"], why: "", source: "ai" });
  // CodeMapView's island path: intersecting pending work is taken out first
  const dropped = get().applyReconcilePlan([{ survivor: "B", codes: ["A", "B"], rationale: "again" }], [],
    false, "ai", "m", "island");
  expect(dropped.clusters).toBe(1);
  expect(get().codeClusters).toEqual(pending);
});

// One record per line holds one reading's marks. Scanning the other reading
// replaced the record; switching back must find the first reading's marks and
// rejections, and Undo this run must bring them back.
test("scanning the translation keeps the source reading's marks and rejections", () => {
  const both = lines.map((l) => ({ ...l, en: "it was slow (en)" }));
  useStore.setState({ transcripts: { P: { lines: both } } });
  get().addFlags("P", { 1: [mark, { ...mark, quote: "was" }] }, [both[0]], [mark.lens], { runId: "src" });
  get().rejectMark("P", 1, mark.lens, "was");
  const source = get().aiFlags["P:1"];
  const en = { ...both[0], text: both[0].en };
  get().addFlags("P", { 1: [{ ...mark, quote: "(en)" }] }, [en], [mark.lens], { runId: "en" });
  get().undoFlagRun("en");
  expect(get().aiFlags["P:1"]).toEqual(source);
  // and read again in the other reading, the source's rejection still holds
  get().addFlags("P", { 1: [{ ...mark, quote: "(en)" }] }, [en], [mark.lens], { runId: "en2" });
  get().addFlags("P", { 1: [{ ...mark, quote: "was" }] }, [both[0]], ["other"], { runId: "src2" });
  expect(get().aiFlags["P:1"].rejected).toEqual(source.rejected);
  expect(get().aiFlags["P:1"].spans.map((s) => s.quote)).toEqual(["slow"]);
});

// Two marks on the same words under one lens are one finding: rejecting it
// takes both, and Ctrl+Z puts the mark back
test("rejecting a mark takes every copy of it", () => {
  get().addFlags("P", { 1: [mark, { ...mark, reason: "again" }] }, [lines[0]], [mark.lens], { runId: "scan" });
  get().rejectMark("P", 1, mark.lens, mark.quote);
  expect(get().aiFlags["P:1"].spans).toEqual([]);
  get().undo();
  expect(get().aiFlags["P:1"].spans.map((s) => s.quote)).toEqual([mark.quote]);
});

test("two candidates collapsing into one accepted twin both bring their notes", () => {
  const seg = { pid: "P", start: 1, end: 1, code: "A", proposedBy: "AI · m" };
  useStore.setState({ segments: [
    { ...seg, sid: 1, status: "accepted", notes: "" },
    { ...seg, sid: 2, status: "candidate", notes: "one" },
    { ...seg, sid: 3, status: "candidate", notes: "two" },
  ] });
  get().acceptCandidates([2, 3]);
  expect(get().segments.map((x) => [x.sid, x.notes])).toEqual([[1, "one\ntwo"]]);
});

test("scanning the source again puts its record back in front, even with nothing new to read", () => {
  const both = lines.map((l) => ({ ...l, en: "it was slow (en)" }));
  useStore.setState({ transcripts: { P: { lines: both } } });
  get().addFlags("P", { 1: [mark] }, [both[0]], [mark.lens], { runId: "src" });
  const source = get().aiFlags["P:1"];
  get().addFlags("P", { 1: [{ ...mark, quote: "(en)" }] }, [{ ...both[0], text: both[0].en }], [mark.lens], { runId: "en" });
  get().addFlags("P", {}, [both[0]], [mark.lens], { runId: "again" });
  expect(get().aiFlags["P:1"].spans).toEqual(source.spans);
  expect(get().aiFlags["P:1"].prevReading?.spans.map((s) => s.quote)).toEqual(["(en)"]);
});

test("re-reading an edited translation keeps the source's record, not the stale translation's", () => {
  const both = lines.map((l) => ({ ...l, en: "it was slow (en)" }));
  useStore.setState({ transcripts: { P: { lines: both } } });
  get().addFlags("P", { 1: [mark] }, [both[0]], [mark.lens], { runId: "src" });
  const source = get().aiFlags["P:1"];
  get().addFlags("P", {}, [{ ...both[0], text: both[0].en }], [mark.lens], { runId: "en" });
  get().editLine("P", 1, "edited (en)", "en");
  get().addFlags("P", {}, [{ ...both[0], text: "edited (en)" }], [mark.lens], { runId: "en2" });
  expect(get().aiFlags["P:1"].prevReading).toEqual(source);
});

// Scanning the translation used to hide the source's marks from the transcript,
// Observations and observations.csv until the source was sent and paid for again
test("both readings' marks are there to review, each under its own reading", () => {
  const both = lines.map((l) => ({ ...l, en: `${l.text} (en)` }));
  const seen = (lang: "source" | "en") => collectNotices(["P"], get().transcripts, get().aiFlags, [], lang).map((n) => n.quote);
  useStore.setState({ transcripts: { P: { lines: both } }, undoStack: [], ledger: [] });
  get().addFlags("P", { 1: [mark] }, [both[0]], [mark.lens], { runId: "src" });
  get().addFlags("P", { 1: [{ ...mark, quote: "(en)" }] }, [{ ...both[0], text: both[0].en }], [mark.lens], { runId: "en" });
  expect(seen("source")).toEqual([mark.quote]);
  expect(seen("en")).toEqual(["(en)"]);
  // a verdict lands on the reading it was given in, and Ctrl+Z finds it there
  get().setUi({ lang: "en" }); get().rejectMark("P", 1, mark.lens, "(en)");
  get().setUi({ lang: "source" }); get().rejectMark("P", 1, mark.lens, mark.quote);
  expect([seen("source"), seen("en")]).toEqual([[], []]);
  get().undo();
  expect([seen("source"), seen("en")]).toEqual([[mark.quote], []]);
  get().undo();
  expect([seen("source"), seen("en")]).toEqual([[mark.quote], ["(en)"]]);
  get().redo();
  expect([seen("source"), seen("en")]).toEqual([[mark.quote], []]);
});
