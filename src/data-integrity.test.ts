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

test("a segments file without notes never proposes erasing a note", async () => {
  S().ensureCode("Alpha");
  S().addSegment("P01", 1, 2, "Alpha");
  S().setNotes(S().segments.find((x) => x.code === "Alpha")!.sid, "mine");
  const rows = parseCSV(S().exportCSV()).map(({ notes: _n, ...r }) => r);
  await S().importFiles([csv("segments.csv", toCSV(rows, Object.keys(rows[0])))]);
  expect(S().pendingSegUpdates).toEqual([]);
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
  await expect(S().importFiles([csv("Dup.csv", "line_id,text\n1,first\n01,second\n")])).rejects.toThrow(/duplicate line_id/);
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
