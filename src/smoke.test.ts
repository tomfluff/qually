// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Smoke test: drive the REAL store through import -> code -> export -> re-import,
// verifying the data pipeline that writes coded-segments.csv. Node env; a tiny
// localStorage shim lets zustand's persist middleware load.
import { beforeAll, test, expect } from "vitest";
import { parseCSV } from "./contract/csv";

let useStore: typeof import("./state/store").useStore;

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

const TRANSCRIPT = `line_id,timestamp,speaker,text,codes
1,00:00:03,R,So how do you read a chart,
2,00:00:09,P,I zoom in really close,magnification
3,00:00:15,P,and pan across to follow it,magnification
4,00:00:22,P,but then I lose the axis labels,lost context
5,00:00:29,R,that sounds exhausting,
`;

test("import transcript -> inline codes collapse into segments", async () => {
  const s = useStore.getState();
  await s.importFiles([new File([TRANSCRIPT], "P01.csv")]);
  const st = useStore.getState();
  expect(Object.keys(st.transcripts)).toContain("P01");
  expect(st.active).toBe("P01");
  const refs = st.segments.map((x) => `${x.pid}:${x.start}${x.end !== x.start ? "-" + x.end : ""}:${x.code}`).sort();
  // magnification collapses 2-3; lost context on 4
  expect(refs).toContain("P01:2-3:magnification");
  expect(refs).toContain("P01:4:lost context");
});

test("apply a code to a drag-style selection", () => {
  const s = useStore.getState();
  s.selectLine(2);
  s.selectLine(3, { extend: true });     // select 2-3
  s.applyCode("member check");
  const segs = useStore.getState().segments;
  expect(segs.some((x) => x.pid === "P01" && x.start === 2 && x.end === 3 && x.code === "member check")).toBe(true);
});

test("export produces a valid coded-segments.csv with computed excerpts", () => {
  const csv = useStore.getState().exportCSV();
  const rows = parseCSV(csv);
  expect(Object.keys(rows[0])).toEqual(["segment_ref", "pid", "excerpt", "code", "proposed_by", "status", "notes"]);
  const mag = rows.find((r) => r.segment_ref === "P01:2-3" && r.code === "magnification");
  expect(mag).toBeTruthy();
  // dominant-speaker excerpt = the P lines joined, no [R:] prefix
  expect(mag!.excerpt).toBe("I zoom in really close and pan across to follow it");
});

test("a wrong-format file rejects with a message naming it, instead of vanishing", async () => {
  const s = useStore.getState();
  const tabsBefore = s.tabs.length;
  await expect(s.importFiles([new File(["just some prose\nnot a csv at all"], "notes.txt")]))
    .rejects.toThrow(/notes\.txt doesn't match any QuAlly format/);
  await expect(s.importFiles([new File([""], "empty.csv")]))
    .rejects.toThrow(/empty\.csv is empty/);
  expect(useStore.getState().tabs.length).toBe(tabsBefore); // nothing imported
});

test("re-importing the exported CSV is idempotent (no dupes, identical re-export)", async () => {
  const csv1 = useStore.getState().exportCSV();
  const before = useStore.getState().segments.length;
  await useStore.getState().importFiles([new File([csv1], "coded-segments.csv")]);
  expect(useStore.getState().segments.length).toBe(before); // dedup held
  expect(useStore.getState().exportCSV()).toBe(csv1);        // round-trips exactly
});

// dedup is per coder: a second coder's identical span+code is agreement data, kept —
// while re-importing your OWN export stays idempotent (the test above).
test("a second coder's identical segment imports alongside, not deduped away", async () => {
  const before = useStore.getState().segments.length;
  const row = 'segment_ref,pid,excerpt,code,proposed_by,status,notes\nP01:2-3,P01,,magnification,claude,candidate,\n';
  await useStore.getState().importFiles([new File([row], "coded-segments.csv")]);
  await useStore.getState().importFiles([new File([row], "coded-segments.csv")]); // their re-import dedups too
  const segs = useStore.getState().segments;
  expect(segs.length).toBe(before + 1);
  expect(segs.some((x) => x.pid === "P01" && x.start === 2 && x.end === 3
    && x.code === "magnification" && x.proposedBy === "claude" && x.status === "candidate")).toBe(true);
});

test("re-importing a row whose status/notes changed asks first; consent applies it", async () => {
  const row = 'segment_ref,pid,excerpt,code,proposed_by,status,notes\nP01:2-3,P01,,magnification,claude,rejected,too broad\n';
  const claude = () => useStore.getState().segments.find((x) => x.proposedBy === "claude")!;

  await useStore.getState().importFiles([new File([row], "coded-segments.csv")]);
  expect(claude().status).toBe("candidate");                     // parked, not applied
  expect(useStore.getState().pendingSegUpdates).toHaveLength(1);

  useStore.getState().resolveSegUpdates(false);                  // keep mine
  expect(claude().status).toBe("candidate");
  expect(useStore.getState().pendingSegUpdates).toHaveLength(0);

  await useStore.getState().importFiles([new File([row], "coded-segments.csv")]);
  useStore.getState().resolveSegUpdates(true);                   // overwrite with the file
  expect(claude().status).toBe("rejected");
  expect(claude().notes).toBe("too broad");
  expect(useStore.getState().pendingSegUpdates).toHaveLength(0);
});

test("segments parked for an unloaded transcript dedup, then become real on transcript import", async () => {
  const row = 'segment_ref,pid,excerpt,code,proposed_by,status,notes\nLATER:1-2,LATER,,magnification,claude,accepted,\n';
  await expect(useStore.getState().importFiles([new File([row], "coded-segments.csv")])).rejects.toThrow(/“LATER” is loaded/);
  await expect(useStore.getState().importFiles([new File([row], "coded-segments.csv")])).rejects.toThrow(/“LATER” is loaded/); // twice
  expect(useStore.getState().extSegRows.length).toBe(1); // deduped
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,aa,\n2,00:00:02,P,bb,\n",
  ], "LATER.csv")]);
  expect(useStore.getState().extSegRows.length).toBe(0); // reconciled
  expect(useStore.getState().segments.some((x) => x.pid === "LATER" && x.start === 1 && x.end === 2)).toBe(true);
});

test("a corrupt huge segment_ref range is refused (it would hang remap)", async () => {
  const before = useStore.getState().segments.length;
  const row = 'segment_ref,pid,excerpt,code,proposed_by,status,notes\nP01:1-999999999,P01,,magnification,claude,accepted,\n';
  // refused, but never in silence
  await expect(useStore.getState().importFiles([new File([row], "coded-segments.csv")]))
    .rejects.toThrow(/1 segment row wasn't imported/);
  expect(useStore.getState().segments.length).toBe(before);
  expect(useStore.getState().extSegRows.some((x) => x.segment_ref === "P01:1-999999999")).toBe(false);
});

test("editing notes after an undo invalidates redo instead of resurrecting undone coding", () => {
  const s = useStore.getState();
  s.clearSelection();
  s.pushSelUndo(); s.selectLine(2); s.endSelGesture();
  useStore.getState().applyCode("redo probe");
  useStore.getState().undo();                                   // "redo probe" gone, redoable
  expect(useStore.getState().redoStack.length).toBeGreaterThan(0);
  const any = useStore.getState().segments[0];
  useStore.getState().setNotes(any.sid, "edited");              // mutate snapshotted state
  useStore.getState().redo();                                   // must be a no-op now
  expect(useStore.getState().segments.some((x) => x.code === "redo probe")).toBe(false);
  expect(useStore.getState().segments.find((x) => x.sid === any.sid)!.notes).toBe("edited");
});

test("accepting a candidate keeps its proposer and exports as accepted", () => {
  const cand = useStore.getState().segments.find((x) => x.proposedBy === "claude")!;
  useStore.getState().setStatus(cand.sid, "accepted");
  const csv = useStore.getState().exportCSV();
  const row = parseCSV(csv).find((r) => r.proposed_by === "claude")!;
  expect(row.status).toBe("accepted");
});

test("selection is undoable, and a whole drag is ONE step", () => {
  const s = useStore.getState();
  s.clearSelection();

  s.pushSelUndo(); s.selectLine(2); s.endSelGesture();      // click line 2
  expect([...useStore.getState().selection.lines]).toEqual([2]);

  // a drag: one gesture, many selectLine calls (the fixture is 5 lines long)
  s.pushSelUndo();
  useStore.getState().selectLine(3);
  useStore.getState().selectLine(4, { extend: true });
  useStore.getState().selectLine(5, { extend: true });
  useStore.getState().endSelGesture();
  expect([...useStore.getState().selection.lines].sort()).toEqual([3, 4, 5]);

  useStore.getState().undo();                                     // ONE undo, not three
  expect([...useStore.getState().selection.lines]).toEqual([2]);  // back to the click
  useStore.getState().redo();
  expect([...useStore.getState().selection.lines].sort()).toEqual([3, 4, 5]);
});

test("undoing a code also puts back the lines it was applied to", () => {
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(2); s.selectLine(3, { extend: true }); s.endSelGesture();
  const before = useStore.getState().segments.length;

  useStore.getState().applyCode("undo probe");
  expect(useStore.getState().segments.length).toBe(before + 1);

  useStore.getState().undo();
  expect(useStore.getState().segments.length).toBe(before);
  // the selection that the code was applied to comes back with it
  expect([...useStore.getState().selection.lines].sort()).toEqual([2, 3]);
});

// restore() decided whether to follow an undone selection by checking transcripts[pid] —
// but closeTab only drops the pid from `tabs`, leaving the transcript in place. So
// undoing after closing a tab made `active` a tab that isn't in the tab bar.
test("undo never activates a closed tab", () => {
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(2); s.endSelGesture();  // a selection in P01
  useStore.setState({ tabs: ["P01", "P02"], transcripts: {
    ...useStore.getState().transcripts, P02: { lines: [{ id: 1, ts: "", speaker: "P", text: "hi" }] },
  } });
  useStore.getState().setActive("P02");
  useStore.getState().closeTab("P01");                          // P01 leaves the tab bar
  expect(useStore.getState().tabs).not.toContain("P01");

  useStore.getState().undo();
  expect(useStore.getState().tabs).toContain(useStore.getState().active); // active must exist
});

// The gesture name was `key:${undoStack.length}` to be unique per keypress — but the
// stack is CAPPED at 80, so once full the length stops changing, every arrow press
// produced the same name, and pushSelUndo swallowed them all as "the same gesture".
// Arrow-key selection silently stopped being undoable after 80 edits.
test("a run of arrow presses is ONE undo step, and cannot evict coding history", () => {
  useStore.setState({ active: "P01", tabs: ["P01"] });
  const s = useStore.getState();

  s.pushSelUndo(); s.selectLine(1); s.endSelGesture();
  useStore.getState().applyCode("history");                  // a real edit to protect
  const stackAfterEdit = useStore.getState().undoStack.length;

  // hold ArrowDown: key-repeat. This used to push an entry PER PRESS, evicting the real
  // edits from the 80-entry stack in about a second.
  for (let i = 0; i < 60; i++) useStore.getState().moveSelection(1, false);
  expect(useStore.getState().undoStack.length).toBe(stackAfterEdit + 1); // ONE entry, not 60

  // and one undo steps back over the whole run
  useStore.getState().undo();
  expect([...useStore.getState().selection.lines]).toEqual([1]);
  // the coding edit is still undoable — it was never evicted
  useStore.getState().undo();
  expect(useStore.getState().segments.some((x) => x.code === "history")).toBe(false);
});


// Undo after closing a tab left the SELECTION pointing at the closed pid — only `active`
// was guarded. applyCode codes selection.pid without checking it's open, and the digit
// hotkeys only check selection.lines.size, so pressing "1" wrote segments onto a
// transcript that wasn't even on screen.
test("undo never leaves a live selection on a closed tab", () => {
  useStore.setState({ active: "P01", tabs: ["P01"], selection: { pid: null, anchor: null, head: null, lines: new Set() } });
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(2); s.endSelGesture();   // selection in P01
  // a further undoable edit WHILE that selection is live, so the top snapshot carries it
  useStore.getState().applyCode("marker");
  useStore.setState({ tabs: ["P01", "P02"], transcripts: {
    ...useStore.getState().transcripts, P02: { lines: [{ id: 1, ts: "", speaker: "P", text: "hi" }] },
  } });
  useStore.getState().setActive("P02");
  useStore.getState().closeTab("P01");

  useStore.getState().undo();  // restores the snapshot whose selection lives in CLOSED P01
  const after = useStore.getState().segments.length;

  useStore.getState().applyCode("ghost");   // a code applied to a closed tab must not land
  expect(useStore.getState().segments.some((x) => x.code === "ghost")).toBe(false);
  expect(useStore.getState().segments.length).toBe(after);
  // and the selection must not be left pointing at the closed tab
  expect(useStore.getState().selection.pid).not.toBe("P01");
});

// Re-importing over an UNCODED transcript skipped the consent modal (which is what
// normally clears the stacks), so undo could restore a selection pointing at line ids
// the new file no longer has — and coding from it wrote segments onto lines that
// don't exist.
test("re-importing an uncoded transcript clears stale undo/selection state", async () => {
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,one,\n2,00:00:02,P,two,\n3,00:00:03,P,three,\n",
  ], "FRESH.csv")]);
  useStore.setState({ active: "FRESH" });
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(3); s.endSelGesture();   // select a line that will vanish
  expect(useStore.getState().undoStack.length).toBeGreaterThan(0);

  // the corrected file is SHORTER — line 3 is gone
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,one,\n2,00:00:02,P,two,\n",
  ], "FRESH.csv")]);

  expect(useStore.getState().undoStack).toHaveLength(0);       // stale stack dropped
  expect(useStore.getState().selection.lines.size).toBe(0);    // stale selection dropped
  expect(useStore.getState().transcripts.FRESH.lines).toHaveLength(2);
});

// snapshot() recorded the selection but NOT the active tab, and tab identity was inferred
// from selection.pid — which is null for an EMPTY selection. So restore() could follow a
// selection INTO a tab but never restore "no selection" BACK to one: the undo entry got
// consumed, nothing changed on screen, and savedSelections still held the selection it
// was meant to remove. Revisiting the tab resurrected it, with an empty undo stack.
test("undo can un-select in a tab you have since left", async () => {
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,a,\n2,00:00:02,P,b,\n",
  ], "TA.csv")]);
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,c,\n2,00:00:02,P,d,\n",
  ], "TB.csv")]);

  useStore.getState().setActive("TA");
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(2); s.endSelGesture();     // select line 2 in TA
  useStore.getState().setActive("TB");                     // park it
  expect(useStore.getState().savedSelections.TA?.lines.has(2)).toBe(true);

  useStore.getState().undo();                              // undo the selection made in TA
  useStore.getState().setActive("TA");                     // go back and look
  expect([...useStore.getState().selection.lines]).toEqual([]); // it must be GONE
});

// Imports mutate snapshotted state (segments/codebook) — the store's redo invariant
// applies to them like any edit: a stale redo snapshot must never overwrite an import.
test("importing a segments CSV invalidates redo and is itself undoable", async () => {
  useStore.setState({ active: "TA", tabs: ["TA", "TB"] });
  const s = useStore.getState();
  s.pushSelUndo(); s.selectLine(1); s.endSelGesture();
  useStore.getState().applyCode("pre-import");
  useStore.getState().undo();                                    // redoable
  expect(useStore.getState().redoStack.length).toBeGreaterThan(0);

  const row = 'segment_ref,pid,excerpt,code,proposed_by,status,notes\nTA:1-2,TA,,imported code,colleague,accepted,\n';
  await useStore.getState().importFiles([new File([row], "coded-segments.csv")]);

  useStore.getState().redo();                                    // must be a no-op now
  expect(useStore.getState().segments.some((x) => x.code === "imported code")).toBe(true);
  expect(useStore.getState().segments.some((x) => x.code === "pre-import")).toBe(false);

  useStore.getState().undo();                                    // and the import is ONE undo step
  expect(useStore.getState().segments.some((x) => x.code === "imported code")).toBe(false);
});

test("a transcript CSV with blank, non-numeric, or duplicate line_id is refused by name", async () => {
  const s = useStore.getState();
  await expect(s.importFiles([new File([
    "line_id,timestamp,speaker,text\n1,00:00:01,P,ok\n,00:00:02,P,blank id\n", // row 3 blank
  ], "BADID.csv")])).rejects.toThrow(/BADID\.csv has a blank, non-numeric or out-of-range line_id on row 3/);
  await expect(s.importFiles([new File([
    "line_id,timestamp,speaker,text\n1,00:00:01,P,a\n1,00:00:02,P,again\n",
  ], "DUPID.csv")])).rejects.toThrow(/DUPID\.csv has a duplicate line_id on row 3/);
  expect(useStore.getState().transcripts.BADID).toBeUndefined(); // nothing half-imported
  expect(useStore.getState().transcripts.DUPID).toBeUndefined();
});

test("one malformed file doesn't abort the rest of the import batch", async () => {
  await expect(useStore.getState().importFiles([
    new File(["{ not json"], "broken.qually.json"),
    new File(["line_id,timestamp,speaker,text\n1,00:00:01,P,made it\n"], "SURVIVOR.csv"),
  ])).rejects.toThrow(/broken\.qually\.json/);
  expect(useStore.getState().transcripts.SURVIVOR).toBeTruthy(); // the good file landed
});

// Browse's "open in transcript" and search-All offer every LOADED transcript. Landing
// on a closed one must reopen its tab, not create the active∉tabs ghost state that
// undo refuses to restore and exports disagree about.
test("jumpTo a closed-but-loaded transcript reopens its tab", () => {
  useStore.getState().setActive("SURVIVOR");
  useStore.getState().closeTab("SURVIVOR");
  expect(useStore.getState().tabs).not.toContain("SURVIVOR");
  useStore.getState().jumpTo("SURVIVOR", 1);
  expect(useStore.getState().tabs).toContain("SURVIVOR");        // tab is back
  expect(useStore.getState().active).toBe("SURVIVOR");
});

// Re-importing a transcript with in-app corrections but NO segments used to skip the
// consent modal and silently revert every correction (orig isn't undoable).
test("re-importing over transcription corrections asks first, even with no segments", async () => {
  useStore.getState().editLine("SURVIVOR", 1, "corrected against the audio");
  const file = new File(["line_id,timestamp,speaker,text\n1,00:00:01,P,made it\n"], "SURVIVOR.csv");
  await useStore.getState().importFiles([file]);
  expect(useStore.getState().pendingImports.some((p) => p.pid === "SURVIVOR")).toBe(true); // parked
  expect(useStore.getState().transcripts.SURVIVOR.lines[0].text).toBe("corrected against the audio");
  useStore.getState().resolveImport("cancel");
});

test("unnamed coding stamps (default), never empty; a committed name sweeps it up", () => {
  useStore.getState().setUi({ coderName: "" });
  useStore.getState().addSegment("CLAIM", 1, 2, "unsigned");
  const mine = () => useStore.getState().segments.find((s) => s.code === "unsigned")!;
  expect(mine().proposedBy).toBe("(default)"); // the invariant: a visible marker, not a blank
  // an imported segment already has a coder and must survive the sweep untouched
  useStore.getState().addSegment("CLAIM", 3, 4, "theirs", "colleague");

  // typing "jo" one letter at a time must not strand the segment as "j"
  useStore.getState().setUi({ coderName: "j" });
  useStore.getState().setUi({ coderName: "jo" });
  expect(mine().proposedBy).toBe("(default)"); // keystrokes don't commit
  useStore.getState().claimUnattributed();
  expect(mine().proposedBy).toBe("jo"); // committed name relabels (default)
  expect(useStore.getState().segments.find((s) => s.code === "theirs")!.proposedBy).toBe("colleague");

  // a later rename leaves already-signed work alone (only (default)/blank is swept)
  useStore.getState().setUi({ coderName: "sam" });
  useStore.getState().claimUnattributed();
  expect(mine().proposedBy).toBe("jo");
});

test("exported proposed_by is never empty", () => {
  useStore.getState().setUi({ coderName: "" });
  useStore.getState().addSegment("INV", 1, 1, "invx");
  // the row ships as (default), not an empty field between two commas
  expect(useStore.getState().exportCSV()).toContain(",(default),accepted,");
});

test("importing the FIRST transcript while unnamed raises the who's-coding ask", async () => {
  useStore.getState().newProject();          // nothing imported yet
  useStore.getState().setUi({ coderName: "" });
  useStore.setState({ pendingCoderAsk: false });
  await useStore.getState().importFiles([new File(["line_id,timestamp,speaker,text\n1,0,P,hi\n"], "FIRST.csv")]);
  expect(useStore.getState().pendingCoderAsk).toBe(true); // first transcript into an empty workspace

  // a SECOND transcript must NOT re-ask
  useStore.setState({ pendingCoderAsk: false });
  await useStore.getState().importFiles([new File(["line_id,timestamp,speaker,text\n1,0,P,yo\n"], "SECOND.csv")]);
  expect(useStore.getState().pendingCoderAsk).toBe(false); // not the first transcript anymore

  useStore.getState().resolveCoderAsk("robin");
  expect(useStore.getState().ui.coderName).toBe("robin");
});

test("importing unsigned codes offers to attribute only the imported rows", async () => {
  useStore.getState().setUi({ coderName: "" });
  useStore.getState().addSegment("SIGN", 1, 2, "sign_mine"); // my own (default) row, must be spared
  // a colleague's coded-segments.csv with a blank proposed_by, on a loaded transcript
  const t = new File(["line_id,timestamp,speaker,text\n1,0,P,a\n2,0,P,b\n"], "SIGN.csv");
  await useStore.getState().importFiles([t]);
  const seg = new File(["segment_ref,pid,excerpt,code,proposed_by,status,notes\nSIGN:1-2,SIGN,,sign_theirs,,accepted,\n"], "coded-segments.csv");
  await useStore.getState().importFiles([seg]);

  const pend = useStore.getState().pendingImportSign;
  expect(pend?.sids).toHaveLength(1); // only the imported row, not my "sign_mine" row
  useStore.getState().resolveImportSign("alex");
  const by = (code: string) => useStore.getState().segments.find((s) => s.code === code)!.proposedBy;
  expect(by("sign_theirs")).toBe("alex");    // the imported row got signed
  expect(by("sign_mine")).toBe("(default)"); // my own default row was left alone
  expect(useStore.getState().pendingImportSign).toBe(null);
});

// LAST on purpose: it wipes the workspace every earlier test builds on
test("newProject wipes the workspace but keeps ui/ai preferences", () => {
  useStore.getState().setUi({ coderName: "keepme", speakerWeight: { P: "bold" }, speakerColors: { P: "#123456" } });
  expect(useStore.getState().segments.length).toBeGreaterThan(0);
  useStore.getState().newProject();
  const s = useStore.getState();
  expect(s.segments).toHaveLength(0);
  expect(s.transcripts).toEqual({});
  expect(s.tabs).toHaveLength(0);
  expect(s.extSegRows).toHaveLength(0);
  expect(s.undoStack).toHaveLength(0);
  expect(s.active).toBe("browse");
  expect(s.ui.coderName).toBe("keepme"); // the person survives the project
  expect(s.ui.speakerWeight).toEqual({}); // the speaker map does NOT: it belongs to the study
  expect(s.ui.speakerColors).toEqual({});
});

test("out-of-order transcript rows import in id order, so lines stay selectable", async () => {
  const s = useStore.getState();
  // same five lines, shuffled: mergeGroups walks the array, so unsorted rows
  // built a group with startId > endId that groupIdxOf's range test never matched
  const shuffled = "line_id,timestamp,speaker,text\n"
    + "3,00:00:15,P,and pan across to follow it\n"
    + "1,00:00:03,R,So how do you read a chart\n"
    + "2,00:00:09,P,I zoom in really close\n";
  await s.importFiles([new File([shuffled], "SHUF.csv")]);
  const lines = useStore.getState().transcripts.SHUF.lines;
  expect(lines.map((l) => l.id)).toEqual([1, 2, 3]);
});

test("a line_id past the safe-integer range is refused, not silently collapsed", async () => {
  await expect(useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text\n9007199254740993,00:00:01,P,a\n9007199254740994,00:00:02,P,b\n",
  ], "BIG.csv")])).rejects.toThrow(/out-of-range line_id/);
});

test("claiming unattributed work is undoable and kills a stale redo branch", () => {
  useStore.setState({
    segments: [
      { sid: 1, pid: "P01", start: 1, end: 1, code: "x", proposedBy: "(default)", status: "accepted", notes: "" },
    ],
    undoStack: [], redoStack: [],
    ui: { ...useStore.getState().ui, coderName: "Yotam" },
  } as never);
  useStore.getState().claimUnattributed();
  expect(useStore.getState().segments[0].proposedBy).toBe("Yotam");
  // it rewrites AND dedupes snapshotted state, so it must be a step of its own
  useStore.getState().undo();
  expect(useStore.getState().segments[0].proposedBy).toBe("(default)");
});

test("undoing a segment deletion brings back its AI grounding", () => {
  useStore.setState({
    segments: [
      { sid: 7, pid: "P01", start: 1, end: 1, code: "x", proposedBy: "me", status: "accepted", notes: "" },
    ],
    aiGrounds: { 7: { quotes: ["paid for once"] } },
    undoStack: [], redoStack: [],
  } as never);
  useStore.getState().deleteSegment(7);
  expect(useStore.getState().aiGrounds[7]).toBeUndefined();
  useStore.getState().undo();
  // without this the segment came back and the grounding had to be re-bought
  expect(useStore.getState().aiGrounds[7]).toBeDefined();
});

test("importing a NEW transcript clears the stacks instead of offering a half-undo", async () => {
  const s = useStore.getState();
  useStore.setState({ undoStack: [], redoStack: [] } as never);
  // an undo entry exists from earlier work…
  s.setNotes(1, "x");
  useStore.getState().pushUndo();
  expect(useStore.getState().undoStack.length).toBeGreaterThan(0);
  // …and the import can't honour it: snapshot() covers segments but not
  // transcripts or tabs, so Ctrl+Z would delete the coding that came in with the
  // file and leave the transcript standing
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,fresh,newcode\n",
  ], "FRESH.csv")]);
  expect(useStore.getState().undoStack).toEqual([]);
  expect(useStore.getState().redoStack).toEqual([]);
  expect(useStore.getState().transcripts.FRESH).toBeDefined();
});

test("re-importing over a transcript prunes the grounding of the segments it drops", async () => {
  const s = useStore.getState();
  await s.importFiles([new File([
    "line_id,timestamp,speaker,text,codes\n1,00:00:01,P,one,gcode\n2,00:00:02,P,two,\n",
  ], "GRD.csv")]);
  const sid = useStore.getState().segments.find((x) => x.pid === "GRD")!.sid;
  useStore.setState({ aiGrounds: { [sid]: { quotes: ["paid for"] } } } as never);
  // a re-import with coding present asks first, then "replace" drops every
  // segment on the transcript — their grounding has to go with them
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text\n1,00:00:01,P,rewritten\n",
  ], "GRD.csv")]).catch(() => {});
  useStore.getState().resolveImport("replace");
  expect(useStore.getState().segments.some((x) => x.pid === "GRD")).toBe(false);
  expect(useStore.getState().aiGrounds[sid]).toBeUndefined();
});

test("with merge on, selections built by the store cover whole display units", async () => {
  // the stretch menu's "Add event after line N" names the selection's last
  // line and inserts after its group — they only agree because selectLine
  // always selects whole units under the current merge settings
  await useStore.getState().importFiles([new File([
    "line_id,timestamp,speaker,text\n1,00:00:01,P,first half\n2,00:00:03,P,second half.\n3,00:00:08,P,another thought.\n",
  ], "MRG.csv")]);
  useStore.getState().setActive("MRG");
  useStore.getState().setUi({ mergeLines: true });
  useStore.getState().setActive("MRG"); // groupsOf reads the ACTIVE transcript
  useStore.getState().selectLine(1); // line 1 is unterminated, so its unit is [1,2]
  expect([...useStore.getState().selection.lines].sort((a, b) => a - b)).toEqual([1, 2]);
  useStore.getState().selectLine(3, { extend: true });
  expect([...useStore.getState().selection.lines].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  useStore.getState().setUi({ mergeLines: false });
});

// Signing your work deduped on pid|span|code|coder but NOT status, while
// mergeInto keeps both rows deliberately — a span can carry the same code from
// the same coder both accepted and rejected, and that disagreement is the data.
// So claiming (default) collapsed the two and silently deleted the "no".
test("signing your work keeps a rejection you recorded", () => {
  const st = () => useStore.getState();
  st().setUi({ coderName: "" });
  st().addSegment("SIGNKEEP", 1, 2, "delay", undefined, "accepted");
  st().addSegment("SIGNKEEP", 1, 2, "delay", undefined, "rejected");
  const before = st().segments.filter((s) => s.pid === "SIGNKEEP");
  expect(before).toHaveLength(2);

  st().setUi({ coderName: "sam" });
  st().claimUnattributed();

  const after = st().segments.filter((s) => s.pid === "SIGNKEEP");
  expect(after).toHaveLength(2);
  expect(after.map((s) => s.status).sort()).toEqual(["accepted", "rejected"]);
  expect(after.every((s) => s.proposedBy === "sam")).toBe(true);
});

// A parked row belongs to a transcript this workspace never loaded, and
// DATA-FORMAT.md promises it passes through untouched. toCSV emits only the
// canonical field list, so a colleague's excerpt_source was dropped and their
// row exported as English-only under a header calling it `excerpt`.
test("a parked row keeps columns this workspace does not have", () => {
  const st = () => useStore.getState();
  useStore.setState({ extSegRows: [{
    segment_ref: "P09:1-2", pid: "P09", excerpt: "I zoom in",
    excerpt_source: "拡大します", code: "zoom",
    proposed_by: "colleague", status: "accepted", notes: "", their_column: "kept",
  }] });
  const csv = st().exportCSV();
  const head = csv.split("\r\n")[0];
  expect(head).toContain("excerpt_source");
  expect(head).toContain("their_column");
  expect(csv).toContain("拡大します");
});

test("arrowing again after an undo is its own step, not the coding before it", () => {
  const s = () => useStore.getState();
  useStore.setState({ transcripts: { P01: { lines: [1, 2, 3].map((id) => ({ id, ts: "", speaker: "P", text: "x" })) } },
    active: "P01", tabs: ["P01"], undoStack: [], redoStack: [], selRun: false });
  s().startSelection(1); s().applyCode("arrow-undo");
  s().moveSelection(1, false); s().undo();   // back to line 1
  s().moveSelection(1, false); s().undo();   // and again
  expect([...s().selection.lines]).toEqual([1]);
  expect(s().segments.some((x) => x.code === "arrow-undo")).toBe(true);
});

test("a selection run does not outlive a cleared history", () => {
  const s = () => useStore.getState();
  useStore.setState({ transcripts: { P01: { lines: [1, 2, 3].map((id) => ({ id, ts: "", speaker: "P", text: "x" })) } },
    active: "P01", tabs: ["P01"], undoStack: [], redoStack: [], selRun: false });
  s().startSelection(1); s().moveSelection(1, false);
  expect(s().renameTranscript("P01", "P01x")).toBeNull(); // clears both stacks
  s().moveSelection(1, false);
  expect(s().undoStack).toHaveLength(1);
  s().renameTranscript("P01x", "P01");
});
