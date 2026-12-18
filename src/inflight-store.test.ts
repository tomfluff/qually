// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A request on the wire when the page went away is logged as interrupted when
// its project is next opened — by a switch too, not only at boot — and its
// mark goes only once that row is saved.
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

beforeAll(async () => {
  Object.assign(globalThis, { localStorage: mem(), sessionStorage: mem() });
  store = await import("./state/store");
  inflight = await import("./ai/inflight");
  persistence = await import("./state/persistence");
});

it("a project opened by a switch logs what it left on the wire, and its mark goes once that row is saved", async () => {
  const key = persistence.activeKey();
  inflight.markInflight(key, call);
  store.useStore.getState().loadProjectState({});
  expect(interrupted()).toHaveLength(1);
  expect(inflight.takeInflight(key)).toHaveLength(1); // not before the save
  await new Promise((r) => setTimeout(r, 0));
  expect(inflight.takeInflight(key)).toEqual([]);
});

it("a deleted project's marks go with it", async () => {
  inflight.markInflight("coding-app-state:gone", call);
  await persistence.dropRawState("coding-app-state:gone");
  expect(inflight.takeInflight("coding-app-state:gone", Infinity)).toEqual([]);
});

it("when nothing can be saved, the mark stays for the next open", async () => {
  const key = persistence.activeKey();
  persistence.stopSaving();
  inflight.markInflight(key, call);
  store.useStore.getState().loadProjectState({});
  expect(interrupted()).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 0));
  expect(inflight.takeInflight(key)).toHaveLength(1);
});
