// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearInflight, dropInflight, markInflight, takeInflight } from "./inflight";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k) };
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
});
