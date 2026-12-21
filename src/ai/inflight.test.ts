// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearInflight, dropInflight, markInflight, takeInflight } from "./inflight";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; } };
};
const call = { model: "m", task: "suggest", pid: "P01", lines: 3, redactions: 0 };

describe("requests on the wire across a reload", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("hands back only the marks never cleared, once, to their own project", () => {
    vi.stubGlobal("localStorage", mem());
    vi.stubGlobal("sessionStorage", mem());
    const a = markInflight("p1", call);
    markInflight("p1", { ...call, pid: "P02" });
    markInflight("p2", call);
    clearInflight(a);
    expect(takeInflight("p1").map((x) => x.call.pid)).toEqual(["P02"]);
    expect(takeInflight("p2")).toHaveLength(1);
  });

  it("keeps a mark until its row is saved and it is cleared, and skips an entry that is not a mark", () => {
    vi.stubGlobal("localStorage", mem());
    vi.stubGlobal("sessionStorage", mem());
    const a = markInflight("p1", call);
    // hand-edited, or written by another build
    localStorage.setItem("qually-ai-inflight", JSON.stringify({ ...JSON.parse(localStorage.getItem("qually-ai-inflight")!), x: null }));
    expect(takeInflight("p1").map((x) => x.id)).toEqual([a]);
    expect(takeInflight("p1").map((x) => x.id)).toEqual([a]); // a failed save must not lose it
    clearInflight(a);
    expect(takeInflight("p1")).toEqual([]);
  });

  it("a deleted project's marks go, every tab's, and no other project's", () => {
    vi.stubGlobal("localStorage", mem());
    vi.stubGlobal("sessionStorage", mem());
    markInflight("p1", call);
    markInflight("p2", call);
    vi.stubGlobal("sessionStorage", mem()); // another tab
    markInflight("p1", call);
    dropInflight("p1");
    expect(takeInflight("p1", Date.now() + 16 * 60_000)).toEqual([]);
    expect(takeInflight("p2", Date.now() + 16 * 60_000)).toHaveLength(1);
  });

  it("a second tab leaves a live request of the first alone, and takes it once it is stale", () => {
    vi.stubGlobal("localStorage", mem());
    vi.stubGlobal("sessionStorage", mem());
    markInflight("p1", call);
    vi.stubGlobal("sessionStorage", mem()); // another tab: its own session
    expect(takeInflight("p1")).toEqual([]);
    expect(takeInflight("p1", Date.now() + 16 * 60_000)).toHaveLength(1);
  });

  it("each request is written on its own, so two tabs never rewrite each other's marks", () => {
    vi.stubGlobal("localStorage", mem());
    vi.stubGlobal("sessionStorage", mem());
    const a = markInflight("p1", call);
    const writes: string[] = [];
    const set = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((k: string, v: string) => { writes.push(v); set(k, v); });
    const b = markInflight("p1", { ...call, pid: "P02" });
    clearInflight(b);
    // a read-modify-write of one shared entry carries the other request along
    expect(writes.some((v) => v.includes(a))).toBe(false);
    expect(takeInflight("p1").map((x) => x.id)).toEqual([a]);
  });

  it("a duplicated tab does not take the original's live request; a reload takes its own", async () => {
    vi.stubGlobal("localStorage", mem());
    const session = mem();
    vi.stubGlobal("sessionStorage", session);
    markInflight("p1", call);
    // duplicating copies sessionStorage, and with it the tab's id
    const copy = mem();
    for (let i = 0; i < session.length; i++) copy.setItem(session.key(i)!, session.getItem(session.key(i)!)!);
    vi.stubGlobal("sessionStorage", copy);
    vi.resetModules();
    const dup = await import("./inflight");
    expect(dup.takeInflight("p1")).toEqual([]);
    // the original reloads: its page went away first
    vi.stubGlobal("sessionStorage", session);
    vi.resetModules();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)!;
      if (k.startsWith("qually-ai-alive:")) localStorage.removeItem(k);
    }
    const reloaded = await import("./inflight");
    expect(reloaded.takeInflight("p1")).toHaveLength(1);
  });
});
