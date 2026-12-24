// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Codebook's selection is held by code NAME, so a rename, merge, case sweep
// or undo made anywhere else used to empty the page being read.
import { beforeAll, beforeEach, expect, test } from "vitest";
import { followCodes, followOff } from "./codeStats";

let useStore: typeof import("./state/store").useStore;
beforeAll(async () => {
  const mem: Record<string, string> = {};
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; },
    removeItem: (k: string) => { delete mem[k]; }, clear: () => {}, key: () => null, length: 0,
  } as Storage;
  ({ useStore } = await import("./state/store"));
});
const seg = (sid: number, code: string) =>
  ({ sid, pid: "P01", start: sid, end: sid, code, notes: "", proposedBy: "me", status: "accepted" }) as never;
beforeEach(() => useStore.setState({
  codebook: { alpha: { color: "#111111", def: "" }, beta: { color: "#222222", def: "" }, bare: { color: "#333333", def: "" } } as never,
  segments: [seg(1, "alpha"), seg(2, "beta")], undoStack: [], redoStack: [],
}));
/** where `name` went when `act` ran */
const after = (name: string, act: () => void) => {
  const was = useStore.getState();
  act();
  return followCodes([name], was, useStore.getState())[0];
};

test("the selection follows a rename, with or without excerpts, and its undo", () => {
  expect(after("alpha", () => useStore.getState().renameCode("alpha", "gamma"))).toBe("gamma");
  expect(after("gamma", () => useStore.getState().undo())).toBe("alpha");
  expect(after("bare", () => useStore.getState().renameCode("bare", "empty"))).toBe("empty");
});

test("it follows a merge to the survivor, and a sweep of first letters", () => {
  expect(after("alpha", () => useStore.getState().mergeCode("alpha", "beta"))).toBe("beta");
  expect(after("beta", () => useStore.getState().normalizeCodeCase("capital" as never))).toBe("Beta");
});

test("a deleted code keeps its place, so undoing the delete brings it back selected", () => {
  expect(after("alpha", () => useStore.getState().deleteCode("alpha"))).toBe("alpha");
});

test("what is left out of a question stays out under its new name, but a merge leaves nothing out", () => {
  const { lines } = { lines: [{ id: 1, speaker: "P", text: "x" }] as never[] };
  useStore.setState({ transcripts: { P01: { lines }, P02: { lines } } as never, tabs: ["P01", "P02"] });
  const follow = (off: { pids: string[]; codes: string[] }, act: () => void) => {
    const was = useStore.getState();
    act();
    return followOff(off, was, useStore.getState());
  };
  const s = useStore.getState();
  expect(follow({ pids: ["P01"], codes: ["alpha"] }, () => {
    s.renameTranscript("P01", "Maya"); s.renameCode("alpha", "gamma");
  })).toEqual({ pids: ["Maya"], codes: ["gamma"] });
  // renamed, then a line corrected: the codings still say which it is
  expect(follow({ pids: ["Maya"], codes: [] }, () => {
    s.renameTranscript("Maya", "P09"); s.editLine("P09", 1, "y");
  }).pids).toEqual(["P09"]);
  expect(follow({ pids: ["P02"], codes: ["gamma"] }, () => {
    s.deleteTranscript("P02"); s.mergeCode("gamma", "beta");
  })).toEqual({ pids: ["P02"], codes: ["gamma"] });
});
