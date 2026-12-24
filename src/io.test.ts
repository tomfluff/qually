// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Files in and out: odd CSVs, odd project files, and the names files are given.
import { beforeAll, beforeEach, expect, test } from "vitest";
import { parseCSV } from "./contract/csv";
import { fileSlug } from "./download";
import { uniqueNames } from "./zip";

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

const coded = () => S().importFiles([csv("P01.csv", "line_id,speaker,text,codes\n1,P,uno,x\n2,P,dos,x\n3,P,tres,\n")]);

test("a segments row that names no code is refused and said, never a nameless code", async () => {
  await coded();
  await expect(S().importFiles([csv("s.csv", "segment_ref,code,proposed_by\nP01:1,,Ann\nP01:2,  ,Ann\nP01:3, y ,Ann\n")]))
    .rejects.toThrow(/2 segment rows weren't imported/);
  expect(Object.keys(S().codebook)).toEqual(["x", "y"]);
  expect(S().segments.map((x) => x.code)).toEqual(["x", "y"]);
  // no code column at all was "Cannot read properties of undefined"
  await expect(S().importFiles([csv("s.csv", "segment_ref,pid\nP01:1,P01\n")])).rejects.toThrow(/1 segment row wasn't imported/);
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
