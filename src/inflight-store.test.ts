// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A request on the wire when the page went away is logged as interrupted when
// its project is next opened — at boot or by a switch — once per log, and its
// mark goes only once the project as opened already holds that row.
import { beforeAll, expect, it, vi } from "vitest";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k), clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } } as Storage;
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

it("a project cleared or replaced in place takes its marks with it", async () => {
  const key = persistence.activeKey();
  inflight.markInflight(key, call);
  store.useStore.getState().newProject();
  expect(inflight.takeInflight(key)).toEqual([]);
  inflight.markInflight(key, call);
  const { parseProject } = await import("./project");
  store.useStore.getState().openProject(parseProject(store.useStore.getState().exportProject()));
  expect(inflight.takeInflight(key)).toEqual([]);
  // another tab's request, still on the wire, is that tab's to log
  const mine = sessionStorage;
  Object.assign(globalThis, { sessionStorage: mem() });
  inflight.markInflight(key, call);
  Object.assign(globalThis, { sessionStorage: mine });
  store.useStore.getState().newProject();
  expect(inflight.takeInflight(key, Infinity)).toHaveLength(1);
});

it("two requests of different runs in the same millisecond are two rows", () => {
  const key = persistence.activeKey();
  const at = "2026-12-18T02:00:00.000Z";
  const ls = JSON.parse(localStorage.getItem("qually-ai-inflight") ?? "{}");
  localStorage.setItem("qually-ai-inflight", JSON.stringify({ ...ls,
    r1: { project: key, at, call: { ...call, runId: "run_1" } },
    r2: { project: key, at, call: { ...call, runId: "run_2" } } }));
  // the first was saved; the second never was
  store.useStore.getState().loadProjectState({ aiLog: [{ ...call, runId: "run_1", at, inTok: 0, outTok: 0, costUsd: 0, outcome: "interrupted" }] });
  expect(interrupted().map((r) => r.runId)).toEqual(["run_1", "run_2"]);
  expect(inflight.takeInflight(key).map((x) => x.id)).toEqual(["r2"]);
});

it("a request whose own row was saved is not logged again as interrupted", () => {
  const key = persistence.activeKey();
  localStorage.setItem("qually-ai-inflight", JSON.stringify({
    d1: { project: key, at: "2026-12-18T03:00:00.000Z", call: { ...call, runId: "run_d" } } }));
  store.useStore.getState().loadProjectState({ aiLog: [{ ...call, runId: "run_d", at: "2026-12-18T03:00:04.000Z", inTok: 1, outTok: 1, costUsd: 0 }] });
  expect(interrupted()).toHaveLength(0);
  expect(inflight.takeInflight(key)).toEqual([]);
});

it("a mark stays until its row is on disk: a reload fails the request while the page goes away", async () => {
  const { useAiRun } = await import("./components/useAiRun");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  let land: () => void = () => {};
  const save = vi.spyOn(persistence, "saveNow").mockImplementation(() => new Promise<void>((r) => { land = r; }));
  let run: ReturnType<typeof useAiRun> | undefined;
  renderToStaticMarkup(createElement(() => { run = useAiRun(); return null; }));
  run!.start({ requests: 1, fingerprint: () => "", call: () => call, send: () => Promise.reject(new TypeError("Failed to fetch")) });
  await tick();
  expect(inflight.takeInflight(persistence.activeKey())).toHaveLength(1);
  land();
  await tick();
  expect(inflight.takeInflight(persistence.activeKey())).toEqual([]);
  save.mockRestore();
});

it("a tab that stopped saving keeps the mark: its row never reaches the disk", async () => {
  const { useAiRun } = await import("./components/useAiRun");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  let run: ReturnType<typeof useAiRun> | undefined;
  renderToStaticMarkup(createElement(() => { run = useAiRun(); return null; }));
  const usage = { inTok: 1, outTok: 1, cachedTok: 0, writeTok: 0, costUsd: 0 };
  const send = () => run!.start({ requests: 1, fingerprint: () => "", call: () => call, send: async () => ({ got: {}, usage }) });
  persistence.stopSaving();
  send();
  await tick();
  expect(inflight.takeInflight(persistence.activeKey())).toHaveLength(1);
  for (const x of inflight.takeInflight(persistence.activeKey())) inflight.clearInflight(x.id);
  persistence.markHydrated();
  send();
  await tick();
  expect(inflight.takeInflight(persistence.activeKey())).toEqual([]);
});
