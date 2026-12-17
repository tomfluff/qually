// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Where an AI answer lands, the project it lands in is the one that exists
// NOW: codes renamed or added while the request ran, marks the researcher
// dismissed, names it already uses.
import { beforeAll, beforeEach, test, expect } from "vitest";
import { sanitizeClusterReply } from "./ai/cluster";
import { hashLine } from "./ai/flag";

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

test("adding a lens to a scan does not bring back a dismissed mark", () => {
  const line = S().transcripts.P01.lines[0];
  const mark = { quote: "ugh", reason: "frustration", lens: "emotion" };
  S().addFlags("P01", { [line.id]: [mark] }, [line], ["emotion"]);
  S().dismissNotice("P01", line.id, "emotion", "ugh");
  // the same line rescanned under emotion AND evaluation; the model repeats itself
  S().addFlags("P01", { [line.id]: [mark, { quote: "hate the legend", reason: "dislike", lens: "evaluation" }] },
    [line], ["emotion", "evaluation"]);
  const f = S().aiFlags[`P01:${line.id}`];
  expect(f.hash).toBe(hashLine(line.text));
  expect(f.spans.map((s) => s.lens)).toEqual(["evaluation"]);
});
