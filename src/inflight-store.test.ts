// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A request on the wire when the page went away is logged as interrupted when
// its project is next opened — at boot or by a switch — once per log, and its
// mark goes only once the project as opened already holds that row.
import { beforeAll, expect, it } from "vitest";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
};
let store: typeof import("./state/store");
let inflight: typeof import("./ai/inflight");
let persistence: typeof import("./state/persistence");
const call = { model: "m", task: "suggest", pid: "P01", lines: 3, redactions: 0 };
const interrupted = () => store.useStore.getState().aiLog.filter((r) => r.outcome === "interrupted");
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeAll(async () => {
  // a mark already there when the page loads: this storage hydrates the store
  // synchronously, inside create()
  const ls = mem();
  ls.setItem("qually-ai-inflight", JSON.stringify({ m0: { project: "coding-app-state", at: "2026-12-18T01:00:00.000Z", call } }));
  Object.assign(globalThis, { localStorage: ls, sessionStorage: mem() });
  store = await import("./state/store");
  inflight = await import("./ai/inflight");
  persistence = await import("./state/persistence");
});

it("a mark left before the page loaded is logged at boot", async () => {
  await tick();
  expect(interrupted()).toHaveLength(1);
});

it("a project opened by a switch logs what it left on the wire, once, and the mark goes when the opened project holds the row", () => {
  const key = persistence.activeKey();
  for (const x of inflight.takeInflight(key)) inflight.clearInflight(x.id);
  inflight.markInflight(key, call);
  store.useStore.getState().loadProjectState({});
  expect(interrupted()).toHaveLength(1);
  // the row never reached disk (a failed save, a reload inside the debounce):
  // the next open logs it again
  store.useStore.getState().loadProjectState({});
  expect(interrupted()).toHaveLength(1);
  expect(inflight.takeInflight(key)).toHaveLength(1);
  // it did: opened with that row, nothing doubles and the mark has done its job
  store.useStore.getState().loadProjectState({ aiLog: store.useStore.getState().aiLog });
  expect(interrupted()).toHaveLength(1);
  expect(inflight.takeInflight(key)).toEqual([]);
});

it("a deleted project's marks go with it", async () => {
  inflight.markInflight("coding-app-state:gone", call);
  await persistence.dropRawState("coding-app-state:gone");
  expect(inflight.takeInflight("coding-app-state:gone", Infinity)).toEqual([]);
});
