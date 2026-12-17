// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A run's id (useAiRun) on what it lands: what "Undo this run" selects by, and
// session bookkeeping only — the project file's segment contract never sees it.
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

beforeEach(() => {
  useStore.setState({
    codebook: { a: { color: "#aa3377", def: "", status: "accepted" } },
    segments: [], ledger: [], undoStack: [], redoStack: [], nextSid: 1,
  } as never);
});

const S = () => useStore.getState();

test("Undo this run takes back only that run's candidates, in one step", () => {
  S().addSegment("P01", 1, 2, "a", "AI · Luna", "candidate", "", "run_1");
  S().addSegment("P01", 3, 4, "a", "AI · Luna", "candidate", "", "run_2");
  S().addSegment("P01", 5, 6, "a", "AI · Luna", "candidate"); // a run before ids
  expect(S().deleteSegmentsBy({ status: "candidate", runId: "run_1" })).toBe(1);
  expect(S().segments.map((s) => s.start)).toEqual([3, 5]);
  S().undo();
  expect(S().segments).toHaveLength(3);
});

test("a run id stays out of the project file", () => {
  S().addSegment("P01", 1, 2, "a", "AI · Luna", "candidate", "", "run_1");
  expect(S().segments[0].runId).toBe("run_1");
  expect(S().exportProject()).not.toContain("run_1");
});
