// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Draft definitions wait for the researcher (decision D1): a run proposes, it
// never writes. These pin the verdicts, what each one records, and that a
// waiting draft travels with its code wherever the code's own data goes.
import { beforeAll, beforeEach, test, expect } from "vitest";
import { parseProject } from "./project";

let useStore: typeof import("./state/store").useStore;
const MODEL = { id: "gpt-5.6-luna", name: "Luna" };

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

beforeEach(() => {
  useStore.setState({
    codebook: {
      a: { color: "#aa3377", def: "", status: "accepted" },
      mine: { color: "#4477aa", def: "Written by hand.", status: "accepted", defAi: false },
      other: { color: "#228833", def: "", status: "accepted" },
    },
    segments: [], ledger: [], undoStack: [], redoStack: [],
  } as never);
});

const cb = () => useStore.getState().codebook;
const land = (drafts: { code: string; def: string }[]) => useStore.getState().landDefDrafts(drafts, MODEL);

test("a run proposes and writes nothing; a draft identical to your definition is not kept", () => {
  const r = land([
    { code: "a", def: "Marks A." },
    { code: "mine", def: "Drafted over yours." },
    // the model is fed the current definition and told to refine it: an echo
    // proposes nothing, and must not ask you to rule on your own words
    { code: "other", def: "  " },
    { code: "ghost", def: "no such code" },
  ]);
  expect(r).toEqual({ waiting: ["a", "mine"], same: 0, rejected: 0 });
  expect(cb().a.def).toBe("");
  expect(cb().mine).toMatchObject({ def: "Written by hand.", defAi: false });
  expect(cb().mine.defDraft).toMatchObject({
    text: "Drafted over yours.", prev: "Written by hand.", model: "gpt-5.6-luna", modelName: "Luna", status: "waiting" });
  expect(cb().ghost).toBeUndefined();

  const echo = land([{ code: "mine", def: "Written by hand." }]);
  expect(echo).toEqual({ waiting: [], same: 1, rejected: 0 });
  // and the landing is one undo step, like any run
  useStore.getState().undo();
  expect(cb().a.defDraft).toBeUndefined();
});

test("accept writes the draft as the definition, marked AI, as one undo step with a Decisions row", () => {
  land([{ code: "mine", def: "Drafted over yours." }]);
  expect(useStore.getState().acceptDefDraft("mine")).toBe(true);
  expect(cb().mine).toMatchObject({ def: "Drafted over yours.", defAi: true });
  expect(cb().mine.defDraft).toBeUndefined();
  const row = useStore.getState().ledger.at(-1)!;
  expect(row).toMatchObject({ kind: "accept-definition", codes: ["mine"], source: "ai", model: "gpt-5.6-luna" });
  expect(row.undone).toBeFalsy();

  // one Ctrl+Z gives back BOTH what you had and the draft, still waiting
  useStore.getState().undo();
  expect(cb().mine).toMatchObject({ def: "Written by hand.", defAi: false });
  expect(cb().mine.defDraft?.status).toBe("waiting");
  expect(useStore.getState().ledger.at(-1)!.undone).toBe(true);
});

test("edit, then accept makes the words yours; saving the draft unchanged does not", () => {
  land([{ code: "a", def: "Marks A." }, { code: "other", def: "Marks other." }]);
  useStore.getState().acceptDefDraft("a", "  Marks A, as I put it. ");
  expect(cb().a).toMatchObject({ def: "Marks A, as I put it.", defAi: false });
  expect(useStore.getState().ledger.at(-1)!.why).toMatch(/Edited/);
  // an editor opened and saved without a change is the model's text verbatim
  useStore.getState().acceptDefDraft("other", "Marks other.");
  expect(cb().other).toMatchObject({ def: "Marks other.", defAi: true });
  // an empty edit is not an accept
  land([{ code: "mine", def: "Another." }]);
  expect(useStore.getState().acceptDefDraft("mine", "   ")).toBe(false);
  expect(cb().mine.defDraft?.status).toBe("waiting");
});

test("a rejection is remembered: the same text for the same definition does not come back", () => {
  land([{ code: "mine", def: "Drafted over yours." }]);
  expect(useStore.getState().rejectDefDraft("mine")).toBe(true);
  expect(cb().mine).toMatchObject({ def: "Written by hand." });
  expect(cb().mine.defDraft?.status).toBe("rejected");
  expect(useStore.getState().ledger.at(-1)).toMatchObject({ kind: "reject-definition", codes: ["mine"], source: "ai" });
  // nothing waiting any more, so neither verdict applies
  expect(useStore.getState().acceptDefDraft("mine")).toBe(false);

  expect(land([{ code: "mine", def: "Drafted over yours." }])).toEqual({ waiting: [], same: 0, rejected: 1 });
  expect(cb().mine.defDraft?.status).toBe("rejected");
  // a different text is a different proposal
  expect(land([{ code: "mine", def: "Something new." }]).waiting).toEqual(["mine"]);
});

test("a rejected draft may be proposed again once the definition it answered has changed", () => {
  land([{ code: "mine", def: "Drafted over yours." }]);
  useStore.getState().rejectDefDraft("mine");
  useStore.getState().setDef("mine", "Rewritten by hand.");
  expect(land([{ code: "mine", def: "Drafted over yours." }]).waiting).toEqual(["mine"]);
  expect(cb().mine.defDraft).toMatchObject({ status: "waiting", prev: "Rewritten by hand." });
});

test("reject is one undo step that brings the draft back to waiting", () => {
  land([{ code: "a", def: "Marks A." }]);
  useStore.getState().rejectDefDraft("a");
  useStore.getState().undo();
  expect(cb().a.defDraft?.status).toBe("waiting");
});

test("a waiting draft follows its code through a rename, and goes with it on delete or merge", () => {
  land([{ code: "a", def: "Marks A." }, { code: "other", def: "Marks other." }]);
  useStore.getState().renameCode("a", "renamed");
  expect(cb().renamed.defDraft).toMatchObject({ text: "Marks A.", status: "waiting" });

  useStore.getState().deleteCode("renamed");
  expect(Object.values(cb()).some((e) => e.defDraft?.text === "Marks A.")).toBe(false);

  useStore.getState().mergeCode("other", "mine");
  expect(cb().other).toBeUndefined();
  expect(cb().mine.defDraft).toBeUndefined();
});

test("drafts and their verdicts survive the project file", () => {
  land([{ code: "a", def: "Marks A." }, { code: "mine", def: "Drafted over yours." }]);
  useStore.getState().rejectDefDraft("mine");
  const p = parseProject(useStore.getState().exportProject());
  expect(p.codebook.a.defDraft).toMatchObject({ text: "Marks A.", prev: "", status: "waiting", modelName: "Luna" });
  expect(p.codebook.mine.defDraft).toMatchObject({ status: "rejected" });
  // an AI-sourced verdict row: a v2 build would count it as a consolidation
  expect(p.version).toBeGreaterThanOrEqual(3);
  useStore.setState({ codebook: {} });
  useStore.getState().openProject(p);
  expect(cb().a.defDraft?.status).toBe("waiting");
});

test("a hand-edited draft the panel could not render is dropped, not loaded", () => {
  const j = JSON.parse(useStore.getState().exportProject());
  j.codebook.a.defDraft = { text: 3, prev: "", status: "waiting" };
  j.codebook.mine.defDraft = { text: "Fine.", prev: "Written by hand.", status: "maybe" };
  j.codebook.other.defDraft = { text: "Fine.", prev: "", status: "waiting" };
  const p = parseProject(JSON.stringify(j));
  expect(p.codebook.a.defDraft).toBeUndefined();
  expect(p.codebook.mine.defDraft).toBeUndefined();
  expect(p.codebook.other.defDraft).toMatchObject({ text: "Fine.", model: "", modelName: "" });
});

// rev-ai-modals: one slot held the last rejected draft, so rejecting a second
// wording forgot the first, and the next run could bring the first one back
test("every wording you rejected for the same definition stays rejected, not only the last", () => {
  const reject = (def: string) => { land([{ code: "mine", def }]); useStore.getState().rejectDefDraft("mine"); };
  reject("First wording.");
  reject("Second wording.");
  expect(land([{ code: "mine", def: "First wording." }])).toEqual({ waiting: [], same: 0, rejected: 1 });
  expect(land([{ code: "mine", def: "Second wording." }])).toEqual({ waiting: [], same: 0, rejected: 1 });
  // also while a third one waits, and after it is turned down too
  expect(land([{ code: "mine", def: "Third wording." }]).waiting).toEqual(["mine"]);
  expect(land([{ code: "mine", def: "First wording." }])).toEqual({ waiting: [], same: 0, rejected: 1 });
  expect(cb().mine.defDraft).toMatchObject({ text: "Third wording.", status: "waiting" });
  useStore.getState().rejectDefDraft("mine");
  for (const def of ["First wording.", "Second wording.", "Third wording."])
    expect(land([{ code: "mine", def }]).rejected).toBe(1);

  // through the project file, and gone once the definition they answered changes
  const p = parseProject(useStore.getState().exportProject());
  useStore.setState({ codebook: {} });
  useStore.getState().openProject(p);
  expect(land([{ code: "mine", def: "First wording." }]).rejected).toBe(1);
  useStore.getState().setDef("mine", "Rewritten by hand.");
  expect(land([{ code: "mine", def: "First wording." }]).waiting).toEqual(["mine"]);
  expect(cb().mine.defDraft?.refused).toBeUndefined();
});

test("a draft that only replaced a waiting one was never rejected, and may come back", () => {
  land([{ code: "a", def: "First wording." }]);
  land([{ code: "a", def: "Second wording." }]); // replaces the waiting one: no verdict was given
  expect(land([{ code: "a", def: "First wording." }]).waiting).toEqual(["a"]);
});

test("a file without the list, or with a broken one, loads as before", () => {
  land([{ code: "a", def: "Marks A." }]);
  const j = JSON.parse(useStore.getState().exportProject());
  expect("refused" in j.codebook.a.defDraft).toBe(false);
  j.codebook.a.defDraft.refused = ["kept", 3, "", null];
  j.codebook.other.defDraft = { text: "Fine.", prev: "", status: "waiting", refused: "not a list" };
  const p = parseProject(JSON.stringify(j));
  expect(p.codebook.a.defDraft?.refused).toEqual(["kept"]);
  expect(p.codebook.other.defDraft).toMatchObject({ text: "Fine." });
  expect(p.codebook.other.defDraft?.refused).toBeUndefined();
});
