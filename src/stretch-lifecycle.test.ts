// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Stretches live on line ids of a named transcript, so every operation that
// renames, deletes, or re-imports a transcript must carry them along — an
// orphaned or unremapped stretch silently re-labels the wrong text, which is
// exactly the comparison axis the feature exists to keep honest.
import { beforeAll, beforeEach, test, expect } from "vitest";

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

const csv = (lines: [number, string][]) =>
  "line_id,timestamp,speaker,text,codes\n" +
  lines.map(([id, text]) => `${id},00:00:0${id},P,${text},`).join("\n") + "\n";

beforeEach(async () => {
  useStore.getState().newProject();
  await useStore.getState().importFiles([new File([csv(
    [[1, "one"], [2, "two"], [3, "three"], [4, "four"]],
  )], "P01.csv")]);
});

test("rename carries stretches to the new pid", () => {
  const st = useStore.getState();
  st.markStretch({ pid: "P01", start: 1, end: 3, dim: "condition", value: "baseline" });
  expect(st.renameTranscript("P01", "S01")).toBeNull();
  expect(useStore.getState().stretches).toEqual(
    [{ pid: "S01", start: 1, end: 3, dim: "condition", value: "baseline" }]);
});

test("delete prunes the transcript's stretches", () => {
  const st = useStore.getState();
  st.markStretch({ pid: "P01", start: 1, end: 3, dim: "condition", value: "baseline" });
  st.deleteTranscript("P01");
  expect(useStore.getState().stretches).toEqual([]);
});

test("re-import Update remaps stretch endpoints like segments", async () => {
  useStore.getState().markStretch({ pid: "P01", start: 2, end: 3, dim: "condition", value: "baseline" });
  // a line inserted before the stretch shifts every id below it by one
  await useStore.getState().importFiles([new File([csv(
    [[1, "one"], [2, "inserted"], [3, "two"], [4, "three"], [5, "four"]],
  )], "P01.csv")]);
  expect(useStore.getState().pendingImports).toHaveLength(1);
  useStore.getState().resolveImport("update");
  expect(useStore.getState().stretches).toEqual(
    [{ pid: "P01", start: 3, end: 4, dim: "condition", value: "baseline" }]);
});

test("re-import Replace drops the old stretches instead of reattaching them", async () => {
  useStore.getState().markStretch({ pid: "P01", start: 1, end: 4, dim: "condition", value: "baseline" });
  await useStore.getState().importFiles([new File([csv(
    [[1, "different"], [2, "text"]],
  )], "P01.csv")]);
  useStore.getState().resolveImport("replace");
  expect(useStore.getState().stretches).toEqual([]);
});

test("a section you rejected as a proposal can still be marked by hand", () => {
  const s = () => useStore.getState();
  const no = { pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1", status: "rejected" as const, proposedBy: "AI · Terra" };
  const own = { pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1" };
  useStore.setState({ stretches: [no] });
  // rejected ones are drawn nowhere, so refusing this did nothing, unexplained
  s().markStretch(own);
  expect(s().stretches).toEqual([no, own]); // the rejection stays as memory
  s().markStretch(own);
  expect(s().stretches).toHaveLength(2); // a mark you can see is still a no-op

  useStore.setState({ stretches: [no, { ...own, value: "task 2" }] });
  s().editStretch(1, "phase", "task 1"); // relabelling one onto it, the same
  expect(s().stretches[1].value).toBe("task 1");
});

test("marking or relabelling a section to one the AI has waiting is not lost", () => {
  const s = () => useStore.getState();
  const own = { pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1" };
  const waiting = { ...own, status: "candidate" as const, proposedBy: "AI · Terra" };
  useStore.setState({ stretches: [waiting] });
  s().markStretch(own); // the menu announces it as marked
  expect(s().stretches).toEqual([{ ...waiting, status: "accepted" }]);

  useStore.setState({ stretches: [{ ...own, value: "task 2" }, waiting] });
  s().editStretch(0, "phase", "task 1");
  expect(s().stretches).toEqual([own]);
  s().undo();
  expect(s().stretches).toEqual([{ ...own, value: "task 2" }, waiting]);
});

test("two sections made the same by a drag or an accept become one", () => {
  const s = () => useStore.getState();
  const own = { pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1" };
  const said = { ...own, status: "candidate" as const, proposedBy: "AI · Terra" };
  useStore.setState({ stretches: [own, { ...own, end: 1 }], undoStack: [], redoStack: [] });
  s().pushUndo(); s().setStretchRange(1, 1, 2); // the drag, as the view runs it
  expect(s().stretches).toHaveLength(2);        // crossing it mid-drag must not fold
  s().endStretchResize();
  expect(s().stretches).toEqual([own]);
  s().undo();
  expect(s().stretches).toEqual([own, { ...own, end: 1 }]);

  useStore.setState({ stretches: [own, said] });
  s().setStretchStatus(1, "accepted");
  expect(s().stretches).toEqual([own]);
  useStore.setState({ stretches: [said, own] });
  s().acceptSections("P01");
  expect(s().stretches).toHaveLength(1);
  // a rejection is memory, never a duplicate
  useStore.setState({ stretches: [own, { ...said, status: "rejected" }] });
  s().endStretchResize();
  expect(s().stretches).toHaveLength(2);
});

test("relabelling a section to one already marked there says so", () => {
  const s = () => useStore.getState();
  const own = { pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1" };
  useStore.setState({ stretches: [own, { ...own, value: "task 2" }] });
  expect(s().editStretch(1, "phase", "task 1")).toBe(false);
  expect(s().editStretch(1, "phase", "task 3")).toBe(true);
});
