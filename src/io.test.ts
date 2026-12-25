// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Files in and out: odd CSVs, odd project files, and the names files are given.
import { beforeAll, beforeEach, expect, test } from "vitest";
import { parseCSV } from "./contract/csv";
import { ProjectError, parseProject } from "./project";
import { fileSlug } from "./download";
import { transcriptFiles, uniqueNames, zipName } from "./zip";

let useStore: typeof import("./state/store").useStore;
let linesOf: typeof import("./state/store").linesOf;
let noticeRows: typeof import("./state/store").noticeRows;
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
  ({ useStore, linesOf, noticeRows } = await import("./state/store"));
});

beforeEach(() => S().newProject());

test("a quote inside an unquoted cell is just a character, not the start of a quoted one", async () => {
  await S().importFiles([csv("P01.csv", 'line_id,speaker,text\n1,P,the 5" screen\n2,P,a "nice" one\n3,P,after\n')]);
  expect(S().transcripts.P01.lines.map((l) => l.text)).toEqual(['the 5" screen', 'a "nice" one', "after"]);
  // and after a closing quote the rest of the cell is read as it stands
  expect(parseCSV('a,b\n"x"y,"1""2"\n')).toEqual([{ a: "xy", b: '1"2' }]);
  expect(parseCSV('a,b\n1, "x, y"\n')).toEqual([{ a: "1", b: " x, y" }]); // a space before the quote
});

// A download cut short, or a missing closing quote: everything after the open
// quote became the last line's text, and the import said it had worked.
test("a CSV whose last quote is never closed is refused, with the row it starts on", async () => {
  await expect(S().importFiles([csv("P01.csv", 'line_id,speaker,text\n1,P,fine\n2,P,"never closed\n3,P,lost\n')]))
    .rejects.toThrow(/P01\.csv: .*row 3/);
  expect(S().transcripts.P01).toBeUndefined();
});

// `2,P,well, I zoom in` with no quotes around it: the import kept "well".
test("a row with more cells than the header is refused, not cut short at the comma", async () => {
  await expect(S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,fine\n2,P,well, I zoom in\n")]))
    .rejects.toThrow(/P01\.csv: .*row 3/);
  expect(S().transcripts.P01).toBeUndefined();
  // empty ones are only a spreadsheet's trailing commas
  await S().importFiles([csv("P02.csv", "line_id,speaker,text\n1,P,fine,, \n")]);
  expect(S().transcripts.P02.lines[0].text).toBe("fine");
});

// Excel reads a first line `sep=,` as "these are commas" and hides it; some
// tools write it for that reason. It was taken for the header, so the real one
// was "row 2 has more cells".
test("Excel's separator hint on the first line is skipped, not read as the header", async () => {
  await S().importFiles([csv("P01.csv", "sep=,\r\nline_id,speaker,text\r\n1,P,uno\r\n2,P,\"dos, tres\"\r\n")]);
  expect(S().transcripts.P01.lines.map((l) => l.text)).toEqual(["uno", "dos, tres"]);
  // rows are counted from the header, as Excel shows them
  await expect(S().importFiles([csv("P02.csv", "sep=,\nline_id,speaker,text\n1,P,well, I zoom in\n")]))
    .rejects.toThrow(/P02\.csv: row 2 has more cells/);
  // a hint that names another separator is still that file's own problem
  await expect(S().importFiles([csv("P03.csv", "sep=;\nline_id;speaker;text\n1;P;uno\n")]))
    .rejects.toThrow(/P03\.csv: its columns are separated by semicolons/);
  // only on the first line: further down it is somebody's words
  expect(parseCSV("a\nsep=x\n")).toEqual([{ a: "sep=x" }]);
});

// `line_id,text,text`: one name can hold one value, and the later column took
// it. With the second one empty, every line came in blank and nothing said so.
test("two columns with one name are refused when they differ, never one dropped unseen", async () => {
  await expect(S().importFiles([csv("P01.csv", "line_id,text,speaker,text\n1,uno,P,\n2,dos,P,two\n")]))
    .rejects.toThrow(/P01\.csv: two columns are named “text”.*row 2/);
  expect(S().transcripts.P01).toBeUndefined();
  // the same words twice lose nothing, and nameless columns are a spreadsheet's trailing commas
  await S().importFiles([csv("P02.csv", "line_id,text,speaker,text,,\n1,uno,P,uno,, \n")]);
  expect(S().transcripts.P02.lines[0].text).toBe("uno");
  // a short row's missing cell is an empty one
  expect(() => parseCSV("a,b,a\nx,1\n")).toThrow(/named “a”.*row 2/);
  expect(parseCSV("a,b,a\n,1\n")).toEqual([{ a: "", b: "1" }]);
});

const coded = () => S().importFiles([csv("P01.csv", "line_id,speaker,text,codes\n1,P,uno,x\n2,P,dos,x\n3,P,tres,\n")]);

test("a segments row that names no code is refused and said, never a nameless code", async () => {
  await coded();
  await expect(S().importFiles([csv("s.csv", "segment_ref,code,proposed_by\nP01:1,,Ann\nP01:2,  ,Ann\nP01:3, y ,Ann\n")]))
    .rejects.toThrow(/2 rows not imported/);
  expect(Object.keys(S().codebook)).toEqual(["x", "y"]);
  expect(S().segments.map((x) => x.code)).toEqual(["x", "y"]);
  // no code column at all was "Cannot read properties of undefined"
  await expect(S().importFiles([csv("s.csv", "segment_ref,pid\nP01:1,P01\n")])).rejects.toThrow(/1 row not imported/);
  // the codebook door keeps to the same rule
  await S().importFiles([csv("cb.csv", "code,short_def\n  z ,def\n ,nothing\n")]);
  expect(Object.keys(S().codebook)).toEqual(["x", "y", "z"]);
});

test("a segment's status is read whatever its case, and an unknown one waits for a verdict", async () => {
  await coded();
  await S().importFiles([csv("s.csv",
    "segment_ref,code,proposed_by,status\nP01:1,y,Ann,Accepted\nP01:2,y,Ann, REJECTED \nP01:3,y,Ann,maybe\nP01:3,z,Ann,\n")]);
  // "candidate" for the unreadable one, as opening a project file does
  expect(S().segments.filter((x) => x.proposedBy === "Ann").map((x) => x.status))
    .toEqual(["accepted", "rejected", "candidate", "accepted"]);
});

test("neighbouring lines are one coding when line ids have gaps, imported or coded by hand", async () => {
  await S().importFiles([csv("G.csv", "line_id,speaker,text,codes\n10,P,a,x\n20,P,b,x\n30,P,c,\n40,P,d,x\n")]);
  const spans = (code: string) => S().segments.filter((x) => x.code === code).map((x) => [x.start, x.end]);
  expect(spans("x")).toEqual([[10, 20], [40, 40]]);
  S().setActive("G"); S().ensureCode("y");
  S().selectLine(10); S().selectLine(30, { extend: true });
  S().applyCode("y");
  expect(spans("y")).toEqual([[10, 30]]);
  // lines really apart stay apart
  S().ensureCode("z"); S().clearSelection();
  S().selectLine(10); S().selectLine(30, { toggle: true });
  S().applyCode("z");
  expect(spans("z")).toEqual([[10, 10], [30, 30]]);
});

test("an exported file keeps a name written in any script, at a length a disk accepts", () => {
  expect(fileSlug("在宅勤務と家族 (2026)")).toBe("在宅勤務と家族-2026");
  expect(fileSlug("Étude à Montréal")).toBe("Étude-à-Montréal");
  expect(fileSlug("a/b: c?")).toBe("a-b-c");
  expect(fileSlug("???")).toBe("qually");
  expect(new TextEncoder().encode(fileSlug("研".repeat(400))).length).toBeLessThan(200); // 255 bytes is the limit, less the date and ending
});

test("transcripts whose names differ only in case unzip to separate files", () => {
  const names = (list: string[]) => uniqueNames(list.map((name) => ({ name, text: "" }))).map((f) => f.name);
  expect(names(["t/P01.csv", "t/p01.csv", "t/P01.csv", "t/P02.csv"]))
    .toEqual(["t/P01.csv", "t/p01 (2).csv", "t/P01 (3).csv", "t/P02.csv"]);
});

test("two project files picked together: the first is offered and the second is named as left out", async () => {
  const named = (projectName: string) => JSON.stringify({ ...JSON.parse(S().exportProject()), projectName });
  await expect(S().importFiles([csv("a.qually.json", named("A")), csv("b.qually.json", named("B"))]))
    .rejects.toThrow(/b\.qually\.json .*one at a time/);
  expect(S().pendingProject?.projectName).toBe("A");
});

test("AI observations follow their lines when a transcript is imported again", async () => {
  const flag = (text: string) => ({ [2]: [{ quote: text, reason: "why", lens: "evaluation" }] });
  const file = (extra: string) => csv("P01.csv", `line_id,speaker,text,codes\n1,P,uno,${extra}`);
  const marked = () => Object.keys(S().aiFlags).filter((k) => S().aiFlags[k].spans.length);
  // uncoded: the new file goes straight in
  await S().importFiles([file("\n2,P,dos,\n")]);
  S().addFlags("P01", flag("dos"), S().transcripts.P01.lines, ["evaluation"]);
  await S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,new first line\n2,P,uno\n3,P,dos\n")]);
  expect(marked()).toEqual(["P01:3"]);
  expect(parseCSV(S().exportNotices()).map((r) => [r.line_id, r.quote])).toEqual([["3", "dos"]]);
  // coded: through Update
  S().ensureCode("x"); S().addSegment("P01", 3, 3, "x");
  await S().importFiles([file("\n2,P,dos,\n")]);
  S().resolveImport("update");
  expect(marked()).toEqual(["P01:2"]);
  expect(S().segments.map((x) => x.start)).toEqual([2]);
});

test("the re-import preview counts the corrections the new file does not have", async () => {
  await S().importFiles([csv("P01.csv", "line_id,speaker,text,text_en\n1,P,uno,one\n2,P,dos,\n3,P,tres,\n")]);
  S().editLine("P01", 1, "un");
  S().editLine("P01", 2, "two", "en");
  S().editLine("P01", 3, "trois");
  await S().importFiles([csv("P01.csv", "line_id,speaker,text,text_en\n1,P,uno,one\n2,P,dos,\n3,P,trois,\n")]);
  expect(S().pendingImports[0].preview.corrections).toBe(2); // line 1's text and line 2's translation
});

// Excel on a Japanese Windows saves "CSV" as Shift-JIS: it imported with every
// line of speech turned to replacement characters, and said it had worked.
test("a CSV that isn't UTF-8 is refused with the way out, not imported garbled", async () => {
  const head = new TextEncoder().encode("line_id,speaker,text\n1,P,");
  const sjis = new Uint8Array([...head, 0x8d, 0xdd, 0x91, 0xee, 0x0a]); // 在宅
  await expect(S().importFiles([new File([sjis], "P01.csv")])).rejects.toThrow(/P01\.csv: .*UTF-8/);
  expect(S().transcripts.P01).toBeUndefined();
  // a replacement character that really is in the file is the file's business
  await S().importFiles([csv("P02.csv", "line_id,text\n1,was \uFFFD here\n")]);
  expect(S().transcripts.P02.lines[0].text).toBe("was \uFFFD here");
});

// Each of these opened, then crashed the first view that drew it (the Ask and
// Decisions panels, the transcript, the AI gates), and again on every reload.
test("a hand-edited project file with fields of the wrong type opens with those repaired", async () => {
  await coded();
  const file = JSON.parse(S().exportProject());
  const open = (patch: object) => parseProject(JSON.stringify({ ...file, ...patch }));
  const at = "2026-12-01T00:00:00.000Z";

  const [a] = open({ answers: [{ aid: 1, question: "q", points: [null, { text: 5, refs: null }, { text: "p", refs: ["P01:1", {}] }],
    unsupported: ["u", {}], scope: { pids: ["P01", 3], codes: [] }, model: {}, nEvents: "x" }] }).answers!;
  expect(a).toMatchObject({ at: "", model: "", costUsd: 0, unsupported: ["u"], scope: { pids: ["P01"] },
    points: [{ text: "", refs: [] }, { text: "p", refs: ["P01:1"] }] });
  expect(a.nEvents).toBeUndefined();

  const [d] = open({ ledger: [{ at, kind: "delete", codes: ["x"], why: {}, source: {}, model: {}, moved: {}, now: "3" }] }).ledger!;
  expect(d).toEqual({ at, kind: "delete", codes: ["x"], why: "", source: "you" });

  expect(open({ speakers: {} }).speakers).toBeUndefined(); // openProject guesses again
  expect(open({ speakers: { colors: null, weight: { P: "quiet", R: "loud" } } }).speakers).toEqual({ colors: {}, weight: { P: "quiet" } });
  expect(open({ video: { P01: 5, P02: { offset: "2" }, P03: { name: 1, offset: 2 } } }).video).toEqual({ P03: { offset: 2 } });
  expect(open({ aiGrounds: { 1: { hash: "h" }, 2: { hash: "h", quotes: ["q", 1] } } }).aiGrounds).toEqual({ 2: { hash: "h", quotes: ["q"] } });
  expect(open({ markerColors: [5], stretchColors: { a: 1, b: "#112233" } })).toMatchObject({ markerColors: {}, stretchColors: { b: "#112233" } });
  // a file from before the scans had a setting carries no `lenses`
  expect(open({ ai: { model: "gpt-5.6-luna", redactTerms: ["Ann"] } }).ai).toEqual({ model: "gpt-5.6-luna", redactTerms: ["Ann"], lenses: ["transcription"] });

  const mark = { mid: 1, pid: "P01", event: "marker", code: "", label: "a", t: 1, detail: "", raw: {} };
  expect(open({ markers: [mark, { ...mark, label: "b" }] }).markers!.map((m) => [m.mid, m.label])).toEqual([[1, "a"], [2, "b"]]);

  const lines = [null, ...file.transcripts.P01.lines];
  expect(open({ transcripts: { P01: { lines } }, stretches: [{ pid: "P01", start: 1, end: 2, dim: "d", value: "v" }] }).stretches).toHaveLength(1);
  expect(() => open({ transcripts: 5 })).toThrow(ProjectError);
});

// The converter prompt names every file transcript.csv, so a second interview
// arrives under the first one's name.
test("a different transcript under a loaded one's name asks, even when nothing is coded yet", async () => {
  const file = (lines: string[]) => csv("transcript.csv", "line_id,speaker,text\n" + lines.map((t, i) => `${i + 1},P,${t}\n`).join(""));
  await S().importFiles([file(["uno", "dos", "tres"])]);
  await S().importFiles([file(["uno", "dos!", "tres", "cuatro"])]); // the same one, corrected: just goes in
  expect(S().pendingImports).toHaveLength(0);
  expect(S().transcripts.transcript.lines).toHaveLength(4);
  // same number of lines, same speaker, not one line in common
  await S().importFiles([file(["ichi", "ni", "san", "yon"])]);
  expect(S().transcripts.transcript.lines[0].text).toBe("uno");
  expect(S().pendingImports[0].preview.different).toBe(true);
  S().resolveImport("new");
  expect(S().tabs).toEqual(["transcript", "transcript (2)"]);
});

test("a transcript that also has code and status columns is still a transcript", async () => {
  await S().importFiles([csv("P01.csv", "line_id,speaker,text,code,status\n1,P,uno,greeting,done\n")]);
  expect(S().tabs).toEqual(["P01"]);
  expect(Object.keys(S().codebook)).toEqual([]);
});

test("a CSV holding only its header is said to have no rows, not to be empty", async () => {
  await expect(useStore.getState().importFiles([csv("P01.csv", "line_id,text\n")])).rejects.toThrow("P01.csv has no rows");
});

test("updating a transcript folds two codings a removed line has made the same", async () => {
  await S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,uno\n2,P,dos\n3,P,tres\n")]);
  S().ensureCode("x");
  S().addSegment("P01", 1, 2, "x", "Dana", "accepted", "both lines");
  S().addSegment("P01", 1, 1, "x", "Dana", "accepted", "first line");
  S().markStretch({ pid: "P01", start: 1, end: 2, dim: "phase", value: "a" });
  S().markStretch({ pid: "P01", start: 1, end: 1, dim: "phase", value: "a" });
  await S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,uno\n2,P,tres\n")]);
  S().resolveImport("update");
  // left as two rows, the span counted and exported twice
  expect(S().segments.map((x) => [x.start, x.end, x.notes])).toEqual([[1, 1, "both lines\nfirst line"]]);
  expect(S().stretches).toHaveLength(1);
});

test("importing a file that changes nothing leaves no undo step, and keeps redo", async () => {
  await S().importFiles([csv("P01.csv", "line_id,speaker,text\n1,P,uno\n2,P,dos\n")]);
  S().startSelection(1); S().applyCode(S().ensureCode("x"));
  const files = [csv("coded-segments.csv", S().exportCSV()), csv("codebook.csv", S().exportCodebook()),
    csv("other.csv", "segment_ref,code,proposed_by,status\nP09:1,x,Dana,accepted\n")]; // parked: outside undo
  S().ensureCode("y"); S().undo();
  const steps = S().undoStack.length;
  await expect(S().importFiles(files)).rejects.toThrow(/other\.csv: 1 coded segment is kept/);
  expect(S().undoStack).toHaveLength(steps);
  expect(S().redoStack).toHaveLength(1);
  await S().importFiles([csv("codebook.csv", "code,short_def\nx,now defined\n")]); // a change is one step
  expect(S().undoStack).toHaveLength(steps + 1);
  S().undo();
  expect(S().codebook.x.def).toBe("");
});

test("two cells that open with a quote mark of their own do not swallow the rows between them", async () => {
  await expect(S().importFiles([csv("P01.csv", 'line_id,speaker,text\n1,P," wide\n2,P,lost\n3,P," tall\n4,P,after\n')]))
    .rejects.toThrow(/P01\.csv: .*row 2/);
  // a real line break in quotes, and words after a one-line quote, still read
  expect(parseCSV('a,b\n1,"x\ny" \n2,"Yes" she said\n').map((r) => r.b.trim())).toEqual(["x\ny", "Yes she said"]);
});

test("AI observations export: a line marked in both readings writes both, and a corrected line's old marks are not counted", async () => {
  await S().importFiles([csv("J01.csv", "line_id,speaker,text,text_en\n1,P,uno,one\n2,P,dos,two\n")]);
  const mark = (quote: string, id: number, reading: "source" | "en") => S().addFlags("J01",
    { [id]: [{ quote, reason: "why", lens: "evaluation" }] },
    linesOf(S().transcripts, reading, "J01").filter((l) => l.id === id), ["evaluation"]);
  mark("uno", 1, "source"); mark("one", 1, "en"); mark("dos", 2, "source");
  const out = () => parseCSV(S().exportNotices()).map((r) => [r.line_id, r.quote, r.line]);
  expect(out()).toEqual([["1", "uno", "uno"], ["2", "dos", "dos"], ["1", "one", "one"]]);
  expect(noticeRows(S())).toHaveLength(3);
  S().editLine("J01", 2, "doce");
  expect(noticeRows(S())).toHaveLength(2);
});

test("a file separated by semicolons or tabs is refused for that, not for a comma in someone's words", async () => {
  const lines = (sep: string) => `line_id${sep}speaker${sep}text\n1${sep}P${sep}Well, I zoom in, then pan\n`;
  await expect(S().importFiles([csv("P01.csv", lines(";"))])).rejects.toThrow(/P01\.csv: its columns are separated by semicolons/);
  await expect(S().importFiles([csv("P01.csv", lines("\t"))])).rejects.toThrow(/separated by tabs/);
  expect(S().transcripts).toEqual({});
});

test("a project file whose name ends in .csv is offered as the project it is", async () => {
  await S().importFiles([csv("backup.csv", JSON.stringify({ ...JSON.parse(S().exportProject()), projectName: "Mine" }))]);
  expect(S().pendingProject?.projectName).toBe("Mine");
});

// The bundle's own files, unzipped and imported together: a transcript whose name
// can't be a file name came back under another one, and its codings showed nowhere.
test("a CSV bundle brings every transcript back under its own name, with its codings", async () => {
  const names = ["a/b", "Case", "case", "CON", "P01", "P01 (2)", ` dots.. `, "あ".repeat(120)];
  await S().importFiles(names.map((_, i) => csv(`t${i}.csv`, `line_id,text\n1,words number ${i}\n`)));
  names.forEach((n, i) => { S().addSegment(`t${i}`, 1, 1, "x"); if (`t${i}` !== n) expect(S().renameTranscript(`t${i}`, n)).toBe(null); });
  const pids = Object.keys(S().transcripts), was = S().segments.map((x) => x.pid).sort();
  const files = transcriptFiles(pids, S().exportTranscript), coding = S().exportCSV();
  // only a file that had to be called something else says so inside
  expect(files.find((f) => f.name === "transcripts/P01.csv")!.text).not.toContain("transcript_name");
  S().newProject();
  await S().importFiles([csv("coded-segments.csv", coding), ...files.map((f) => csv(f.name.replace("transcripts/", ""), f.text))]);
  expect(Object.keys(S().transcripts).sort()).toEqual([...pids].sort());
  expect(S().segments.map((x) => x.pid).sort()).toEqual(was);
  expect(S().extSegRows).toEqual([]);
});

test("a transcript_name column in someone else's CSV renames nothing", async () => {
  await S().importFiles([csv("session 4.csv", "line_id,text,transcript_name\n1,hello,P01\n")]);
  expect(Object.keys(S().transcripts)).toEqual(["session 4"]);
});

test("a bundle's file names are ones Windows and a disk accept", () => {
  expect(["CON", "nul.csv", "com1", "console", "Conrad"].map(zipName)).toEqual(["_CON", "_nul.csv", "_com1", "console", "Conrad"]);
  expect(new TextEncoder().encode(zipName("あ".repeat(120)) + " (12).csv").length).toBeLessThan(255);
});

test("importing coding for a transcript that isn't loaded says what it kept, and for which", async () => {
  const seg = (...refs: string[]) => csv("coded-segments.csv", "segment_ref,code\n" + refs.map((r) => `${r},x\n`).join(""));
  await expect(S().importFiles([seg("a/b:1", "a/b:2")])).rejects.toThrow(/2 coded segments are kept .* no transcript called “a\/b” is loaded/);
  await expect(S().importFiles([seg("P2:1", "P3:1", "P4:1", "P5:1")])).rejects.toThrow(/aren't loaded: “P2”, “P3”, “P4” and 1 more/);
  expect(S().extSegRows).toHaveLength(6);
  // the transcript in the same batch, after its coding: nothing is waiting
  await S().importFiles([seg("P9:1"), csv("P9.csv", "line_id,text\n1,hi\n")]);
  expect(S().segments.map((x) => x.pid)).toEqual(["P9"]);
});
