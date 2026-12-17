// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearInflight, markInflight, takeInflight } from "./inflight";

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
    const a = markInflight("p1", call);
    markInflight("p1", { ...call, pid: "P02" });
    markInflight("p2", call);
    clearInflight(a);
    expect(takeInflight("p1").map((x) => x.call.pid)).toEqual(["P02"]);
    expect(takeInflight("p1")).toEqual([]);
    expect(takeInflight("p2")).toHaveLength(1);
  });
});
