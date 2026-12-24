// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Where an AI answer lands, the project it lands in is the one that exists
// NOW: codes renamed or added while the request ran, marks the researcher
// dismissed, names it already uses.
import { beforeAll, beforeEach, test, expect } from "vitest";
import { sanitizeClusterReply } from "./ai/cluster";
import { hashLine } from "./ai/flag";
import { groundHash } from "./ai/ground";

let useStore: typeof import("./state/store").useStore;
const S = () => useStore.getState();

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
  await S().importFiles([new File(["line_id,speaker,text,codes\n1,P,ugh I hate the legend,A\n2,P,the map was fine,B\n3,P,ok,access barriers\n"], "P01.csv")]);
});

test("a landed AI rename never takes a name another code already has", () => {
  // the run saw only A and B; "access barriers" exists outside that scope
  S().applyReconcilePlan([], [{ code: "A", action: "rename", newName: "Access Barriers", rationale: "clearer" }], false, "ai", "m");
  expect(S().codePlan).toEqual([]);
});

test("a landed plan drops members that were renamed away while it ran", () => {
  S().renameCode("A", "A2");
  S().applyReconcilePlan([{ survivor: "B", codes: ["A", "B"], rationale: "same" }],
    [{ code: "A", action: "remove", rationale: "gone" }], false, "ai", "m");
  expect(S().codeClusters).toEqual([]);
  expect(S().codePlan).toEqual([]);
});

test("two AI areas with the same name are kept apart", () => {
  const codes = ["a", "b", "c", "d"].map((name) => ({ name, def: "", excerpts: [] }));
  const out = sanitizeClusterReply(codes, [
    { name: "Usability", codes: ["a", "b"], rationale: "" },
    { name: "Usability", codes: ["c", "d"], rationale: "" },
  ]);
  expect(out).toHaveLength(2);
  expect(new Set(out.map((g) => g.name)).size).toBe(2);
});

test("a code an AI group lists twice is in it once, and is no group on its own", () => {
  const codes = ["a", "b", "c"].map((name) => ({ name, def: "", excerpts: [] }));
  expect(sanitizeClusterReply(codes, [
    { name: "One", codes: ["a", "a"], rationale: "" },
    { name: "Two", codes: ["b", "c", " b"], rationale: "" },
  ]).map((g) => g.codes)).toEqual([["b", "c"]]);
});

test("adding a lens to a scan does not bring back a dismissed mark", () => {
  const line = S().transcripts.P01.lines[0];
  const mark = { quote: "ugh", reason: "frustration", lens: "emotion" };
  S().addFlags("P01", { [line.id]: [mark] }, [line], ["emotion"]);
  S().rejectMark("P01", line.id, "emotion", "ugh");
  // the same line rescanned under emotion AND evaluation; the model repeats itself
  const added = S().addFlags("P01", { [line.id]: [mark, { quote: "hate the legend", reason: "dislike", lens: "evaluation" }] },
    [line], ["emotion", "evaluation"]);
  // what Scan's receipt counts: the repeat it ignored is not "for your review"
  expect(added.map((s) => s.lens)).toEqual(["evaluation"]);
  const f = S().aiFlags[`P01:${line.id}`];
  expect(f.hash).toBe(hashLine(line.text));
  expect(f.spans.map((s) => s.lens)).toEqual(["evaluation"]);
});

test("a landed plan says what it dropped, so the receipt counts only what landed", () => {
  S().renameCode("A", "A2");
  const dropped = S().applyReconcilePlan([{ survivor: "B", codes: ["A", "B"], rationale: "same" }],
    [{ code: "A", action: "remove", rationale: "gone" }, { code: "B", action: "remove", rationale: "thin" }],
    false, "ai", "m");
  expect(dropped).toEqual({ clusters: 0, actions: 0, stale: 1, staleClusters: 1 });
  expect(S().codePlan.map((a) => a.code)).toEqual(["B"]);
});

test("a stale pending proposal dropping is not counted against a fresh answer", () => {
  // A → X waited on the plan, then X was made; the new answer is about B
  const stale = { code: "A", action: "rename" as const, newName: "X", rationale: "", source: "ai" as const };
  useStore.setState({ codePlan: [stale] });
  S().ensureCode("X");
  const dropped = S().applyReconcilePlan([], [stale, { code: "B", action: "remove", rationale: "thin" }], false, "ai", "m");
  expect(dropped).toEqual({ clusters: 0, actions: 0 });
  expect(S().codePlan.map((a) => a.code)).toEqual(["B"]);
});

test("renaming a member carries the membership a glimpse and an argument were judged on", () => {
  S().setCodeClusters([{ survivor: "A", codes: ["A", "B"], rationale: "",
    desc: "a glimpse", descCodes: ["A", "B"], against: "a case", againstCodes: ["A", "B"] }]);
  S().renameCode("A", "A2");
  const c = S().codeClusters[0];
  expect(c.codes).toEqual(["A2", "B"]);
  expect(c.descCodes).toEqual(["A2", "B"]);
  expect(c.againstCodes).toEqual(["A2", "B"]);
});

test("landed clusters never share a new name, and none takes a live code's", () => {
  for (const c of ["C", "D", "E", "F"]) S().ensureCode(c);
  S().applyReconcilePlan([
    { survivor: "A", codes: ["A", "B"], newName: "Map trouble", rationale: "" },
    { survivor: "C", codes: ["C", "D"], newName: "map trouble", rationale: "" },
    // the run never saw "access barriers" (island scope); applying this would fold it in
    { survivor: "E", codes: ["E", "F"], newName: "Access Barriers", rationale: "" },
  ], [], false, "ai", "m");
  expect(S().codeClusters.map((c) => c.newName)).toEqual(["Map trouble", "map trouble (2)", undefined]);
});

test("a new definition marks the code's grounding stale and keeps its quotes", () => {
  const a = S().segments.find((x) => x.code === "A")!, b = S().segments.find((x) => x.code === "B")!;
  const hashA = groundHash("A", "ugh I hate the legend"), hashB = groundHash("B", "the map was fine");
  S().addGrounds({ [a.sid]: { hash: hashA, quotes: ["I hate the legend"] }, [b.sid]: { hash: hashB, quotes: ["fine"] } });
  S().setDef("A", "frustration with the map");
  expect(S().aiGrounds[a.sid].hash).not.toBe(hashA);
  expect(S().aiGrounds[a.sid].quotes).toEqual(["I hate the legend"]);
  expect(S().aiGrounds[b.sid].hash).toBe(hashB); // another code's grounding is still good
  S().undo();
  expect(S().aiGrounds[a.sid].hash).toBe(hashA);
});

test("a transcript named like a view imports under a name that can open, and says so", async () => {
  for (const view of ["browse", "assist", "summary", "notes", "map"]) {
    await expect(S().importFiles([new File([`line_id,speaker,text\n1,P,hello ${view}\n`], `${view}.csv`)]))
      .rejects.toThrow(`${view}.csv was imported as “${view} (transcript)”`);
    expect(S().transcripts[`${view} (transcript)`]?.lines[0].text).toBe(`hello ${view}`);
    expect(Object.hasOwn(S().transcripts, view)).toBe(false);
  }
  // a segments file that names the transcript by its file name still finds it
  await S().importFiles([new File(["segment_ref,code,status\nnotes:1,Greeting,accepted\n"], "segments.csv")]);
  expect(S().segments.some((x) => x.pid === "notes (transcript)" && x.code === "Greeting")).toBe(true);
});

// "notes.csv" and "notes (transcript).csv" both import as “notes (transcript)”.
// Which file the loaded one came from is not recorded, so landing either on
// the other asks first, with "Import as new" to keep both.
test("a view-named file that lands on a loaded transcript asks before replacing it", async () => {
  useStore.setState({ pendingImports: [] });
  await S().importFiles([new File(["line_id,speaker,text\n1,P,the other file\n"], "notes (transcript).csv")]);
  await S().importFiles([new File(["line_id,speaker,text\n1,P,hello notes\n"], "notes.csv")]).catch(() => {});
  expect(S().transcripts["notes (transcript)"].lines[0].text).toBe("the other file");
  expect(S().pendingImports.map((x) => x.pid)).toEqual(["notes (transcript)"]);
  S().resolveImport("new");
  expect(S().transcripts["notes (transcript) (2)"].lines[0].text).toBe("hello notes");
});

test("a fresh rename is not mistaken for a pending one with the same code", () => {
  useStore.setState({ codePlan: [{ code: "A", action: "rename", newName: "Y", rationale: "", source: "ai" }] });
  // the answer renames A again, onto a name a code outside the run holds
  const dropped = S().applyReconcilePlan([],
    [...S().codePlan, { code: "A", action: "rename", newName: "access barriers", rationale: "" }], false, "ai", "m");
  expect(dropped.stale).toBe(1);
});

test("a capsule already waiting keeps the name you gave it and its attribution", () => {
  // named after a code outside the group on purpose (it folds into it), and
  // saved before proposals were stamped
  S().setCodeClusters([{ survivor: "A", codes: ["A", "B"], newName: "access barriers", rationale: "mine" }]);
  const carried = S().codeClusters;
  S().applyReconcilePlan(carried, [{ code: "B", action: "remove", rationale: "" }], false, "ai", "m");
  const [c] = S().codeClusters;
  expect(c.newName).toBe("access barriers");
  expect(c.source).toBeUndefined();
  expect(S().codePlan[0].source).toBe("ai");
});

test("a fresh proposal equal to a pending one is still this run's own", () => {
  useStore.setState({ codePlan: [{ code: "A", action: "rename", newName: "access barriers", rationale: "", source: "ai", model: "m1" }] });
  // the same rename again, from another model: counted when it cannot land
  expect(S().applyReconcilePlan([], [{ code: "A", action: "rename", newName: "access barriers", rationale: "" }], false, "ai", "m2").stale).toBe(1);
  // and credited to the model that proposed it when it can
  S().applyReconcilePlan([], [{ code: "B", action: "remove", rationale: "" }], false, "ai", "m2");
  expect(S().codePlan[0].model).toBe("m2");
});
