// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A gate open while the key is typed into Settings must notice: otherwise its
// footer keeps saying "Add your OpenAI key" over a key that is already there.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getKey, onKeyChange, setKey } from "./key";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k) };
};

describe("key changes", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("tells subscribers when the key is set and cleared, and stops after unsubscribe", () => {
    vi.stubGlobal("sessionStorage", mem());
    vi.stubGlobal("localStorage", mem());
    const seen: string[] = [];
    const off = onKeyChange(() => seen.push(getKey()));
    setKey("sk-a", false);
    setKey("", false);
    off();
    setKey("sk-b", true);
    expect(seen).toEqual(["sk-a", ""]);
    expect(getKey()).toBe("sk-b");
  });
});
