// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Work the researcher did that must survive the operations around it: notes
// through undo, merge and re-import; translations through re-import; spans on
// transcripts whose line ids have wide gaps; names that collide with
// Object.prototype.
import { beforeAll, beforeEach, test, expect } from "vitest";
import { parseCSV, toCSV } from "./contract/csv";
import { parseProject } from "./project";
import { codeOrigins } from "./provenance";
import { codeStats } from "./codeStats";

let useStore: typeof import("./state/store").useStore;
const S = () => useStore.getState();
const csv = (name: string, body: string) => new File([body], name);

beforeAll(async () => {
  const mem: Record<string, string> = {};
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (k in mem ? mem[k] : null),
    setItem: (k: string, v: string) => { mem[k] = v; },
    removeItem: (k: string) => { delete mem[k]; },
    clear: () => { for (const k in mem) delete mem[k]; },
    key: () => null, length: 0,
  } as Storage;
  ({ useStore } = await import("./state/store"));
});

beforeEach(async () => {
  S().newProject();
  await S().importFiles([csv("P01.csv", "line_id,speaker,text,text_en\n1,P,uno,\n2,P,dos,\n3,P,tres,\n")]);
  S().setActive("P01");
});

test("undoing an earlier gesture keeps a note typed after it", () => {
  S().ensureCode("Alpha"); S().ensureCode("Beta");
  S().addSegment("P01", 1, 1, "Alpha");
  const sid = S().segments.find((x) => x.code === "Alpha")!.sid;
  S().selectLine(2); S().applyCode("Beta"); // an undoable gesture
  S().setNotes(sid, "my note");
  S().undo();
  expect(S().segments.find((x) => x.code === "Beta")).toBeUndefined(); // the undo happened
  expect(S().segments.find((x) => x.sid === sid)?.notes).toBe("my note");
});

test("merging two codes on the same span keeps both segments' notes", () => {
  S().ensureCode("Gamma"); S().ensureCode("Delta");
  S().addSegment("P01", 3, 3, "Gamma"); S().addSegment("P01", 3, 3, "Delta");
  const g = S().segments.find((x) => x.code === "Gamma")!, d = S().segments.find((x) => x.code === "Delta")!;
  S().setNotes(g.sid, "note G"); S().setNotes(d.sid, "note D");
  S().mergeCode("Delta", "Gamma");
  const notes = S().segments.filter((x) => x.code === "Gamma").map((x) => x.notes ?? "").join("\n");
  expect(notes).toContain("note G");
  expect(notes).toContain("note D");
});

test("re-importing segments where only the notes changed asks before overwriting", async () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 2, "Alpha");
  const rows = parseCSV(S().exportCSV());
  const fields = Object.keys(rows[0]);
  expect(fields).toContain("notes");
  rows[0].notes = "edited outside the app";
  await S().importFiles([csv("segments.csv", toCSV(rows, fields))]);
  expect(S().pendingSegUpdates.map((u) => u.to.notes)).toEqual(["edited outside the app"]);
});

// The status changes too, so an update IS proposed: the old early return on an
// unchanged status cannot make this pass. An ABSENT notes column says nothing
// about notes (an empty one is the next test), so the proposal keeps them.
test("a segments file without notes never proposes erasing a note", async () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 2, "Alpha");
  S().setNotes(S().segments.find((x) => x.code === "Alpha")!.sid, "mine");
  const rows = parseCSV(S().exportCSV()).map(({ notes: _n, ...r }) => ({ ...r, status: "rejected" }));
  await S().importFiles([csv("segments.csv", toCSV(rows, Object.keys(rows[0])))]);
  expect(S().pendingSegUpdates.map((u) => [u.to.status, u.to.notes])).toEqual([["rejected", "mine"]]);
});

// A row parked before its transcript arrived, past the end of a PARTIAL
// transcript (or one whose ids are timestamps), used to be deleted on load
// with no word: it was taken out of the parked rows before the span check.
test("loading a transcript that ends before a parked segment keeps it parked, and says so", async () => {
  await expect(S().importFiles([csv("segments.csv",
    "segment_ref,pid,excerpt,code,proposed_by,status,notes\nP02:20001,P02,,Late,ana,accepted,keep me\n")])).rejects.toThrow(/kept .* not shown/);
  expect(S().extSegRows.map((r) => r.segment_ref)).toEqual(["P02:20001"]);
  await expect(S().importFiles([csv("P02.csv", "line_id,speaker,text\n1,P,a\n100,P,b\n")]))
    .rejects.toThrow(/1 coded segment points past the last line/);
  expect(S().extSegRows.map((r) => [r.segment_ref, r.notes])).toEqual([["P02:20001", "keep me"]]);
  expect(parseCSV(S().exportCSV()).some((r) => r.segment_ref === "P02:20001" && r.notes === "keep me")).toBe(true);
  // the full transcript places it
  await S().importFiles([csv("P02.csv", "line_id,speaker,text\n1,P,a\n20001,P,b\n")]);
  expect(S().extSegRows).toEqual([]);
  expect(S().segments.find((x) => x.pid === "P02" && x.start === 20001)?.notes).toBe("keep me");
});

test("a parked row with no pid column follows its transcript's rename", async () => {
  await expect(S().importFiles([csv("segments.csv", "segment_ref,code,notes\nP02:20001,Late,keep me\n")])).rejects.toThrow(/kept .* not shown/);
  await expect(S().importFiles([csv("P02.csv", "line_id,speaker,text\n1,P,a\n100,P,b\n")]))
    .rejects.toThrow(/points past/);
  expect(S().renameTranscript("P02", "Interview2")).toBeNull();
  expect(S().extSegRows.map((r) => r.segment_ref)).toEqual(["Interview2:20001"]);
  await S().importFiles([csv("P02.csv", "line_id,speaker,text\n1,P,a\n20001,P,b\n")]);
  expect(S().segments.some((x) => x.pid === "P02")).toBe(false);
});

test("a parked row belongs to its segment_ref's transcript, whatever its pid column says", async () => {
  await S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,a\n")]);
  await expect(S().importFiles([csv("segments.csv",
    "segment_ref,pid,code,notes\nP02:20001,P01,Late,keep me\nP01:2:5,,Colon,mine\n")])).rejects.toThrow(/kept .* not shown/);
  expect(S().extSegRows.map((r) => r.segment_ref)).toEqual(["P02:20001", "P01:2:5"]);
  expect(S().renameTranscript("P01", "Foo")).toBeNull();
  // neither row is P01's: one is P02's, the other belongs to a transcript "P01:2"
  expect(S().extSegRows.map((r) => r.segment_ref)).toEqual(["P02:20001", "P01:2:5"]);
  S().deleteTranscript("Foo");
  expect(S().extSegRows).toHaveLength(2);
});

test("a segments file whose notes column is empty proposes clearing the note", async () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 2, "Alpha");
  const sid = S().segments.find((x) => x.code === "Alpha")!.sid;
  S().setNotes(sid, "mine");
  const rows = parseCSV(S().exportCSV()).map((r) => ({ ...r, notes: "" }));
  await S().importFiles([csv("segments.csv", toCSV(rows, Object.keys(rows[0])))]);
  expect(S().pendingSegUpdates.map((u) => [u.from.notes, u.to.notes])).toEqual([["mine", ""]]);
  S().resolveSegUpdates(true);
  expect(S().segments.find((x) => x.sid === sid)?.notes).toBe("");
});

test("undoing an action that itself wrote notes restores the notes it replaced", async () => {
  S().ensureCode("Gamma"); S().ensureCode("Delta");
  S().addSegment("P01", 3, 3, "Gamma"); S().addSegment("P01", 3, 3, "Delta");
  const g = S().segments.find((x) => x.code === "Gamma")!, d = S().segments.find((x) => x.code === "Delta")!;
  S().setNotes(g.sid, "note G"); S().setNotes(d.sid, "note D");
  S().mergeCode("Delta", "Gamma");
  S().undo();
  expect(S().segments.find((x) => x.sid === g.sid)?.notes).toBe("note G");
  // an accepted import update is undone with its notes too
  const rows = parseCSV(S().exportCSV()).filter((r) => r.code === "Gamma");
  rows[0].notes = "theirs";
  await S().importFiles([csv("segments.csv", toCSV(rows, Object.keys(rows[0])))]);
  S().resolveSegUpdates(true);
  expect(S().segments.find((x) => x.sid === g.sid)?.notes).toBe("theirs");
  S().undo();
  expect(S().segments.find((x) => x.sid === g.sid)?.notes).toBe("note G");
});

test("a case sweep leaves the decision log alone", () => {
  S().ensureCode("Old");
  const before = S().ledger.length;
  S().normalizeCodeCase("lower");
  expect(S().ledger.length).toBe(before);
});

test("re-importing a file whose translation differs from one written in the app asks first", async () => {
  S().editLine("P01", 1, "one (mine)", "en");
  expect(S().transcripts.P01.lines[0].en).toBe("one (mine)");
  await S().importFiles([csv("P01.csv", "line_id,speaker,text,text_en\n1,P,uno,one (theirs)\n2,P,dos,\n3,P,tres,\n")]);
  expect(S().pendingImports).toHaveLength(1);
  expect(S().transcripts.P01.lines[0].en).toBe("one (mine)");
});

test("line ids that are equal as numbers are rejected as duplicates", async () => {
  await expect(S().importFiles([csv("Dup.csv", "line_id,text\n1,first\n01,second\n")])).rejects.toThrow(/line_id is repeated/);
  expect(S().transcripts.Dup).toBeUndefined();
});

test("a segment across a wide id gap survives a project round trip and a CSV re-import", async () => {
  await S().importFiles([csv("Sparse.csv", "line_id,speaker,text\n1,P,first\n20001,P,second\n")]);
  S().ensureCode("Wide");
  S().addSegment("Sparse", 1, 20001, "Wide");
  const p = parseProject(S().exportProject());
  expect(p.segments.filter((x) => x.pid === "Sparse").map((x) => [x.start, x.end])).toEqual([[1, 20001]]);
  const rows = parseCSV(S().exportCSV()).filter((r) => r.segment_ref.startsWith("Sparse:"));
  const fields = Object.keys(rows[0]);
  S().deleteSegment(S().segments.find((x) => x.pid === "Sparse")!.sid);
  await S().importFiles([csv("segments.csv", toCSV(rows, fields))]);
  expect(S().segments.filter((x) => x.pid === "Sparse").map((x) => [x.start, x.end])).toEqual([[1, 20001]]);
});

test("a code named after an Object.prototype member can be applied and counted", async () => {
  await S().importFiles([csv("Proto.csv", "line_id,text,codes\n1,example,constructor\n2,more,toString\n")]);
  expect(Object.keys(S().codebook)).toEqual(expect.arrayContaining(["constructor", "toString"]));
  const stats = codeStats(S().segments, S().transcripts);
  expect(stats.constructor).toEqual({ segs: 1, pids: 1 });
  expect(stats.toString).toEqual({ segs: 1, pids: 1 });
});

test("a case sweep keeps an accepted AI rename's provenance", () => {
  S().ensureCode("old");
  S().renameCode("old", "New", "proposal", "ai", "gpt-5.6-luna");
  S().normalizeCodeCase("lower");
  expect(Object.keys(S().codebook)).toContain("new");
  expect(codeOrigins(S().ledger, Object.keys(S().codebook)).get("new")).toBe("ai");
});

test("a project whose hotbar is malformed opens without breaking", () => {
  const j = JSON.parse(S().exportProject());
  j.hotbar = { mode: "pinned", pinned: "x" };
  expect(() => S().openProject(parseProject(JSON.stringify(j)))).not.toThrow();
  expect(Array.isArray(S().hotbar.pinned)).toBe(true);
});

test("a header with a comma round-trips through CSV", () => {
  const out = toCSV([{ "custom,field": "1", event: "marker" }], ["custom,field", "event"]);
  expect(parseCSV(out)[0]).toEqual({ "custom,field": "1", event: "marker" });
});

test("signing your work keeps the note of a coding that folds into one you had signed", () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 1, "Alpha", "Dana");
  S().addSegment("P01", 1, 1, "Alpha", "(default)", "accepted", "written before I signed");
  S().setUi({ coderName: "Dana" });
  S().claimUnattributed();
  expect(S().segments.map((x) => [x.proposedBy, x.notes])).toEqual([["Dana", "written before I signed"]]);
});

test("signing an imported batch keeps the note of a coding that folds into another", () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 1, "Alpha", "Dana");
  S().addSegment("P01", 1, 1, "Alpha", "(default)", "accepted", "from the file");
  useStore.setState({ pendingImportSign: { sids: [S().segments[1].sid] } });
  S().resolveImportSign("Dana");
  expect(S().segments.map((x) => [x.proposedBy, x.notes])).toEqual([["Dana", "from the file"]]);
});

test("leaving the name field with nothing to sign keeps your redo", () => {
  S().setUi({ coderName: "Dana" });
  S().ensureCode("Alpha");
  S().selectLine(1); S().applyCode("Alpha");
  S().undo();
  const steps = S().undoStack.length;
  S().claimUnattributed(); // what the field does on blur, changed or not
  expect(S().undoStack).toHaveLength(steps);
  S().redo();
  expect(S().segments).toHaveLength(1);
});

test("folding a live code into one set aside brings that one back, so nothing is hidden", () => {
  S().ensureCode("Alpha"); S().ensureCode("Beta");
  S().addSegment("P01", 1, 1, "Alpha");
  S().setParked("Beta", true);
  S().renameCode("Alpha", "beta"); // a name collision merges
  expect(S().segments.map((x) => x.code)).toEqual(["Beta"]);
  expect(S().codebook.Beta.parked).toBeFalsy();
  expect(S().hotbarCache).toContain("Beta");
  S().undo();
  expect(S().codebook.Beta.parked).toBe(true);
  // two codes both set aside stay set aside
  S().setParked("Alpha", true);
  S().mergeCode("Alpha", "Beta");
  expect(S().codebook.Beta.parked).toBe(true);
});

// Each of these changes what an undo snapshot carries. Taking no step of their
// own, they were swept away with the coding before them by one Ctrl+Z.
test("a new code, a colour and a pin are undo steps of their own", () => {
  S().ensureCode("Alpha");
  S().selectLine(1); S().applyCode("Alpha");
  const color = S().codebook.Alpha.color;

  S().ensureCode("Beta");
  S().undo();
  expect(Object.keys(S().codebook)).toEqual(["Alpha"]);
  expect(S().segments).toHaveLength(1);

  // the picker's custom colour fires per movement: one step for the lot
  S().setColor("Alpha", "#101010"); S().setColor("Alpha", "#202020");
  S().undo();
  expect(S().codebook.Alpha.color).toBe(color);
  expect(S().segments).toHaveLength(1);

  S().togglePin("Alpha");
  S().undo();
  expect(S().hotbar.pinned).toEqual([]);
  expect(S().segments).toHaveLength(1);

  S().addMarker("P01", { t: 1, code: "note", label: "" });
  S().setMarkerColor("note", "#101010"); S().setMarkerColor("note", "#202020");
  S().undo();
  expect(S().ui.markerColors).toEqual({});
  expect(S().markers).toHaveLength(1);
});

test("undo leaves the hotbar's mode as you set it", () => {
  S().ensureCode("Alpha"); S().setHotbarMode("auto");
  S().selectLine(1); S().applyCode("Alpha");
  S().setHotbarMode("pinned");
  S().undo();
  expect(S().segments).toHaveLength(0);
  expect(S().hotbar.mode).toBe("pinned");
  S().setHotbarMode("auto");
});

test("the hotbar's digits stay on their codes through undo, a new code and a rename", () => {
  for (const c of ["Alpha", "Beta", "Gamma"]) S().ensureCode(c);
  S().refreshHotbar();
  for (const n of [1, 2]) { S().selectLine(n); S().applyCode("Gamma"); }
  S().selectLine(3); S().applyCode("Beta"); // a slip
  S().undo();
  expect(S().hotbarCache).toEqual(["Alpha", "Beta", "Gamma"]);
  S().ensureCode("Delta");
  expect(S().hotbarCache).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
  S().renameCode("Beta", "Bee");
  expect(S().hotbarCache).toEqual(["Alpha", "Bee", "Gamma", "Delta"]);
  S().setParked("Bee", true);
  expect(S().hotbarCache).toEqual(["Alpha", "Gamma", "Delta"]);
  S().undo(); S().undo();
  expect(S().hotbarCache).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
  S().refreshHotbar(); // the refresh tile is what re-sorts by use
  expect(S().hotbarCache[0]).toBe("Gamma");
});

test("a coding resized onto its twin becomes one coding when the drag ends", () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 1, "Alpha", "Dana", "accepted", "first");
  S().addSegment("P01", 1, 2, "Alpha", "Dana", "accepted", "second");
  const sid = S().segments[1].sid;
  S().pushUndo(); S().setSegmentRange(sid, 1, 1); // the drag, as the view runs it
  expect(S().segments).toHaveLength(2);           // crossing it mid-drag must not fold
  S().endSegmentResize();
  expect(S().segments.map((x) => [x.start, x.end, x.notes])).toEqual([[1, 1, "first\nsecond"]]);
  S().undo();
  expect(S().segments.map((x) => [x.start, x.end])).toEqual([[1, 1], [1, 2]]);
});

test("switching the hotbar's mode or recolouring a section keeps your redo", () => {
  S().ensureCode("Alpha"); S().undo();
  S().setHotbarMode("pinned"); S().setStretchColor("intro", "#112233"); // neither is in the history
  S().redo();
  expect(Object.keys(S().codebook)).toEqual(["Alpha"]);
  expect(S().hotbar.mode).toBe("pinned");
  expect(S().ui.stretchColors).toEqual({ intro: "#112233" });
  S().setHotbarMode("auto");
});
